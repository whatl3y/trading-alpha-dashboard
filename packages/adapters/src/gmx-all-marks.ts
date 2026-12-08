import { AbiCoder, keccak256, toQuantity, zeroPadValue, id } from 'ethers'
import registry from './gmx-token-registry.json' with { type: 'json' }
import { gmxEvm, readerFor, type EvmNetwork, type GmxRpc, type GmxCensus } from './gmx'
import {
  decodeOracleMark,
  getHeader,
  gmxMarkAbi,
  nativeIndex,
  gmxBoundary,
  type NativeMark,
} from './gmx-marks'

type Token = { symbol: string; token: string; decimals: number }
export function gmxTokens(network: EvmNetwork, height: bigint) {
  const reader = readerFor(network, height)
  const rev = registry[reader.revision as keyof typeof registry]
  const rows = (rev.networks as Record<string, (string | number | null)[][]>)[network]
  if (!rows) throw new Error('No pinned token dictionary for this deployment')
  const out = new Map<string, Token>()
  for (const [name, decimals, address] of rows) {
    const symbol = String(name)
    const token =
      address === null
        ? '0x' +
          keccak256(
            AbiCoder.defaultAbiCoder().encode(['uint256', 'string'], [gmxEvm[network].chainId, symbol]),
          ).slice(-40)
        : String(address)
    if (out.has(token)) throw new Error('Ambiguous index metadata for ' + token)
    out.set(token, { symbol, token, decimals: Number(decimals) })
  }
  return { tokens: out, dictionaryDigest: rev.sourceSha256 }
}

export async function valueGmxMarkets(network: EvmNetwork, rpc: GmxRpc, cut: number, census: GmxCensus) {
  const tag = toQuantity(BigInt(census.height)),
    reader = readerFor(network, BigInt(tag))
  const dep = gmxEvm[network],
    cfg = nativeIndex[network]
  const { tokens, dictionaryDigest } = gmxTokens(network, BigInt(tag))
  const markets = [...new Set(census.positions.map((p) => p.market))].sort()
  const mapping = new Map<string, string>()
  for (let i = 0; i < markets.length; i += 20) {
    const group = markets.slice(i, i + 20)
    const rows = await rpc(
      group.map((m) => ({
        method: 'eth_call',
        params: [
          { to: reader.reader, data: gmxMarkAbi.encodeFunctionData('getMarket', [dep.store, m]) },
          tag,
        ],
      })),
    )
    if (rows.length !== group.length) throw new Error('Missing market metadata')
    for (const [j, raw] of rows.entries()) {
      const [m] = gmxMarkAbi.decodeFunctionResult('getMarket', String(raw))
      if (m.marketToken.toLowerCase() !== group[j]) throw new Error('Invalid contract market mapping')
      mapping.set(group[j], m.indexToken.toLowerCase())
    }
  }
  const eligible = [...new Set(mapping.values())].filter((k) => tokens.has(k)).sort()
  const lower = await gmxBoundary(network, rpc, cut - 120)
  const start = Number(BigInt(lower.after.number)),
    end = Number(BigInt(tag))
  if (end - start > 2000) throw new Error('Hourly mark search exceeds supported range')
  const calls = []
  for (let i = 0; i < eligible.length; i += 50) {
    const topics = eligible.slice(i, i + 50).map((t) => zeroPadValue(t, 32))
    for (let b = start; b <= end; b += 10)
      calls.push({
        method: 'eth_getLogs',
        params: [
          {
            address: cfg.emitter,
            fromBlock: toQuantity(b),
            toBlock: toQuantity(Math.min(b + 9, end)),
            topics: [gmxMarkAbi.getEvent('EventLog1')!.topicHash, id('OraclePriceUpdate'), topics],
          },
        ],
      })
  }
  const latest = new Map<string, NativeMark>(),
    seen = new Set<string>()
  for (let i = 0; i < calls.length; i += 10) {
    const group = calls.slice(i, i + 10)
    const results = await rpc(group)
    if (results.length !== group.length) throw new Error('Incomplete oracle query')
    for (const [j, rows] of results.entries()) {
      if (!Array.isArray(rows)) throw new Error('Missing oracle log array')
      const query = group[j].params[0]
      for (const row of rows) {
        const topic = row.topics?.[2]?.toLowerCase()
        if (
          !(query.topics[2] as string[]).includes(topic) ||
          BigInt(row.blockNumber) < BigInt(query.fromBlock) ||
          BigInt(row.blockNumber) > BigInt(query.toBlock)
        )
          throw new Error('Oracle response outside requested scope')
        const token = '0x' + topic.slice(-40),
          meta = tokens.get(token)!
        const mark = decodeOracleMark(row, cut, {
          ...cfg,
          oracle: reader.oracle ?? cfg.oracle,
          token,
          decimals: meta.decimals,
        })
        if (!mark) continue
        const key = mark.blockHash + '/' + mark.logIndex
        if (seen.has(key)) throw new Error('Duplicate oracle log')
        seen.add(key)
        const prev = latest.get(token)
        if (
          !prev ||
          mark.timestamp > prev.timestamp ||
          (mark.timestamp === prev.timestamp &&
            (mark.height > prev.height || (mark.height === prev.height && mark.logIndex > prev.logIndex)))
        )
          latest.set(token, mark)
      }
    }
  }
  for (const height of new Set([...latest.values()].map((m) => m.height))) {
    const h = await getHeader(rpc, toQuantity(height))
    if ([...latest.values()].some((m) => m.height === height && m.blockHash !== h.hash))
      throw new Error('Oracle block hash changed')
  }
  if ((await getHeader(rpc, tag)).hash !== census.hash) throw new Error('Census block hash changed')
  const valued = [],
    missing = []
  for (const [market, token] of mapping) {
    const meta = tokens.get(token),
      mark = latest.get(token)
    if (meta && mark) valued.push({ market, ...meta, mark })
    else
      missing.push({
        market,
        token,
        symbol: meta?.symbol ?? null,
        reason: meta ? 'missing fresh oracle' : 'unknown historical index',
      })
  }
  return { dictionaryDigest, valued, missing }
}
