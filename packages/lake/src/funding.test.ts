import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DuckDBInstance } from '@duckdb/node-api'
import { inspectFunding, readMarkedFunding, reconcileFunding, validateCensus } from './funding'

test('same-block market census checks missing positions, unexpected keys and exact quantities', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exposure-census-'))
  const file = path.join(dir, 'round.parquet')
  const cut = Date.parse('2026-11-01T12:00:00Z')
  const timed = "TIMESTAMPTZ '2026-11-01 12:00:00.095+00'"
  const a = '0x' + 'a'.repeat(40),
    b = '0x' + 'b'.repeat(40),
    c = '0x' + 'c'.repeat(40)
  const engine = await DuckDBInstance.create(':memory:')
  try {
    const db = await engine.connect()
    try {
      await db.run(
        "CREATE TABLE sample AS SELECT * FROM (VALUES ('" +
          a +
          "','ETH',1.0123456789::DECIMAL(38,10),1234," +
          timed +
          "),('" +
          b +
          "','ETH',-1.0123456789::DECIMAL(38,10),1234," +
          timed +
          "),('" +
          a +
          "','BTC',1,1234," +
          timed +
          ')) t("user",coin,szi,block_number,block_time)',
      )
      await db.run(
        `copy (select TIMESTAMPTZ '2026-11-01 12:00:00+00' as time,
        'ETH' coin, 2500.1 mark_px, 2.0246913578::decimal(38,10) open_interest) to $file (format parquet)`,
        { file: path.join(dir, 'marks.parquet') },
      )
      await db.run('COPY sample TO $file (FORMAT PARQUET)', { file })
    } finally {
      db.closeSync()
    }
    const summary = await inspectFunding(file, cut, 'ETH')
    assert.equal(summary.longBaseUnits, '1.0123456789')
    assert.equal(summary.shortBaseUnits, '1.0123456789')
    const marked = await readMarkedFunding(file, path.join(dir, 'marks.parquet'), cut, 'ETH')
    assert.equal(marked.markUsd, '2500.1')
    assert.equal(marked.grossBase, '2.0246913578')
    assert.equal(marked.accounts.length, 2)
    await assert.rejects(
      () => readMarkedFunding(file, path.join(dir, 'marks.parquet'), cut, 'BTC'),
      /observation/,
    )
    assert.equal(summary.rowCount, 3)
    const control = {
      market: 'ETH',
      source: 'synthetic independent state',
      boundary: 'start-of-block',
      blockNumber: '1234',
      positions: [
        { account: a, signedSize: '1.0123456789' },
        { account: b, signedSize: '-1.0123456789' },
      ],
    }
    assert.equal((await reconcileFunding(file, cut, control)).passed, true)
    const mismatch = await reconcileFunding(file, cut, {
      ...control,
      positions: [
        { account: a, signedSize: '1.0123456788' },
        { account: c, signedSize: '-1.0123456788' },
      ],
    })
    assert.deepEqual(
      [mismatch.passed, mismatch.missingFromFunding, mismatch.missingFromControl, mismatch.sizeMismatches],
      [false, 1, 1, 1],
    )
    await assert.rejects(
      () => reconcileFunding(file, cut, { ...control, blockNumber: '1235' }),
      /different block/,
    )
    assert.throws(
      () => validateCensus({ ...control, positions: [control.positions[0], control.positions[0]] }),
      /Duplicate/,
    )
    await assert.rejects(() => inspectFunding(file, cut - 3_600_000, 'ETH'), /timestamp differs/)
  } finally {
    engine.closeSync()
    await rm(dir, { recursive: true, force: true })
  }
})
