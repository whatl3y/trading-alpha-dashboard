import { Interface, formatUnits, id, toQuantity, zeroPadValue } from 'ethers'
import { createHash } from 'node:crypto'
import { evmPositionKey, readGmxEvm, type EvmNetwork, type GmxCensus, type GmxRpc } from './gmx'
import { gmxBoundary, nativeIndex } from './gmx-marks'
import markAbi from './gmx-mark-abi.json' with { type: 'json' }

const event1 = markAbi.find((l) => l.startsWith('event EventLog1('))!
export const gmxUsd30 = (atoms: bigint | string) => formatUnits(atoms, 30)
const abi = new Interface([
  event1,
  event1.replace('EventLog1(', 'EventLog(').replace('bytes32 indexed topic1, ', ''),
])
const names = [
  'PositionIncrease',
  'PositionDecrease',
  'PositionFeesCollected',
  'InsolventClose',
  'InsufficientFundingFeePayment',
]
type Log = {
  address: string
  data: string
  topics: string[]
  blockNumber: string
  blockHash: string
  transactionHash: string
  logIndex: string
  removed: boolean
}
type DataItem = { key: string; value: unknown }
function fields(rows: DataItem[]) {
  const entries = new Map(rows.map((r) => [r.key, r.value]))
  if (entries.size !== rows.length) throw new Error('Duplicate field in GMX position event')
  return (key: string) => {
    const v = entries.get(key)
    if (v === undefined) throw new Error('Missing GMX position event field ' + key)
    return v
  }
}
interface Change {
  key: string
  order: string
  account: string
  market: string
  collateralToken: string
  long: boolean
  increase: boolean
  tx: string
  block: number
  logIndex: number
  sizeDeltaUsd: string
  sizeDeltaTokens: string
  sizeUsdAfter: string
  sizeTokensAfter: string
  collateralAfter: string
  basePnlUsd30: string
}
interface Fee {
  key: string
  order: string
  market: string
  collateralToken: string
  increase: boolean
  tx: string
  sizeUsd: string
  totalCostAtoms: string
  fundingFeeAtoms: string
  borrowingFeeUsd30: string
  claimableLongAtoms: string
  claimableShortAtoms: string
  collateralMinPrice: string
}
const joinKey = (r: { tx: string; order: string; key: string }) => [r.tx, r.order, r.key].join('/')

export function checkGmxPositionChanges(open: GmxCensus, close: GmxCensus, changes: Change[]) {
  if (open.deployment !== close.deployment || BigInt(open.height) >= BigInt(close.height))
    throw new Error('Incompatible GMX census endpoints')
  const positions = new Map(
    open.positions.map((p) => [
      p.key,
      { usd: BigInt(p.sizeInUsd), tokens: BigInt(p.sizeInTokens), collateral: BigInt(p.collateralAmount) },
    ]),
  )
  for (const row of changes) {
    if (BigInt(row.block) <= BigInt(open.height) || BigInt(row.block) > BigInt(close.height))
      throw new Error('Position event outside census interval')
    const before = positions.get(row.key),
      sign = row.increase ? 1n : -1n
    const usd = (before?.usd ?? 0n) + sign * BigInt(row.sizeDeltaUsd),
      tokens = (before?.tokens ?? 0n) + sign * BigInt(row.sizeDeltaTokens)
    if (usd !== BigInt(row.sizeUsdAfter) || tokens !== BigInt(row.sizeTokensAfter) || usd < 0n || tokens < 0n)
      throw new Error('Position change disagrees with prior native size at ' + row.tx + '/' + row.logIndex)
    if (usd === 0n) {
      if (tokens !== 0n) throw new Error('Closed position retained token size')
      positions.delete(row.key)
    } else positions.set(row.key, { usd, tokens, collateral: BigInt(row.collateralAfter) })
  }
  if (positions.size !== close.positions.length) throw new Error('Closing native position population differs')
  for (const p of close.positions) {
    const end = positions.get(p.key)
    if (
      !end ||
      end.usd !== BigInt(p.sizeInUsd) ||
      end.tokens !== BigInt(p.sizeInTokens) ||
      end.collateral !== BigInt(p.collateralAmount)
    )
      throw new Error('Closing native position differs for ' + p.key)
  }
}
export async function readGmxLedger(network: EvmNetwork, rpc: GmxRpc, until: number) {
  if (!Number.isSafeInteger(until) || until % 3600) throw new Error('GMX ledger requires a UTC hour')
  const from = until - 3600
  const opening = await gmxBoundary(network, rpc, from),
    ending = await gmxBoundary(network, rpc, until)
  const start = Number(BigInt(opening.before.number)),
    end = Number(BigInt(ending.before.number))
  const open = await readGmxEvm(network, rpc, String(start)),
    close = await readGmxEvm(network, rpc, String(end))
  if (
    open.hash !== opening.before.hash ||
    close.hash !== ending.before.hash ||
    open.revision !== close.revision
  )
    throw new Error('GMX interval crosses a Reader revision or changed block')
  const cfg = nativeIndex[network],
    calls = []
  for (let b = start + 1; b <= end; b += 10)
    calls.push({
      method: 'eth_getLogs',
      params: [
        {
          address: cfg.emitter,
          fromBlock: toQuantity(b),
          toBlock: toQuantity(Math.min(end, b + 9)),
          topics: [
            [abi.getEvent('EventLog')!.topicHash, abi.getEvent('EventLog1')!.topicHash],
            names.map((n) => id(n)),
          ],
        },
      ],
    })
  const changes: Change[] = [],
    fees = new Map<string, Fee[]>(),
    flagged = new Set<string>(),
    seen = new Set<string>(),
    headers = new Map<number, string>()
  let feeCount = 0
  for (let i = 0; i < calls.length; i += 10) {
    const group = calls.slice(i, i + 10),
      responses = await rpc(group)
    if (responses.length !== group.length) throw new Error('Missing GMX event batch')
    for (const [j, raw] of responses.entries()) {
      if (!Array.isArray(raw)) throw new Error('Missing GMX logs')
      const range = group[j].params[0]
      for (const l of raw as Log[]) {
        const height = Number(BigInt(l.blockNumber)),
          index = Number(BigInt(l.logIndex)),
          tx = l.transactionHash
        const identity = height + '/' + index
        if (
          l.removed ||
          l.address.toLowerCase() !== cfg.emitter.toLowerCase() ||
          BigInt(height) < BigInt(range.fromBlock) ||
          BigInt(height) > BigInt(range.toBlock) ||
          seen.has(identity) ||
          !/^0x[0-9a-f]{64}$/i.test(tx)
        )
          throw new Error('Invalid GMX execution log identity')
        seen.add(identity)
        if (headers.has(height) && headers.get(height) !== l.blockHash)
          throw new Error('Conflicting block hashes')
        headers.set(height, l.blockHash)
        const log = abi.parseLog(l),
          name = log?.args.eventName
        if (!log || !names.includes(name) || l.topics[1] !== id(name))
          throw new Error('Unexpected GMX execution event')
        if (name === 'InsolventClose' || name === 'InsufficientFundingFeePayment') {
          flagged.add(tx)
          continue
        }
        const d = log.args.eventData,
          a = fields(d.addressItems.items),
          u = fields(d.uintItems.items),
          w = fields(d.bytes32Items.items),
          flags = fields(d.boolItems.items)
        const key = String(w('positionKey')),
          order = String(w('orderKey')),
          market = String(a('market')).toLowerCase(),
          collateralToken = String(a('collateralToken')).toLowerCase()
        if (name === 'PositionFeesCollected') {
          if (l.topics[2]?.toLowerCase() !== zeroPadValue(market, 32))
            throw new Error('Unexpected fees market')
          const row = {
            key,
            order,
            market,
            collateralToken,
            tx,
            increase: Boolean(flags('isIncrease')),
            sizeUsd: String(u('tradeSizeUsd')),
            totalCostAtoms: String(u('totalCostAmount')),
            fundingFeeAtoms: String(u('fundingFeeAmount')),
            borrowingFeeUsd30: String(u('borrowingFeeUsd')),
            claimableLongAtoms: String(u('claimableLongTokenAmount')),
            claimableShortAtoms: String(u('claimableShortTokenAmount')),
            collateralMinPrice: String(u('collateralTokenPrice.min')),
          }
          const k = joinKey(row)
          fees.set(k, [...(fees.get(k) ?? []), row])
          feeCount++
          continue
        }
        const account = String(a('account')).toLowerCase(),
          long = Boolean(flags('isLong')),
          increase = name === 'PositionIncrease'
        if (
          evmPositionKey(account, market, collateralToken, long) !== key ||
          l.topics[2]?.toLowerCase() !== zeroPadValue(account, 32)
        )
          throw new Error('Unexpected account or position key')
        changes.push({
          key,
          order,
          account,
          market,
          collateralToken,
          long,
          increase,
          tx,
          block: height,
          logIndex: index,
          sizeDeltaUsd: String(u('sizeDeltaUsd')),
          sizeDeltaTokens: String(u('sizeDeltaInTokens')),
          sizeUsdAfter: String(u('sizeInUsd')),
          sizeTokensAfter: String(u('sizeInTokens')),
          collateralAfter: String(u('collateralAmount')),
          basePnlUsd30: increase ? '0' : String(fields(d.intItems.items)('basePnlUsd')),
        })
      }
    }
  }
  changes.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)
  checkGmxPositionChanges(open, close, changes)
  headers.set(start, open.hash)
  headers.set(end, close.hash)
  const heights = [...headers.keys()].sort((a, b) => a - b)
  for (let i = 0; i < heights.length; i += 32) {
    const group = heights.slice(i, i + 32),
      rows = await rpc(group.map((h) => ({ method: 'eth_getBlockByNumber', params: [toQuantity(h), false] })))
    if (
      rows.length !== group.length ||
      rows.some((v, j) => {
        const h = v as { number: string; hash: string }
        return !h || BigInt(h.number) !== BigInt(group[j]) || h.hash !== headers.get(group[j])
      })
    )
      throw new Error('Noncanonical execution or census block')
  }
  const events = changes.map((change) => {
    const k = joinKey(change),
      matched = fees.get(k) ?? []
    const fee =
      matched.length === 1 &&
      matched[0].market === change.market &&
      matched[0].collateralToken === change.collateralToken &&
      matched[0].increase === change.increase &&
      matched[0].sizeUsd === change.sizeDeltaUsd
        ? matched[0]
        : null
    if (matched.length && !fee) throw new Error('Ambiguous GMX cost attribution at ' + change.tx)
    if (fee) fees.delete(k)
    return { ...change, fee, exceptionalSettlement: flagged.has(change.tx) }
  })
  if (fees.size) throw new Error('Orphan GMX fees with no execution')
  const summary = {
    network,
    from: new Date(from * 1000).toISOString(),
    until: new Date(until * 1000).toISOString(),
    opening: { block: start, hash: open.hash, positions: open.positions.length },
    closing: {
      block: end,
      hash: close.hash,
      positions: close.positions.length,
      censusSha256: createHash('sha256').update(JSON.stringify(close)).digest('hex'),
    },
    changes: events.length,
    decreases: events.filter((e) => !e.increase).length,
    activeWallets: new Set(changes.map((r) => r.account)).size,
    feeEvents: feeCount,
    changesWithoutFeeEvent: events.filter((e) => !e.fee).length,
    exceptionalTransactions: flagged.size,
    reportedBasePnlUsd: formatUnits(
      changes.reduce((x, r) => x + BigInt(r.basePnlUsd30), 0n),
      30,
    ),
    qualifiedNetProfitUsd: null,
  }
  return { summary, events }
}
