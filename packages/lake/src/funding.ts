import { Decimal } from 'decimal.js'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'

async function withFunding<T>(file: string, operation: (db: DuckDBConnection) => Promise<T>) {
  const instance = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '384MB' })
  try {
    const db = await instance.connect()
    try {
      await db.run("SET TimeZone = 'UTC'")
      await db.run(
        `CREATE TEMP TABLE funding AS
        SELECT lower("user") AS account, coin AS market, szi AS size,
          block_number AS height, epoch_ms(block_time) AS block_ms
        FROM read_parquet($file)`,
        { file },
      )
      return await operation(db)
    } finally {
      db.closeSync()
    }
  } finally {
    instance.closeSync()
  }
}

export interface FundingControl {
  blockNumber: string
  blockTime: string | null
  rowCount: number
  accountCount: number
  marketCount: number
  duplicateKeys: number
  invalidRows: number
  distinctHeights: number
  distinctTimes: number
}

async function control(db: DuckDBConnection): Promise<FundingControl> {
  const [r] = (
    await db.runAndReadAll(`SELECT count(*)::INTEGER rows_read,
    count(DISTINCT height)::INTEGER heights, count(DISTINCT block_ms)::INTEGER times,
    min(height)::VARCHAR height, min(block_ms)::VARCHAR ms,
    count(DISTINCT account)::INTEGER accounts, count(DISTINCT market)::INTEGER markets,
    (count(*) - count(DISTINCT (market,account)))::INTEGER duplicate_keys,
    count(*) FILTER (WHERE account IS NULL OR NOT regexp_full_match(account, '0x[0-9a-f]{40}')
      OR market IS NULL OR market='' OR size IS NULL OR height IS NULL OR block_ms IS NULL)::INTEGER invalid_rows FROM funding`)
  ).getRowObjectsJson()
  return {
    rowCount: Number(r.rows_read),
    blockNumber: String(r.height ?? ''),
    blockTime: r.ms ? new Date(Number(r.ms)).toISOString() : null,
    distinctHeights: Number(r.heights),
    distinctTimes: Number(r.times),
    marketCount: Number(r.markets),
    accountCount: Number(r.accounts),
    duplicateKeys: Number(r.duplicate_keys),
    invalidRows: Number(r.invalid_rows),
  }
}

export function validateFundingControl(c: FundingControl, hour: number) {
  if (!c.rowCount) throw new Error('Empty funding round')
  if (c.distinctHeights !== 1 || c.distinctTimes !== 1 || c.duplicateKeys || c.invalidRows || !c.blockTime) {
    throw new Error('Funding round failed key, block, or schema checks: ' + JSON.stringify(c))
  }
  if (Math.floor(Date.parse(c.blockTime) / 3_600_000) !== hour / 3_600_000) {
    throw new Error('Funding round timestamp differs from requested archive hour')
  }
}

export async function inspectFunding(file: string, hour: number, market: string) {
  return withFunding(file, async (db) => {
    const summary = await control(db)
    validateFundingControl(summary, hour)
    const [row] = (
      await db.runAndReadAll(
        `SELECT count(*)::INTEGER positions,
      count(*) FILTER (WHERE size > 0)::INTEGER longs, count(*) FILTER (WHERE size < 0)::INTEGER shorts,
      sum(greatest(size,0))::VARCHAR long_units, sum(greatest(-size,0))::VARCHAR short_units
      FROM funding WHERE market=$market AND size<>0`,
        { market },
      )
    ).getRowObjectsJson()
    return {
      ...summary,
      market,
      positions: Number(row.positions),
      longs: Number(row.longs),
      shorts: Number(row.shorts),
      longBaseUnits: row.long_units,
      shortBaseUnits: row.short_units,
    }
  })
}

export interface IndependentCensus {
  source: string
  market: string
  blockNumber: string
  boundary: 'start-of-block'
  positions: { account: string; signedSize: string }[]
}

export function validateCensus(value: unknown): asserts value is IndependentCensus {
  if (!value || typeof value !== 'object') throw new Error('Invalid independent census')
  const census = value as Partial<IndependentCensus>
  if (
    typeof census.market !== 'string' ||
    !census.market ||
    typeof census.source !== 'string' ||
    !census.source ||
    typeof census.blockNumber !== 'string' ||
    !/^\d+$/.test(census.blockNumber) ||
    census.boundary !== 'start-of-block' ||
    !Array.isArray(census.positions)
  ) {
    throw new Error(
      'Independent census must specify source, market, blockNumber, start-of-block boundary and positions',
    )
  }
  const accounts = new Set<string>()
  for (const pos of census.positions) {
    if (
      !pos ||
      typeof pos.account !== 'string' ||
      !/^0x[\da-f]{40}$/i.test(pos.account) ||
      typeof pos.signedSize !== 'string' ||
      !/^-?\d{1,20}(?:\.\d{1,18})?$/.test(pos.signedSize) ||
      !/[1-9]/.test(pos.signedSize)
    ) {
      throw new Error('Independent census contains an invalid account or signed size')
    }
    const key = pos.account.toLowerCase()
    if (accounts.has(key)) throw new Error('Duplicate independent account in the selected market')
    accounts.add(key)
  }
}

export async function reconcileFunding(file: string, hour: number, censusInput: unknown) {
  validateCensus(censusInput)
  const census = censusInput
  return withFunding(file, async (db) => {
    const summary = await control(db)
    validateFundingControl(summary, hour)
    if (summary.blockNumber !== census.blockNumber)
      throw new Error('Independent census has a different block number')
    const result = await db.runAndReadAll(
      `WITH native AS (
      SELECT lower(e.value->>'account') account, (e.value->>'signedSize')::DECIMAL(38,18) size
      FROM json_each($positions::JSON) e
    ), archive AS (SELECT account,size FROM funding WHERE market=$market AND size<>0)
    SELECT count(*) FILTER (WHERE native.account IS NOT NULL AND archive.account IS NULL)::INTEGER missing_from_funding,
      count(*) FILTER (WHERE native.account IS NULL AND archive.account IS NOT NULL)::INTEGER missing_from_control,
      count(*) FILTER (WHERE native.size<>archive.size)::INTEGER size_mismatches
    FROM native FULL OUTER JOIN archive USING (account)`,
      { positions: JSON.stringify(census.positions), market: census.market },
    )
    const [x] = result.getRowObjectsJson()
    const missingFromFunding = Number(x.missing_from_funding)
    const missingFromControl = Number(x.missing_from_control)
    const sizeMismatches = Number(x.size_mismatches)
    return {
      market: census.market,
      independentSource: census.source,
      blockNumber: census.blockNumber,
      independentPositions: census.positions.length,
      missingFromFunding,
      missingFromControl,
      sizeMismatches,
      passed: missingFromFunding === 0 && missingFromControl === 0 && sizeMismatches === 0,
    }
  })
}

// A marked view of the funding participants. Same-archive OI checks amounts, not wallet ownership.
export async function readMarkedFunding(file: string, contextFile: string, hour: number, market: string) {
  return withFunding(file, async (db) => {
    const funding = await control(db)
    validateFundingControl(funding, hour)
    if (Date.parse(funding.blockTime!) - hour > 1000)
      throw new Error('Funding block is outside the opening second')
    const marks = (
      await db.runAndReadAll(
        `select mark_px::varchar mark, open_interest::varchar oi
      from read_parquet($file) where coin = $market and epoch_ms(time) = $hour`,
        { file: contextFile, market, hour: BigInt(hour) },
      )
    ).getRowObjectsJson()
    if (marks.length !== 1 || marks[0].mark === null || marks[0].oi === null) {
      throw new Error('Expected exactly one native price and OI observation at the UTC cut')
    }
    const mark = new Decimal(String(marks[0].mark))
    const controlGross = new Decimal(String(marks[0].oi))
    if (!mark.isFinite() || !mark.gt(0) || !controlGross.isFinite() || !controlGross.gt(0)) {
      throw new Error('Invalid mark or native OI')
    }
    const rows = (
      await db.runAndReadAll(
        `select account, size::varchar size from funding
      where market = $market and size <> 0 order by account`,
        { market },
      )
    ).getRowObjectsJson()
    const accounts = rows.map((r) => ({ account: String(r.account), signedSize: String(r.size) }))
    const exact = Decimal.clone({ precision: 80 })
    let long = new exact(0)
    let short = new exact(0)
    for (const { signedSize } of accounts) {
      const size = new exact(signedSize)
      if (size.gt(0)) long = long.plus(size)
      else short = short.minus(size)
    }
    if (!long.eq(short) || !long.plus(short).eq(controlGross)) {
      throw new Error(
        `Funding sizes do not reconcile. Long ${long}, short ${short}, native gross ${controlGross}`,
      )
    }
    return { funding, markUsd: mark.toFixed(), grossBase: controlGross.toFixed(), accounts }
  })
}

// A funding round is one native checkpoint. Validate each observed market separately so
// a missing price never turns an unpriced position into zero exposure.
export async function nativeFundingBook(file: string, contextFile: string, hour: number) {
  return withFunding(file, async (db) => {
    const funding = await control(db)
    validateFundingControl(funding, hour)
    if (Date.parse(funding.blockTime!) - hour > 1000)
      throw new Error('Funding block is outside the opening second')
    const rows = (
      await db.runAndReadAll(
        `with legs as (
      select market,sum(greatest(size,0)) longs,sum(greatest(-size,0)) shorts from funding
      where market not like '%:%' group by market
    ), marks as (
      select coin market,count(*) n,min(mark_px) mark,min(open_interest)::varchar::decimal(38,18) oi from read_parquet($file)
      where epoch_ms(time)=$hour and coin not like '%:%' group by coin
    ) select market,mark::varchar mark,case when coalesce(n,0)<>1 or mark is null or mark<=0 then 'missing or ambiguous UTC mark'
      when oi is null or oi<0 then 'missing open interest'
      when coalesce(longs,0)<>coalesce(shorts,0) or coalesce(longs,0)+coalesce(shorts,0)<>oi then 'native size mismatch'
      when coalesce(longs,0)=0 then 'empty' else 'matched' end status
      from legs full join marks using(market) order by market`,
        { file: contextFile, hour: BigInt(hour) },
      )
    ).getRowObjectsJson()
    const marks = new Map(
      rows.filter((r) => r.status === 'matched').map((r) => [String(r.market), String(r.mark)]),
    )
    const exceptions = rows
      .filter((r) => r.status !== 'matched' && r.status !== 'empty')
      .map((r) => ({ market: String(r.market), reason: String(r.status) }))
    const accounts = (
      await db.runAndReadAll(
        "select market,account,size::varchar size from funding where market not like '%:%' and size<>0 order by market,account",
      )
    )
      .getRowObjectsJson()
      .flatMap((r) => {
        const markUsd = marks.get(String(r.market))
        return markUsd
          ? [{ market: String(r.market), account: String(r.account), signedSize: String(r.size), markUsd }]
          : []
      })
    if (!accounts.length)
      throw new Error('No observed native market passed the mark and native-size controls')
    return { funding, accounts, markets: [...marks.keys()], exceptions }
  })
}
