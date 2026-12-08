import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { decodeBase58, encodeBase58, toBeHex, toQuantity, zeroPadValue } from 'ethers'
import {
  compareGmx,
  decodeGmxSolanaAccount,
  evmPositionKey,
  gmxAbi,
  gmxBoundary,
  gmxEvm,
  gmxMarkAbi,
  nativeIndex,
  readerFloor,
  parseOracleMark,
  readGmxEvm,
  solanaStore,
  type GmxRpc,
} from './gmx'

const height = gmxEvm.avalanche.readerBlock + 10
const hash = '0x' + '99'.repeat(32)
const addresses = ['0x' + '11'.repeat(20), '0x' + '22'.repeat(20), '0x' + '33'.repeat(20)]
const key = evmPositionKey(addresses[0], addresses[1], addresses[2], true)
function fakeEvm(reorg = false, duplicate = false): GmxRpc {
  let headerReads = 0
  return async (calls) =>
    calls.map(({ method, params }) => {
      if (method === 'eth_chainId') return toQuantity(gmxEvm.avalanche.chainId)
      if (method === 'eth_getBlockByNumber') {
        return {
          number: toQuantity(height),
          timestamp: '0x100',
          hash: reorg && ++headerReads > 1 ? '0x' + '00'.repeat(32) : hash,
        }
      }
      assert.equal(method, 'eth_call')
      assert.equal(params[1], toQuantity(height))
      const fn = gmxAbi.parseTransaction(params[0] as { data: string })!.name
      if (fn === 'getBytes32Count') return gmxAbi.encodeFunctionResult(fn, [duplicate ? 2 : 1])
      if (fn === 'getBytes32ValuesAt')
        return gmxAbi.encodeFunctionResult(fn, [duplicate ? [key, key] : [key]])
      assert.equal(fn, 'getPosition')
      return gmxAbi.encodeFunctionResult(fn, [
        [addresses, [10000n, (1n << 110n) + 1n, 1234n, ...Array(12).fill(0)], [true]],
      ])
    })
}

test('GMX EVM pins every page, recomputes keys, preserves quantities, detects changing blocks and duplicate listings', async () => {
  const census = await readGmxEvm('avalanche', fakeEvm())
  assert.equal(census.positions[0].sizeInTokens, String((1n << 110n) + 1n))
  assert.equal(census.positions[0].key, key)
  await assert.rejects(readGmxEvm('avalanche', fakeEvm(true)), /hash changed/)
  await assert.rejects(readGmxEvm('avalanche', fakeEvm(false, true)), /Duplicate/)
  const other = { ...census, positions: [{ ...census.positions[0], sizeInTokens: String(1n << 110n) }] }
  assert.deepEqual(compareGmx(census, other).differing, [{ key, fields: ['sizeInTokens'] }])
  assert.deepEqual(compareGmx(census, { ...census, positions: [] }).extra, [key])
  assert.deepEqual(compareGmx({ ...census, positions: [] }, census).missing, [key])
  assert.throws(() => compareGmx(census, { ...other, height: '42' }), /same deployment/)
})

function solanaRow() {
  const data = Buffer.alloc(solanaStore.bytes)
  const bytes = (k: string) => Buffer.from(toBeHex(decodeBase58(k), 32).slice(2), 'hex')
  solanaStore.discriminator.copy(data)
  data[9] = 253
  bytes(solanaStore.store).copy(data, 10)
  data[42] = 2
  for (const [offset, byte] of [
    [56, 1],
    [88, 2],
    [120, 3],
  ])
    data.fill(byte, offset, offset + 32)
  data.writeBigUInt64LE(42n, 168)
  data.writeBigUInt64LE(23n, 184)
  data.writeBigUInt64LE(1n, 192)
  data.writeBigUInt64LE(19n, 200)
  data.writeBigUInt64LE(18n, 216)
  const key = createHash('sha256')
    .update('position')
    .update(data.subarray(10, 42))
    .update(data.subarray(56, 152))
    .update(Buffer.of(2, 253))
    .update(bytes(solanaStore.program))
    .update('ProgramDerivedAddress')
    .digest()
  const row = () => ({
    pubkey: encodeBase58(key),
    account: {
      owner: solanaStore.program,
      executable: false,
      data: [data.toString('base64'), 'base64'] as [string, string],
    },
  })
  return { data, row }
}

test('GMX Solana preserves case and u128 units and distinguishes empty accounts, unknown schemas, and future writes', () => {
  const { data, row } = solanaRow()
  const p = decodeGmxSolanaAccount(row(), 42)!
  assert.equal(p.account, encodeBase58(Buffer.alloc(32, 1)))
  assert.equal(p.side, 'short')
  assert.equal(p.sizeInTokens, String((1n << 64n) + 23n))
  assert.throws(() => decodeGmxSolanaAccount(row(), 41), /newer than scan/)
  data.fill(0, 184, 200)
  data.fill(0, 216, 232)
  assert.equal(decodeGmxSolanaAccount(row(), 42), null)
  data[8] = 1
  assert.throws(() => decodeGmxSolanaAccount(row(), 42), /version/)
})

test('hour boundary proves the last block strictly before T when consecutive blocks equal T', async () => {
  const floor = readerFloor('avalanche')
  const rpc: GmxRpc = async (calls) =>
    calls.map(({ params }) => {
      const h = params[0] === 'finalized' ? floor + 12 : Number(BigInt(String(params[0])))
      return { number: toQuantity(h), hash, timestamp: toQuantity(100 + Math.floor((h - floor) / 3)) }
    })
  const { before, after } = await gmxBoundary('avalanche', rpc, 103)
  assert.equal(BigInt(before.number), BigInt(floor + 8))
  assert.equal(BigInt(after.number), BigInt(floor + 9))
})

test('oracle mid preserves half-ticks and rejects future or stale oracle observations', () => {
  const cfg = nativeIndex.arbitrum
  const event = gmxMarkAbi.getEvent('EventLog1')!
  const args = [
    cfg.oracle,
    'OraclePriceUpdate',
    'OraclePriceUpdate',
    zeroPadValue(cfg.token, 32),
    [
      [
        [
          ['token', cfg.token],
          ['provider', cfg.oracle],
        ],
        [],
      ],
      [
        [
          ['minPrice', 3000000000000000n],
          ['maxPrice', 3000000000000001n],
          ['timestamp', 999n],
        ],
        [],
      ],
      [[], []],
      [[], []],
      [[], []],
      [[], []],
      [[], []],
    ],
  ]
  const encoded = gmxMarkAbi.encodeEventLog(event, args)
  const log = {
    ...encoded,
    blockNumber: toQuantity(gmxEvm.arbitrum.readerBlock),
    logIndex: '0x0',
    blockHash: hash,
    transactionHash: hash,
    address: cfg.emitter,
    removed: false,
  }
  assert.equal(parseOracleMark('arbitrum', log, 1000)?.markUsd, '3000.0000000000005')
  assert.equal(parseOracleMark('arbitrum', log, 999), null)
  assert.equal(parseOracleMark('arbitrum', log, 1120), null)
})

test('June synthetic BTC uses its own index, oracle contract, and eight-decimal token precision', () => {
  const oracle = '0x7F01614cA5198Ec979B1aAd1DAF0DE7e0a215BDF'
  const token = '0x47904963fc8b2340414262125af798b9655e58cd'
  const price = 62000n * 10n ** 22n
  const encoded = gmxMarkAbi.encodeEventLog(gmxMarkAbi.getEvent('EventLog1')!, [
    oracle,
    'OraclePriceUpdate',
    'OraclePriceUpdate',
    zeroPadValue(token, 32),
    [
      [
        [
          ['token', token],
          ['provider', oracle],
        ],
        [],
      ],
      [
        [
          ['minPrice', price],
          ['maxPrice', price],
          ['timestamp', 999n],
        ],
        [],
      ],
      [[], []],
      [[], []],
      [[], []],
      [[], []],
      [[], []],
    ],
  ])
  const log = {
    ...encoded,
    blockNumber: toQuantity(477691382),
    logIndex: '0x0',
    blockHash: hash,
    transactionHash: hash,
    address: nativeIndex.arbitrum.emitter,
    removed: false,
  }
  assert.equal(parseOracleMark('arbitrum', log, 1000, 'synthetic-btc')?.markUsd, '62000.0')
  assert.throws(() => parseOracleMark('arbitrum', log, 1000, 'btc'), /event identity/)
})
