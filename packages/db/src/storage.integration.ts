import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { sql } from 'kysely'
import type { SnapshotData } from '@exposure/core'
import {
  claim,
  enqueue,
  finishJob,
  renew,
  connect,
  createReadCache,
  createRepository,
  migrate,
  publishSnapshot,
} from './index'

function sample(id: string, coverageKey: string, publishedAt: string): SnapshotData {
  return {
    meta: {
      id,
      asOf: '2025-01-18T00:00:00.000Z',
      publishedAt,
      source: 'exchange',
      coverage: 'partial',
      coverageKey,
      state: 'provisional',
      venues: ['lighter'],
    },
    wallets: [{ id: 'alice', address: 'lighter:core:1', label: 'Account 1' }],
    positions: [
      {
        id: 'position',
        walletId: 'alice',
        venue: 'lighter',
        deployment: 'core',
        account: '1',
        asset: 'ETH',
        signedSize: '-0.0001',
        markUsd: '3000',
        entryUsd: '3010',
      },
    ],
    profits: [],
    members: [],
  }
}

test('PostgreSQL publishes immutable cuts atomically and selects visible revisions inside the requested scope', async () => {
  const schema = 'exposure_test_' + randomUUID().replaceAll('-', '')
  const url = new URL(process.env.DATABASE_URL!)
  const admin = connect(url.href)
  url.searchParams.set('options', '-c search_path=' + schema)
  const db = connect(url.href)
  const repository = createRepository(db, 'exchange')
  try {
    await sql`create schema ${sql.id(schema)}`.execute(admin)
    await Promise.all([migrate(db), migrate(db)])
    const first = sample('first', 'core/ETH', '2025-01-18T00:01:00.000Z')
    const corrected = sample('corrected', 'core/ETH', '2025-01-18T00:03:00.000Z')
    const otherMarket = sample('other-market', 'core/BTC', '2025-01-18T00:04:00.000Z')
    const attempts = await Promise.all([publishSnapshot(db, first), publishSnapshot(db, first)])
    assert.deepEqual(attempts.sort(), [false, true])
    assert.equal(
      await publishSnapshot(db, {
        ...first,
        meta: { ...first.meta, publishedAt: corrected.meta.publishedAt },
      }),
      false,
    )
    assert.deepEqual(await repository.get('first'), first)
    await assert.rejects(publishSnapshot(db, { ...first, positions: [] }), /different inputs/)
    const malformed = sample('broken', 'core/ETH', corrected.meta.publishedAt)
    malformed.positions[0].walletId = 'unknown'
    await assert.rejects(publishSnapshot(db, malformed), /foreign key/i)
    assert.equal(await repository.getMeta('broken'), null)
    const ranked = await repository.rankPage(
      first.meta,
      { scope: { venue: 'lighter', asset: 'ETH' }, q: '', openOnly: true, sort: 'gross' },
      null,
      1,
    )
    assert.equal(ranked?.rows[0].grossUsd, '0.3')
    assert.equal(ranked?.rows[0].shortUsd, '0.3')
    assert.equal(ranked?.rankable, 0)
    const start = new Date('2025-01-18T00:00:00Z'),
      end = new Date('2025-01-18T02:00:00Z')
    await enqueue(db, 'test-stream', start, end)
    assert.equal(
      await claim(db, 'test-stream', start, end, [
        start.toISOString(),
        new Date(+start + 3600000).toISOString(),
      ]),
      null,
    )
    const claims = await Promise.all([
      claim(db, 'test-stream', start, end),
      claim(db, 'test-stream', start, end),
    ])
    assert.ok(claims[0] && claims[1])
    assert.notEqual(+claims[0].cut, +claims[1].cut)
    assert.equal(await renew(db, claims[0]), true)
    await sql`update ingestion_job set lease_until=now()-interval '1 second' where token=${claims[0].token}::uuid`.execute(
      db,
    )
    const again = await claim(db, 'test-stream', start, end)
    assert.ok(again)
    assert.equal(again.attempts, 2)
    assert.equal(await finishJob(db, claims[0], null), false)
    assert.equal(await finishJob(db, again, null), true)
    assert.equal(await finishJob(db, claims[1], null), true)
    await enqueue(db, 'test-stream', start, end)
    assert.equal(await claim(db, 'test-stream', start, end), null)
    await enqueue(db, 'daily-checkpoints', start, end)
    const firstJob = await claim(db, 'daily-checkpoints', start, end, [], true)
    assert.ok(firstJob)
    assert.equal(+firstJob.cut, +start)
    assert.equal(await claim(db, 'daily-checkpoints', start, end, [], true), null)
    assert.equal(await finishJob(db, firstJob, null), true)
    assert.equal(+(await claim(db, 'daily-checkpoints', start, end, [], true))!.cut, +start + 3600000)
    await publishSnapshot(db, corrected)
    await publishSnapshot(db, otherMarket)
    const idsAt = async (publishedBy?: string) =>
      (await repository.history(first.meta.asOf, 4, publishedBy, 'core/ETH')).map((s) => s.meta.id)
    assert.deepEqual(await idsAt(first.meta.publishedAt), ['first'])
    assert.deepEqual(await idsAt(), ['corrected'])
    assert.deepEqual(
      (await repository.scopes()).map((s) => [s.key, s.hours, s.latest.id]),
      [
        ['core/BTC', 1, 'other-market'],
        ['core/ETH', 1, 'corrected'],
      ],
    )
    assert.equal((await repository.latestMeta()).id, 'other-market')
    await assert.rejects(repository.latestMeta(true), /No published/)
    assert.equal(await createRepository(db, 'fixture').getMeta(first.meta.id), null)
  } finally {
    await db.destroy()
    try {
      await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(admin)
    } finally {
      await admin.destroy()
    }
  }
})

test('Redis serves an immutable response across API cache instances', async () => {
  assert.ok(process.env.REDIS_URL, 'Set REDIS_URL for the storage integration suite')
  const first = createReadCache()
  const second = createReadCache()
  const key = 'storage-test-' + randomUUID()
  try {
    await first.read(key, async () => ({ value: '1.00001' }))
    const cached = await second.read(key, async () => {
      throw new Error('Value was not retained in Redis')
    })
    assert.deepEqual(cached, { value: '1.00001' })
  } finally {
    await Promise.all([first.close(), second.close()])
  }
})
