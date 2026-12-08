import { createHash } from 'node:crypto'
import { parquetMetadataAsync } from 'hyparquet'
import { fundingRoot, HOUR, type ArchiveEntry } from './archive'
const day = 24 * HOUR
export interface Dataset {
  name: string
  prefix: string
  floor: string
  cadence: number
  format: RegExp
  allFooters: boolean
}
export const inventoryDatasets: Dataset[] = [
  {
    name: 'hl-fills',
    prefix: 'v1.1/hyperliquid/parquet/fills/',
    floor: '2025-05-25T14:00:00Z',
    cadence: HOUR,
    format: /^(node_fills(?:_by_block)?)-(\d{1,2})\.parquet$/,
    allFooters: false,
  },
  {
    name: 'hl-funding',
    prefix: 'v1.1/hyperliquid/parquet/funding_payments/',
    floor: '2025-09-27T10:00:00Z',
    cadence: HOUR,
    format: /^()(\d{1,2})\.parquet$/,
    allFooters: false,
  },
  {
    name: 'hl-marks',
    prefix: 'v1.1/hyperliquid/parquet/asset_ctxs/',
    floor: '2023-05-20T00:00:00Z',
    cadence: day,
    format: /^(data)\.parquet$/,
    allFooters: true,
  },
  ...(['core', 'robinhood'] as const).flatMap((n) =>
    (['trades', 'oi'] as const).map((k) => ({
      name: 'lighter-' + n + '-' + k,
      prefix: 'v1.1/lighter/' + n + '/mainnet/' + (k === 'oi' ? 'open_interest_hourly' : 'trades') + '/',
      floor: (n === 'core' ? '2025-01-17' : '2026-06-26') + 'T00:00:00Z',
      cadence: day,
      format: k === 'oi' ? /^(oi)\.parquet$/ : /^(trades)\.parquet$/,
      allFooters: true,
    })),
  ),
]
function unescapeXml(v: string) {
  return v
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}
function tag(xml: string, name: string) {
  const s = xml.match(new RegExp('<' + name + '>([^<]*)</' + name + '>'))?.[1]
  return s == null ? null : unescapeXml(s)
}
export interface Listed extends ArchiveEntry {
  lastModified: string
}
export async function listArchive(dataset: Dataset, request: typeof fetch = fetch) {
  const files = new Map<string, Listed>(),
    tokens = new Set<string>()
  const repeatedKeys: string[] = []
  let token: string | null = null,
    pages = 0
  do {
    const url = new URL(fundingRoot)
    url.search = new URLSearchParams({
      'list-type': '2',
      'max-keys': '1000',
      prefix: dataset.prefix,
      ...(token ? { 'continuation-token': token } : {}),
    }).toString()
    const res = await request(url, { signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error('Public S3 list failed with HTTP ' + res.status + ' for ' + dataset.name)
    const xml = await res.text()
    const rows = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((m) => m[1])
    const truncated = tag(xml, 'IsTruncated')
    if (
      !xml.includes('<ListBucketResult') ||
      tag(xml, 'Prefix') !== dataset.prefix ||
      tag(xml, 'KeyCount') !== String(rows.length) ||
      !['false', 'true'].includes(truncated ?? '')
    )
      throw new Error('Incomplete or unexpected S3 listing: ' + dataset.name)
    pages++
    for (const row of rows) {
      const key = tag(row, 'Key'),
        size = tag(row, 'Size'),
        etag = tag(row, 'ETag'),
        lastModified = tag(row, 'LastModified')
      if (
        !key?.startsWith(dataset.prefix) ||
        size == null ||
        !/^\d+$/.test(size) ||
        !Number.isSafeInteger(Number(size)) ||
        !etag ||
        !lastModified
      )
        throw new Error('Invalid S3 object metadata')
      const entry = { key, bytes: Number(size), etag, lastModified }
      const existing = files.get(key)
      if (existing) {
        if (existing.etag !== etag || existing.bytes !== entry.bytes)
          throw new Error('Object changed during listing: ' + key)
        repeatedKeys.push(key)
      }
      files.set(key, entry)
    }
    token = truncated === 'true' ? tag(xml, 'NextContinuationToken') : null
    if (truncated === 'true' && (!token || tokens.has(token)))
      throw new Error('Missing or repeated continuation token for ' + dataset.name)
    if (token) tokens.add(token)
  } while (token)
  return {
    pages,
    repeatedKeys,
    entries: Array.from(files.values()).sort((a, b) => a.key.localeCompare(b.key, 'en')),
  }
}
export function archiveSlot(dataset: Dataset, key: string) {
  const path = key.slice(dataset.prefix.length)
  const parts = /^date=(\d{4}-\d{2}-\d{2})\/([^/]+)$/.exec(path)
  if (!parts) return null
  const fmt = dataset.format.exec(parts[2])
  if (!fmt) return null
  const hh = Number(fmt[2] ?? 0),
    date = Date.parse(parts[1] + 'T00:00:00Z')
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== parts[1] || hh >= 24)
    throw new Error('Invalid archive partition ' + key)
  return { time: date + hh * HOUR, format: fmt[1] || 'hour' }
}
export function ranges(times: number[], step: number) {
  const data: { first: string; last: string; count: number }[] = []
  let prev: number | null = null
  for (const time of [...new Set(times)].sort((a, b) => a - b)) {
    const iso = new Date(time).toISOString()
    if (prev != null && time - prev === step) {
      const row = data[data.length - 1]
      row.last = iso
      row.count++
    } else data.push({ first: iso, last: iso, count: 1 })
    prev = time
  }
  return data
}
export function inspectListing(
  dataset: Dataset,
  listing: Awaited<ReturnType<typeof listArchive>>,
  all = false,
) {
  const floor = Date.parse(dataset.floor),
    groups = new Map<number, Listed[]>()
  const formats = new Map<string, { objects: number; bytes: number; first: number; last: number }>(),
    unknown: Listed[] = []
  const edges = new Map<string, { first: Listed; last: Listed; smallest: Listed }>()
  let markers = 0
  const candidates = new Map<string, Listed>()
  for (const entry of listing.entries) {
    if (entry.bytes === 0 && entry.key.endsWith('/')) {
      markers++
      continue
    }
    const slot = archiveSlot(dataset, entry.key)
    if (!slot) {
      unknown.push(entry)
      continue
    }
    const { time, format } = slot
    const group = groups.get(time) ?? []
    group.push(entry)
    groups.set(time, group)
    const f = formats.get(format) ?? { objects: 0, bytes: 0, first: time, last: time }
    f.objects++
    f.bytes += entry.bytes
    f.first = Math.min(f.first, time)
    f.last = Math.max(f.last, time)
    formats.set(format, f)
    const edge = edges.get(format) ?? { first: entry, last: entry, smallest: entry }
    if (time === f.first) edge.first = entry
    if (time === f.last) edge.last = entry
    if (entry.bytes < edge.smallest.bytes) edge.smallest = entry
    edges.set(format, edge)
    if (all || dataset.allFooters || entry.bytes <= 65536 || time <= floor) candidates.set(entry.key, entry)
  }
  for (const set of edges.values()) for (const entry of Object.values(set)) candidates.set(entry.key, entry)
  const overlaps: { utc: string; keys: string[] }[] = [],
    absent: number[] = [],
    preFloor: string[] = []
  const latest = Math.max(...groups.keys())
  if (!Number.isFinite(latest) || latest < floor)
    throw new Error('No observed partitions at or after floor: ' + dataset.name)
  for (const [stamp, values] of groups) {
    if (stamp < floor) preFloor.push(...values.map((v) => v.key))
    if (values.length > 1) {
      overlaps.push({ utc: new Date(stamp).toISOString(), keys: values.map((v) => v.key) })
      for (const entry of values) candidates.set(entry.key, entry)
    }
  }
  for (let t = floor; t <= latest; t += dataset.cadence) if (!groups.has(t)) absent.push(t)
  const iso = (v: number) => new Date(v).toISOString()
  const covered = [...groups].filter(([t]) => t >= floor).flatMap(([, a]) => a)
  const hash = createHash('sha256')
  for (const v of listing.entries)
    hash.update(JSON.stringify([v.key, v.bytes, v.etag, v.lastModified]) + '\n')
  return {
    summary: {
      dataset: dataset.name,
      prefix: dataset.prefix,
      pages: listing.pages,
      listedKeys: listing.entries.length,
      uniqueManifestSha256: hash.digest('hex'),
      markers,
      unknown: unknown.map((e) => e.key),
      repeatedKeys: listing.repeatedKeys,
      preFloor: preFloor.sort(),
      floor: iso(floor),
      latest: iso(latest),
      expectedSlots: (latest - floor) / dataset.cadence + 1,
      presentSlots: [...groups.keys()].filter((t) => t >= floor).length,
      observedObjects: covered.length,
      compressedBytes: covered.reduce((n, x) => n + x.bytes, 0),
      missing: ranges(absent, dataset.cadence),
      overlaps,
      formats: [...formats].map(([format, f]) => ({ format, ...f, first: iso(f.first), last: iso(f.last) })),
    },
    candidates: [...candidates.values()],
    groups,
  }
}
export interface Footer {
  rows: string
  schemaSha256: string
  requests: number
  bytesRead: number
}
export async function archiveFooter(entry: ArchiveEntry, request: typeof fetch = fetch): Promise<Footer> {
  let requests = 0,
    bytesRead = 0
  const md = await parquetMetadataAsync(
    {
      byteLength: entry.bytes,
      async slice(start, end = entry.bytes) {
        if (start < 0 || end > entry.bytes || end <= start || end - start > 8 * 1024 ** 2)
          throw new Error('Unexpected footer range for ' + entry.key)
        const res = await request(fundingRoot + '/' + entry.key, {
          headers: { Range: 'bytes=' + start + '-' + (end - 1), 'If-Match': entry.etag },
          signal: AbortSignal.timeout(30000),
        })
        if (
          res.status !== 206 ||
          res.headers.get('content-range') !== 'bytes ' + start + '-' + (end - 1) + '/' + entry.bytes
        )
          throw new Error('Invalid HTTP footer range for ' + entry.key + ' (' + res.status + ')')
        const data = await res.arrayBuffer()
        if (data.byteLength !== end - start) throw new Error('Truncated footer response')
        requests++
        bytesRead += data.byteLength
        return data
      },
    },
    { initialFetchSize: 16384 },
  )
  return {
    rows: md.num_rows.toString(),
    schemaSha256: createHash('sha256')
      .update(JSON.stringify(md.schema, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)))
      .digest('hex'),
    requests,
    bytesRead,
  }
}
