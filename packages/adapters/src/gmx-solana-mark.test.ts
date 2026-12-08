import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import test from 'node:test'
import { qualifyGmxMarkBank, type GmxMarkBank } from './gmx-solana-mark'

const raw = gunzipSync(readFileSync(new URL('../evidence/gmx-solana-mark-bank.json.gz', import.meta.url)))
const sample = () => JSON.parse(raw.toString('utf8')) as GmxMarkBank
test('finalized native Bank evidence reproduces available and stale GMTrade marks with integer arithmetic', () => {
  assert.equal(
    createHash('sha256').update(raw).digest('hex'),
    '56cb3423b77eaee4d43c0f6d2b812abee48310e6d8282401bea6c428af734f81',
  )
  const rows = qualifyGmxMarkBank(sample())
  assert.equal(rows.filter((r) => !r.available).length, 11)
  const gas = rows.find((r) => r.available)
  assert.ok(gas?.available)
  assert.equal(gas.asset, 'NATGAS')
  assert.equal(gas.referenceUsd, '3.4225')
  assert.deepEqual(
    gas.positions.map((p) => [p.side, p.markedUsd]),
    [
      ['long', '5229.7892933873875'],
      ['short', '57166.7299340171875'],
    ],
  )
})
test('slot, canonical TokenMap, provider and publication time are bound to the same bank', () => {
  const v = sample()
  v.slot++
  assert.throws(() => qualifyGmxMarkBank(v), /Clock does not identify/)
  const bad = sample()
  bad.tokenMap = bad.clock
  assert.throws(() => qualifyGmxMarkBank(bad), /different TokenMap/)
  const closed = sample()
  const r = closed.accounts[closed.keys.indexOf(closed.choices[0].feed)]!
  const b = Buffer.from(r.data[0], 'base64')
  b.writeBigUInt64LE(BigInt(closed.slot + 1), 152)
  r.data[0] = b.toString('base64')
  assert.equal(qualifyGmxMarkBank(closed)[0].available, false)
})

test('all position accounts in the NATGAS market reconcile to the recorded long and short exposure at its own mark slot', () => {
  const bytes = gunzipSync(
    readFileSync(new URL('../evidence/gmx-solana-mark-market-bank.json.gz', import.meta.url)),
  )
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '7927f44af20f61c58433034bca031c94744c1eec07d43cbd6bf3e7732c0fe712',
  )
  const bank = JSON.parse(bytes.toString('utf8')) as GmxMarkBank
  const [m] = qualifyGmxMarkBank(bank)
  assert.ok(m.available)
  assert.equal(bank.marketScan?.accounts, 10)
  assert.equal(m.longUsd, '25501.0364348829525')
  assert.equal(m.shortUsd, '82332.6608399671725')
  assert.equal(new Set(m.positions.map((x) => x.wallet)).size, 9)
  bank.marketScan!.slot--
  assert.throws(() => qualifyGmxMarkBank(bank), /does not identify this bank/)
})
