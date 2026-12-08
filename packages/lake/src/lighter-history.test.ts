import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DuckDBInstance } from '@duckdb/node-api'
import type { SnapshotData } from '@exposure/core'
import { dayStart, digest, replayLighterDay } from './lighter-history'

test('UTC replay resumes with exact positions and separate P&L observations, withholds gaps, and enforces the daily boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exposure-history-'))
  const engine = await DuckDBInstance.create(':memory:')
  const db = await engine.connect()
  const snapshots: SnapshotData[] = []
  const params = {
    network: 'core' as const,
    asset: 'ETH' as const,
    inputs: [
      { uri: 'urn:trades', sha256: 'a'.repeat(64) },
      { uri: 'urn:oi', sha256: 'b'.repeat(64) },
    ],
    publishedAt: '2026-03-01T10:00:00Z',
    onSnapshot: async (cut: SnapshotData) => {
      snapshots.push(cut)
    },
  }
  const files = (d: string) => ({
    tradeFile: join(root, d + '-fills.parquet'),
    oiFile: join(root, d + '-oi.parquet'),
  })
  try {
    await db.run("SET TimeZone='UTC'")
    await db.run(
      `create table trades(id bigint,l2_block_height bigint,timestamp bigint, market_id int, trade_type varchar,ask_account_id bigint,bid_account_id bigint,size bigint,price bigint,usdc_amount bigint,is_maker_ask boolean,maker_position_size_before bigint,taker_position_size_before bigint,maker_entry_quote_before bigint,taker_entry_quote_before bigint,ask_account_pnl bigint,bid_account_pnl bigint,maker_fee bigint,taker_fee bigint,integrator_taker_fee bigint,integrator_maker_fee bigint)`,
    )
    await db.run(
      `insert into trades values (1,100,$time,0,'trade',2,1,10000,300,3000000,true,0,0,0,0,null,null,null,null,null,null)`,
      { time: BigInt(dayStart('2025-01-17') + 23 * 3600000) },
    )
    await db.run('copy trades to $file (format parquet)', { file: files('a').tradeFile })
    await db.run(
      "create table oi as select $time::timestamptz as hour, 'ETH' symbol, 3.0 mark_price, 2.0 open_interest",
      { time: '2025-01-17T23:00:00Z' },
    )
    await db.run('copy oi to $file (format parquet)', { file: files('a').oiFile })
    await db.run('delete from trades')
    await db.run(
      `insert into trades values (2,101,$time,0,'liquidation',1,2,5000,500,2500000,true,10000,-10000,3000000,3000000,1000000,-1000000,0,0,0,0)`,
      { time: BigInt(dayStart('2025-01-18') + 1000) },
    )
    await db.run('copy trades to $file (format parquet)', { file: files('b').tradeFile })
    await db.run(
      `create table next_oi as select t as hour, 'ETH' symbol, 5 mark_price, case when extract(hour from t)=3 then 2 else 1 end open_interest from range(timestamptz '2025-01-18 00:00:00Z',timestamptz '2025-01-19 00:00:00Z', interval '1 hour') gen(t)`,
    )
    await db.run('copy next_oi to $file (format parquet)', { file: files('b').oiFile })
    const first = await replayLighterDay({ ...params, date: '2025-01-17', ...files('a') })
    const a = first.checkpoint.accounts.find((a) => a.account === '1')!
    assert.equal(a.lots, '10000')
    assert.equal(a.reportedPnlAtoms, null)
    assert.equal(a.feeFieldsMissing, 2)
    const previous = { checkpoint: first.checkpoint, sha256: digest(JSON.stringify(first.checkpoint)) }
    const next = { ...params, date: '2025-01-18', previous, ...files('b') }
    const second = await replayLighterDay(next)
    assert.equal(second.checks.length, 23)
    assert.equal(second.checkpoint.gaps[0].asOf, '2025-01-18T04:00:00.000Z')
    assert.equal(second.liquidations, 1)
    const target = second.checkpoint.accounts.find((a) => a.account === '1')!
    assert.equal(target.lots, '5000')
    assert.equal(target.reportedPnlAtoms, '1000000')
    assert.equal(target.reconstructedClosePnlUsd, '1')
    assert.equal(target.feeFieldsMissing, 2)
    assert.equal(target.withinOneQuoteAtom, 1)
    assert.equal(target.comparedClosingSides, 1)
    assert.equal(second.checkpoint.previous, previous.sha256)
    assert.ok(snapshots.every((s) => s.profits.every((p) => p.netRealized30dUsd === null)))
    const last = snapshots.at(-1)!
    assert.equal(last.meta.inputs?.at(-1)?.sha256, previous.sha256)
    assert.equal(last.positions.find((p) => p.account === '1')?.signedSize, '0.5')
    assert.equal(last.positions[0].markUsd, '5')
    await assert.rejects(replayLighterDay({ ...next, previous: undefined }), /checkpoint/)
    await assert.rejects(
      replayLighterDay({ ...next, previous: { ...previous, sha256: 'c'.repeat(64) } }),
      /Checkpoint hash/,
    )
    await db.run('delete from next_oi where extract(hour from hour)=23')
    await db.run('copy next_oi to $file (format parquet)', { file: files('c').oiFile })
    await assert.rejects(
      replayLighterDay({ ...next, onSnapshot: undefined, oiFile: files('c').oiFile }),
      /Day-end OI/,
    )
    await db.run('update trades set maker_position_size_before=0')
    await db.run('copy trades to $file (format parquet)', { file: files('c').tradeFile })
    await assert.rejects(replayLighterDay({ ...next, tradeFile: files('c').tradeFile }), /pretrade lots/)
    await db.run(
      "update trades set trade_type='deleverage',price=0,bid_account_id=281474976710654,is_maker_ask=false,maker_position_size_before=0,taker_position_size_before=10000,taker_entry_quote_before=3000000",
    )
    await db.run('copy trades to $file (format parquet)', { file: files('transfer').tradeFile })
    await db.run(
      "copy (select hour,symbol,mark_price,2 as open_interest from next_oi union all select timestamptz '2025-01-18 23:00:00Z','ETH',5,2) to $file (format parquet)",
      { file: files('transfer').oiFile },
    )
    const transfer = await replayLighterDay({ ...next, ...files('transfer') })
    const trader = transfer.checkpoint.accounts.find((a) => a.account === '1')!
    assert.equal(trader.lots, '5000')
    assert.equal(trader.reconstructedClosePnlUsd, null)
    assert.equal(trader.reportedPnlAtoms, '1000000')
    assert.equal(trader.comparedClosingSides, 0)
    assert.equal(snapshots.at(-1)?.positions.find((p) => p.account === '281474976710654')?.entryUsd, null)
    await db.run('update trades set bid_account_id=3')
    await db.run('copy trades to $file (format parquet)', { file: files('other').tradeFile })
    await assert.rejects(
      replayLighterDay({ ...next, tradeFile: files('other').tradeFile }),
      /Unsupported counterparty/,
    )
    assert.throws(() => dayStart('2025-02-31'), /Invalid UTC/)
    const listing = {
      createdAt: '2025-01-17T10:00:00Z',
      slot: 7,
      lotsPerUnit: 10000,
      priceTicksPerDollar: 100,
      epoch: 'd'.repeat(64),
      tx: '0x' + 'e'.repeat(64),
    }
    const empty = await replayLighterDay({
      ...params,
      listing,
      asset: 'UNTRADED',
      date: '2025-01-17',
      ...files('a'),
    })
    assert.equal(empty.checkpoint.emptySinceListing, true)
    assert.equal(empty.checks.length, 0)
    assert.equal(empty.checkpoint.accounts.length, 0)
    const emptyNext = await replayLighterDay({
      ...params,
      listing,
      asset: 'UNTRADED',
      date: '2025-01-18',
      previous: { checkpoint: empty.checkpoint, sha256: digest(JSON.stringify(empty.checkpoint)) },
      ...files('b'),
    })
    assert.equal(emptyNext.checkpoint.emptySinceListing, true)
    await assert.rejects(
      replayLighterDay({ ...params, listing, date: '2025-01-17', ...files('a') }),
      /No reconciled market/,
    )
  } finally {
    db.closeSync()
    engine.closeSync()
    await rm(root, { recursive: true, force: true })
  }
})
