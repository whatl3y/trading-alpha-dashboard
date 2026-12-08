import { listValue } from '@duckdb/node-api'
import { usingProfitDb } from './hl-profit-io'

/** Cross-check accounts with an observable unambiguous edge fill. Never interprets an unobserved account as flat. */
export async function bracketPositions(
  beforeFills: string,
  afterFills: string,
  funding: string,
  market: string,
  hour: number,
) {
  return usingProfitDb(async (db) => {
    const [frame] = (
      await db.runAndReadAll(
        `SELECT count(DISTINCT(block_number,block_time))::INTEGER rounds,min(block_number)::VARCHAR height,
      min(epoch_ms(block_time))::VARCHAR ms,count(*)-count(DISTINCT lower("user")) duplicate_accounts
      FROM read_parquet($file) WHERE coin=$market`,
        { file: funding, market },
      )
    ).getRowObjectsJson()
    if (
      frame.rounds !== 1 ||
      Number(frame.duplicate_accounts) !== 0 ||
      Number(frame.ms) < hour ||
      Number(frame.ms) >= hour + 1000
    )
      throw new Error('Unqualified funding cut')
    const height = String(frame.height)
    const rows = (
      await db.runAndReadAll(
        `WITH raw AS (
      SELECT lower("user") account, block_number height, start_position pos,sz,side,epoch_ms(block_time) ms
      FROM read_parquet($fills) WHERE coin=$market
    ), f AS (SELECT *, CASE WHEN height<$height::BIGINT THEN 'before' ELSE 'after' END edge FROM raw
      WHERE ms>=$lo AND ms<$hi AND sz>0 AND side IN ('A','B') AND pos IS NOT NULL), edge_rows AS (
      SELECT *,dense_rank() OVER (PARTITION BY account,edge ORDER BY CASE WHEN edge='before' THEN -height ELSE height END) ord FROM f
    ), ends AS (SELECT account,edge,count(*) n,min(CASE WHEN edge='before' THEN pos+CASE WHEN side='A' THEN -sz ELSE sz END ELSE pos END) q
      FROM edge_rows WHERE ord=1 GROUP BY account,edge), seen AS (
      SELECT account,max(q) FILTER(WHERE edge='before' AND n=1) b,max(q) FILTER(WHERE edge='after' AND n=1) a FROM ends GROUP BY account
    ), round AS (SELECT lower("user") account,szi q FROM read_parquet($funding) WHERE coin=$market AND szi<>0),joined AS (
      SELECT coalesce(s.account,r.account) account,b,a,CASE WHEN b=a OR b IS NULL OR a IS NULL THEN coalesce(b,a) END expected,r.q actual
      FROM seen s FULL OUTER JOIN round r USING(account)
    ) SELECT count(*) FILTER(WHERE actual IS NOT NULL)::INTEGER funded,
      count(*) FILTER(WHERE b IS NOT NULL AND a IS NOT NULL AND b<>a)::INTEGER two_sided_conflicts,
      count(*) FILTER(WHERE b IS NOT NULL AND b=a)::INTEGER two_sided_agree,
      count(*) FILTER(WHERE b IS NULL AND a IS NULL AND actual IS NOT NULL)::INTEGER unobserved_funded,
      count(*) FILTER(WHERE expected=0 AND actual IS NULL)::INTEGER flat_matches,
      count(*) FILTER(WHERE expected<>0 AND expected=actual)::INTEGER open_matches,
      count(*) FILTER(WHERE expected IS NOT NULL AND expected IS DISTINCT FROM coalesce(actual,0))::INTEGER mismatch,
      count(*) FILTER(WHERE expected<>0 AND actual IS NULL)::INTEGER missing_from_funding,
      (SELECT count(*) FROM ends WHERE n<>1)::INTEGER ambiguous_edge_blocks,
      (SELECT count(*) FROM raw WHERE height=$height::BIGINT)::INTEGER same_block_fill_legs
      FROM joined`,
        {
          fills: listValue([beforeFills, afterFills]),
          funding,
          height,
          market,
          lo: BigInt(hour - 3600000),
          hi: BigInt(hour + 3600000),
        },
      )
    ).getRowObjectsJson()
    return {
      qualification: 'neighboring-fill cross-check only',
      market,
      fundingBlock: height,
      blockMs: frame.ms,
      ...rows[0],
    }
  })
}
export function inventoryWindow(entries: { key: string; bytes: number }[], from: number, to: number) {
  const counts = new Map<number, number>()
  let bytes = 0,
    objects = 0
  for (const entry of entries) {
    const match = entry.key.match(/date=(\d{4}-\d{2}-\d{2})\/(?:node_fills(?:_by_block)?-)?(\d{2})\.parquet$/)
    if (!match) continue
    const hour = Date.parse(match[1] + 'T' + match[2] + ':00:00Z')
    if (hour < from || hour >= to) continue
    bytes += entry.bytes
    objects++
    counts.set(hour, (counts.get(hour) ?? 0) + 1)
  }
  const slots = (to - from) / 3600000
  return {
    bytes,
    objects,
    slots,
    missing: slots - counts.size,
    overlaps: [...counts.values()].filter((n) => n > 1).length,
  }
}
export async function nativeMarketNames(fundingFile: string) {
  return usingProfitDb(async (db) =>
    (
      await db.runAndReadAll(
        `SELECT DISTINCT coin FROM read_parquet($file) WHERE regexp_full_match(coin,'[a-zA-Z0-9][a-zA-Z0-9.-]{0,40}') ORDER BY coin`,
        { file: fundingFile },
      )
    )
      .getRowObjectsJson()
      .map((r) => String(r.coin)),
  )
}
