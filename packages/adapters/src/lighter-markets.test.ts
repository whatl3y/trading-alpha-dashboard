import assert from 'node:assert/strict'
import test from 'node:test'
import { Interface, encodeBytes32String } from 'ethers'
import { readLighterMarkets } from './lighter-markets'
import { lighterSettlement } from './lighter-owner'
import type { GmxRpc } from './gmx'

test('a finalized market listing binds its actual receipt and block header', async () => {
  const iface = new Interface(['event CreateMarket((uint16,uint8,bytes),uint8,uint8,bytes32)'])
  const encoded = iface.encodeEventLog('CreateMarket', [
    [124, 0, '0x00000001'],
    0,
    6,
    encodeBytes32String('FOGO'),
  ])
  const hash = '0x' + '1'.repeat(64),
    tx = '0x' + '2'.repeat(64)
  const log = {
    ...encoded,
    address: lighterSettlement.core.contract,
    blockNumber: '0x7',
    blockHash: hash,
    transactionHash: tx,
    logIndex: '0x2',
    removed: false,
  }
  const rpc: GmxRpc = async (calls) =>
    calls.map((c) => {
      if (c.method === 'eth_chainId') return '0x1'
      if (c.method === 'eth_getLogs') return [log]
      return { number: c.params[0] === 'finalized' ? '0xb' : c.params[0], hash, timestamp: '0x65000000' }
    })
  const catalog = await readLighterMarkets('core', 10, rpc)
  assert.deepEqual(
    catalog.listings.map((r) => [r.symbol, r.slot, r.perpetual, r.quoteMultiplier, r.logIndex]),
    [['FOGO', 124, true, 1, 2]],
  )
  log.blockHash = '0x' + '0'.repeat(64)
  await assert.rejects(readLighterMarkets('core', 10, rpc), /noncanonical/)
  await assert.rejects(readLighterMarkets('robinhood', 10, rpc), /anchor/)
})
