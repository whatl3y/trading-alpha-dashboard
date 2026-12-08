import assert from 'node:assert/strict'
import test from 'node:test'
import type { SnapshotData, Venue } from '@exposure/core'
import { combineCuts } from './combine'
const cutAt = '2026-06-26T23:00:00.000Z'
const owner = '0x' + 'b'.repeat(40)
function book(venue: Venue, id: string): SnapshotData {
  return {
    meta: {
      id: venue,
      coverageKey: venue + '/BTC',
      venues: [venue],
      asOf: cutAt,
      publishedAt: cutAt,
      state: 'certified',
      coverage: 'complete',
      source: 'exchange',
    },
    wallets: [{ id, address: id, label: '' }],
    positions: [
      {
        id: 'native',
        walletId: id,
        account: id,
        asset: 'BTC',
        venue,
        deployment: 'main',
        signedSize: '1.23',
        markUsd: '10.01',
        entryUsd: null,
      },
    ],
    profits: [{ walletId: id, venue, asset: 'BTC', netRealized30dUsd: null }],
    members: [],
  }
}
test('same-hour books conserve native legs and merge only links observable at the cutoff', () => {
  const hl = book('hyperliquid', owner),
    li = book('lighter', 'lighter:core:7'),
    gmx = book('gmx', owner)
  const link = {
    scope: li.meta.coverageKey!,
    accountId: 'lighter:core:7',
    wallet: owner,
    observedAt: cutAt,
    from: cutAt,
    to: null,
    evidence: 'creation-transaction:123',
  }
  const all = combineCuts([hl, li, gmx], [link], cutAt)
  assert.equal(all.positions.length, 3)
  assert.equal(all.wallets.length, 1)
  assert.equal(all.meta.coverage, 'partial')
  assert.equal(all.meta.id, combineCuts([gmx, li, hl], [link], cutAt).meta.id)
  const newer = { ...li, meta: { ...li.meta, id: 'later', methodologyVersion: 'v3' } }
  assert.notEqual(all.meta.coverageKey, combineCuts([hl, newer, gmx], [link], cutAt).meta.coverageKey)
  assert.equal(
    combineCuts([hl, newer, gmx], [link], cutAt).meta.sourceCuts?.find((c) => c.scope === li.meta.coverageKey)
      ?.methodologyVersion,
    'v3',
  )
  const duplicate = { ...link, evidence: 'independent transaction' }
  assert.equal(
    combineCuts([hl, li], [link, duplicate], cutAt).meta.id,
    combineCuts([li, hl], [duplicate, link], cutAt).meta.id,
  )
  assert.equal(
    combineCuts([hl, li], [{ ...link, observedAt: '2026-06-27T00:00:00Z' }], cutAt).wallets.length,
    2,
  )
  assert.equal(
    all.profits.every((p) => p.netRealized30dUsd === null),
    true,
  )
  assert.throws(() => combineCuts([hl, hl], [], cutAt), /distinct/)
  assert.throws(
    () => combineCuts([hl, { ...li, meta: { ...li.meta, asOf: '2026-06-27T00:00:00Z' } }], [], cutAt),
    /same UTC hour/,
  )
})
