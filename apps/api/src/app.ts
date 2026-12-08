import { walletActivity } from '@exposure/lake/activity'
import { publishedTrackRecord, sourceRoot } from './track-record'
import { createHash } from 'node:crypto'
import Fastify from 'fastify'
import {
  comparison,
  rankedDirectory,
  fixtureSnapshots,
  overview,
  walletDetail,
  marketCatalog,
} from '@exposure/analytics'
import {
  venues,
  assetClasses,
  type Contributors,
  type Directory,
  type Scope,
  type SnapshotData,
  type SnapshotMeta,
  type SnapshotScope,
  type WalletSort,
} from '@exposure/core'
import { createReadCache, createRepository } from '@exposure/db'

interface Repository {
  series?: ReturnType<typeof createRepository>['series']
  walletHistory?: ReturnType<typeof createRepository>['walletHistory']
  nativeWallets?: ReturnType<typeof createRepository>['nativeWallets']
  rankPage?: ReturnType<typeof createRepository>['rankPage']
  walletCut?: ReturnType<typeof createRepository>['walletCut']
  scopes(): Promise<SnapshotScope[]>
  latest(completeOnly?: boolean): Promise<SnapshotData>
  get(id: string): Promise<SnapshotData | null>
  history(
    before: string,
    hours: number,
    publishedBy?: string,
    coverageKey?: string,
    reference?: SnapshotMeta,
  ): Promise<SnapshotData[]>
  latestMeta?(completeOnly?: boolean): Promise<SnapshotMeta>
  getMeta?(id: string): Promise<SnapshotMeta | null>
  close(): Promise<void>
}

export function fixtureRepository(cuts = fixtureSnapshots()): Repository {
  const byId = new Map(cuts.map((cut) => [cut.meta.id, cut]))
  const ordered = [...cuts].sort(
    (a, b) => a.meta.asOf.localeCompare(b.meta.asOf) || a.meta.publishedAt.localeCompare(b.meta.publishedAt),
  )
  return {
    async scopes() {
      const groups = new Map<string, Map<string, SnapshotMeta>>()
      for (const { meta } of ordered) {
        const key = meta.coverageKey ?? (meta.coverage === 'complete' ? 'all' : meta.id)
        const group = groups.get(key) ?? new Map<string, SnapshotMeta>()
        group.set(meta.asOf, meta)
        groups.set(key, group)
      }
      return [...groups].map(([key, group]) => {
        const cuts = [...group.values()]
        return { key, first: cuts[0].asOf, hours: cuts.length, latest: cuts[cuts.length - 1] }
      })
    },
    async latest(completeOnly) {
      const selected = [...ordered].reverse().find((cut) => !completeOnly || cut.meta.coverage === 'complete')
      if (!selected) throw new Error('No published snapshots available')
      return selected
    },
    async get(id) {
      return byId.get(id) ?? null
    },
    async history(before, hours, publishedBy, coverageKey, reference) {
      const from = Date.parse(before) - hours * 3_600_000
      const perHour = new Map<string, SnapshotData>()
      for (const cut of ordered) {
        if (
          Date.parse(cut.meta.asOf) >= from &&
          cut.meta.asOf <= before &&
          (!publishedBy || cut.meta.publishedAt <= publishedBy) &&
          (!coverageKey || cut.meta.coverageKey === coverageKey) &&
          (!reference ||
            (cut.meta.coverage === reference.coverage &&
              cut.meta.coverageKey === reference.coverageKey &&
              cut.meta.methodologyVersion === reference.methodologyVersion))
        ) {
          perHour.set(cut.meta.asOf, cut)
        }
      }
      return [...perHour.values()]
    },
    async close() {},
  }
}

type Query = Scope & {
  snapshot?: string
  view?: 'complete' | 'latest'
  range?: '24h' | '7d'
  compare?: '1h' | '4h' | '8h' | '24h' | '7d'
  direction?: 'asc' | 'desc'
  sort?: WalletSort | 'netRealizedPnlUsd'
  order?: 'largest' | 'increases' | 'decreases'
  q?: string
  openOnly?: 'true' | 'false'
  limit?: string
  cursor?: string
}

const enumeration = (...values: string[]) => ({ type: 'string', enum: values })
const properties = {
  snapshot: { type: 'string', minLength: 1, maxLength: 160 },
  view: enumeration('complete', 'latest'),
  venue: enumeration(...venues),
  asset: { type: 'string', minLength: 1, maxLength: 48 },
  side: enumeration('long', 'short'),
  cohort: enumeration('members', 'others'),
  range: enumeration('24h', '7d'),
  compare: enumeration('1h', '4h', '8h', '24h', '7d'),
  assetClass: enumeration(...assetClasses),
  marketId: { type: 'string', minLength: 1, maxLength: 160 },
  deployment: { type: 'string', minLength: 1, maxLength: 80 },
  pnlWindow: enumeration('7d', '30d', '90d', 'all'),
  direction: enumeration('asc', 'desc'),
  sort: enumeration(
    'profit',
    'loss',
    'largest',
    'gross',
    'net',
    'observedGain',
    'observedLoss',
    'netRealizedPnlUsd',
  ),
  order: enumeration('largest', 'increases', 'decreases'),
  q: { type: 'string', maxLength: 160 },
  openOnly: enumeration('true', 'false'),
  limit: { type: 'string', pattern: '^(100|[1-9][0-9]?)$' },
  cursor: { type: 'string', minLength: 1, maxLength: 1200, pattern: '^[a-zA-Z0-9_-]+$' },
}
const scopeKeys = ['venue', 'marketId', 'asset', 'assetClass', 'deployment', 'side', 'cohort'] as const
function schema(...keys: (keyof Query)[]) {
  return {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(
          (['snapshot', 'view', ...keys] as (keyof Query)[]).map((k) => [k, properties[k]]),
        ),
      },
    },
  }
}
function comparisonHours(value: Query['compare']) {
  return { '1h': 1, '4h': 4, '8h': 8, '24h': 24, '7d': 168 }[value ?? '4h']
}
function scopeFrom(q: Query): Scope {
  return {
    venue: q.venue,
    marketId: q.marketId,
    assetClass: q.assetClass,
    deployment: q.deployment,
    pnlWindow: q.pnlWindow,
    asset: q.asset?.trim().toUpperCase(),
    side: q.side,
    cohort: q.cohort,
  }
}

class ClientError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message)
  }
}

function fingerprint(scope: unknown) {
  return createHash('sha256').update(JSON.stringify(scope)).digest('base64url')
}
function decodeCursor(cursor: string, expected: string): string {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      Array.isArray(decoded) &&
      decoded.length === 2 &&
      decoded[0] === expected &&
      typeof decoded[1] === 'string'
    )
      return decoded[1]
  } catch {
    /* Invalid pages are handled identically to mismatched scopes. */
  }
  throw new ClientError(400, 'Cursor does not match this snapshot, sort or filter.')
}

function page<T extends { id: string }>(
  entries: T[],
  signature: string,
  limit: number,
  after: string | null,
) {
  const start = after === null ? 0 : entries.findIndex((entry) => entry.id === after) + 1
  if (after !== null && !start) throw new ClientError(400, 'Cursor wallet is unavailable in this scope')
  const rows = entries.slice(start, start + limit)
  const nextCursor =
    start + limit < entries.length
      ? Buffer.from(JSON.stringify([signature, rows[rows.length - 1]!.id])).toString('base64url')
      : null
  return { rows, total: entries.length, nextCursor }
}

function defaultRepository() {
  const mode = process.env.DASHBOARD_DATA_MODE ?? 'fixture'
  if (mode === 'fixture') return fixtureRepository()
  if (mode === 'postgres') return createRepository()
  throw new Error('DASHBOARD_DATA_MODE must be fixture or postgres')
}

export function buildApi(repository: Repository = defaultRepository(), cache = createReadCache()) {
  const app = Fastify({
    logger: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  })
  app.addHook('onClose', async () => {
    await Promise.all([repository.close(), cache.close()])
  })
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error.statusCode ?? 500
    if (status >= 500 && !(error instanceof ClientError)) console.error(error)
    reply.code(status).send({
      error: status < 500 || error instanceof ClientError ? error.message : 'Snapshot service unavailable',
    })
  })

  async function metadata(q: Query) {
    let meta: SnapshotMeta | null
    try {
      if (q.snapshot)
        meta = repository.getMeta
          ? await repository.getMeta(q.snapshot)
          : ((await repository.get(q.snapshot))?.meta ?? null)
      else {
        const complete = q.view !== 'latest'
        meta = repository.latestMeta
          ? await repository.latestMeta(complete)
          : (await repository.latest(complete)).meta
      }
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('No published snapshots available'))
        throw error
      throw new ClientError(
        503,
        q.view === 'latest'
          ? 'No snapshot has been published yet.'
          : 'No complete snapshot has been published. Use view=latest to inspect the newest available partial snapshot.',
      )
    }
    if (!meta) throw new ClientError(404, 'Snapshot not found')
    if (q.venue && !meta.venues.includes(q.venue))
      throw new ClientError(422, 'The requested venue is unavailable in this snapshot')
    if (q.cohort && meta.cohortAvailable === false)
      throw new ClientError(422, 'Cohort membership is unavailable in this snapshot')
    if (q.asset !== undefined && !q.asset.trim()) throw new ClientError(400, 'Enter a nonempty asset')
    return meta
  }
  async function load(meta: SnapshotMeta) {
    const cut = await repository.get(meta.id)
    if (!cut) throw new ClientError(404, 'Snapshot not found')
    return cut
  }

  async function timelineAt(meta: SnapshotMeta, hours: number) {
    const history = await repository.history(meta.asOf, hours, meta.publishedAt, meta.coverageKey, meta)
    const cut = history.find((row) => row.meta.id === meta.id) ?? (await load(meta))
    const timeline = history.filter((row) => row.meta.asOf !== meta.asOf)
    timeline.push(cut)
    timeline.sort((a, b) => a.meta.asOf.localeCompare(b.meta.asOf))
    return { cut, timeline }
  }

  app.get('/v1/snapshots/scopes', schema(), async () => ({ scopes: await repository.scopes() }))
  app.get('/healthz', async () => ({ status: 'ok' }))
  app.get<{ Querystring: Query }>('/v1/snapshots/latest', schema(), (request) => metadata(request.query))
  app.get<{ Querystring: Query }>('/v1/coverage', schema(), async (request) => {
    const meta = await metadata(request.query)
    return {
      snapshot: meta,
      sources: venues.map((venue) => ({
        venue,
        status: meta.venues.includes(venue) ? 'included' : 'missing',
      })),
    }
  })

  async function getOverview(q: Query) {
    const meta = await metadata(q)
    const scope = scopeFrom(q)
    const compareHours = comparisonHours(q.compare)
    const hours = Math.max(q.range === '7d' ? 168 : 24, compareHours)
    const key = fingerprint(['overview:v4', meta.source, meta.id, scope, compareHours, hours])
    return cache.read(key, async () => {
      const projected = await repository.series?.(meta, hours, scope)
      if (projected) {
        const baseline = projected.find(
          (r) => Date.parse(r.asOf) === Date.parse(meta.asOf) - compareHours * 3600000,
        )
        const [cut, start] = await Promise.all([
          load(meta),
          baseline ? repository.get(baseline.snapshotId) : null,
        ])
        const result = overview(cut, start ? [start, cut] : [cut], scope, compareHours)
        result.series = projected.filter(
          (r) => q.range === '7d' || Date.parse(r.asOf) >= Date.parse(meta.asOf) - 24 * 3600000,
        )
        return result
      }
      const { cut, timeline } = await timelineAt(meta, hours)
      const result = overview(cut, timeline, scope, compareHours)
      if (q.range !== '7d' && hours > 24)
        result.series = result.series.filter(
          (r) => Date.parse(r.asOf) >= Date.parse(meta.asOf) - 24 * 3600000,
        )
      return result
    })
  }
  app.get<{ Querystring: Query }>('/v1/overview', schema(...scopeKeys, 'compare', 'range'), (request) =>
    getOverview(request.query),
  )
  app.get<{ Querystring: Query }>(
    '/v1/exposure/series',
    schema(...scopeKeys, 'compare', 'range'),
    async (request) => {
      const { snapshot, series } = await getOverview(request.query)
      return { snapshot, series }
    },
  )

  app.get<{ Querystring: Query }>(
    '/v1/contributors',
    schema(...scopeKeys, 'compare', 'order', 'limit', 'cursor'),
    async (request) => {
      const q = request.query
      const meta = await metadata(q)
      const scope = scopeFrom(q)
      const hours = comparisonHours(q.compare)
      const order = q.order ?? 'largest'
      const sig = fingerprint(['contributors:v1', meta.source, meta.id, scope, hours, order])
      const limit = Number(q.limit ?? '50')
      const after = q.cursor ? decodeCursor(q.cursor, sig) : null
      return cache.read<Contributors>(fingerprint([sig, limit, after]), async () => {
        const { cut, timeline } = await timelineAt(meta, hours)
        const { comparisonStart, rows } = comparison(cut, timeline, scope, hours, order)
        return { snapshot: meta, comparisonStart, hours, ...page(rows, sig, limit, after) }
      })
    },
  )

  app.get<{ Querystring: Query }>(
    '/v1/wallets',
    schema(...scopeKeys, 'direction', 'pnlWindow', 'sort', 'q', 'limit', 'cursor', 'openOnly'),
    async (request) => {
      const q = request.query
      const meta = await metadata(q)
      if (
        (q.sort === 'observedGain' || q.sort === 'observedLoss') &&
        (!meta.observedCashflows || (q.pnlWindow && q.pnlWindow !== '30d'))
      )
        throw new ClientError(
          422,
          'The observed 30-day USDC ledger is unavailable for this snapshot or window',
        )
      if (q.direction && q.sort !== 'netRealizedPnlUsd')
        throw new ClientError(400, 'direction requires sort=netRealizedPnlUsd')
      const opts = {
        scope: scopeFrom(q),
        sort:
          q.sort === 'netRealizedPnlUsd'
            ? q.direction === 'asc'
              ? ('loss' as const)
              : ('profit' as const)
            : (q.sort ?? 'gross'),
        q: q.q?.trim() ?? '',
        openOnly: q.openOnly === 'true',
      }
      const sig = fingerprint(['wallets:v5', meta.source, meta.id, opts])
      const limit = Number(q.limit ?? '50')
      const after = q.cursor ? decodeCursor(q.cursor, sig) : null
      return cache.read<Directory>(fingerprint([sig, limit, after]), async () => {
        const projected = await repository.rankPage?.(meta, opts, after, limit)
        if (projected) {
          const { rows, hasMore, total, matched, rankable } = projected
          return {
            snapshot: meta,
            wallets: rows,
            total,
            matched,
            rankable,
            nextCursor: hasMore
              ? Buffer.from(JSON.stringify([sig, rows.at(-1)!.id])).toString('base64url')
              : null,
          }
        }
        const ranked = rankedDirectory(await load(meta), opts)
        const { rows, total, nextCursor } = page(ranked.rows, sig, limit, after)
        return {
          snapshot: meta,
          wallets: rows,
          total,
          matched: ranked.matched,
          rankable: ranked.rankable,
          nextCursor,
        }
      })
    },
  )
  async function detail(q: Query, id: string) {
    const meta = await metadata(q)
    const scope = scopeFrom(q)
    return cache.read(fingerprint(['wallet:v2', meta.source, meta.id, id, scope]), async () => {
      const result = walletDetail(
        repository.walletCut ? await repository.walletCut(meta, id) : await load(meta),
        id,
        scope,
      )
      if (!result) throw new ClientError(404, 'Wallet not found')
      return result
    })
  }
  app.get<{ Querystring: Query }>(
    '/v1/markets',
    schema('venue', 'asset', 'deployment', 'assetClass'),
    async (req) => {
      const meta = await metadata(req.query)
      return { snapshot: meta, markets: marketCatalog(await load(meta), scopeFrom(req.query)) }
    },
  )
  app.get<{ Querystring: Query; Params: { id: string } }>('/v1/markets/:id', schema(), async (req) => {
    const meta = await metadata(req.query)
    const market = marketCatalog(await load(meta)).find((m) => m.id === req.params.id)
    if (!market) throw new ClientError(404, 'Unknown native market')
    return { snapshot: meta, market }
  })
  app.get<{ Querystring: Query }>('/v1/movers', schema(...scopeKeys, 'compare'), async (req) => {
    const { snapshot, comparisonStart, movers } = await getOverview(req.query)
    return { snapshot, comparisonStart, movers }
  })
  app.get('/v1/methodology', async () => ({
    version: 'exposure-v1',
    cadence: 'hourly UTC',
    gross: 'sum(abs(native size × USD mark))',
    net: 'long USD minus short USD',
    cohort:
      'Prior 30 complete UTC days; top positive-profit decile per venue, ≥5 active days and ≥10 risk-reducing orders. Excludes known pools.',
    valuation: 'Venue-specific mark. Quote parity assumptions are recorded on each historical snapshot.',
  }))
  app.get<{ Params: { id: string } }>('/v1/cohorts/:id/track-record', async (req) => {
    if (req.params.id !== 'hyperliquid-profit') throw new ClientError(404, 'Unknown cohort')
    const source =
      process.env.DASHBOARD_DATA_MODE === 'postgres' && process.env.DASHBOARD_DATA_SOURCE === 'exchange'
        ? 'exchange'
        : 'fixture'
    return publishedTrackRecord(source)
  })
  app.get<{ Querystring: Query; Params: { id: string } }>(
    '/v1/cohorts/:id',
    schema('asset', 'assetClass'),
    async (req) => {
      const venue = venues.find((v) => req.params.id === v + '-profit')
      if (!venue) throw new ClientError(404, 'Unknown cohort')
      const result = await getOverview({ ...req.query, venue })
      return {
        snapshot: result.snapshot,
        venue,
        cohort: result.cohort,
        label: 'Top profitable traders',
        window: '30 complete UTC days',
        claim: 'descriptive',
      }
    },
  )
  type WalletRequest = { Querystring: Query; Params: { id: string } }
  app.get<WalletRequest>(
    '/v1/wallets/:id/series',
    schema(...scopeKeys, 'range', 'pnlWindow'),
    async (req) => {
      const meta = await metadata(req.query)
      const id = req.params.id,
        scope = scopeFrom(req.query),
        hours = req.query.range === '7d' ? 168 : 24
      await detail(req.query, id)
      const history = repository.walletHistory
        ? await repository.walletHistory(meta, hours, id)
        : (await timelineAt(meta, hours)).timeline
      return {
        snapshot: meta,
        series: history
          .filter(
            (c) =>
              c.meta.coverage === meta.coverage &&
              c.meta.coverageKey === meta.coverageKey &&
              c.meta.methodologyVersion === meta.methodologyVersion,
          )
          .map((c) => {
            const row = walletDetail(c, id, scope)?.wallet
            return {
              asOf: c.meta.asOf,
              snapshotId: c.meta.id,
              grossUsd: row?.grossUsd ?? null,
              netUsd: row?.netUsd ?? null,
              netRealizedUsd: row?.netRealizedUsd ?? null,
            }
          }),
      }
    },
  )
  app.get<WalletRequest>(
    '/v1/wallets/:id/activity',
    schema('venue', 'asset', 'limit', 'cursor'),
    async (req) => {
      const q = req.query
      const { snapshot, wallet, positions } = await detail(q, req.params.id)
      const asset = scopeFrom(q).asset
      const partitions = (snapshot.activity ?? []).filter(
        (p) => (!q.venue || q.venue === p.venue) && (!asset || p.assets.includes(asset)),
      )
      const signature = fingerprint(['activity:v1', snapshot.id, wallet.id, q.venue, asset])
      let before: [number, string] | undefined
      if (q.cursor) {
        const encoded = decodeCursor(q.cursor, signature)
        try {
          const value = JSON.parse(encoded)
          if (
            !Array.isArray(value) ||
            value.length !== 2 ||
            !Number.isSafeInteger(value[0]) ||
            typeof value[1] !== 'string'
          )
            throw new Error('Invalid event')
          before = [value[0], value[1]]
        } catch {
          throw new ClientError(400, 'Invalid event cursor')
        }
      }
      const accounts = new Set(positions.filter((p) => p.venue === 'hyperliquid').map((p) => p.account))
      if (/^0x[0-9a-f]{40}$/i.test(wallet.id)) accounts.add(wallet.id.toLowerCase())
      for (const link of snapshot.ownershipEvidence ?? [])
        if (
          link.wallet === wallet.id &&
          snapshot.sourceCuts?.some((c) => c.scope === link.scope && c.venues.includes('hyperliquid'))
        )
          accounts.add(link.accountId)
      const limit = Number(q.limit ?? '25')
      return cache.read(fingerprint([signature, limit, before]), async () => {
        const events = await walletActivity(sourceRoot, partitions, [...accounts], asset, limit, before)
        const rows = events.slice(0, limit)
        const last = rows.at(-1)
        const nextCursor =
          events.length > limit && last
            ? Buffer.from(
                JSON.stringify([signature, JSON.stringify([last.timestamp_ms, last.native_id])]),
              ).toString('base64url')
            : null
        return {
          snapshot,
          partitions,
          status: partitions.length ? 'partial' : 'unavailable',
          rows,
          nextCursor,
        }
      })
    },
  )
  app.get<WalletRequest>('/v1/accounts/:id', schema('venue', 'deployment'), async (req) => {
    const meta = await metadata(req.query)
    const id = /^0x[0-9a-f]{40}$/i.test(req.params.id) ? req.params.id.toLowerCase() : req.params.id
    const native = repository.nativeWallets
      ? await repository.nativeWallets(meta, id)
      : (await load(meta)).positions
          .filter((p) => p.account === id)
          .map((p) => ({ id: p.walletId, venue: p.venue, deployment: p.deployment, account: p.account }))
    const matches = [
      ...new Map(
        native
          .filter(
            (r) =>
              (!req.query.venue || r.venue === req.query.venue) &&
              (!req.query.deployment || r.deployment.toLowerCase() === req.query.deployment.toLowerCase()),
          )
          .map((r) => [JSON.stringify(r), r]),
      ).values(),
    ]
    if (!matches.length) throw new ClientError(404, 'Native account is unavailable at this observation')
    return { snapshot: meta, accounts: matches }
  })
  app.get<WalletRequest>('/v1/wallets/:id', schema(...scopeKeys, 'pnlWindow'), (request) =>
    detail(request.query, request.params.id),
  )
  app.get<WalletRequest>('/v1/wallets/:id/positions', schema(...scopeKeys), async (request) => {
    const { snapshot, positions } = await detail(request.query, request.params.id)
    return { snapshot, positions }
  })
  return app
}
