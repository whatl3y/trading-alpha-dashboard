const infoUrl = 'https://api.hyperliquid.xyz/info'
const leaderboardUrl = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'

export interface CaptureApproval {
  deployment: 'hyperliquid:all-perps'
  decision: 'approved'
  approvedBy: string
  approvedAt: string
  purposes: string[]
  sources: string[]
}

export function requireCaptureApproval(value: unknown): asserts value is CaptureApproval {
  if (!value || typeof value !== 'object') throw new Error('An owner approval record is required')
  const a = value as Partial<CaptureApproval>
  if (
    a.deployment !== 'hyperliquid:all-perps' ||
    a.decision !== 'approved' ||
    typeof a.approvedBy !== 'string' ||
    a.approvedBy.trim().length === 0 ||
    typeof a.approvedAt !== 'string' ||
    !Number.isFinite(Date.parse(a.approvedAt)) ||
    Date.parse(a.approvedAt) > Date.now() ||
    !Array.isArray(a.purposes) ||
    !['collect', 'retain'].every((p) => a.purposes!.includes(p)) ||
    !Array.isArray(a.sources) ||
    ![infoUrl, leaderboardUrl].every((s) => a.sources!.includes(s))
  ) {
    throw new Error(
      'Record owner approval for both Hyperliquid sources, collection, and retention before capture',
    )
  }
}

export interface CaptureObject {
  url: string
  label: string
  requestedAt: string
  receivedAt: string
  bytes: Uint8Array
}
export interface CaptureMark {
  dex: string
  market: string
  mark: string | null
  openInterest: string | null
  delisted: boolean
  observedAt: string
}
export interface CaptureRef {
  sha256: string
  bytes: number
}

export async function captureHyperliquid(
  approval: unknown,
  persist: (object: CaptureObject) => Promise<CaptureRef>,
  request: typeof fetch = fetch,
) {
  requireCaptureApproval(approval)
  const objects: {
    label: string
    url: string
    requestedAt: string
    receivedAt: string
    sha256: string
    bytes: number
  }[] = []
  const marks: CaptureMark[] = []
  async function capture(label: string, url: string, payload?: object) {
    const requestedAt = new Date().toISOString()
    const response = await request(url, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'content-type': 'application/json' } : {},
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(45_000),
    })
    if (!response.ok || !response.body)
      throw new Error('Hyperliquid ' + label + ' returned HTTP ' + response.status)
    const limit = 64 * 1024 * 1024
    if (Number(response.headers.get('content-length')) > limit)
      throw new Error(label + ' exceeds the capture size limit')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
          await reader.cancel()
          throw new Error(label + ' exceeds the capture size limit')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = Buffer.concat(chunks, size)
    const receivedAt = new Date().toISOString()
    const json: unknown = JSON.parse(bytes.toString('utf8'))
    const ref = await persist({ url, label, bytes, requestedAt, receivedAt })
    objects.push({ url, label, requestedAt, receivedAt, ...ref })
    return { json, receivedAt }
  }
  const registry = (await capture('perpDexs', infoUrl, { type: 'perpDexs' })).json
  if (!Array.isArray(registry) || !registry.includes(null)) throw new Error('Missing native DEX in perpDexs')
  const dexes = registry.map((item: unknown) => {
    if (item === null) return ''
    if (
      !item ||
      typeof item !== 'object' ||
      !('name' in item) ||
      typeof item.name !== 'string' ||
      !item.name
    ) {
      throw new Error('Invalid builder DEX in perpDexs')
    }
    return item.name
  })
  if (new Set(dexes).size !== dexes.length) throw new Error('Duplicate DEX in perpDexs')
  for (const dex of dexes) {
    const { json, receivedAt } = await capture('metaAndAssetCtxs/' + (dex || 'native'), infoUrl, {
      type: 'metaAndAssetCtxs',
      dex,
    })
    if (
      !Array.isArray(json) ||
      !Array.isArray(json[0]?.universe) ||
      !Array.isArray(json[1]) ||
      json[0].universe.length !== json[1].length
    ) {
      throw new Error('Universe and market contexts do not align for DEX ' + dex)
    }
    for (const [i, market] of json[0].universe.entries()) {
      if (typeof market.name !== 'string' || !market.name) throw new Error('Invalid market name')
      const context = json[1][i]
      const mark = decimalOrNull(context?.markPx)
      marks.push({
        dex,
        market: market.name,
        mark: mark && /[1-9]/.test(mark) ? mark : null,
        openInterest: decimalOrNull(context?.openInterest),
        delisted: market.isDelisted === true,
        observedAt: receivedAt,
      })
    }
  }
  const leaderboard = (await capture('leaderboard', leaderboardUrl)).json
  if (
    !leaderboard ||
    typeof leaderboard !== 'object' ||
    !('leaderboardRows' in leaderboard) ||
    !Array.isArray(leaderboard.leaderboardRows)
  ) {
    throw new Error('Unexpected public leaderboard schema')
  }
  return {
    source: 'hyperliquid-public',
    qualification: 'observations-only',
    approvedBy: approval.approvedBy,
    approvalDate: approval.approvedAt,
    objects,
    marks,
    leaderboardRows: leaderboard.leaderboardRows.length,
  }
}

function decimalOrNull(value: unknown) {
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? value : null
}
