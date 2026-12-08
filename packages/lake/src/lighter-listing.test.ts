import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { listingAt, type ListingCatalog } from './lighter-listing'

test('dated mainnet listings keep a reused slot and its precision in the correct era', async () => {
  const catalog: ListingCatalog = JSON.parse(
    await readFile(
      new URL('../../adapters/evidence/lighter-core-market-listings.json', import.meta.url),
      'utf8',
    ),
  )
  const old = listingAt(catalog, 'core', 'FOGO', '2026-10-25')
  const replacement = listingAt(catalog, 'core', 'XTEN', '2026-10-26')
  assert.equal(old.slot, 124)
  assert.equal(replacement.slot, 124)
  assert.equal(old.lotsPerUnit, 1)
  assert.equal(replacement.lotsPerUnit, 10)
  assert.notEqual(old.epoch, replacement.epoch)
  assert.throws(() => listingAt(catalog, 'core', 'FOGO', '2026-10-26'), /reassigned/)
  assert.throws(() => listingAt(catalog, 'core', 'XTEN', '2026-10-25'), /No matching/)
  assert.throws(() => listingAt(catalog, 'robinhood', 'XTEN', '2026-10-26'), /Unconfirmed/)
  assert.throws(() => listingAt(catalog, 'core', 'XTEN', '2026-12-08'), /Unconfirmed/)
  const corrupt = {
    ...catalog,
    listings: catalog.listings.map((r) => (r.symbol === 'XTEN' ? { ...r, quoteMultiplier: 10 } : r)),
  }
  assert.throws(() => listingAt(corrupt, 'core', 'XTEN', '2026-10-26'), /quote multiplier/)
})
