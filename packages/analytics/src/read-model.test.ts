import assert from 'node:assert/strict'
import test from 'node:test'
import { Decimal } from 'decimal.js'
import { comparison, fixtureSnapshots, overview, directory, walletDetail, selectMembers } from './index'

const history = fixtureSnapshots()
const last = history[history.length - 1]!

test('fixture reconciles from individual positions to venue, cohort, and full-book totals', () => {
  const report = overview(last, history, {}, 4)
  assert.deepEqual(
    report.venues.map((v) => [v.venue, v.longUsd, v.shortUsd]),
    [
      ['hyperliquid', '1780000', '1780000'],
      ['lighter', '190000', '190000'],
      ['gmx', '30000', '34000'],
    ],
  )
  assert.equal(report.totals.longUsd, '2000000')
  assert.equal(report.totals.shortUsd, '2004000')
  assert.equal(report.totals.netUsd, '-4000')
  assert.ok(report.cohort)
  assert.equal(report.cohort.memberCount, 31)
  assert.equal(report.cohort.openMemberCount, 24)
  assert.equal(report.cohort.members.longUsd, '240000')
  assert.equal(report.cohort.members.shortUsd, '720000')
  assert.equal(report.cohort.members.longShare, 0.25)
  const memberReport = overview(last, history, { cohort: 'members' }, 4)
  assert.deepEqual(memberReport.breadth, { long: 7, short: 17, flat: 0, topTenShare: 0.71 })
  const shorts = directory(last, {
    scope: { cohort: 'members', side: 'short' },
    openOnly: true,
    q: '',
    sort: 'largest',
  })
  assert.equal(shorts.length, 17)
  const sum = shorts.reduce((running, row) => running.plus(row.shortUsd), new Decimal(0))
  assert.equal(sum.toFixed(), report.cohort.members.shortUsd)
  const details = shorts.flatMap(
    (row) => walletDetail(last, row.id, { cohort: 'members', side: 'short' })!.positions,
  )
  assert.equal(
    details.reduce((running, row) => running.plus(row.notionalUsd), new Decimal(0)).toFixed(),
    sum.toFixed(),
  )
})

test('asset-specific losses include closed positions and cross-venue wallets keep their native IDs', () => {
  const losses = directory(last, {
    scope: { venue: 'gmx', asset: 'ETH' },
    openOnly: false,
    q: '',
    sort: 'loss',
  })
  assert.equal(losses[0]!.netRealized30dUsd, '-8400')
  const total = walletDetail(last, losses[0]!.id, {})
  assert.equal(total?.positions.length, 3)
  assert.equal(new Set(total?.positions.map((p) => p.account)).size, 2)
  const btc = walletDetail(last, losses[0]!.id, { venue: 'gmx', asset: 'BTC' })
  assert.equal(btc?.positions.length, 0)
  assert.equal(btc?.wallet.netRealized30dUsd, '12300')
  assert.equal(
    directory(last, { scope: { venue: 'gmx', asset: 'BTC' }, openOnly: true, q: '', sort: 'profit' }).length,
    0,
  )
  const incomplete = directory(last, {
    scope: { venue: 'gmx' },
    openOnly: true,
    q: '',
    sort: 'gross',
  }).filter((w) => w.netRealized30dUsd === null)
  assert.equal(incomplete.length, 1)
  assert(!losses.some((w) => w.id === incomplete[0]!.id))
})

test('delta uses exact past cutoff and freezes eligible members at comparison start', () => {
  const earlier = history[history.length - 5]!
  const laterWithoutMembers = { ...last, members: [] }
  const report = overview(laterWithoutMembers, [earlier, laterWithoutMembers], { cohort: 'members' }, 4)
  const start = overview(earlier, [], { cohort: 'members' }, 4).totals
  assert.equal(report.totals.grossUsd, '0')
  assert.equal(report.change?.grossUsd, new Decimal('960000').minus(start.grossUsd).toFixed())
  assert.equal(overview(last, [earlier], {}, 8).change, null)
  assert.equal(
    overview(last, [{ ...earlier, meta: { ...earlier.meta, coverage: 'partial' } }], {}, 4).change,
    null,
  )
})

test('membership thresholds, positive profit and rank ties are deterministic within each platform', () => {
  const rows = Array.from({ length: 10 }, (_, n) => ({
    walletId: 'w' + n,
    venue: 'gmx' as const,
    netRealized30dUsd: n < 2 ? '200' : '-1',
    pooled: false,
    activeDays: 5,
    reducingExecutions: 10,
  }))
  assert.deepEqual(selectMembers([...rows].reverse()), [{ walletId: 'w0', venue: 'gmx' }])
  assert.deepEqual(selectMembers(rows.slice(0, 9)), [])
  assert.deepEqual(selectMembers(rows.map((row) => ({ ...row, netRealized30dUsd: '0' }))), [])
})

test('movers conserve gross change and attribute flips, entries and closures at the prior venue mark', () => {
  const earlier = history[history.length - 5]!
  const original = earlier.positions[0]!
  const identity = (index: number) => earlier.wallets[index]!
  function leg(index: number, signedSize: string, markUsd: string, asset = 'ETH') {
    const w = identity(index)
    return { ...original, id: String(index), account: w.id, walletId: w.id, asset, signedSize, markUsd }
  }
  const start = { ...earlier, positions: [leg(0, '2', '100'), leg(1, '-2', '100'), leg(3, '1', '100')] }
  const end = {
    ...last,
    positions: [leg(0, '-3', '120'), leg(1, '-2', '120'), leg(2, '5', '120'), leg(4, '1', '130', 'DOGE')],
  }
  const report = comparison(end, [start], {}, 4)
  const eth = report.movers.find((row) => row.asset === 'ETH')!
  assert.deepEqual(eth, {
    asset: 'ETH',
    grossChangeUsd: '700',
    sizeChangeUsd: '500',
    priceChangeUsd: '200',
    longSizeChangeUsd: '200',
    shortSizeChangeUsd: '300',
  })
  const doge = report.movers.find((row) => row.asset === 'DOGE')!
  assert.equal(doge.grossChangeUsd, '130')
  assert.equal(doge.sizeChangeUsd, null)
  assert.equal(doge.priceChangeUsd, null)
  assert.equal(report.rows.find((row) => row.id === identity(3).id)?.sizeChangeUsd, '-100')
  const repriced = report.rows.find((row) => row.id === identity(1).id)!
  assert.equal(repriced.sizeChangeUsd, '0')
  assert.equal(repriced.priceChangeUsd, '40')
  for (const side of ['long', 'short'] as const) {
    const { rows, change } = comparison(end, [start], { side, asset: 'ETH' }, 4)
    const sum = rows.reduce((v, r) => v.plus(r.sizeChangeUsd!).plus(r.priceChangeUsd!), new Decimal(0))
    assert.equal(sum.toFixed(), change?.grossUsd)
  }
  for (const hours of [4, 8]) {
    const report = comparison(last, history, {}, hours)
    const sum = report.rows.reduce((v, r) => v.plus(r.sizeChangeUsd!).plus(r.priceChangeUsd!), new Decimal(0))
    assert.equal(sum.toFixed(), report.change?.grossUsd)
  }
})

test('partial history is comparable only within a declared matching coverage key and source', () => {
  const earlier = history[history.length - 5]!
  const current = {
    ...last,
    meta: { ...last.meta, coverage: 'partial' as const, coverageKey: 'core/ETH/v1' },
  }
  const previous = {
    ...earlier,
    meta: { ...earlier.meta, coverage: 'partial' as const, coverageKey: 'core/ETH/v1' },
  }
  assert.equal(overview(current, [previous, current], {}, 4).series.length, 2)
  for (const meta of [
    { ...previous.meta, coverageKey: 'core/BTC/v1' },
    { ...previous.meta, source: 'exchange' as const },
  ]) {
    const report = overview(current, [{ ...previous, meta }, current], { venue: 'lighter' }, 4)
    assert.equal(report.change, null)
    assert.equal(report.comparisonStart, null)
    assert.equal(report.series.length, 1)
    assert.deepEqual(report.movers, [])
  }
  const beforeQualification = { ...previous, meta: { ...previous.meta, cohortAvailable: false } }
  assert.equal(overview(current, [beforeQualification], { cohort: 'members' }, 4).change, null)
})
