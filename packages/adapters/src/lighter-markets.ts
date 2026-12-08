import { Interface, decodeBytes32String, toQuantity } from 'ethers'
import { lighterSettlement, type SettlementNetwork } from './lighter-owner'
import type { GmxRpc } from './gmx'

const events = new Interface([
  'event CreateMarket((uint16 marketIndex,uint8 marketType,bytes marketData) params,uint8 sizeDecimals,uint8 priceDecimals,bytes32 symbol)',
])
export async function readLighterMarkets(
  network: SettlementNetwork,
  through: number,
  rpc: GmxRpc,
  pageBlocks = 1000000,
) {
  const cfg = lighterSettlement[network]
  if (!Number.isSafeInteger(through) || through < 0 || !Number.isSafeInteger(pageBlocks) || pageBlocks < 1)
    throw new Error('Invalid settlement block range')
  const [chain, finalized, anchor] = await rpc([
    { method: 'eth_chainId', params: [] },
    ...['finalized', toQuantity(through)].map((tag) => ({
      method: 'eth_getBlockByNumber',
      params: [tag, false],
    })),
  ])
  const block = (value: unknown) => value as { number: string; hash: string; timestamp: string }
  if (
    Number(BigInt(String(chain))) !== cfg.chainId ||
    Number(BigInt(block(finalized).number)) < through ||
    Number(BigInt(block(anchor).number)) !== through ||
    !/^0x[0-9a-f]{64}$/i.test(block(anchor).hash)
  )
    throw new Error('Unconfirmed market catalog anchor')
  const logs = []
  const topic = events.getEvent('CreateMarket')!.topicHash
  for (let start = 0; start <= through; start += pageBlocks) {
    const end = Math.min(start + pageBlocks - 1, through)
    const [page] = await rpc([
      {
        method: 'eth_getLogs',
        params: [
          { address: cfg.contract, fromBlock: toQuantity(start), toBlock: toQuantity(end), topics: [topic] },
        ],
      },
    ])
    if (!Array.isArray(page)) throw new Error('Invalid market log response')
    for (const log of page) {
      const height = Number(BigInt(log.blockNumber))
      if (
        log.removed ||
        log.address.toLowerCase() !== cfg.contract.toLowerCase() ||
        height < start ||
        height > end ||
        log.topics[0] !== topic
      )
        throw new Error('Market event outside requested block range')
      logs.push(log)
    }
  }
  const heights = [...new Set(logs.map((l) => String(l.blockNumber)))].sort((a, b) =>
    Number(BigInt(a) - BigInt(b)),
  )
  const headers = new Map<string, ReturnType<typeof block>>()
  for (let i = 0; i < heights.length; i += 20) {
    const group = heights.slice(i, i + 20)
    const rows = await rpc(group.map((tag) => ({ method: 'eth_getBlockByNumber', params: [tag, false] })))
    if (group.length !== rows.length) throw new Error('Incomplete settlement block lookup')
    for (const [j, h] of rows.entries()) {
      if (BigInt(block(h).number) !== BigInt(group[j])) throw new Error('Unexpected listing block')
      headers.set(group[j], block(h))
    }
  }
  const seen = new Set<string>()
  const listings = logs
    .map((log) => {
      const h = headers.get(log.blockNumber)!
      const a = events.parseLog(log)!.args,
        params = a.params
      const nativeKey = log.transactionHash + '/' + log.logIndex
      if (h.hash !== log.blockHash || seen.has(nativeKey) || !/^0x[0-9a-f]{64}$/i.test(log.transactionHash))
        throw new Error('Duplicate or noncanonical market event')
      seen.add(nativeKey)
      const marketType = Number(params.marketType)
      if (![0, 1].includes(marketType)) throw new Error('Unknown Lighter market type')
      return {
        symbol: decodeBytes32String(a.symbol),
        slot: Number(params.marketIndex),
        perpetual: marketType === 0,
        sizeDecimals: Number(a.sizeDecimals),
        priceDecimals: Number(a.priceDecimals),
        quoteMultiplier: marketType === 0 ? Number(BigInt(params.marketData.slice(0, 10))) : null,
        height: Number(BigInt(h.number)),
        blockHash: h.hash,
        createdAt: new Date(Number(BigInt(h.timestamp)) * 1000).toISOString(),
        tx: log.transactionHash as string,
        logIndex: Number(BigInt(log.logIndex)),
      }
    })
    .sort((a, b) => a.height - b.height || a.logIndex - b.logIndex)
  const [checked] = await rpc([{ method: 'eth_getBlockByNumber', params: [toQuantity(through), false] }])
  if (block(checked).hash !== block(anchor).hash) throw new Error('Market catalog anchor changed')
  return {
    network,
    chainId: cfg.chainId,
    contract: cfg.contract,
    through,
    hash: block(anchor).hash,
    throughTime: new Date(Number(BigInt(block(anchor).timestamp)) * 1000).toISOString(),
    listings,
  }
}
