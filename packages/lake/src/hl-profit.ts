import { listValue } from '@duckdb/node-api'
import {
  DAY,
  consistentSources,
  hasSpecialLegs,
  HOUR,
  fileDigest,
  marketList,
  saveLedger,
  usingProfitDb,
  validateInput,
  verifyPartition,
  type ProfitInput,
  type ProfitPartition,
} from './hl-profit-io'
export * from './hl-profit-window'
export {
  fileDigest,
  marketList,
  PROFIT_VERSION,
  type ProfitInput,
  type ProfitPartition,
} from './hl-profit-io'

interface RawSource extends ProfitInput {
  file: string
}
interface HourInput {
  root: string
  from: number
  markets: string[]
  previousFills: RawSource
  fills: RawSource
  nextFills: RawSource
  funding: RawSource
}

export async function rollupProfitHour(input: HourInput) {
  const { root, from, fills, funding } = input
  if (!Number.isSafeInteger(from) || from % HOUR) throw new Error('Expected an aligned UTC archive hour')
  const markets = marketList(input.markets)
  const fillFiles = [input.previousFills, fills, input.nextFills]
  if (fillFiles.some((x) => !x) || new Set(fillFiles.map((x) => x.sha256)).size !== 3)
    throw new Error('Three distinct neighboring fill files are required')
  const inputs = await Promise.all(
    [...fillFiles, funding].map(async (raw) => {
      validateInput(raw)
      if ((await fileDigest(raw.file)) !== raw.sha256) throw new Error('Raw source digest mismatch')
      return { uri: raw.uri, sha256: raw.sha256 }
    }),
  )
  return usingProfitDb(async (db) => {
    const args = { markets: JSON.stringify(markets) }
    for (const [i, raw] of fillFiles.entries()) {
      const slot = from + (i - 1) * HOUR
      const [stats] = (
        await db.runAndReadAll(
          `SELECT min(epoch_ms(block_time))::VARCHAR lo,max(epoch_ms(block_time))::VARCHAR hi,count(*) FILTER(WHERE block_time IS NULL)::INTEGER invalid,
        count(*) FILTER(WHERE epoch_ms(block_time)>=$lo AND epoch_ms(block_time)<$hi)::INTEGER in_hour FROM read_parquet($file)`,
          { file: raw.file, lo: BigInt(slot), hi: BigInt(slot + HOUR) },
        )
      ).getRowObjectsJson()
      if (
        !stats.in_hour ||
        stats.invalid ||
        Number(stats.lo) < slot - HOUR ||
        Number(stats.hi) >= slot + 2 * HOUR
      )
        throw new Error('Missing, mislabeled or out-of-range fill source for ' + new Date(slot).toISOString())
    }
    const sourceSql = ['prev', 'cur', 'next']
      .map(
        (key, i) => `SELECT ${i} source_index,lower("user") account,coin market,epoch_ms(block_time) ms,
      block_number height,tid,oid,side,sz,start_position,closed_pnl,fee,fee_token,dir,px,liquidation.method liquidation_method FROM read_parquet($${key})`,
      )
      .join(' UNION ALL ')
    await db.run(
      `CREATE TEMP TABLE routed AS SELECT * FROM (${sourceSql}) WHERE market IN (SELECT unnest(from_json($markets,'["VARCHAR"]')))
      AND ms >= $lo AND ms < $hi`,
      {
        ...args,
        prev: fillFiles[0].file,
        cur: fills.file,
        next: fillFiles[2].file,
        lo: BigInt(from),
        hi: BigInt(from + HOUR),
      },
    )
    // Identical cross-file duplicates are safe. Same-file repeats and differing account legs for one native execution are ambiguous.
    const [routing] = (
      await db.runAndReadAll(`SELECT (SELECT count(*) FROM routed WHERE source_index<>1)::INTEGER neighboring_fill_legs,
      (SELECT count(*) FROM (SELECT market,tid,side,source_index FROM routed GROUP BY ALL HAVING count(*)>1))::INTEGER repeated_within_source,
      ((SELECT count(*) FROM routed)-(SELECT count(*) FROM (SELECT DISTINCT * EXCLUDE(source_index) FROM routed)))::INTEGER duplicate_copies`)
    ).getRowObjectsJson()
    if (routing.repeated_within_source) throw new Error('Repeated execution leg within a fill source')
    await db.run('CREATE TEMP TABLE f AS SELECT DISTINCT * EXCLUDE(source_index) FROM routed')
    await db.run(
      `CREATE TEMP TABLE p AS SELECT lower("user") account,coin market,epoch_ms(block_time) ms,
      block_number height,funding_amount,szi FROM read_parquet($file) WHERE coin IN (SELECT unnest(from_json($markets, '["VARCHAR"]')))`,
      { ...args, file: funding.file },
    )
    const ordinary =
      "dir IN ('Open Long','Open Short','Close Long','Close Short','Long > Short','Short > Long') AND (liquidation_method IS NULL OR lower(liquidation_method)='market')"
    const exceptional =
      "(dir='Net Child Vaults' AND liquidation_method IS NULL) OR (lower(liquidation_method)='backstop' AND dir IN ('Auto-Deleveraging','Liquidated Cross Long','Liquidated Cross Short','Liquidated Isolated Long','Liquidated Isolated Short'))"
    const [control] = (
      await db.runAndReadAll(
        `SELECT
      (SELECT count(*) FROM f WHERE account IS NULL OR NOT regexp_full_match(account,'0x[0-9a-f]{40}')
        OR ms IS NULL OR ms<$lo OR ms>=$hi OR height IS NULL OR tid IS NULL OR oid IS NULL OR side IS NULL OR side NOT IN ('A','B')
        OR sz IS NULL OR sz<=0 OR px IS NULL OR px<=0 OR fee_token IS DISTINCT FROM 'USDC' OR fee IS NULL OR closed_pnl IS NULL
        OR start_position IS NULL OR dir IS NULL OR NOT coalesce((${ordinary}) OR (${exceptional}),false)
        OR ((${ordinary}) AND (((start_position>0 AND side='A') OR (start_position<0 AND side='B')) IS DISTINCT FROM (dir IN ('Close Long','Close Short','Long > Short','Short > Long')))))::INTEGER invalid_fills,
      (SELECT count(*) FROM (SELECT market,tid FROM f GROUP BY market,tid HAVING count(*)<>2 OR count(DISTINCT side)<>2
        OR min(sz)<>max(sz) OR min(px)<>max(px) OR min(height)<>max(height)))::INTEGER unbalanced_trades,
      (SELECT count(*) FROM p WHERE account IS NULL OR NOT regexp_full_match(account,'0x[0-9a-f]{40}') OR ms IS NULL OR ms<$lo OR ms>=$lo+1000
        OR height IS NULL OR szi IS NULL OR funding_amount IS NULL)::INTEGER invalid_funding,
      (SELECT count(*)-count(DISTINCT (market,account)) FROM p)::INTEGER duplicate_funding,
      (SELECT count(DISTINCT (height,ms)) FROM p)::INTEGER funding_rounds,
      (SELECT count(DISTINCT market) FROM p)::INTEGER funded_markets,
      (SELECT count(*) FROM f WHERE ${exceptional})::INTEGER unresolved_legs,
      (SELECT count(*) FROM f)::INTEGER fill_legs, (SELECT count(*) FROM p)::INTEGER payments`,
        { lo: BigInt(from), hi: BigInt(from + HOUR) },
      )
    ).getRowObjectsJson()
    if (
      control.invalid_fills ||
      control.unbalanced_trades ||
      control.invalid_funding ||
      control.duplicate_funding ||
      control.funding_rounds !== 1 ||
      control.funded_markets !== markets.length
    )
      throw new Error('Archive controls failed ' + JSON.stringify(control))
    // Positions need no current open leg to appear. Every signed fee is charged exactly once, including on entry.
    await db.run(
      `CREATE TEMP TABLE ledger AS WITH executions AS (
      SELECT account,market,sum(closed_pnl) realized,sum(fee) fee,count(*)::BIGINT legs,
        count(*) filter(where ${exceptional})::bigint unresolved_legs,
        list(DISTINCT oid ORDER BY oid) FILTER (WHERE (start_position>0 AND side='A') OR (start_position<0 AND side='B')) orders
      FROM f GROUP BY account,market
    ) SELECT coalesce(e.account,p.account) account,coalesce(e.market,p.market) market,coalesce(e.realized,0) realized,
      coalesce(e.fee,0) fee,coalesce(p.funding_amount,0) funding,coalesce(e.legs,0) legs,
      CASE WHEN e.legs>0 THEN [$day::BIGINT] ELSE []::BIGINT[] END AS active_days, coalesce(e.orders,[]::BIGINT[]) orders
      ${control.unresolved_legs ? ',coalesce(e.unresolved_legs,0) unresolved_legs' : ''}
      FROM executions e FULL OUTER JOIN p USING(account,market)`,
      { day: BigInt(Math.floor(from / DAY) * DAY) },
    )
    const partition = await saveLedger(db, root, { from, until: from + HOUR, markets, inputs })
    return { partition, control: { ...control, ...routing } }
  })
}

export async function rollupProfitDay(root: string, parts: ProfitPartition[]) {
  const sorted = [...parts].sort((a, b) => a.from - b.from)
  const first = sorted[0]
  if (
    !first ||
    sorted.length !== 24 ||
    first.from % DAY ||
    sorted.some(
      (p, i) =>
        p.from !== first.from + i * HOUR ||
        p.until !== p.from + HOUR ||
        JSON.stringify(p.markets) !== JSON.stringify(first.markets),
    )
  )
    throw new Error('Daily rollup needs all 24 consecutive hourly partitions of the same markets')
  for (const [i, p] of sorted.entries()) {
    await verifyPartition(p)
    if (i) consistentSources(sorted[i - 1], p)
  }
  return usingProfitDb(async (db) => {
    const unresolved = await hasSpecialLegs(
      db,
      sorted.map((p) => p.file),
    )
    await db.run(
      `CREATE TEMP TABLE ledger AS SELECT account,market,sum(realized) realized,sum(fee) fee,sum(funding) funding,
      sum(legs)::BIGINT legs,list_sort(list_distinct(flatten(list(active_days)))) AS active_days,list_sort(list_distinct(flatten(list(orders)))) orders
      ${unresolved ? ',sum(coalesce(unresolved_legs,0))::bigint unresolved_legs' : ''}
      FROM read_parquet($files,union_by_name=true) GROUP BY account,market`,
      { files: listValue(sorted.map((p) => p.file)) },
    )
    return saveLedger(db, root, {
      from: first.from,
      until: first.from + DAY,
      markets: first.markets,
      inputs: sorted.flatMap((p) => p.inputs),
    })
  })
}
export { bracketPositions, inventoryWindow, nativeMarketNames } from './hl-profit-research'
