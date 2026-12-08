import test from 'node:test'
import assert from 'node:assert/strict'
import { recordGmx, replayGmx } from './gmx'

test('RPC responses may be unordered. Replays enforce the original request parameters.', async () => {
  const calls = [
    { method: 'eth_chainId', params: [] },
    { method: 'eth_getBlockByNumber', params: ['finalized', false] },
  ]
  const batches: { calls: typeof calls; results: unknown[] }[] = []
  const rpc = recordGmx('http://test.invalid', batches, async () =>
    Response.json([
      { id: 2, jsonrpc: '2.0', result: { hash: '0x42' } },
      { id: 1, jsonrpc: '2.0', result: '0xa4b1' },
    ]),
  )
  const result = await rpc(calls)
  assert.deepEqual(result, ['0xa4b1', { hash: '0x42' }])
  const file = { version: 1 as const, network: 'arbitrum', batches }
  const replay = replayGmx(file)
  assert.deepEqual(await replay.rpc(calls), result)
  replay.finish()
  await assert.rejects(replayGmx(file).rpc(calls.slice(1)), /does not match/)
  assert.throws(() => replayGmx(file).finish(), /Unconsumed/)
})
