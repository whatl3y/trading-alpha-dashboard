import WebSocket from 'ws'

export const alchemyInfoSource = 'https://hyperliquid-mainnet.g.alchemy.com'
export const alchemyStreamSource = 'wss://hypercore-mainnet.g.alchemy.com'
function endpoint(host: string, key: string, suffix = '') {
  if (!key?.trim()) throw new Error('ALCHEMY_API_KEY is required in the server environment')
  return host + '/v2/' + encodeURIComponent(key.trim()) + suffix
}
async function post(key: string, suffix: string, body: object) {
  let res: Response
  try {
    res = await fetch(endpoint(alchemyInfoSource, key, suffix), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new Error('Alchemy HTTP transport failed')
  }
  if (!res.ok) throw new Error(`Alchemy returned HTTP ${res.status}`)
  return res.json()
}
export async function alchemyRegistry(key: string) {
  const [dexes, metas] = await Promise.all([
    post(key, '/info', { type: 'perpDexs' }),
    post(key, '/info', { type: 'allPerpMetas' }),
  ])
  if (
    !Array.isArray(dexes) ||
    !Array.isArray(metas) ||
    dexes.length !== metas.length ||
    !dexes.includes(null)
  )
    throw new Error('Unmatched HyperCore registry and perpetual metadata')
  return dexes.map((dex, i) => ({ dex: dex?.name ?? 'native', markets: metas[i]?.universe?.length }))
}
export async function alchemyMarks(key: string) {
  const registry: unknown = await post(key, '/info', { type: 'perpDexs' })
  if (!Array.isArray(registry) || !registry.includes(null))
    throw new Error('Unexpected HyperCore DEX registry')
  const dexes = registry.map((d) => (d === null ? '' : d.name))
  if (dexes.some((d) => typeof d !== 'string') || new Set(dexes).size !== dexes.length)
    throw new Error('Invalid HyperCore DEX registry')
  const observations = []
  for (const dex of dexes) {
    const requestedAt = new Date().toISOString()
    const result = await post(key, '/info', { type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) })
    const receivedAt = new Date().toISOString()
    if (
      !Array.isArray(result) ||
      !Array.isArray(result[0]?.universe) ||
      !Array.isArray(result[1]) ||
      result[0].universe.length !== result[1].length
    )
      throw new Error('Unmatched market registry for ' + dex)
    observations.push({ dex, requestedAt, receivedAt, universe: result[0].universe, contexts: result[1] })
  }
  return observations
}
export async function alchemyChain(key: string) {
  const data = await post(key, '', { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })
  if (data.result !== '0x3e7') throw new Error('Expected HyperEVM mainnet chain ID 999')
  return 999
}
export interface FillBlock {
  block: number
  time: number
  seq: number
  fills: [string, Record<string, unknown>][]
}
export interface StreamGap {
  fromBlock: number
  toBlock: number
}
export function parseFillMessage(frame: Record<string, unknown>, nextSeq: number, coins: string[]) {
  if (frame.channel !== 'allFills' || frame.subscriptionId !== 'exposure-fills' || frame.seq !== nextSeq)
    throw new Error('Unexpected sequence or subscription. Resume from the last persisted block.')
  if (frame.gap) {
    const g = frame.gap as StreamGap
    if (
      !Number.isSafeInteger(g.fromBlock) ||
      !Number.isSafeInteger(g.toBlock) ||
      g.fromBlock < 0 ||
      g.toBlock < g.fromBlock
    )
      throw new Error('Invalid replay gap')
    return { gap: g } as const
  }
  const d = frame.data as { blockNumber: number; blockTime: number; fills: FillBlock['fills'] }
  if (
    !d ||
    !Number.isSafeInteger(d.blockNumber) ||
    !Number.isSafeInteger(d.blockTime) ||
    !Array.isArray(d.fills)
  )
    throw new Error('Invalid Alchemy fill block')
  for (const leg of d.fills) {
    if (
      !Array.isArray(leg) ||
      leg.length !== 2 ||
      !/^0x[0-9a-f]{40}$/i.test(leg[0]) ||
      !leg[1] ||
      typeof leg[1].coin !== 'string' ||
      (coins.length && !coins.includes(leg[1].coin)) ||
      !Number.isSafeInteger(leg[1].tid)
    )
      throw new Error('Malformed or out-of-scope fill leg')
  }
  return { data: { block: d.blockNumber, time: d.blockTime, fills: d.fills, seq: nextSeq } } as const
}
export interface StreamHandlers {
  fromBlock?: number
  coins: string[]
  signal: AbortSignal
  limit?: number
  onBlock: (block: FillBlock) => Promise<void>
  onGap: (gap: StreamGap) => Promise<void>
}
export function readAlchemyFills(key: string, options: StreamHandlers): Promise<number> {
  if (options.signal.aborted) return Promise.resolve(0)
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint(alchemyStreamSource, key), {
      handshakeTimeout: 10000,
      maxPayload: 16 * 1024 * 1024,
      followRedirects: false,
    })
    let next = 1,
      blocks = 0,
      ack = false,
      ending = false,
      queued = 0
    let pending = Promise.resolve()
    const timeout = setTimeout(
      () => finish(new Error('Alchemy did not acknowledge the fill subscription')),
      15000,
    )
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.ping()
    }, 30000)
    const abort = () => finish()
    function finish(reason?: Error) {
      if (ending) return
      ending = true
      clearTimeout(timeout)
      clearInterval(ping)
      options.signal.removeEventListener('abort', abort)
      ws.terminate()
      pending.then(() => (reason ? reject(reason) : resolve(blocks)), reject)
    }
    options.signal.addEventListener('abort', abort, { once: true })
    ws.on('unexpected-response', (_req, res) => {
      res.resume()
      finish(new Error('Alchemy WebSocket handshake returned HTTP ' + res.statusCode))
    })
    ws.on('error', () => finish(new Error('Alchemy WebSocket transport failed')))
    ws.on('close', (code) => finish(new Error('Alchemy WebSocket closed with code ' + code)))
    ws.on('message', (raw) => {
      if (ending) return
      if (++queued > 250) {
        finish(new Error('Stream processing queue full. Resume from the saved cursor.'))
        return
      }
      pending = pending.then(async () => {
        queued--
        if (options.limit && blocks >= options.limit) return
        const frame = JSON.parse(raw.toString())
        if (frame.error)
          throw new Error(
            'Alchemy subscription error: ' + String(frame.error.code ?? 'unknown').replace(/[^a-z_]/gi, ''),
          )
        if (frame.channel === 'connected') {
          ws.send(
            JSON.stringify({
              method: 'subscribe',
              subscriptionId: 'exposure-fills',
              subscription: {
                type: 'allFills',
                ...(options.coins.length ? { coins: options.coins } : {}),
                ...(options.fromBlock !== undefined ? { fromBlock: options.fromBlock } : {}),
              },
            }),
          )
          return
        }
        if (frame.channel === 'subscriptionResponse') {
          const s = frame.data?.subscription
          if (
            s?.type !== 'allFills' ||
            JSON.stringify([...(s.coins ?? [])].sort()) !== JSON.stringify([...options.coins].sort())
          )
            throw new Error('Acknowledged subscription differs from requested filters')
          ack = true
          clearTimeout(timeout)
          return
        }
        if (!ack) throw new Error('Fill frame preceded acknowledgement')
        const result = parseFillMessage(frame, next++, options.coins)
        if (result.gap) {
          await options.onGap(result.gap)
          return
        }
        await options.onBlock(result.data)
        blocks++
        if (options.limit && blocks >= options.limit) queueMicrotask(() => finish())
      })
      pending.catch((err) => finish(err))
    })
  })
}
