import { parquetMetadataAsync } from 'hyparquet'

export const fundingRoot = 'https://aws-public-blockchain.s3.amazonaws.com'
export const fundingPrefix = 'v1.1/hyperliquid/parquet/funding_payments/'
export const HOUR = 3_600_000

export function utcHour(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:00:00(?:\.000)?Z$/.test(value)) {
    throw new Error('Use an ISO UTC hour, e.g. 2025-09-27T10:00:00Z')
  }
  const instant = Date.parse(value)
  if (
    !Number.isFinite(instant) ||
    new Date(instant).toISOString() !== value.replace(/(?:\.000)?Z$/, '.000Z')
  ) {
    throw new Error('Invalid UTC hour')
  }
  return instant
}

export function fundingKey(hour: number) {
  const iso = new Date(hour).toISOString()
  return fundingPrefix + 'date=' + iso.slice(0, 10) + '/' + iso.slice(11, 13) + '.parquet'
}

export type ArchiveEntry = { key: string; bytes: number; etag: string }

export async function listFundingDay(hour: number, request: typeof fetch = fetch) {
  const prefix = fundingKey(hour).split('/').slice(0, -1).join('/') + '/'
  const url = new URL(fundingRoot)
  url.search = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000', prefix }).toString()
  const response = await request(url, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error('S3 archive list returned HTTP ' + response.status)
  const xml = await response.text()
  if (!xml.includes('<ListBucketResult') || !xml.includes('<IsTruncated>false</IsTruncated>')) {
    throw new Error('Incomplete S3 day listing for ' + prefix)
  }
  const entries = new Map<string, ArchiveEntry>()
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = match[1].match(/<Key>([^<]+)<\/Key>/)?.[1]
    if (!key || !key.startsWith(prefix) || !/^\d\d\.parquet$/.test(key.slice(prefix.length))) continue
    const bytes = Number(match[1].match(/<Size>(\d+)<\/Size>/)?.[1])
    const etag = match[1].match(/<ETag>([^<]+)<\/ETag>/)?.[1].replace(/&quot;/g, '"')
    if (!Number.isSafeInteger(bytes) || bytes < 12 || !etag)
      throw new Error('Invalid S3 object metadata: ' + key)
    entries.set(key, { key, bytes, etag })
  }
  return entries
}

// Read only footer ranges and require their ETag to match the listing.
export async function fundingRowCount(entry: ArchiveEntry, request: typeof fetch = fetch): Promise<bigint> {
  const metadata = await parquetMetadataAsync({
    byteLength: entry.bytes,
    async slice(start, end = entry.bytes) {
      if (start < 0 || end > entry.bytes || end <= start || end - start > 8 * 1024 * 1024) {
        throw new Error('Unexpected Parquet footer range')
      }
      const response = await request(fundingRoot + '/' + entry.key, {
        headers: { Range: 'bytes=' + start + '-' + (end - 1), 'If-Match': entry.etag },
        signal: AbortSignal.timeout(30_000),
      })
      if (
        response.status !== 206 ||
        response.headers.get('content-range') !== 'bytes ' + start + '-' + (end - 1) + '/' + entry.bytes
      ) {
        throw new Error('S3 range mismatch for ' + entry.key + ' (HTTP ' + response.status + ')')
      }
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength !== end - start) throw new Error('Truncated Parquet footer range')
      return bytes
    },
  })
  return metadata.num_rows
}

export async function scanFundingHours(from: number, to: number, request: typeof fetch = fetch) {
  const span = (to - from) / HOUR
  if (!Number.isInteger(span) || span < 1 || span > 168)
    throw new Error('Scan 1 to 168 whole hours using an exclusive end')
  const rows: {
    cut: string
    key: string
    rows: string | null
    state: 'missing' | 'empty' | 'present'
    etag: string | null
  }[] = []
  let currentDay = ''
  let entries = new Map<string, ArchiveEntry>()
  for (let hour = from; hour < to; hour += HOUR) {
    const cut = new Date(hour).toISOString()
    if (cut.slice(0, 10) !== currentDay) {
      entries = await listFundingDay(hour, request)
      currentDay = cut.slice(0, 10)
    }
    const key = fundingKey(hour)
    const entry = entries.get(key)
    const count = entry ? await fundingRowCount(entry, request) : null
    rows.push({
      cut,
      key,
      rows: count?.toString() ?? null,
      state: count === null ? 'missing' : count === 0n ? 'empty' : 'present',
      etag: entry?.etag ?? null,
    })
  }
  return rows
}
