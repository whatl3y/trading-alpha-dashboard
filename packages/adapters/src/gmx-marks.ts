import { AbiCoder, keccak256, formatUnits, id, Interface, toQuantity, zeroPadValue } from 'ethers'
import { gmxEvm, readerFloor, readerFor, type EvmNetwork, type GmxCensus, type GmxRpc } from './gmx'
import abi from './gmx-mark-abi.json' with { type: 'json' }

export const gmxMarkAbi = new Interface(abi)
export const nativeIndex = {
  arbitrum: {
    asset: 'ETH',
    token: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    emitter: '0xC8ee91A54287DB53897056e12D9819156D3822Fb',
    oracle: '0x42F3642F3F82CBAdE4CFA32961a57568055Dd10E',
  },
  avalanche: {
    asset: 'AVAX',
    token: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7',
    emitter: '0xDb17B211c34240B014ab6d61d4A31FA0C0e20c26',
    oracle: '0x63e3fFcF0bBc43F2ed253134EBA534E31A268509',
  },
  megaeth: {
    asset: 'ETH',
    token: '0x4200000000000000000000000000000000000006',
    emitter: '0xAf2E131d483cedE068e21a9228aD91E623a989C2',
    oracle: '0x94dF25454a27237b51b72E91A41076a40b4bF3dE',
  },
} as const
export type IndexChoice = 'native' | 'btc' | 'synthetic-btc'
function indexConfig(network: EvmNetwork, choice: IndexChoice, height: bigint) {
  const native = nativeIndex[network]
  const oracle = readerFor(network, height).oracle ?? native.oracle
  if (choice === 'native') return { ...native, oracle, decimals: 18 }
  if (choice === 'synthetic-btc') {
    // Official utils/token.ts derives the stand-in index address from chain ID and symbol.
    const hash = keccak256(
      AbiCoder.defaultAbiCoder().encode(['uint256', 'string'], [gmxEvm[network].chainId, 'BTC']),
    )
    return { ...native, token: '0x' + hash.slice(-40), oracle, decimals: 8, asset: 'BTC' }
  }
  if (network === 'megaeth') throw new Error('A wrapped BTC index has not been verified for MegaETH')
  const wrapped =
    network === 'arbitrum'
      ? '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f'
      : '0x152b9d0FdC40C096757F570A51E494bd4b943E50'
  return { ...native, token: wrapped, oracle, decimals: 8, asset: 'BTC' }
}
const maxAge = 120
type EvmHeader = { number: string; hash: string; timestamp: string }
export async function getHeader(rpc: GmxRpc, tag: string) {
  const [raw] = await rpc([{ method: 'eth_getBlockByNumber', params: [tag, false] }])
  const h = raw as EvmHeader | null
  if (
    !h ||
    !/^0x[\da-f]+$/i.test(h.number) ||
    !/^0x[\da-f]{64}$/i.test(h.hash) ||
    !/^0x[\da-f]+$/i.test(h.timestamp) ||
    (tag !== 'finalized' && BigInt(h.number) !== BigInt(tag))
  )
    throw new Error('Invalid header in cutoff search')
  return h
}

// Strictly before T. The successor proves that same-second blocks at T are excluded.
export async function gmxBoundary(network: EvmNetwork, rpc: GmxRpc, epochSeconds: number) {
  const tip = await getHeader(rpc, 'finalized')
  if (Number(BigInt(tip.timestamp)) < epochSeconds)
    throw new Error('Finalized watermark has not passed cutoff')
  let hi = BigInt(tip.number)
  // The December scan starts at the documented current release. Earlier cuts need the historical Reader.
  const floor = epochSeconds >= 1796083200 ? gmxEvm[network].readerBlock : readerFloor(network)
  let lo = BigInt(floor)
  while (lo < hi) {
    const mid = (lo + hi) / 2n
    const block = await getHeader(rpc, toQuantity(mid))
    if (Number(BigInt(block.timestamp)) < epochSeconds) lo = mid + 1n
    else hi = mid
  }
  if (lo <= BigInt(floor)) throw new Error('Boundary predates supported deployment')
  const before = await getHeader(rpc, toQuantity(lo - 1n))
  const after = await getHeader(rpc, toQuantity(lo))
  if (Number(BigInt(before.timestamp)) >= epochSeconds || Number(BigInt(after.timestamp)) < epochSeconds)
    throw new Error('Unproven hour boundary')
  return { before, after }
}

type OracleLog = {
  address: string
  data: string
  topics: string[]
  blockNumber: string
  blockHash: string
  transactionHash: string
  logIndex: string
  removed: boolean
}
export type NativeMark = {
  min: string
  max: string
  markUsd: string
  timestamp: number
  height: number
  blockHash: string
  logIndex: number
  tx: string
  provider: string
}
export function parseOracleMark(
  network: EvmNetwork,
  row: OracleLog,
  cut: number,
  choice: IndexChoice = 'native',
): NativeMark | null {
  const cfg = indexConfig(network, choice, BigInt(row.blockNumber))
  return decodeOracleMark(row, cut, cfg)
}
export function decodeOracleMark(
  row: OracleLog,
  cut: number,
  cfg: { emitter: string; oracle: string; token: string; decimals: number },
): NativeMark | null {
  if (row.removed || row.address.toLowerCase() !== cfg.emitter.toLowerCase())
    throw new Error('Unexpected oracle log origin')
  const log = gmxMarkAbi.parseLog(row)
  if (
    !log ||
    log.name !== 'EventLog1' ||
    log.args.eventName !== 'OraclePriceUpdate' ||
    log.args.msgSender.toLowerCase() !== cfg.oracle.toLowerCase() ||
    row.topics[1] !== id('OraclePriceUpdate') ||
    row.topics[2]?.toLowerCase() !== zeroPadValue(cfg.token, 32).toLowerCase()
  )
    throw new Error('Unexpected oracle event identity')
  const items = (list: readonly { key: string; value: unknown }[]) =>
    new Map(list.map((entry) => [entry.key, entry.value]))
  const addresses = items(log.args.eventData.addressItems.items)
  const values = items(log.args.eventData.uintItems.items)
  if (String(addresses.get('token')).toLowerCase() !== cfg.token.toLowerCase())
    throw new Error('Unexpected oracle index token')
  const min = values.get('minPrice'),
    max = values.get('maxPrice'),
    timestamp = Number(values.get('timestamp'))
  const provider = String(addresses.get('provider'))
  if (
    typeof min !== 'bigint' ||
    typeof max !== 'bigint' ||
    min <= 0n ||
    max < min ||
    !Number.isSafeInteger(timestamp) ||
    !/^0x[\da-f]{40}$/i.test(provider)
  )
    throw new Error('Invalid oracle price bounds or timestamp')
  if (timestamp >= cut || cut - timestamp > maxAge) return null
  // GMX prices are USD (30 decimals) per smallest token unit. Multiplication by five retains a half-tick exactly.
  return {
    min: String(min),
    max: String(max),
    markUsd: formatUnits((min + max) * 5n, 31 - cfg.decimals),
    timestamp,
    height: Number(BigInt(row.blockNumber)),
    blockHash: row.blockHash,
    logIndex: Number(BigInt(row.logIndex)),
    tx: row.transactionHash,
    provider,
  }
}

export async function valueNativeIndex(
  network: EvmNetwork,
  rpc: GmxRpc,
  cut: number,
  census: GmxCensus,
  choice: IndexChoice = 'native',
) {
  const cfg = indexConfig(network, choice, BigInt(census.height)),
    dep = gmxEvm[network]
  const reader = readerFor(network, BigInt(census.height))
  const tag = toQuantity(BigInt(census.height))
  const markets = [...new Set(census.positions.map((p) => p.market))].sort()
  const matching = new Set<string>()
  for (let i = 0; i < markets.length; i += 20) {
    const group = markets.slice(i, i + 20)
    const rows = await rpc(
      group.map((market) => ({
        method: 'eth_call',
        params: [
          {
            to: reader.reader,
            data: gmxMarkAbi.encodeFunctionData('getMarket', [dep.store, market]),
          },
          tag,
        ],
      })),
    )
    rows.forEach((value, j) => {
      const [m] = gmxMarkAbi.decodeFunctionResult('getMarket', String(value))
      if (m.marketToken.toLowerCase() !== group[j])
        throw new Error('Market mapping does not match the pinned key')
      if (m.indexToken.toLowerCase() === cfg.token.toLowerCase()) matching.add(group[j])
    })
  }
  const lower = await gmxBoundary(network, rpc, cut - maxAge)
  // Collect every qualifying log in the window. An arbitrary oracle order across different token executions cannot choose the mark.
  const from = Number(BigInt(lower.after.number)),
    to = Number(BigInt(census.height))
  if (to < from || to - from > 2000)
    throw new Error('No eligible blocks or oracle scan exceeds bounded range')
  const marks: NativeMark[] = []
  for (let start = from; start <= to; start += 100) {
    const calls = []
    for (let sub = start; sub <= Math.min(to, start + 99); sub += 10) {
      calls.push({
        method: 'eth_getLogs',
        params: [
          {
            address: cfg.emitter,
            fromBlock: toQuantity(sub),
            toBlock: toQuantity(Math.min(sub + 9, to)),
            topics: [
              gmxMarkAbi.getEvent('EventLog1')!.topicHash,
              id('OraclePriceUpdate'),
              zeroPadValue(cfg.token, 32),
            ],
          },
        ],
      })
    }
    const results = await rpc(calls)
    for (const result of results) {
      if (!Array.isArray(result)) throw new Error('Invalid oracle log response')
      for (const log of result) {
        const mark = parseOracleMark(network, log, cut, choice)
        if (mark && mark.height >= from && mark.height <= to) marks.push(mark)
      }
    }
  }
  marks.sort((a, b) => b.timestamp - a.timestamp || b.height - a.height || b.logIndex - a.logIndex)
  const mark = marks[0]
  if (!mark) throw new Error('No eligible GMX oracle mark for the native index in the prior 120 seconds')
  if (
    (await getHeader(rpc, toQuantity(mark.height))).hash !== mark.blockHash ||
    (await getHeader(rpc, tag)).hash !== census.hash
  )
    throw new Error('Oracle or census block hash changed')
  return {
    mark,
    asset: cfg.asset,
    decimals: cfg.decimals,
    maxAgeSeconds: maxAge,
    indexToken: cfg.token,
    positions: census.positions.filter((p) => matching.has(p.market)),
    markets: [...matching],
  }
}
