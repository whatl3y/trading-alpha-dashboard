import { AbiCoder, Interface, ZeroAddress, keccak256, toQuantity } from 'ethers'
import { evmPositionKey, gmxEvm, readerFor, type EvmNetwork, type GmxCensus, type GmxRpc } from './gmx'
import { gmxMarkAbi } from './gmx-marks'

const coder = AbiCoder.defaultAbiCoder()
const storeAbi = new Interface([
  'function getAddressCount(bytes32) view returns (uint256)',
  'function getAddressValuesAt(bytes32,uint256,uint256) view returns (address[])',
  'function getUint(bytes32) view returns (uint256)',
])
const label = (name: string) => keccak256(coder.encode(['string'], [name]))
const marketList = label('MARKET_LIST')
const measures = ['OPEN_INTEREST', 'OPEN_INTEREST_IN_TOKENS'] as const
export function interestKey(
  measure: (typeof measures)[number],
  market: string,
  collateral: string,
  long: boolean,
) {
  return keccak256(
    coder.encode(['bytes32', 'address', 'address', 'bool'], [label(measure), market, collateral, long]),
  )
}
type Bucket = { market: string; collateral: string; long: boolean; usd: bigint; tokens: bigint }
const key = (market: string, collateral: string, long: boolean) =>
  [market.toLowerCase(), collateral.toLowerCase(), long].join('/')

/** Reconcile the position list with separately maintained protocol totals at the same block. */
export async function checkGmxInterest(network: EvmNetwork, census: GmxCensus, rpc: GmxRpc) {
  const dep = gmxEvm[network]
  const tag = toQuantity(BigInt(census.height))
  const reader = readerFor(network, BigInt(tag))
  if (
    census.deployment !== 'gmx:v2:' + network ||
    census.revision !== reader.revision ||
    census.usdDecimals !== 30 ||
    census.positions.length !== census.sourceAccounts ||
    census.emptyAccounts !== 0
  )
    throw new Error('Expected a complete native EVM position listing at the chosen Reader revision')
  const header = () => rpc([{ method: 'eth_getBlockByNumber', params: [tag, false] }])
  const checkHeader = (h: unknown) => {
    const block = h as { number: string; hash: string } | null
    if (!block || block.hash !== census.hash || BigInt(block.number) !== BigInt(tag))
      throw new Error('Census and OI block differ')
  }
  const [chain] = await rpc([{ method: 'eth_chainId', params: [] }])
  if (BigInt(String(chain)) !== BigInt(dep.chainId)) throw new Error('Unexpected GMX chain')
  checkHeader((await header())[0])
  async function read(abi: Interface, to: string, fn: string, args: unknown[][]) {
    const values = []
    for (let i = 0; i < args.length; i += 32) {
      const group = args.slice(i, i + 32)
      const rows = await rpc(
        group.map((a) => ({
          method: 'eth_call',
          params: [{ to, data: abi.encodeFunctionData(fn, a) }, tag],
        })),
      )
      if (rows.length !== group.length) throw new Error('Incomplete OI read')
      for (const raw of rows) {
        const decoded = abi.decodeFunctionResult(fn, String(raw))
        if (abi.encodeFunctionResult(fn, decoded).toLowerCase() !== String(raw).toLowerCase())
          throw new Error('Invalid OI return layout')
        values.push(decoded[0])
      }
    }
    return values
  }
  const [size] = await read(storeAbi, dep.store, 'getAddressCount', [[marketList]])
  const count = Number(size)
  if (!Number.isSafeInteger(count) || count <= 0 || count > 10000)
    throw new Error('Unexpected native market count')
  const windows = Array.from({ length: Math.ceil(count / 100) }, (_, i) => [
    marketList,
    i * 100,
    Math.min((i + 1) * 100, count),
  ])
  const pages = await read(storeAbi, dep.store, 'getAddressValuesAt', windows)
  const markets = pages.flatMap((page, i) => {
    if (page.length !== Math.min(100, count - i * 100)) throw new Error('Missing native markets')
    return Array.from(page as string[], (a) => a.toLowerCase())
  })
  if (new Set(markets).size !== count) throw new Error('Duplicate native markets')
  const mapping = await read(
    gmxMarkAbi,
    reader.reader,
    'getMarket',
    markets.map((m) => [dep.store, m]),
  )
  const buckets = new Map<string, Bucket>()
  function add(market: string, collateral: string, long: boolean) {
    const id = key(market, collateral, long)
    if (!buckets.has(id)) buckets.set(id, { market, collateral, long, usd: 0n, tokens: 0n })
  }
  for (const [i, m] of mapping.entries()) {
    const market = markets[i]
    if (m.marketToken.toLowerCase() !== market || m.longToken === ZeroAddress || m.shortToken === ZeroAddress)
      throw new Error('Invalid native market mapping')
    for (const token of [m.longToken, m.shortToken])
      for (const long of [true, false]) add(market, token.toLowerCase(), long)
  }
  const seen = new Set<string>()
  for (const p of census.positions) {
    const long = p.side === 'long'
    if (
      (p.side !== 'short' && !long) ||
      seen.has(p.key) ||
      evmPositionKey(p.account, p.market, p.collateralToken, long) !== p.key
    )
      throw new Error('Invalid position identity')
    seen.add(p.key)
    const b = buckets.get(key(p.market, p.collateralToken, long))
    if (!b) throw new Error('Position collateral or market absent from the pinned market catalog')
    b.usd += BigInt(p.sizeInUsd)
    b.tokens += BigInt(p.sizeInTokens)
  }
  const ordered = [...buckets.values()]
  const reads = ordered.flatMap((b) => measures.map((m) => [interestKey(m, b.market, b.collateral, b.long)]))
  const controls = await read(storeAbi, dep.store, 'getUint', reads)
  const mismatches = ordered.flatMap((b, i) => {
    const usd = BigInt(controls[2 * i]),
      tokens = BigInt(controls[2 * i + 1])
    return b.usd === usd && b.tokens === tokens
      ? []
      : [
          {
            market: b.market,
            collateral: b.collateral,
            side: b.long ? 'long' : 'short',
            listedUsd: String(b.usd),
            storedUsd: String(usd),
            listedTokens: String(b.tokens),
            storedTokens: String(tokens),
          },
        ]
  })
  checkHeader((await header())[0])
  return {
    deployment: census.deployment,
    height: census.height,
    hash: census.hash,
    positions: seen.size,
    markets: markets.length,
    buckets: ordered.length,
    comparedValues: reads.length,
    mismatches,
  }
}
