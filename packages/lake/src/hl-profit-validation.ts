import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Decimal } from 'decimal.js'
import { DAY, HOUR, usingProfitDb } from './hl-profit-io'

export const horizons = [1, 4, 8, 24, 168] as const
export type Horizon = (typeof horizons)[number]
export type ValidationPhase = 'training' | 'holdout'
export const variantIds = [
  'v1',
  'marked',
  '90d',
  'since-floor',
  'ex-turnover',
  'fixed100',
  'fixed500',
  'capped',
  'headcount',
  'crypto-only',
  'hip3-only',
] as const
export type Variant = (typeof variantIds)[number]
export interface Registration {
  schema: 'hl-cohort-registration/v1'
  cohortId: 'hyperliquid-profit'
  from: number
  split: number
  until: number
  registeredAt: string
  variants: Variant[]
  panels: Record<ValidationPhase, string>
  basis: 'historical-replay' | 'as-published'
  source: string
  panelMethodDigest: string
}
const hex = /^[a-f0-9]{64}$/
export const hash = (v: string) => createHash('sha256').update(v).digest('hex')
export function register(
  config: Omit<Registration, 'schema' | 'cohortId' | 'split' | 'registeredAt'>,
  timestamp = new Date().toISOString(),
): Registration {
  const { from, until, panels, variants } = config
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(until) ||
    from % DAY ||
    until % DAY ||
    until - from < 2 * DAY ||
    !hex.test(panels.training) ||
    !hex.test(panels.holdout) ||
    panels.training === panels.holdout ||
    !hex.test(config.panelMethodDigest) ||
    !config.source ||
    !variants.includes('v1') ||
    new Set(variants).size !== variants.length ||
    variants.some((v) => !variantIds.includes(v)) ||
    !['as-published', 'historical-replay'].includes(config.basis)
  )
    throw new Error('Invalid registration, panel digests, variants or UTC-day bounds')
  return {
    ...config,
    schema: 'hl-cohort-registration/v1',
    cohortId: 'hyperliquid-profit',
    split: from + Math.floor(((until - from) / DAY) * 0.6) * DAY,
    registeredAt: timestamp,
  }
}
export interface PricePoint {
  ms: number
  usd: string
}
export interface PanelRow {
  cutoff: number
  asset: string
  sourceCutoff: number
  availableAt?: number
  qualified: boolean
  completeForwardHistory: boolean
  oneSideOiUsd: string
  entry: PricePoint | null
  exits: Partial<Record<Horizon, PricePoint | null>>
  readings: Partial<Record<Variant, { longUsd: string; shortUsd: string }>>
  random: { longUsd: string; shortUsd: string } | null
}
export function randomDecile(eligible: string[], utcDay: number) {
  if (utcDay % DAY || new Set(eligible).size !== eligible.length)
    throw new Error('Invalid eligible set or membership day')
  if (eligible.length < 10) return []
  return eligible
    .map((id) => ({ id, rank: hash('hl-cohort-control-v1/' + utcDay + '/' + id) }))
    .sort((a, b) => a.rank.localeCompare(b.rank) || a.id.localeCompare(b.id))
    .slice(0, Math.ceil(eligible.length / 10))
    .map((x) => x.id)
}
const D = Decimal.clone({ precision: 64 })
function reading(value: PanelRow['random']) {
  if (!value) return null
  const l = new D(value.longUsd),
    s = new D(value.shortUsd)
  if (!l.isFinite() || !s.isFinite() || l.lt(0) || s.lt(0)) throw new Error('Invalid cohort exposure')
  return { share: l.plus(s).isZero() ? null : l.div(l.plus(s)).toNumber(), sign: l.cmp(s) }
}
function price(p: PricePoint | null | undefined, target: number) {
  if (!p) return null
  const x = new D(p.usd)
  if (!Number.isSafeInteger(p.ms) || p.ms > target || p.ms < target - 300000 || !x.isFinite() || x.lte(0))
    throw new Error('Price outside the five-minute trailing window or invalid price')
  return x
}
function ranks(x: number[]) {
  const ids = x.map((_, i) => i).sort((a, b) => x[a] - x[b])
  const out: number[] = []
  for (let i = 0; i < ids.length;) {
    let j = i + 1
    while (j < ids.length && x[ids[j]] === x[ids[i]]) j++
    for (let k = i; k < j; k++) out[ids[k]] = (i + j - 1) / 2
    i = j
  }
  return out
}
export function spearman(x: number[], y: number[]) {
  if (x.length !== y.length || x.length < 3) return null
  const a = ranks(x),
    b = ranks(y),
    mean = (x.length - 1) / 2
  let ab = 0,
    aa = 0,
    bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - mean) * (b[i] - mean)
    aa += (a[i] - mean) ** 2
    bb += (b[i] - mean) ** 2
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : null
}
interface Obs {
  t: number
  v: number
}
function hac(values: Obs[], hours: number) {
  const n = values.length,
    days = new Set(values.map((o) => Math.floor(o.t / DAY))).size
  if (!n) return { hours: n, days, mean: null, t: null }
  const m = values.reduce((s, o) => s + o.v, 0) / n,
    centered = new Map(values.map((o) => [o.t, o.v - m]))
  let sum = 0
  for (const [t, x] of centered) {
    sum += x * x
    for (let k = 1; k < hours; k++) {
      const lag = centered.get(t - k * HOUR)
      if (lag !== undefined) sum += 2 * (1 - k / hours) * x * lag
    }
  }
  return { hours: n, days, mean: m, t: sum > 0 && days >= 30 ? m / (Math.sqrt(sum) / n) : null }
}
function bootstrap(values: Obs[]) {
  const n = values.length,
    byDay = new Map<number, { sum: number; n: number }>()
  for (const o of values) {
    const day = Math.floor(o.t / DAY)
    const g = byDay.get(day) ?? { sum: 0, n: 0 }
    g.sum += o.v
    g.n++
    byDay.set(day, g)
  }
  const days = byDay.size,
    mean = n ? values.reduce((s, o) => s + o.v, 0) / n : null
  const blocks: { sum: number; n: number }[] = []
  for (const d of byDay.keys()) {
    let sum = 0,
      count = 0
    for (let j = 0; j < 7; j++) {
      const day = byDay.get(d + j)
      if (!day) {
        count = 0
        break
      }
      sum += day.sum
      count += day.n
    }
    if (count) blocks.push({ sum, n: count })
  }
  if (days < 56 || blocks.length < 8) return { hours: n, days, mean, lower99: null, upper99: null }
  let state = 0x5ca1ab1e
  const draw = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
  const samples: number[] = []
  for (let b = 0; b < 2000; b++) {
    let sum = 0,
      count = 0
    for (let i = 0; i < Math.ceil(days / 7); i++) {
      const block = blocks[Math.floor(draw() * blocks.length)]
      sum += block.sum
      count += block.n
    }
    samples.push(sum / count)
  }
  samples.sort((a, b) => a - b)
  return { hours: n, days, mean, lower99: samples[9], upper99: samples[1989] }
}
interface Bucket {
  asset: string
  share: number | null
  ret: number
  direction: number | null
}
export async function evaluatePanel(
  registry: Registration,
  phase: ValidationPhase,
  variants: Variant[],
  file: string,
) {
  if (
    !variants.includes('v1') ||
    variants.some((v) => !registry.variants.includes(v)) ||
    new Set(variants).size !== variants.length ||
    (phase === 'holdout' && variants.length > 3)
  )
    throw new Error('Unregistered variant selection')
  const from = phase === 'training' ? registry.from : registry.split,
    until = phase === 'training' ? registry.split : registry.until
  const contentHash = createHash('sha256')
  const metrics = new Map<string, { ranks: Obs[]; direction: Obs[] }>(),
    buckets = new Map<string, Bucket[]>()
  let observedHours = 0,
    previous = -Infinity,
    assets = new Set<string>(),
    read = 0,
    unqualified = 0,
    late = 0,
    illiquid = 0,
    unpriced = 0,
    trimmed = 0,
    missingReading = 0
  function finish() {
    for (const [key, items] of buckets) {
      const m = metrics.get(key) ?? { ranks: [], direction: [] }
      const ranked = items.filter((i) => i.share !== null)
      const rank = spearman(
        ranked.map((i) => i.share!),
        ranked.map((i) => i.ret),
      )
      if (rank !== null) m.ranks.push({ t: previous, v: rank })
      const pair = items.filter((i) => (i.asset === 'BTC' || i.asset === 'ETH') && i.direction !== null)
      if (pair.length === 2)
        m.direction.push({ t: previous, v: (pair[0].direction! + pair[1].direction!) / 2 })
      metrics.set(key, m)
    }
    buckets.clear()
  }
  const stream = createReadStream(file)
  stream.on('data', (chunk) => contentHash.update(chunk))
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line.trim()) continue
      const row = JSON.parse(line) as PanelRow
      read++
      if (
        !Number.isSafeInteger(row.cutoff) ||
        row.cutoff % HOUR ||
        row.cutoff < from ||
        row.cutoff >= until ||
        row.cutoff < previous ||
        !row.asset ||
        row.sourceCutoff !== row.cutoff
      )
        throw new Error('Unsorted, noncanonical or future-looking panel row')
      if (row.cutoff !== previous) {
        finish()
        observedHours++
        previous = row.cutoff
        assets = new Set()
      }
      if (assets.has(row.asset)) throw new Error('Duplicate asset in observation hour')
      assets.add(row.asset)
      if (row.qualified !== true || row.completeForwardHistory !== true) {
        unqualified++
        continue
      }
      const entryTarget = row.cutoff + 15 * 60000
      if (
        registry.basis === 'as-published' &&
        (!Number.isSafeInteger(row.availableAt) ||
          row.availableAt! < row.cutoff ||
          row.availableAt! > entryTarget)
      ) {
        late++
        continue
      }
      const oi = new D(row.oneSideOiUsd)
      if (!oi.isFinite() || oi.lt(0)) throw new Error('Invalid OI')
      if (oi.lt(5000000)) {
        illiquid++
        continue
      }
      const entry = price(row.entry, entryTarget),
        control = reading(row.random)
      for (const h of horizons) {
        const target = entryTarget + h * HOUR
        if (target >= until) {
          trimmed++
          continue
        }
        const end = price(row.exits[h], target)
        if (!end || !entry) {
          unpriced++
          continue
        }
        const ret = end.div(entry).minus(1).toNumber()
        for (const v of variants) {
          const value = reading(row.readings[v] ?? null)
          if (!value) {
            missingReading++
            continue
          }
          const k = v + '/' + h,
            items = buckets.get(k) ?? []
          items.push({
            asset: row.asset,
            share: value.share,
            ret,
            direction: control ? (value.sign - control.sign) * ret : null,
          })
          buckets.set(k, items)
        }
      }
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  finish()
  const panelSha256 = contentHash.digest('hex')
  if (panelSha256 !== registry.panels[phase]) throw new Error('Panel does not match the precommitted digest')
  const missingPanelHours = (until - from) / HOUR - observedHours
  const results = variants.map((id) => {
    const horizonsTested = horizons.map((hours) => {
      const m = metrics.get(id + '/' + hours) ?? { ranks: [], direction: [] }
      return { hours, assetSelection: hac(m.ranks, hours), marketDirection: bootstrap(m.direction) }
    })
    const primary = horizonsTested.find((h) => h.hours === 4)!
    const asset = primary.assetSelection,
      market = primary.marketDirection
    return {
      id,
      horizons: horizonsTested,
      decision: {
        assetSelection:
          phase === 'training'
            ? 'training'
            : asset.t === null || missingPanelHours > 0
              ? 'insufficient'
              : asset.mean! >= 0.03 && asset.t >= 3
                ? 'pass'
                : 'fail',
        marketDirection:
          phase === 'training'
            ? 'training'
            : market.lower99 === null || missingPanelHours > 0
              ? 'insufficient'
              : market.lower99 > 0
                ? 'pass'
                : 'fail',
      },
    }
  })
  return {
    schema: 'hl-cohort-track-record/v1' as const,
    cohortId: registry.cohortId,
    registrationSha256: hash(JSON.stringify(registry)),
    phase,
    basis: registry.basis,
    source: registry.source,
    panelSha256,
    from: new Date(from).toISOString(),
    until: new Date(until).toISOString(),
    primaryHorizonHours: 4,
    variants: results,
    counts: {
      observedPanelHours: observedHours,
      missingPanelHours,
      assetHoursRead: read,
      unqualifiedAssetHours: unqualified,
      lateAssetHours: late,
      illiquidAssetHours: illiquid,
      unpricedHorizonRows: unpriced,
      purgedHorizonRows: trimmed,
      missingVariantReadings: missingReading,
    },
    limitations: [
      registry.basis === 'historical-replay'
        ? 'Historical reconstruction assumes a 15-minute publication delay.'
        : 'Only signals published by the 15-minute entry target are included.',
      'Input exposures, eligible controls, liquidity and coverage come from the committed panel producer. Returns exclude slippage, fees and financing.',
    ],
  }
}
export type TrackRecordReport = Awaited<ReturnType<typeof evaluatePanel>>

// A block can have simultaneous executions with different prices. Without native order their last price is ambiguous.
export async function archivePrices(file: string, target: number, assets: string[]) {
  return usingProfitDb(async (db) => {
    const result = await db.runAndReadAll(
      `WITH x AS (SELECT coin asset, epoch_ms(block_time) ms,block_number height,px
      FROM read_parquet($file) WHERE coin IN (SELECT unnest(from_json($assets,'["VARCHAR"]')))
      AND epoch_ms(block_time) BETWEEN $lo AND $hi), recent AS (SELECT * FROM x QUALIFY dense_rank() OVER (PARTITION BY asset ORDER BY ms DESC,height DESC)=1)
      SELECT asset,max(ms) ms,min(px)::VARCHAR px FROM recent GROUP BY asset HAVING min(px)=max(px) AND min(px)>0 ORDER BY asset`,
      { file, assets: JSON.stringify(assets), lo: BigInt(target - 300000), hi: BigInt(target) },
    )
    return Object.fromEntries(
      result
        .getRowObjectsJson()
        .map((r) => [String(r.asset), { ms: Number(r.ms), usd: new D(String(r.px)).toFixed() }]),
    ) as Record<string, PricePoint>
  })
}
