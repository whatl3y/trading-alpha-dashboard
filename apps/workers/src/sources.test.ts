import assert from 'node:assert/strict'
import test from 'node:test'
import { captureHyperliquid, fundingKey, scanFundingHours, utcHour } from '@exposure/adapters'
import { runSources } from './sources'

test('UTC boundaries reject rolled-over dates and partial hours', () => {
  assert.throws(() => utcHour('2026-02-31T12:00:00Z'))
  assert.throws(() => utcHour('2026-12-01T04:30:00Z'))
  assert.equal(utcHour('2026-11-28T08:00:00Z'), utcHour('2026-11-28T08:00:00.000Z'))
})

test('scan distinguishes a missing object and a valid Parquet footer containing zero rows', async () => {
  const start = utcHour('2026-11-28T08:00:00Z')
  const key = fundingKey(start + 3_600_000)
  // DuckDB COPY (SELECT 1::INTEGER n WHERE false) TO ... (FORMAT PARQUET)
  const buffer = Buffer.from(
    'UEFSMRUCGSw1ABgNZHVja2RiX3NjaGVtYRUCABUCJQIYAW4lIgAWABkMKChEdWNrREIgdmVyc2lvbiB2Mi4wLjEgKGJ1aWxkIDhkNzgxMTRlOTApGRwcAAAAVgAAAFBBUjE=',
    'base64',
  )
  const xml =
    '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>' +
    key +
    '</Key><ETag>&quot;mocktag&quot;</ETag><Size>' +
    buffer.length +
    '</Size></Contents></ListBucketResult>'
  const reads: string[] = []
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.searchParams.has('list-type')) return new Response(xml)
    assert.equal(url.pathname, '/' + key)
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('if-match'), '"mocktag"')
    const range = headers.get('range')!
    reads.push(range)
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(range)!
    return new Response(buffer.subarray(+a, +b + 1), {
      status: 206,
      headers: { 'content-range': 'bytes ' + a + '-' + b + '/' + buffer.length },
    })
  }
  const rows = await scanFundingHours(start, start + 2 * 3_600_000, request)
  assert.deepEqual(
    rows.map((h) => [h.state, h.rows]),
    [
      ['missing', null],
      ['empty', '0'],
    ],
  )
  assert.ok(reads.length > 0)
})

test('capture rejects unapproved sources before fetching anything', async () => {
  let requests = 0
  await assert.rejects(
    () =>
      captureHyperliquid(
        {},
        async () => ({ bytes: 0, sha256: '' }),
        async () => {
          requests++
          return new Response('[]')
        },
      ),
    /owner approval/,
  )
  assert.equal(requests, 0)
  await assert.rejects(() => runSources(['capture']), /approval/)
})

test('capture stores individual source timestamps and keeps null marks uncovered', async () => {
  const info = 'https://api.hyperliquid.xyz/info'
  const leaderboard = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard'
  const result = await captureHyperliquid(
    {
      deployment: 'hyperliquid:all-perps',
      decision: 'approved',
      approvedBy: 'test only',
      approvedAt: '2025-01-01T00:00:00Z',
      purposes: ['collect', 'retain'],
      sources: [info, leaderboard],
    },
    async (object) => ({ bytes: object.bytes.length, sha256: 'mock' }),
    async (input, init) => {
      if (String(input) === leaderboard) return Response.json({ leaderboardRows: [] })
      const payload = JSON.parse(String(init?.body))
      if (payload.type === 'perpDexs') return Response.json([null, { name: 'xyz' }])
      const name = payload.dex ? 'xyz:XYZ100' : 'ETH'
      return Response.json([
        { universe: [{ name }] },
        [{ markPx: payload.dex ? null : '2500', openInterest: '100' }],
      ])
    },
  )
  assert.equal(result.objects.length, 4)
  assert.equal(result.marks[0].mark, '2500')
  assert.equal(result.marks[1].market, 'xyz:XYZ100')
  assert.equal(result.marks[1].mark, null)
  for (const object of result.objects) assert.ok(object.receivedAt >= object.requestedAt)
})
