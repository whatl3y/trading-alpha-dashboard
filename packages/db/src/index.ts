export * from './jobs'
import { buildWalletRanks, rankPage, type RankRequest } from './ranks'
export { buildWalletRanks } from './ranks'
import { createHash } from 'node:crypto'
import { Kysely, PostgresDialect, sql } from 'kysely'
import pg from 'pg'
import { createClient } from 'redis'
import type { SnapshotData, SnapshotMeta, SnapshotScope, Scope, Overview } from '@exposure/core'
import type { Tables } from './schema.js'
export { migrate } from './schema.js'

export function connect(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL is required for PostgreSQL storage')
  return new Kysely<Tables>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 4000 }),
    }),
  })
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).sort().join(',') + ']'
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, v]) => JSON.stringify(key) + ':' + canonical(v))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(value)
}

export async function publishSnapshot(db: Kysely<Tables>, cut: SnapshotData) {
  const { meta } = cut
  // For a replay, the first publication time remains authoritative across retries.
  const inputs = meta.source === 'exchange' ? { ...cut, meta: { ...meta, publishedAt: null } } : cut
  const checksum = createHash('sha256').update(canonical(inputs)).digest('hex')
  return db.transaction().execute(async (tx) => {
    const inserted = await tx
      .insertInto('dashboard_snapshot')
      .values({
        id: meta.id,
        source: meta.source,
        as_of: new Date(meta.asOf),
        published_at: new Date(meta.publishedAt),
        meta,
        checksum,
      })
      .onConflict((oc) => oc.column('id').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!inserted) {
      const row = await tx
        .selectFrom('dashboard_snapshot')
        .select('checksum')
        .where('id', '=', meta.id)
        .executeTakeFirstOrThrow()
      if (row.checksum !== checksum)
        throw new Error('Snapshot ID already published with different inputs: ' + meta.id)
      return false
    }
    const id = meta.id
    // Each batch is one bound JSON parameter regardless of the account count.
    await sql`insert into snapshot_wallet select ${id}, w->>'id', w from jsonb_array_elements(${JSON.stringify(cut.wallets)}::jsonb) w`.execute(
      tx,
    )
    await sql`insert into snapshot_position select ${id}, p->>'id', p->>'walletId', p from jsonb_array_elements(${JSON.stringify(cut.positions)}::jsonb) p`.execute(
      tx,
    )
    await sql`insert into snapshot_profit select ${id}, p->>'walletId', p->>'venue', p->>'asset', p from jsonb_array_elements(${JSON.stringify(cut.profits)}::jsonb) p`.execute(
      tx,
    )
    await sql`insert into snapshot_member select ${id}, m->>'walletId', m->>'venue', m from jsonb_array_elements(${JSON.stringify(cut.members)}::jsonb) m`.execute(
      tx,
    )
    await buildWalletRanks(tx, id)
    return true
  })
}

export function createRepository(db = connect(), source = process.env.DASHBOARD_DATA_SOURCE ?? 'fixture') {
  if (source !== 'fixture' && source !== 'exchange') throw new Error('Invalid DASHBOARD_DATA_SOURCE')
  async function load(metas: SnapshotMeta[], walletId?: string): Promise<SnapshotData[]> {
    const snapshots = metas.map(
      (meta) => ({ meta, wallets: [], positions: [], profits: [], members: [] }) as SnapshotData,
    )
    if (!snapshots.length) return []
    const byId = new Map(snapshots.map((cut) => [cut.meta.id, cut]))
    const ids = [...byId.keys()]
    const [wallets, positions, profits, members] = await Promise.all([
      db
        .selectFrom('snapshot_wallet')
        .selectAll()
        .where('snapshot_id', 'in', ids)
        .$if(walletId !== undefined, (q) => q.where('wallet_id', '=', walletId!))
        .orderBy('wallet_id')
        .execute(),
      db
        .selectFrom('snapshot_position')
        .selectAll()
        .where('snapshot_id', 'in', ids)
        .$if(walletId !== undefined, (q) => q.where('wallet_id', '=', walletId!))
        .orderBy('position_id')
        .execute(),
      db
        .selectFrom('snapshot_profit')
        .selectAll()
        .where('snapshot_id', 'in', ids)
        .$if(walletId !== undefined, (q) => q.where('wallet_id', '=', walletId!))
        .orderBy('wallet_id')
        .orderBy('venue')
        .orderBy('asset')
        .execute(),
      db
        .selectFrom('snapshot_member')
        .selectAll()
        .where('snapshot_id', 'in', ids)
        .$if(walletId !== undefined, (q) => q.where('wallet_id', '=', walletId!))
        .orderBy('wallet_id')
        .orderBy('venue')
        .execute(),
    ])
    for (const row of wallets) byId.get(row.snapshot_id)!.wallets.push(row.payload)
    for (const row of positions) byId.get(row.snapshot_id)!.positions.push(row.payload)
    for (const row of profits) byId.get(row.snapshot_id)!.profits.push(row.payload)
    for (const row of members) byId.get(row.snapshot_id)!.members.push(row.payload)
    return snapshots
  }
  const base = () => db.selectFrom('dashboard_snapshot').select('meta').where('source', '=', source)
  async function latestMeta(completeOnly = false) {
    let query = base()
    if (completeOnly) query = query.where(sql<boolean>`meta->>'coverage' = 'complete'`)
    const row = await query
      .orderBy('as_of', 'desc')
      .orderBy('published_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst()
    if (!row) throw new Error('No published snapshots available for ' + source)
    return row.meta
  }
  async function getMeta(id: string) {
    const row = await base().where('id', '=', id).executeTakeFirst()
    return row?.meta ?? null
  }
  async function historyMetas(
    before: string,
    hours: number,
    publishedBy?: string,
    coverageKey?: string,
    reference?: SnapshotMeta,
  ) {
    if (!Number.isInteger(hours) || hours < 0 || hours > 24 * 366) throw new Error('Invalid history interval')
    const end = new Date(before)
    let query = base()
      .distinctOn('as_of')
      .where('as_of', '<=', end)
      .where('as_of', '>=', new Date(end.getTime() - hours * 3600000))
    if (coverageKey) query = query.where(sql<string>`meta->>'coverageKey'`, '=', coverageKey)
    if (reference)
      query = query.where(
        sql<boolean>`meta->>'coverage'=${reference.coverage} and meta->>'methodologyVersion' is not distinct from ${reference.methodologyVersion ?? null}::text and meta->>'coverageKey' is not distinct from ${reference.coverageKey ?? null}::text`,
      )
    if (publishedBy) query = query.where('published_at', '<=', new Date(publishedBy))
    const metas = await query.orderBy('as_of').orderBy('published_at', 'desc').orderBy('id', 'desc').execute()
    return metas.map((row) => row.meta)
  }
  async function timeline(meta: SnapshotMeta, hours: number) {
    const cuts = await historyMetas(meta.asOf, hours, meta.publishedAt, meta.coverageKey, meta)
    return [
      ...cuts.filter((c) => c.asOf !== meta.asOf && c.methodologyVersion === meta.methodologyVersion),
      meta,
    ]
  }
  return {
    async scopes(): Promise<SnapshotScope[]> {
      const report = await sql<{ key: string; hours: number; first: Date; latest: SnapshotMeta }>`
        WITH scoped AS (
          SELECT COALESCE(meta->>'coverageKey', CASE WHEN meta->>'coverage' = 'complete' THEN 'all' ELSE id END) AS key,
                 id, as_of, published_at, meta FROM dashboard_snapshot WHERE source = ${source}
        ), cuts AS (
          SELECT DISTINCT ON (key, as_of) key, as_of, meta FROM scoped ORDER BY key, as_of, published_at DESC, id DESC
        )
        SELECT DISTINCT ON (key) key, (count(*) OVER (PARTITION BY key))::int AS hours,
               min(as_of) OVER (PARTITION BY key) AS first, meta AS latest FROM cuts ORDER BY key, as_of DESC
      `.execute(db)
      return report.rows.map((row) => ({ ...row, first: row.first.toISOString() }))
    },
    latestMeta,
    getMeta,
    rankPage: (meta: SnapshotMeta, options: RankRequest, after: string | null, limit: number) =>
      rankPage(db, meta, options, after, limit),
    async walletCut(meta: SnapshotMeta, id: string): Promise<SnapshotData> {
      const walletId = /^0x[0-9a-f]{40}$/i.test(id) ? id.toLowerCase() : id
      const [wallets, positions, profits, members] = await Promise.all([
        db
          .selectFrom('snapshot_wallet')
          .select('payload')
          .where('snapshot_id', '=', meta.id)
          .where('wallet_id', '=', walletId)
          .execute(),
        db
          .selectFrom('snapshot_position')
          .select('payload')
          .where('snapshot_id', '=', meta.id)
          .where('wallet_id', '=', walletId)
          .execute(),
        db
          .selectFrom('snapshot_profit')
          .select('payload')
          .where('snapshot_id', '=', meta.id)
          .where('wallet_id', '=', walletId)
          .orderBy('venue')
          .orderBy('asset')
          .execute(),
        db
          .selectFrom('snapshot_member')
          .select('payload')
          .where('snapshot_id', '=', meta.id)
          .where('wallet_id', '=', walletId)
          .orderBy('venue')
          .execute(),
      ])
      return {
        meta,
        wallets: wallets.map((r) => r.payload),
        positions: positions.map((r) => r.payload),
        profits: profits.map((r) => r.payload),
        members: members.map((r) => r.payload),
      }
    },
    async walletHistory(meta: SnapshotMeta, hours: number, id: string) {
      return load(await timeline(meta, hours), /^0x[0-9a-f]{40}$/i.test(id) ? id.toLowerCase() : id)
    },
    async series(meta: SnapshotMeta, hours: number, scope: Scope) {
      if (scope.marketId || scope.side || scope.cohort || scope.deployment || scope.assetClass) return null
      const metas = await timeline(meta, hours)
      const ids = metas.map((m) => m.id)
      const sums = await sql<{
        id: string
        longs: string
        shorts: string
        gross: string
        net: string
      }>`select p.snapshot_id id,
        trim_scale(coalesce(r.long_usd,0))::text longs,trim_scale(coalesce(r.short_usd,0))::text shorts,
        trim_scale(coalesce(r.long_usd+r.short_usd,0))::text gross,trim_scale(coalesce(r.long_usd-r.short_usd,0))::text net
        from rank_projection p left join exposure_hour r on r.snapshot_id=p.snapshot_id and r.venue=${scope.venue ?? ''} and r.asset=${scope.asset ?? ''}
        where p.snapshot_id=any(${ids}::text[])`.execute(db)
      if (sums.rows.length !== ids.length) return null
      const byId = new Map(sums.rows.map((r) => [r.id, r]))
      const points: Overview['series'] = metas.map((m) => {
        const r = byId.get(m.id)!
        return {
          snapshotId: m.id,
          asOf: m.asOf,
          longUsd: r.longs,
          shortUsd: r.shorts,
          grossUsd: r.gross,
          netUsd: r.net,
        }
      })
      return points
    },
    async nativeWallets(meta: SnapshotMeta, account: string) {
      const native = /^0x[0-9a-f]{40}$/i.test(account) ? account.toLowerCase() : account
      return (
        await sql<{
          id: string
          venue: string
          deployment: string
          account: string
        }>`select distinct wallet_id id,payload->>'venue' venue,payload->>'deployment' deployment,payload->>'account' account from snapshot_position where snapshot_id=${meta.id} and payload->>'account'=${native} order by venue,deployment,id`.execute(
          db,
        )
      ).rows
    },
    async latest(completeOnly = false): Promise<SnapshotData> {
      return (await load([await latestMeta(completeOnly)]))[0]
    },
    async get(id: string) {
      const meta = await getMeta(id)
      return meta ? (await load([meta]))[0] : null
    },
    async history(
      before: string,
      hours: number,
      publishedBy?: string,
      coverageKey?: string,
      reference?: SnapshotMeta,
    ) {
      return load(await historyMetas(before, hours, publishedBy, coverageKey, reference))
    },
    close: () => db.destroy(),
  }
}

export function createReadCache(url = process.env.REDIS_URL) {
  const client = url
    ? createClient({
        url,
        socket: { connectTimeout: 800, reconnectStrategy: false },
        disableOfflineQueue: true,
      })
    : null
  let nextAttempt = 0
  let connecting: Promise<unknown> | undefined
  client?.on('error', () => {
    nextAttempt = Date.now() + 5000
  })
  async function available() {
    if (!client || client.isReady) return Boolean(client)
    if (Date.now() < nextAttempt) return false
    try {
      connecting ??= client.connect().finally(() => {
        connecting = undefined
      })
      await connecting
      return client.isReady
    } catch {
      nextAttempt = Date.now() + 5000
      return false
    }
  }
  const inflight = new Map<string, Promise<unknown>>()
  let active = 0
  const waiting: (() => void)[] = []
  async function limited<T>(loader: () => Promise<T>) {
    if (active >= 24) await new Promise<void>((resolve) => waiting.push(resolve))
    else active++
    try {
      return await loader()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
  const cache = {
    async read<T>(key: string, loader: () => Promise<T>): Promise<T> {
      if (!client || !(await available())) return loader()
      const cacheKey = 'exposure:v1:' + key
      try {
        const data = await client.get(cacheKey)
        if (data !== null) return JSON.parse(data) as T
      } catch {
        /* Reads can continue from the source snapshot. */
      }
      const result = await loader()
      try {
        await client.set(cacheKey, JSON.stringify(result), { EX: 600 })
      } catch {
        /* A cache write is optional. */
      }
      return result
    },
    async close() {
      if (client?.isOpen) client.destroy()
    },
  }
  return {
    close: cache.close,
    async read<T>(key: string, loader: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key)
      if (existing) return existing as Promise<T>
      if (inflight.size >= 256)
        throw Object.assign(new Error('Read capacity temporarily exhausted'), { statusCode: 503 })
      const pending = cache.read(key, () => limited(loader)).finally(() => inflight.delete(key))
      inflight.set(key, pending)
      return pending
    },
  }
}

// Inspect immutable revisions so a later backfill cannot appear to have met a live deadline.
export async function shadowReport(db: Kysely<Tables>, through: Date) {
  const rows = (
    await sql<{ cut: Date; on_time: boolean; certified: boolean }>`with hours as (
    select generate_series(${through}::timestamptz-interval '167 hours',${through}::timestamptz,interval '1 hour') cut
  ) select h.cut,coalesce(bool_or(s.published_at<=h.cut+interval '15 minutes'),false) on_time,
    coalesce(bool_or(s.meta->>'state'='certified'),false) certified
    from hours h left join dashboard_snapshot s on s.as_of=h.cut and s.source='exchange'
      and s.meta->>'coverage'='complete' and s.meta->'venues' @> '["hyperliquid","lighter","gmx"]'::jsonb
      and s.meta->>'methodologyVersion' like 'combined-%'
    group by h.cut order by h.cut`.execute(db)
  ).rows
  const onTime = rows.filter((r) => r.on_time).length,
    certified = rows.filter((r) => r.certified).length
  return {
    from: rows[0].cut,
    through,
    requiredHours: 168,
    onTimeHours: onTime,
    certifiedHours: certified,
    passed: onTime === 168 && certified === 168,
    missing: rows
      .filter((r) => !r.certified || !r.on_time)
      .map((r) => ({ cut: r.cut, onTime: r.on_time, certified: r.certified })),
  }
}
