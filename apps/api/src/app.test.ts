import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fixtureSnapshots } from '@exposure/analytics'
import { createReadCache } from '@exposure/db'
import type { Directory, Overview } from '@exposure/core'
import { buildApi, fixtureRepository } from './app'

const snapshots = fixtureSnapshots()
const app = buildApi(fixtureRepository(snapshots), createReadCache(''))
after(() => app.close())

test('overview and pinned page cursors reconcile, with a stable seven-day timeline', async () => {
  const response = await app.inject('/v1/overview?range=7d&compare=8h')
  assert.equal(response.statusCode, 200)
  const report: Overview = response.json()
  assert.equal(report.series.length, 169)
  const scopes = (await app.inject('/v1/snapshots/scopes')).json().scopes
  assert.equal(scopes[0].hours, 169)
  assert.equal(scopes[0].latest.id, report.series.at(-1)?.snapshotId)
  assert.equal(report.change?.hours, 8)
  assert.equal(report.snapshot.source, 'fixture')
  assert.equal(report.series[168]!.grossUsd, report.totals.grossUsd)
  const query = '/v1/wallets?side=long&limit=2&snapshot=' + report.snapshot.id
  let url = query
  const seen = new Set<string>()
  let cents = 0n
  let total: number
  for (;;) {
    const page: Directory = (await app.inject(url)).json()
    total = page.total
    for (const wallet of page.wallets) {
      assert(!seen.has(wallet.id))
      seen.add(wallet.id)
      cents += BigInt(wallet.longUsd) * 100n
    }
    if (!page.nextCursor) break
    url = query + '&cursor=' + page.nextCursor
  }
  assert.equal(seen.size, total)
  assert.equal(cents, BigInt(report.totals.longUsd) * 100n)
})

test('rejects unknown IDs, invalid filters, cursors reused with a different scope or snapshot', async () => {
  const first: Directory = (await app.inject('/v1/wallets?limit=1')).json()
  assert(first.nextCursor)
  for (const url of [
    '/v1/wallets?venue=unknown',
    '/v1/wallets?limit=101',
    '/v1/wallets?side=short&cursor=' + first.nextCursor,
    '/v1/wallets?snapshot=' + snapshots[0]!.meta.id + '&cursor=' + first.nextCursor,
    '/v1/wallets?unknown=true',
    '/v1/wallets?cursor=eyJ4IjoxfQ',
  ])
    assert.equal((await app.inject(url)).statusCode, 400, url)
  assert.equal((await app.inject('/v1/wallets/missing')).statusCode, 404)
  assert.equal((await app.inject('/v1/overview?snapshot=missing')).statusCode, 404)
  const wallet = first.wallets[0]!
  assert.equal((await app.inject('/v1/wallets/' + wallet.id)).json().wallet.id, wallet.id)
})

test('defaults to the most recent complete snapshot and explicitly serves partials', async () => {
  const latest = snapshots[snapshots.length - 1]!
  const partial = {
    ...latest,
    meta: {
      ...latest.meta,
      id: 'later-partial',
      coverage: 'partial' as const,
      venues: ['hyperliquid' as const],
      publishedAt: new Date(Date.parse(latest.meta.publishedAt) + 60_000).toISOString(),
      cohortAvailable: false,
    },
  }
  const isolated = buildApi(fixtureRepository([latest, partial]), createReadCache(''))
  try {
    assert.equal((await isolated.inject('/v1/snapshots/latest')).json().id, latest.meta.id)
    assert.equal((await isolated.inject('/v1/snapshots/latest?view=latest')).json().id, partial.meta.id)
    assert.equal((await isolated.inject('/v1/overview?snapshot=later-partial&venue=gmx')).statusCode, 422)
    assert.equal(
      (await isolated.inject('/v1/overview?snapshot=later-partial&cohort=members')).statusCode,
      422,
    )
  } finally {
    await isolated.close()
  }
})

test('partial-only storage explains the default route, serves metadata without hydrating positions, and preserves gaps', async () => {
  const latest = snapshots[snapshots.length - 1]!
  const partial = {
    ...latest,
    meta: {
      ...latest.meta,
      coverage: 'partial' as const,
      coverageKey: 'core/ETH/v1',
      cohortAvailable: false,
    },
  }
  const repo = fixtureRepository([partial])
  const isolated = buildApi(
    {
      ...repo,
      async latestMeta(complete) {
        return (await repo.latest(complete)).meta
      },
      async getMeta(id) {
        return (await repo.get(id))?.meta ?? null
      },
      async get() {
        throw new Error('Unnecessary position read')
      },
    },
    createReadCache(''),
  )
  try {
    const cold = await isolated.inject('/v1/overview')
    assert.equal(cold.statusCode, 503)
    assert.match(cold.json().error, /view=latest/)
    assert.equal((await isolated.inject('/v1/snapshots/latest?view=latest')).json().id, partial.meta.id)
    assert.equal(
      (await isolated.inject('/v1/coverage?snapshot=' + partial.meta.id)).json().snapshot.id,
      partial.meta.id,
    )
    const report: Overview = (await isolated.inject('/v1/overview?view=latest')).json()
    assert.equal(report.change, null)
    assert.equal(report.series.length, 1)
    assert.equal(report.snapshot.cohortAvailable, false)
    assert.equal(report.cohort, null)
  } finally {
    await isolated.close()
  }
})

test('change attribution pages are pinned to snapshot, comparison and direction', async () => {
  const last = snapshots[snapshots.length - 1]!
  const base = '/v1/contributors?asset=ETH&snapshot=' + last.meta.id + '&limit=1'
  const first = (await app.inject(base)).json<import('@exposure/core').Contributors>()
  assert.equal(first.comparisonStart?.id, snapshots[snapshots.length - 5]!.meta.id)
  assert.equal(first.hours, 4)
  assert(first.nextCursor)
  const next = (await app.inject(base + '&cursor=' + first.nextCursor)).json<
    import('@exposure/core').Contributors
  >()
  assert.notEqual(first.rows[0]!.id, next.rows[0]!.id)
  assert.equal(next.total, first.total)
  assert.equal((await app.inject(base + '&compare=8h&cursor=' + first.nextCursor)).statusCode, 400)
  assert.equal((await app.inject(base + '&order=decreases&cursor=' + first.nextCursor)).statusCode, 400)
  const down = (await app.inject(base + '&order=decreases')).json<import('@exposure/core').Contributors>()
  const up = (await app.inject(base + '&order=increases')).json<import('@exposure/core').Contributors>()
  assert(Number(down.rows[0]!.sizeChangeUsd) < 0 && Number(up.rows[0]!.sizeChangeUsd) > 0)
})

test('native contract drilldown separates two markets with the same asset; observed ranks require their archive', async () => {
  const base = snapshots.at(-1)!
  const p = base.positions[0],
    second = base.wallets.find((w) => w.id !== p.walletId)!
  const cut = {
    ...base,
    meta: { ...base.meta, id: 'two-contracts' },
    positions: [
      { ...p, id: 'a', marketId: 'first' },
      { ...p, id: 'b', walletId: second.id, marketId: 'second' },
    ],
    profits: [],
    members: [],
  }
  const isolated = buildApi(fixtureRepository([cut]), createReadCache(''))
  try {
    const markets = (await isolated.inject('/v1/markets')).json().markets
    assert.equal(markets.length, 2)
    const dir = (await isolated.inject('/v1/wallets?marketId=first')).json<Directory>()
    assert.deepEqual(
      dir.wallets.map((w) => w.id),
      [p.walletId],
    )
    assert.equal((await isolated.inject('/v1/wallets?sort=observedGain')).statusCode, 422)
  } finally {
    await isolated.close()
  }
})

test('cached wallet pages resolve the publication pointer without reloading the full snapshot', async () => {
  const latest = snapshots[snapshots.length - 1]!
  const repo = fixtureRepository([latest])
  let reads = 0
  const results = new Map<string, unknown>()
  const isolated = buildApi(
    {
      ...repo,
      async getMeta(id) {
        return id === latest.meta.id ? latest.meta : null
      },
      async latestMeta() {
        return latest.meta
      },
      async get(id) {
        reads++
        return repo.get(id)
      },
    },
    {
      async read<T>(key: string, loader: () => Promise<T>) {
        if (!results.has(key)) results.set(key, await loader())
        return results.get(key) as T
      },
      async close() {},
    },
  )
  try {
    const first = await isolated.inject('/v1/wallets?sort=largest&limit=1')
    const repeat = await isolated.inject('/v1/wallets?sort=largest&limit=1&snapshot=' + latest.meta.id)
    assert.equal(first.statusCode, 200)
    assert.equal(first.body, repeat.body)
    assert.equal(reads, 1)
  } finally {
    await isolated.close()
  }
})
