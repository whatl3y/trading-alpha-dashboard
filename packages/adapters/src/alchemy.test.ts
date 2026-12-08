import assert from 'node:assert/strict'
import test from 'node:test'
import { parseFillMessage } from './alchemy'
test('checks subscription sequence, native identity and explicit replay gaps', () => {
  const frame = {
    channel: 'allFills',
    subscriptionId: 'exposure-fills',
    seq: 7,
    data: { blockNumber: 12, blockTime: 1234, fills: [['0x' + 'c'.repeat(40), { coin: 'BTC', tid: 42 }]] },
  }
  assert.equal(parseFillMessage(frame, 7, ['BTC']).data?.block, 12)
  assert.throws(() => parseFillMessage(frame, 8, ['BTC']), /sequence/)
  assert.throws(() => parseFillMessage(frame, 7, ['ETH']), /scope/)
  assert.deepEqual(parseFillMessage({ ...frame, gap: { fromBlock: 1, toBlock: 9 } }, 7, []).gap, {
    fromBlock: 1,
    toBlock: 9,
  })
  assert.throws(() => parseFillMessage({ ...frame, gap: { fromBlock: 9, toBlock: 4 } }, 7, []), /gap/)
})
