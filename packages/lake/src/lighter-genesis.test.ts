import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DuckDBInstance } from '@duckdb/node-api'
import { replayGenesisMarket } from './lighter-genesis'

test('Lighter replay weights entries, preserves basis across reductions, resets on flips and withholds an OI mismatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'exposure-lighter-'))
  const engine = await DuckDBInstance.create(':memory:')
  const db = await engine.connect()
  try {
    const trades = join(dir, 'trades.parquet')
    const controls = join(dir, 'oi.parquet')
    const badControls = join(dir, 'mismatch.parquet')
    const published = '2026-01-01T00:00:00.000Z'
    const hour = Date.parse('2025-01-17T22:00:00Z')
    await db.run(
      `create table trades as select id, 23 l2_block_height, $ts::bigint + offset_ms as timestamp,
      0 market_id, ask_account_id, bid_account_id, lots as size, ticks as price,
      lots*ticks as usdc_amount, 'trade' as trade_type from (values
        (8, 0, 2, 1, 10000, 200), (9, 0, 2, 1, 10000, 400), (10, 0, 1, 2, 10000, 800),
        (11, 3600000, 1, 2, 20000, 1000), (12, 3600000, 1, 1, 5000, 1200)
      ) v(id, offset_ms, ask_account_id, bid_account_id, lots, ticks)`,
      { ts: BigInt(hour) },
    )
    await db.run('copy trades to $file (format parquet)', { file: trades })
    await db.run(`create table oi as select * from (values
      (timestamp '2025-01-17 22:00:00', 'ETH', 8, 2),
      (timestamp '2025-01-17 23:00:00', 'ETH', 10, 2)
    ) t(hour,symbol,mark_price,open_interest)`)
    await db.run('copy oi to $file (format parquet)', { file: controls })
    await db.run('update oi set open_interest = 1 where mark_price = 10')
    await db.run('copy oi to $file (format parquet)', { file: badControls })
    const { snapshots, checks } = await replayGenesisMarket('core', trades, controls, [], published)
    assert.deepEqual(
      checks.map((c) => c.match),
      [true, true],
    )
    const positions = snapshots.map((c) => c.positions.find((p) => p.account === '1')!)
    assert.deepEqual(
      positions.map((p) => p.signedSize),
      ['1', '-1'],
    )
    assert.deepEqual(
      positions.map((p) => Number(p.entryUsd)),
      [3, 10],
    )
    assert.equal(snapshots[0].meta.asOf, '2025-01-17T23:00:00.000Z')
    assert.equal(snapshots[0].profits[0].netRealized30dUsd, null)
    const failed = await replayGenesisMarket('core', trades, badControls, [], published)
    assert.deepEqual(
      failed.checks.map((c) => c.match),
      [true, false],
    )
    assert.equal(failed.snapshots.length, 1)
  } finally {
    db.closeSync()
    engine.closeSync()
    await rm(dir, { recursive: true, force: true })
  }
})
