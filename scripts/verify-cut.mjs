import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
const { values } = parseArgs({
  options: { snapshot: { type: 'string' }, url: { type: 'string', default: 'http://127.0.0.1:4110' } },
})
if (!values.snapshot) throw new Error('Supply --snapshot for the exchange cut to reproduce')
async function load(path, params = {}) {
  const url = new URL(path, values.url)
  url.search = new URLSearchParams({ snapshot: values.snapshot, ...params }).toString()
  const res = await fetch(url)
  if (!res.ok) throw new Error('HTTP ' + res.status + ' on ' + path)
  return res.json()
}
// Sum the decimal strings exactly, including values smaller than one cent.
const scale = 80
function units(s) {
  assert.match(s, /^-?\d+(\.\d+)?$/)
  const [whole, fraction = ''] = s.replace('-', '').split('.')
  assert.ok(fraction.length <= scale)
  return (s.startsWith('-') ? -1n : 1n) * BigInt(whole + fraction.padEnd(scale, '0'))
}
const overview = await load('/v1/overview')
assert.equal(overview.snapshot.source, 'exchange')
const keys = ['longUsd', 'shortUsd', 'grossUsd', 'netUsd']
const totals = Object.fromEntries(keys.map((k) => [k, 0n]))
const identities = new Set()
let cursor,
  positions = 0
do {
  const d = await load('/v1/wallets', { limit: '100', ...(cursor ? { cursor } : {}) })
  assert.equal(d.snapshot.id, overview.snapshot.id)
  for (const r of d.wallets) {
    assert.ok(!identities.has(r.id), 'Repeated wallet ' + r.id)
    identities.add(r.id)
    positions += r.openPositions
    for (const k of keys) totals[k] += units(r[k])
  }
  cursor = d.nextCursor
  if (!cursor) assert.equal(identities.size, d.total)
} while (cursor)
for (const k of keys) assert.equal(totals[k], units(overview.totals[k]))
const parts = await Promise.all(
  (overview.snapshot.sourceCuts ?? []).map((c) => load('/v1/overview', { snapshot: c.snapshotId })),
)
for (const k of keys)
  if (parts.length)
    assert.equal(
      parts.reduce((v, p) => v + units(p.totals[k]), 0n),
      totals[k],
    )
console.log(
  JSON.stringify(
    {
      snapshot: overview.snapshot.id,
      asOf: overview.snapshot.asOf,
      sourceBooks: parts.length,
      wallets: identities.size,
      positions,
      totals: overview.totals,
      venues: overview.venues,
    },
    null,
    2,
  ),
)
