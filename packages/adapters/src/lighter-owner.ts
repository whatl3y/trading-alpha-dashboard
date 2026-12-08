import { Interface, toQuantity } from 'ethers'
import type { GmxRpc } from './gmx'
export const lighterSettlement = {
  core: { chainId: 1, contract: '0x3B4D794a66304F130a4Db8F2551B0070dfCf5ca7', host: 'eth-mainnet' },
  robinhood: {
    chainId: 4663,
    contract: '0x94bAB9693Ba2f6358507eFfcbd372b0660AFfF9d',
    host: 'robinhood-mainnet',
  },
}
const iface = new Interface([
  'function addressToAccountIndex(address) view returns (uint48)',
  'event Deposit(uint48 toAccountIndex,address toAddress,uint16 assetIndex,uint8 routeType,uint128 baseAmount)',
  'event NewPriorityRequest(address sender,uint64 serialId,uint8 pubdataType,bytes pubData,uint64 expirationTimestamp)',
])
export type SettlementNetwork = keyof typeof lighterSettlement
interface Header {
  number: string
  hash: string
  timestamp: string
  parentHash: string
}
async function header(rpc: GmxRpc, tag: string) {
  const [raw] = await rpc([{ method: 'eth_getBlockByNumber', params: [tag, false] }])
  const h = raw as Header | null
  if (
    !h ||
    !/^0x[0-9a-f]{64}$/i.test(h.hash) ||
    !/^0x[0-9a-f]+$/i.test(h.timestamp) ||
    !/^0x[0-9a-f]+$/i.test(h.number) ||
    (tag !== 'finalized' && BigInt(h.number) !== BigInt(tag))
  )
    throw new Error('Invalid settlement block header')
  return h
}
export async function lighterOwnerEvidence(
  network: SettlementNetwork,
  cut: number,
  rpc: GmxRpc,
  addresses: string[],
  lookback: number,
  pageBlocks = 10,
) {
  const cfg = lighterSettlement[network]
  const [chain] = await rpc([{ method: 'eth_chainId', params: [] }])
  if (Number(BigInt(String(chain))) !== cfg.chainId) throw new Error('Unexpected settlement chain')
  const tip = await header(rpc, 'finalized')
  if (Number(BigInt(tip.timestamp)) * 1000 < cut)
    throw new Error('Settlement finality has not reached cutoff')
  let low = 0n,
    high = BigInt(tip.number)
  while (low < high) {
    const mid = (low + high) / 2n
    const h = await header(rpc, toQuantity(mid))
    if (Number(BigInt(h.timestamp)) * 1000 < cut) low = mid + 1n
    else high = mid
  }
  if (!low) throw new Error('Hour is before chain genesis')
  const block = await header(rpc, toQuantity(low - 1n)),
    after = await header(rpc, toQuantity(low))
  if (
    after.parentHash !== block.hash ||
    Number(BigInt(block.timestamp)) * 1000 >= cut ||
    Number(BigInt(after.timestamp)) * 1000 < cut
  )
    throw new Error('Unproven settlement boundary')
  const candidates = new Set(addresses.map((a) => a.toLowerCase()))
  if (
    !Number.isInteger(lookback) ||
    lookback < 0 ||
    lookback > 250000 ||
    !Number.isInteger(pageBlocks) ||
    pageBlocks < 1 ||
    pageBlocks > 2000 ||
    [...candidates].some((a) => !/^0x[0-9a-f]{40}$/.test(a))
  )
    throw new Error('Invalid owner candidate or log range')
  const end = Number(low - 1n)
  for (let start = Math.max(0, end - lookback + 1); start <= end; start += pageBlocks) {
    const [logs] = await rpc([
      {
        method: 'eth_getLogs',
        params: [
          {
            address: cfg.contract,
            fromBlock: toQuantity(start),
            toBlock: toQuantity(Math.min(start + pageBlocks - 1, end)),
            topics: [[iface.getEvent('Deposit')!.topicHash, iface.getEvent('NewPriorityRequest')!.topicHash]],
          },
        ],
      },
    ])
    if (!Array.isArray(logs)) throw new Error('Malformed deposit response')
    for (const log of logs) {
      if (log.removed || log.address.toLowerCase() !== cfg.contract.toLowerCase())
        throw new Error('Unexpected deposit log')
      const decoded = iface.parseLog(log)
      if (!decoded) throw new Error('Unknown deposit event')
      candidates.add(
        String(decoded.name === 'Deposit' ? decoded.args.toAddress : decoded.args.sender).toLowerCase(),
      )
    }
  }
  const ordered = [...candidates].sort(),
    accounts = []
  for (let offset = 0; offset < ordered.length; offset += 25) {
    const names = ordered.slice(offset, offset + 25)
    const results = await rpc(
      names.map((a) => ({
        method: 'eth_call',
        params: [
          { to: cfg.contract, data: iface.encodeFunctionData('addressToAccountIndex', [a]) },
          block.number,
        ],
      })),
    )
    if (results.length !== names.length) throw new Error('Incomplete mapping responses')
    for (const [i, r] of results.entries()) {
      const [index] = iface.decodeFunctionResult('addressToAccountIndex', String(r))
      if (index > 0n) accounts.push({ owner: names[i], index: String(index) })
    }
  }
  const checked = await header(rpc, block.number)
  if (checked.hash !== block.hash) throw new Error('Settlement boundary changed')
  if (new Set(accounts.map((r) => r.index)).size !== accounts.length)
    throw new Error('Conflicting nonzero master account mappings')
  return {
    network,
    chainId: cfg.chainId,
    contract: cfg.contract,
    asOf: new Date(cut).toISOString(),
    block: { height: block.number, hash: block.hash, time: block.timestamp, successor: after.hash },
    candidateCount: ordered.length,
    accounts,
  }
}
