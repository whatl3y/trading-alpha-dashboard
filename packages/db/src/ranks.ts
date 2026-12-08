import { sql, type Kysely } from 'kysely'
import type { Scope, SnapshotMeta, WalletRow, WalletSort } from '@exposure/core'
import type { Tables } from './schema'

export const rankMigration = `CREATE TABLE wallet_rank (
  snapshot_id text NOT NULL REFERENCES dashboard_snapshot, venue text NOT NULL, asset text NOT NULL,
  wallet_id text COLLATE "C" NOT NULL, long_usd numeric NOT NULL, short_usd numeric NOT NULL,
  gross_usd numeric NOT NULL, net_usd numeric NOT NULL, largest_usd numeric NOT NULL,
  profit numeric, open_count integer NOT NULL, venues text[] NOT NULL,
  PRIMARY KEY(snapshot_id,venue,asset,wallet_id)
);
CREATE INDEX rank_gross ON wallet_rank(snapshot_id,venue,asset,gross_usd DESC,wallet_id);
CREATE INDEX rank_largest ON wallet_rank(snapshot_id,venue,asset,largest_usd DESC,wallet_id);
CREATE INDEX rank_net ON wallet_rank(snapshot_id,venue,asset,net_usd DESC,wallet_id);
CREATE INDEX rank_profit ON wallet_rank(snapshot_id,venue,asset,profit DESC,wallet_id) WHERE profit IS NOT NULL;
CREATE INDEX rank_loss ON wallet_rank(snapshot_id,venue,asset,profit,wallet_id) WHERE profit IS NOT NULL;
CREATE TABLE rank_projection (snapshot_id text PRIMARY KEY REFERENCES dashboard_snapshot, built_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX snapshot_position_native ON snapshot_position(snapshot_id,(payload->>'account'));`

export const cashflowMigration = `ALTER TABLE wallet_rank ADD COLUMN observed_net numeric;
CREATE INDEX rank_observed_gain ON wallet_rank(snapshot_id,venue,asset,observed_net desc,wallet_id) WHERE observed_net IS NOT NULL;
CREATE INDEX rank_observed_loss ON wallet_rank(snapshot_id,venue,asset,observed_net,wallet_id) WHERE observed_net IS NOT NULL;`
export const hourTotalsMigration = `CREATE TABLE exposure_hour (
  snapshot_id text NOT NULL REFERENCES dashboard_snapshot, venue text NOT NULL, asset text NOT NULL,
  long_usd numeric NOT NULL, short_usd numeric NOT NULL, PRIMARY KEY (snapshot_id,venue,asset)
);
INSERT INTO exposure_hour SELECT snapshot_id, venue, asset, sum(long_usd), sum(short_usd)
 FROM wallet_rank GROUP BY snapshot_id,venue,asset;`

export async function buildWalletRanks(db: Kysely<Tables>, id: string) {
  const ready =
    await sql`insert into rank_projection(snapshot_id) values (${id}) on conflict do nothing returning snapshot_id`.execute(
      db,
    )
  if (!ready.rows.length) return false
  // Aggregate per instrument before combining realized profit with open legs. Multiple collateral legs can share a market.
  await sql`INSERT INTO wallet_rank (snapshot_id,venue,asset,wallet_id,long_usd,short_usd,gross_usd,net_usd,largest_usd,profit,open_count,venues,observed_net)
    WITH legs AS (
      SELECT wallet_id,payload->>'venue' venue,payload->>'asset' asset,
        (payload->>'signedSize')::numeric * (payload->>'markUsd')::numeric amount
      FROM snapshot_position WHERE snapshot_id=${id} AND (payload->>'signedSize')::numeric<>0
    ), positions AS (
      SELECT wallet_id,venue,asset,sum(greatest(amount,0)) l,sum(greatest(-amount,0)) s,max(abs(amount)) biggest,count(*) n
      FROM legs GROUP BY wallet_id,venue,asset
    ), earnings AS (
      SELECT wallet_id,venue,asset,(payload->>'netRealized30dUsd')::numeric pnl,(payload->'reportedCashflow'->>'net')::numeric cashflow FROM snapshot_profit WHERE snapshot_id=${id}
    ), facts AS (
      SELECT wallet_id,venue,asset,coalesce(l,0) l,coalesce(s,0) s,coalesce(biggest,0) biggest,coalesce(n,0) n,pnl,cashflow
      FROM positions FULL JOIN earnings USING(wallet_id,venue,asset)
    ), rolled AS (
      SELECT wallet_id,coalesce(venue,'') v,coalesce(asset,'') a,sum(l) l,sum(s) s,max(biggest) biggest,
        CASE WHEN count(*)=count(cashflow) THEN sum(cashflow) END cashflow, CASE WHEN count(*)=count(pnl) THEN sum(pnl) END pnl,sum(n)::int n,array_agg(distinct venue order by venue) venues
      FROM facts GROUP BY wallet_id,CUBE(venue,asset)
    ) SELECT ${id},coalesce(v,''),coalesce(a,''),w.wallet_id,coalesce(l,0),coalesce(s,0),coalesce(l+s,0),coalesce(l-s,0),
        coalesce(biggest,0),pnl,coalesce(n,0),coalesce(venues,'{}'::text[]),cashflow
      FROM snapshot_wallet w LEFT JOIN rolled USING(wallet_id) WHERE w.snapshot_id=${id}`.execute(db)
  await sql`insert into exposure_hour select snapshot_id,venue,asset,sum(long_usd),sum(short_usd)
      from wallet_rank where snapshot_id=${id} group by snapshot_id,venue,asset`.execute(db)
  return true
}

export interface RankRequest {
  scope: Scope
  sort: WalletSort
  q: string
  openOnly: boolean
}
const fields = {
  observedGain: 'observed_net',
  observedLoss: 'observed_net',
  largest: 'largest_usd',
  profit: 'profit',
  loss: 'profit',
  net: 'net_usd',
  gross: 'gross_usd',
} as const
export async function rankPage(
  db: Kysely<Tables>,
  meta: SnapshotMeta,
  options: RankRequest,
  after: string | null,
  limit: number,
) {
  if (
    options.scope.marketId ||
    options.scope.cohort ||
    options.scope.side ||
    options.scope.deployment ||
    options.scope.assetClass ||
    (options.scope.pnlWindow && options.scope.pnlWindow !== '30d') ||
    options.q
  )
    return null
  const scope = sql`r.snapshot_id=${meta.id} and r.venue=${options.scope.venue ?? ''} and r.asset=${options.scope.asset ?? ''}`
  const field = sql.ref('r.' + fields[options.sort])
  const observed = options.sort === 'observedGain' || options.sort === 'observedLoss'
  const rankField = observed ? sql.ref('r.observed_net') : sql.ref('r.profit')
  const asc = options.sort === 'loss' || options.sort === 'observedLoss'
  const direction = asc ? sql`asc` : sql`desc`
  const readiness = await sql`select 1 from rank_projection where snapshot_id=${meta.id}`.execute(db)
  if (!readiness.rows.length) return null
  const filters = sql`${scope} ${options.openOnly ? sql`and r.open_count>0` : sql``}`
  const rankedByProfit = observed || options.sort === 'profit' || options.sort === 'loss'
  const eligible = rankedByProfit ? sql`and ${rankField} is not null` : sql``
  const counts = await sql<{
    matched: number
    rankable: number
  }>`select count(*)::int matched,count(${rankField})::int rankable from wallet_rank r where ${filters}`.execute(
    db,
  )
  let seek = sql``
  if (after !== null) {
    const [anchor] = (
      await sql<{
        value: string
      }>`select ${field}::text value from wallet_rank r where ${filters} ${eligible} and r.wallet_id=${after}`.execute(
        db,
      )
    ).rows
    if (!anchor)
      throw Object.assign(new Error('Cursor wallet is unavailable in this scope'), { statusCode: 400 })
    seek = sql`and (${field} ${asc ? sql`>` : sql`<`} ${anchor.value}::numeric or (${field}=${anchor.value}::numeric and r.wallet_id>${after}))`
  }
  const rows = (
    await sql<{
      row: WalletRow
    }>`with ranked as (select r.* from wallet_rank r where ${filters} ${eligible} ${seek} order by ${field} ${direction},r.wallet_id limit ${limit + 1})
    select w.payload || jsonb_build_object('venues',r.venues,'longUsd',trim_scale(r.long_usd)::text,'shortUsd',trim_scale(r.short_usd)::text,
      'grossUsd',trim_scale(r.gross_usd)::text,'netUsd',trim_scale(r.net_usd)::text,'largestUsd',trim_scale(r.largest_usd)::text,
      'reportedNetUsdc',trim_scale(r.observed_net)::text,'longShare',r.long_usd/nullif(r.gross_usd,0),'netRealized30dUsd',trim_scale(r.profit)::text,'netRealizedUsd',trim_scale(r.profit)::text,'openPositions',r.open_count,
      'memberVenues',array(select m.venue from snapshot_member m where m.snapshot_id=r.snapshot_id and m.wallet_id=r.wallet_id and (r.venue='' or m.venue=r.venue) order by m.venue)) as row
    from ranked r join snapshot_wallet w on w.snapshot_id=r.snapshot_id and w.wallet_id=r.wallet_id order by ${field} ${direction},r.wallet_id`.execute(
      db,
    )
  ).rows
  const { matched, rankable } = counts.rows[0]
  return {
    rows: rows.slice(0, limit).map((r) => r.row),
    hasMore: rows.length > limit,
    total: rankedByProfit ? rankable : matched,
    matched,
    rankable,
  }
}
