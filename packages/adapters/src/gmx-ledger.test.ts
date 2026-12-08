import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { id } from 'ethers'
import { readGmxLedger } from './gmx-ledger'
import type { GmxCall, GmxRpc } from './gmx'

test('Avalanche position and cost events reconcile both endpoint censuses and detect an omitted decrease', async () => {
  const bytes = gunzipSync(
    await readFile(new URL('../evidence/gmx-avalanche-ledger.json.gz', import.meta.url)),
  )
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '8dabd4039f74625fb387d7c45dc303929aea306e43f1ebe2f1c40fd28b38e859',
  )
  const raw = JSON.parse(bytes.toString()) as { batches: { calls: GmxCall[]; results: unknown[] }[] }
  const run = async (omit: boolean) => {
    let i = 0
    const rpc: GmxRpc = async (calls) => {
      const batch = raw.batches[i++]
      assert.deepEqual(calls, batch.calls)
      return batch.results.map((r, j) =>
        omit && calls[j].method === 'eth_getLogs' && Array.isArray(r)
          ? r.filter((l) => l.topics[1] !== id('PositionDecrease'))
          : r,
      )
    }
    const ledger = await readGmxLedger('avalanche', rpc, Date.parse('2026-12-07T20:00:00Z') / 1000)
    assert.equal(i, raw.batches.length)
    return ledger
  }
  const result = await run(false)
  assert.equal(result.summary.reportedBasePnlUsd, '-0.08716832012641696647')
  assert.equal(result.summary.opening.positions, 142)
  assert.equal(result.summary.closing.positions, 143)
  assert.equal(result.events.length, 3)
  assert.ok(result.events.every((e) => e.fee && !e.exceptionalSettlement))
  assert.equal(result.summary.qualifiedNetProfitUsd, null)
  await assert.rejects(run(true), /Closing native position/)
})
