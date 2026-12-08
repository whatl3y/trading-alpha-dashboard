import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  archiveFooter,
  archiveSlot,
  inspectListing,
  inventoryDatasets,
  listArchive,
  ranges,
} from './inventory'
const fills = inventoryDatasets.find((d) => d.name === 'hl-fills')!
const pref = fills.prefix
const key = (name: string) => pref + 'date=2025-05-25/' + name + '.parquet'
const entry = (name: string, size: number) =>
  '<Contents><Key>' +
  key(name) +
  '</Key><Size>' +
  size +
  '</Size><ETag>&quot;abc&quot;</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>'
function page(rows: string[], next = '') {
  return (
    '<ListBucketResult><Prefix>' +
    pref +
    '</Prefix><KeyCount>' +
    rows.length +
    '</KeyCount><IsTruncated>' +
    Boolean(next) +
    '</IsTruncated>' +
    (next ? '<NextContinuationToken>' + next + '</NextContinuationToken>' : '') +
    rows.join('') +
    '</ListBucketResult>'
  )
}
test('full S3 pagination classifies file variants, missing intervals and repeated keys', async () => {
  let requests = 0
  const listing = await listArchive(fills, async (u) => {
    const url = new URL(String(u))
    assert.equal(url.searchParams.get('prefix'), pref)
    if (requests++ === 0)
      return new Response(page([entry('node_fills-14', 120000), entry('node_fills-15', 130000)], 'a&amp;b'))
    assert.equal(url.searchParams.get('continuation-token'), 'a&b')
    return new Response(
      page([
        entry('node_fills-15', 130000),
        entry('node_fills_by_block-15', 150000),
        entry('node_fills_by_block-18', 5000),
      ]),
    )
  })
  const { summary, candidates } = inspectListing(fills, listing)
  assert.equal(summary.pages, 2)
  assert.equal(summary.expectedSlots, 5)
  assert.equal(summary.observedObjects, 4)
  assert.equal(summary.presentSlots, 3)
  assert.deepEqual(summary.missing, [
    { first: '2025-05-25T16:00:00.000Z', last: '2025-05-25T17:00:00.000Z', count: 2 },
  ])
  assert.equal(summary.overlaps.length, 1)
  assert.deepEqual(summary.repeatedKeys, [key('node_fills-15')])
  assert.equal(summary.compressedBytes, 405000)
  assert.equal(candidates.length, 4)
  assert.deepEqual(ranges([], 86400000), [])
  assert.throws(() => archiveSlot(fills, key('node_fills-24')), /Invalid archive partition/)
  await assert.rejects(
    listArchive(fills, async () => new Response(page([], 'same'))),
    /repeated continuation/,
  )
  await assert.rejects(
    listArchive(fills, async () => new Response('<html></html>')),
    /Incomplete/,
  )
})
test('metadata ranges remain ETag-bound and valid empty Parquet records zero rows', async () => {
  const buffer = Buffer.from(
    'UEFSMRUCGSw1ABgNZHVja2RiX3NjaGVtYRUCABUCJQIYAW4lIgAWABkMKChEdWNrREIgdmVyc2lvbiB2Mi4wLjEgKGJ1aWxkIDhkNzgxMTRlOTApGRwcAAAAVgAAAFBBUjE=',
    'base64',
  )
  const e = { key: key('node_fills-14'), bytes: buffer.length, etag: '"opaque"' }
  const proof = await archiveFooter(e, async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('if-match'), e.etag)
    return new Response(buffer, {
      status: 206,
      headers: { 'content-range': 'bytes 0-' + (buffer.length - 1) + '/' + buffer.length },
    })
  })
  assert.equal(proof.rows, '0')
  assert.match(proof.schemaSha256, /^[a-f0-9]{64}$/)
  await assert.rejects(
    archiveFooter(e, async () => new Response(buffer)),
    /Invalid HTTP footer range/,
  )
})
