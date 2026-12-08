import { createHash } from 'node:crypto'
import { valueGmxMarkets } from '@exposure/adapters/gmx-all-marks'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { SnapshotData } from '@exposure/core'
import { connect, migrate, publishSnapshot } from '@exposure/db'
import { utcHour } from '@exposure/adapters'
import {
  compareGmx,
  gmxBoundary,
  valueNativeIndex,
  gmxEvm,
  readGmxEvm,
  readGmxSolana,
  type EvmNetwork,
  type GmxCall,
  type GmxRpc,
} from '@exposure/adapters/gmx'
import { storeObject } from '@exposure/lake'

function formatSize(value: bigint, decimals: number) {
  const magnitude = value < 0n ? -value : value
  const digits = magnitude.toString().padStart(decimals + 1, '0')
  const fraction = digits.slice(-decimals).replace(/0+$/, '')
  return (value < 0n ? '-' : '') + digits.slice(0, -decimals) + (fraction ? '.' + fraction : '')
}

const limit = 128 * 1024 * 1024
const defaultRoot = fileURLToPath(new URL('../../../.data/gmx/', import.meta.url))
type Batch = { calls: GmxCall[]; results: unknown[] }
type Capture = {
  version: 1
  network: string
  block?: string
  hour?: string
  asset?: 'native' | 'btc' | 'synthetic-btc' | 'all'
  batches: Batch[]
}

export function replayGmx(transcript: Capture) {
  let index = 0
  const rpc: GmxRpc = async (calls) => {
    const next = transcript.batches[index++]
    if (
      !next ||
      JSON.stringify(calls) !== JSON.stringify(next.calls) ||
      !Array.isArray(next.results) ||
      next.results.length !== calls.length
    )
      throw new Error('RPC transcript does not match the reader')
    return next.results
  }
  return {
    rpc,
    finish() {
      if (index !== transcript.batches.length) throw new Error('Unconsumed RPC responses')
    },
  }
}

export function recordGmx(url: string, batches: Batch[], request: typeof fetch = fetch): GmxRpc {
  let nextId = 0
  let total = 0
  const dispatch: GmxRpc = async (calls) => {
    const messages = calls.map(({ method, params }) => ({ jsonrpc: '2.0', id: ++nextId, method, params }))
    const response = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(messages.length === 1 ? messages[0] : messages),
      signal: AbortSignal.timeout(45_000),
      redirect: 'error',
    })
    if (!response.ok || !response.body) throw new Error('Provider returned HTTP ' + response.status)
    const chunks: Buffer[] = []
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength
      if (total > limit) throw new Error('RPC transcript exceeds the byte limit')
      chunks.push(Buffer.from(chunk))
    }
    const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const rows = Array.isArray(raw) ? raw : [raw]
    const byId = new Map(rows.map((row) => [row?.id, row]))
    if (rows.length !== messages.length || byId.size !== rows.length)
      throw new Error('Missing or duplicate RPC responses')
    const results = messages.map(({ id, method, params }) => {
      const row = byId.get(id)
      if (!row || row.jsonrpc !== '2.0' || row.error || !('result' in row)) {
        const message = String(row?.error?.message ?? '')
        const kind = /rate|throttl|throughput/i.test(message)
          ? 'rate limit'
          : /revert/i.test(message)
            ? 'execution revert'
            : /histor|archive|prun|trie|state is not available/i.test(message)
              ? 'archive state unavailable'
              : /time.?out|deadline/i.test(message)
                ? 'timeout'
                : /limit|too large/i.test(message)
                  ? 'request limit'
                  : 'provider error'
        const call = params[0] as { to?: string; data?: string } | undefined
        const context =
          method === 'eth_call'
            ? ' to ' + call?.to + ' selector ' + call?.data?.slice(0, 10) + ' at ' + params[1]
            : ''
        throw new Error(
          'RPC failed for ' + method + context + ' (' + kind + ', ' + (row?.error?.code ?? 'no code') + ')',
        )
      }
      return row.result
    })
    return results
  }
  async function send(calls: GmxCall[], attempt = 0): Promise<unknown[]> {
    try {
      return await dispatch(calls)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (
        !/rate limit|timeout|request limit|provider error|HTTP 429|HTTP 50[234]|fetch failed/i.test(
          message,
        ) ||
        attempt >= 3
      )
        throw error
      await delay(250 * 2 ** attempt)
      if (calls.length > 1) {
        const half = Math.ceil(calls.length / 2)
        return [
          ...(await send(calls.slice(0, half), attempt + 1)),
          ...(await send(calls.slice(half), attempt + 1)),
        ]
      }
      return send(calls, attempt + 1)
    }
  }
  return async (calls) => {
    const results = await send(calls)
    batches.push({ calls, results })
    return results
  }
}

const options = {
  'census-transcript': { type: 'string' },
  asset: { type: 'string' },
  control: { type: 'string' },
  hour: { type: 'string' },
  publish: { type: 'boolean' },
  file: { type: 'string' },
  block: { type: 'string' },
  root: { type: 'string' },
} as const
const usage =
  'sources:gmx <arbitrum|avalanche|megaeth|solana> [--block <decimal> | --hour <UTC>] [--asset native|btc|synthetic-btc|all] [--census-transcript <fixed-block-capture.json>] [--publish] [--root <dir>]\nsources:gmx compare --file <census.json> --control <independent-census.json>\nsources:gmx replay --file <transcript.json> [--root <dir>]\nLive reads use GMX_RPC_URL or ALCHEMY_API_KEY for the selected chain.'
export async function runGmx(argv: string[]) {
  const [command, ...args] = argv
  if (!command || command === '--help') return usage
  const { values } = parseArgs({ options, args })
  const root = path.resolve(values.root ?? defaultRoot)
  const save = (data: unknown) => storeObject(root, Readable.from([JSON.stringify(data)]), 'json', limit)
  if (command === 'compare') {
    if (!values.file || !values.control) throw new Error('Comparison requires --file and --control')
    const inputs = await Promise.all(
      [values.file, values.control].map(async (file) => {
        const size = (await stat(file)).size
        if (size > limit) throw new Error('Input exceeds the byte limit')
        return storeObject(root, createReadStream(file), 'json', limit, size)
      }),
    )
    const [left, right] = await Promise.all(
      inputs.map(async (input) => JSON.parse(await readFile(input.file, 'utf8'))),
    )
    const result = compareGmx(left, right)
    const evidence = await save({
      inputs: inputs.map((i) => i.sha256),
      deployment: left.deployment,
      height: left.height,
      hash: left.hash,
      ...result,
    })
    if (!result.match) process.exitCode = 2
    return JSON.stringify(
      {
        match: result.match,
        source: result.sourceCount,
        control: result.controlCount,
        missing: result.missing.length,
        extra: result.extra.length,
        differing: result.differing.length,
        evidence,
      },
      null,
      2,
    )
  }
  let capture: Capture
  let rpc: GmxRpc, finish: (() => void) | undefined
  let inputRef
  if (command === 'replay') {
    if (!values.file || values.block !== undefined || values.hour !== undefined || values.asset !== undefined)
      throw new Error('Replay requires only --file and an optional --root')
    const size = (await stat(values.file)).size
    if (size > limit) throw new Error('Transcript exceeds the byte limit')
    inputRef = await storeObject(root, createReadStream(values.file), 'json', limit, size)
    capture = JSON.parse(await readFile(inputRef.file, 'utf8'))
    if (capture?.version !== 1 || !Array.isArray(capture.batches)) throw new Error('Invalid RPC transcript')
    const replay = replayGmx(capture)
    rpc = replay.rpc
    finish = replay.finish
  } else {
    if (values.file) throw new Error('Use replay to read a local transcript')
    const hosts: Record<string, string> = {
      arbitrum: 'arb-mainnet',
      avalanche: 'avax-mainnet',
      megaeth: 'megaeth-mainnet',
      solana: 'solana-mainnet',
    }
    if (!Object.hasOwn(hosts, command)) throw new Error('Unknown GMX network')
    const key = process.env.ALCHEMY_API_KEY
    const url =
      process.env.GMX_RPC_URL ??
      (key ? 'https://' + hosts[command] + '.g.alchemy.com/v2/' + encodeURIComponent(key) : undefined)
    if (!url) throw new Error('Set GMX_RPC_URL or ALCHEMY_API_KEY for the selected chain')
    if (values.asset && (!values.hour || !['native', 'btc', 'synthetic-btc', 'all'].includes(values.asset)))
      throw new Error('Use --asset native|btc|synthetic-btc|all with --hour')
    capture = {
      version: 1,
      network: command,
      block: values.block,
      hour: values.hour,
      asset: values.asset as 'native' | 'btc' | 'synthetic-btc' | 'all' | undefined,
      batches: [],
    }
    rpc = recordGmx(url, capture.batches)
  }
  if (
    capture.asset !== undefined &&
    (!capture.hour || !['native', 'btc', 'synthetic-btc', 'all'].includes(capture.asset))
  )
    throw new Error('Unsupported hourly index')
  if (capture.network === 'solana' && capture.block !== undefined)
    throw new Error('Solana captures the actual finalized scan slot')
  if (capture.network !== 'solana' && !Object.hasOwn(gmxEvm, capture.network))
    throw new Error('Unknown GMX network')
  if (capture.hour && (capture.network === 'solana' || capture.block))
    throw new Error('An hourly EVM snapshot resolves its own finalized block')
  if (values.publish && !capture.hour)
    throw new Error('Publication requires a proven hourly boundary and valid mark')
  const cut = capture.hour ? utcHour(capture.hour) / 1000 : undefined
  const network = capture.network as EvmNetwork
  const boundary = cut === undefined ? undefined : await gmxBoundary(network, rpc, cut)
  const height = boundary ? String(BigInt(boundary.before.number)) : capture.block
  let censusRpc = rpc
  let fixedReplay: ReturnType<typeof replayGmx> | undefined
  if (values['census-transcript']) {
    if (!boundary || command === 'replay')
      throw new Error('A fixed-block checkpoint is used with a live hourly EVM valuation')
    const file = values['census-transcript']
    const size = (await stat(file)).size
    if (size > limit) throw new Error('Checkpoint exceeds the byte limit')
    const saved: Capture = JSON.parse(await readFile(file, 'utf8'))
    if (
      saved.version !== 1 ||
      saved.network !== network ||
      saved.block !== height ||
      saved.hour ||
      !Array.isArray(saved.batches)
    ) {
      throw new Error('Checkpoint is for another network, block, or request type')
    }
    fixedReplay = replayGmx(saved)
    censusRpc = fixedReplay.rpc
    capture.batches.push(...saved.batches)
  }
  const census =
    capture.network === 'solana' ? await readGmxSolana(rpc) : await readGmxEvm(network, censusRpc, height)
  fixedReplay?.finish()
  if (boundary && boundary.before.hash !== census.hash) throw new Error('Census boundary hash mismatch')
  if (capture.asset === 'all') {
    if (!boundary || cut === undefined) throw new Error('All-market pricing requires an EVM UTC boundary')
    const result = await valueGmxMarkets(network, rpc, cut, census)
    finish?.()
    const transcript = inputRef ?? (await save(capture)),
      censusRef = await save(census)
    const evidence = await save({ boundary, census: censusRef.sha256, result })
    const priced = new Map(result.valued.map((m) => [m.market, m]))
    const positions: SnapshotData['positions'] = census.positions.flatMap((p) => {
      const m = priced.get(p.market)
      if (!m) return []
      const asset =
        (
          { WETH: 'ETH', WAVAX: 'AVAX', 'WBTC.E': 'BTC', 'BTC.B': 'BTC', WBTC: 'BTC' } as Record<
            string,
            string
          >
        )[m.symbol.toUpperCase()] ?? m.symbol.toUpperCase()
      return [
        {
          id: p.key,
          marketId: p.market,
          account: p.account,
          walletId: p.account,
          venue: 'gmx',
          deployment: census.deployment,
          asset,
          markUsd: m.mark.markUsd,
          signedSize: formatSize(BigInt(p.sizeInTokens) * (p.side === 'long' ? 1n : -1n), m.decimals),
          entryUsd: null,
        },
      ]
    })
    const scope = createHash('sha256')
      .update(JSON.stringify([result.dictionaryDigest, [...priced.keys()].sort()]))
      .digest('hex')
      .slice(0, 20)
    const snapshot: SnapshotData = {
      meta: {
        id:
          'gmx-marks-' +
          network +
          '-' +
          cut +
          '-' +
          createHash('sha256')
            .update(evidence.sha256 + transcript.sha256)
            .digest('hex')
            .slice(0, 20),
        asOf: new Date(cut * 1000).toISOString(),
        publishedAt: new Date().toISOString(),
        venues: ['gmx'],
        source: 'exchange',
        state: 'provisional',
        coverage: 'partial',
        coverageKey: 'gmx/v2/' + network + '/priced/' + scope,
        methodologyVersion: 'gmx-oracle-multi-v1',
        cohortAvailable: false,
        inputs: [transcript, censusRef, evidence].map((r) => ({
          uri: 'sha256:' + r.sha256,
          sha256: r.sha256,
        })),
        limitations: [
          `Priced ${priced.size} of ${priced.size + result.missing.length} markets with open positions. Every listed index has a GMX oracle midpoint from the preceding 120 seconds. Unpriced positions and account profit are unavailable.`,
        ],
      },
      positions,
      wallets: [...new Set(positions.map((p) => p.walletId))]
        .sort()
        .map((id) => ({ id, address: id, label: '' })),
      profits: [],
      members: [],
    }
    let published = false
    if (!priced.size) process.exitCode = 2
    else if (values.publish) {
      const db = connect()
      try {
        await migrate(db)
        published = await publishSnapshot(db, snapshot)
      } finally {
        await db.destroy()
      }
    }
    return JSON.stringify({
      snapshot: priced.size ? snapshot.meta.id : null,
      published,
      deployment: census.deployment,
      height: census.height,
      hour: snapshot.meta.asOf,
      pricedMarkets: priced.size,
      pricedIndices: new Set(result.valued.map((m) => m.token)).size,
      totalPositions: census.positions.length,
      valuedPositions: positions.length,
      wallets: snapshot.wallets.length,
      assets: [...new Set(positions.map((p) => p.asset))].sort(),
      missingMarkets: result.missing.length,
      unknownIndices: [...new Set(result.missing.filter((m) => m.symbol === null).map((m) => m.token))],
      transcript: transcript.sha256,
      census: censusRef.sha256,
      evidence: evidence.sha256,
    })
  }
  let valuation: Awaited<ReturnType<typeof valueNativeIndex>> | undefined
  let valuationError: string | undefined
  if (cut !== undefined) {
    try {
      valuation = await valueNativeIndex(network, rpc, cut, census, capture.asset)
    } catch (error) {
      valuationError = error instanceof Error ? error.message : 'Oracle valuation failed'
      process.exitCode = 2
    }
  }
  finish?.()
  const transcript = inputRef ?? (await save(capture))
  const censusRef = await save(census)
  let snapshotRef, published
  if (valuation && cut && boundary) {
    const { mark, positions, asset } = valuation
    const asOf = new Date(cut * 1000).toISOString()
    const sourceCut = await save({
      cut: asOf,
      before: {
        number: boundary.before.number,
        hash: boundary.before.hash,
        timestamp: boundary.before.timestamp,
      },
      after: {
        number: boundary.after.number,
        hash: boundary.after.hash,
        timestamp: boundary.after.timestamp,
      },
      valuation: { ...valuation, positions: undefined },
      census: censusRef.sha256,
    })
    const snapshot: SnapshotData = {
      meta: {
        id:
          'gmx-' +
          network +
          '-' +
          cut +
          '-' +
          createHash('sha256')
            .update(sourceCut.sha256 + transcript.sha256)
            .digest('hex')
            .slice(0, 20),
        asOf,
        publishedAt: new Date().toISOString(),
        venues: ['gmx'],
        source: 'exchange',
        state: 'provisional',
        coverage: 'partial',
        coverageKey:
          'gmx/v2/' +
          network +
          '/' +
          asset +
          '/' +
          (capture.asset === 'synthetic-btc'
            ? 'synthetic-btc-index'
            : capture.asset === 'btc'
              ? 'wrapped-btc-index'
              : 'native-index'),
        cohortAvailable: false,
        inputs: [transcript, censusRef, sourceCut].map((x) => ({
          uri: 'sha256:' + x.sha256,
          sha256: x.sha256,
        })),
        limitations: [
          'Only open positions in the ' +
            asset +
            ' index at ' +
            valuation.indexToken +
            ' on ' +
            network +
            ' are included. Profit history, cohort, and independent position index validation are pending.',
          'Valuation uses the last available GMX oracle midpoint sampled before the hour, timestamp ' +
            new Date(mark.timestamp * 1000).toISOString() +
            ' (maximum age 120 seconds).',
        ],
      },
      wallets: [...new Set(positions.map((p) => p.account))].map((account) => ({
        address: account,
        id: account,
        label: '',
      })),
      positions: positions.map((p) => ({
        id: p.key,
        marketId: p.market,
        account: p.account,
        walletId: p.account,
        venue: 'gmx',
        deployment: 'gmx:v2:' + network,
        asset,
        markUsd: mark.markUsd,
        signedSize: formatSize((p.side === 'long' ? 1n : -1n) * BigInt(p.sizeInTokens), valuation.decimals),
        entryUsd: null,
      })),
      profits: [],
      members: [],
    }
    snapshotRef = await save(snapshot)
    if (values.publish) {
      const db = connect()
      try {
        await migrate(db)
        published = await publishSnapshot(db, snapshot)
      } finally {
        await db.destroy()
      }
    }
  }
  return JSON.stringify(
    {
      deployment: census.deployment,
      height: census.height,
      hash: census.hash,
      observedAt: census.observedAt,
      positions: census.positions.length,
      emptyAccounts: census.emptyAccounts,
      long: census.positions.filter((p) => p.side === 'long').length,
      short: census.positions.filter((p) => p.side === 'short').length,
      accounts: new Set(census.positions.map((p) => p.account)).size,
      markets: new Set(census.positions.map((p) => p.market)).size,
      coverage: 'single-source observation',
      independentControl: 'pending',
      transcript,
      census: censusRef,
      valuationError,
      valuation: valuation && {
        indexToken: valuation.indexToken,
        asset: valuation.asset,
        markets: valuation.markets.length,
        positions: valuation.positions.length,
        markUsd: valuation.mark.markUsd,
        sourceTimestamp: new Date(valuation.mark.timestamp * 1000).toISOString(),
      },
      snapshot: snapshotRef,
      published,
    },
    null,
    2,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runGmx(process.argv.slice(2))
    .then(console.log)
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : 'GMX command failed')
      process.exitCode = 1
    })
}
