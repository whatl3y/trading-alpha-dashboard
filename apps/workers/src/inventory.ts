import { mkdir, readFile, rename, writeFile, appendFile, truncate } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import {
  archiveFooter,
  archiveSlot,
  inspectListing,
  inventoryDatasets,
  listArchive,
  ranges,
  type Footer,
  type Listed,
} from '@exposure/adapters/inventory'
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: '.data/archive-inventory' },
    dataset: { type: 'string', multiple: true },
    'all-footers': { type: 'boolean', default: false },
    'list-only': { type: 'boolean', default: false },
    concurrency: { type: 'string', default: '8' },
  },
})
const concurrency = Number(values.concurrency)
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16)
  throw new Error('Choose concurrency in 1..16')
const wanted = values.dataset ?? inventoryDatasets.map((d) => d.name)
if (wanted.some((n) => !inventoryDatasets.some((d) => d.name === n)))
  throw new Error('Unknown archive dataset')
const root = values.out
await mkdir(root, { recursive: true })
async function atomic(name: string, value: unknown) {
  const full = path.join(root, name),
    tmp = full + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n')
  await rename(tmp, full)
}
function cacheId(row: { key: string; etag: string; bytes: number }) {
  return [row.key, row.etag, row.bytes].join('\t')
}
interface Proof extends Footer {
  key: string
  etag: string
  bytes: number
}
async function retry<T>(work: () => Promise<T>) {
  let last: unknown
  for (let n = 0; n < 3; n++) {
    try {
      return await work()
    } catch (e) {
      last = e
      if (n !== 2) await new Promise((r) => setTimeout(r, 200 * 2 ** n))
    }
  }
  throw last
}
const summaries = []
for (const ds of inventoryDatasets.filter((d) => wanted.includes(d.name))) {
  const listing = await retry(() => listArchive(ds))
  const listedAt = new Date().toISOString()
  await atomic(ds.name + '-listing.json', { listedAt, ...listing })
  const { summary, candidates, groups } = inspectListing(ds, listing, values['all-footers'])
  const cache = path.join(root, ds.name + '-footers.jsonl')
  let previous = ''
  try {
    previous = await readFile(cache, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const known = new Map<string, Proof>()
  if (previous && !previous.endsWith('\n')) {
    previous = previous.slice(0, previous.lastIndexOf('\n') + 1)
    await truncate(cache, Buffer.byteLength(previous))
  }
  for (const line of previous.trim().split('\n').filter(Boolean)) {
    const proof = JSON.parse(line) as Proof
    known.set(cacheId(proof), proof)
  }
  const errors: { key: string; reason: string }[] = []
  const pending = values['list-only'] ? [] : candidates.filter((e) => !known.has(cacheId(e)))
  for (let off = 0; off < pending.length; off += concurrency) {
    const block = await Promise.allSettled(
      pending.slice(off, off + concurrency).map(async (e: Listed) => ({
        key: e.key,
        etag: e.etag,
        bytes: e.bytes,
        ...(await retry(() => archiveFooter(e))),
      })),
    )
    const fresh: Proof[] = []
    for (const [i, r] of block.entries()) {
      if (r.status === 'fulfilled') {
        fresh.push(r.value)
        known.set(cacheId(r.value), r.value)
      } else errors.push({ key: pending[off + i].key, reason: String(r.reason) })
    }
    if (fresh.length) await appendFile(cache, fresh.map((v) => JSON.stringify(v) + '\n').join(''))
  }
  const inRange = [...groups].filter(([t]) => t >= Date.parse(ds.floor)).flatMap(([, a]) => a)
  const proofs = inRange.flatMap((e) => {
    const p = known.get(cacheId(e))
    return p ? [p] : []
  })
  const zeroFiles = listing.entries.filter((e) => known.get(cacheId(e))?.rows === '0').map((e) => e.key)
  const emptyTimes = [...groups]
    .filter(
      ([t, entries]) =>
        t >= Date.parse(ds.floor) && entries.every((e) => known.get(cacheId(e))?.rows === '0'),
    )
    .map(([t]) => t)
  const firstConfirmed = inRange
    .filter((e) => {
      const n = known.get(cacheId(e))?.rows
      return n != null && BigInt(n) > 0
    })
    .sort((a, b) => archiveSlot(ds, a.key)!.time - archiveSlot(ds, b.key)!.time)[0]
  const schemas = new Map<string, number>()
  for (const p of proofs) schemas.set(p.schemaSha256, (schemas.get(p.schemaSha256) ?? 0) + 1)
  const body = {
    ...summary,
    listedAt,
    footerPolicy:
      values['all-footers'] || ds.allFooters
        ? 'all'
        : 'at most 64 KiB, format edges and minima, floor, pre-floor and overlaps',
    candidates: candidates.length,
    footersChecked: proofs.length,
    coveredRows:
      proofs.length === inRange.length
        ? proofs.reduce((sum, p) => sum + BigInt(p.rows), 0n).toString()
        : null,
    firstConfirmedNonemptyKey: firstConfirmed?.key ?? null,
    empty: ranges(emptyTimes, ds.cadence),
    zeroFiles,
    schemas: Object.fromEntries(schemas),
    footerErrors: errors,
    unverifiedInWindow: inRange.length - proofs.length,
  }
  await atomic(ds.name + '-summary.json', body)
  summaries.push(body)
  console.log(
    JSON.stringify({
      dataset: ds.name,
      latest: body.latest,
      files: body.observedObjects,
      bytes: body.compressedBytes,
      pages: body.pages,
      footers: body.footersChecked,
      errors: errors.length,
      missing: body.missing.reduce((n, x) => n + x.count, 0),
      empty: body.empty.reduce((n, x) => n + x.count, 0),
      overlaps: body.overlaps.length,
    }),
  )
  if (errors.length || body.unknown.length) process.exitCode = 2
}
const reportName =
  summaries.length === inventoryDatasets.length
    ? 'inventory'
    : 'inventory-' + summaries.map((s) => s.dataset).join('-')
await atomic(reportName + '.json', summaries)
