import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values } = parseArgs({
  options: { url: { type: 'string', default: 'http://127.0.0.1:5174' }, wallet: { type: 'string' } },
})
const origin = values.url
const load = async (path, params = {}) => {
  const url = new URL(path, origin)
  url.search = new URLSearchParams(params).toString()
  const response = await fetch(url)
  assert.ok(response.ok, path + ' returned ' + response.status)
  return response.json()
}
const scopes = (await load('/v1/snapshots/scopes')).scopes
const gmx = scopes.map((s) => s.latest).find((s) => s.gmxExecutionWindow?.exampleWallet)
let gmxEvents = 0
if (gmx) {
  const account = gmx.gmxExecutionWindow.exampleWallet,
    path = '/v1/wallets/' + account
  const detail = await load(path, { snapshot: gmx.id })
  const rows = detail.gmxExecutions
  assert.ok(
    rows.length &&
      rows.every((r) => r.walletId === account && r.deployment === gmx.gmxExecutionWindow.deployment),
  )
  assert.equal(new Set(rows.map((r) => r.tx + '/' + r.logIndex)).size, rows.length)
  const filtered = await load(path, { snapshot: gmx.id, marketId: rows[0].marketId, side: rows[0].side })
  assert.equal(
    filtered.gmxExecutions.length,
    rows.filter((r) => r.marketId === rows[0].marketId && r.side === rows[0].side).length,
  )
  assert.ok(rows.every((r) => (r.exceptionalSettlement ? r.reportedCostUsdAtMin === null : true)))
  gmxEvents = rows.length
}
const versioned = (n, hours) =>
  scopes
    .filter(
      (s) =>
        s.latest.methodologyVersion === 'combined-v3' && s.latest.venues.length === n && s.hours >= hours,
    )
    .sort((a, b) => b.latest.asOf.localeCompare(a.latest.asOf))[0]?.latest
const triple = versioned(3, 2),
  pair = versioned(2, 9)
const ledger = scopes
  .filter((s) => s.latest.observedCashflows)
  .sort((a, b) => b.latest.asOf.localeCompare(a.latest.asOf))[0]?.latest
assert.ok(
  triple && pair && ledger,
  'Load the documented three-venue, two-venue and historical ledger scopes before checking this release',
)
for (const [snap, h] of [
  [triple, 4],
  [pair, 4],
  [pair, 8],
]) {
  const overview = await load('/v1/overview', { snapshot: snap.id, compare: h + 'h' })
  assert.equal(overview.change?.hours, h)
  assert.equal(Date.parse(snap.asOf) - Date.parse(overview.comparisonStart.asOf), h * 3600000)
}
const directory = async (sort) => load('/v1/wallets', { snapshot: ledger.id, sort, limit: '2' })
const [gain, loss, comparable] = await Promise.all(['observedGain', 'observedLoss', 'profit'].map(directory))
assert.ok(gain.rankable > 0 && gain.rankable === loss.rankable)
assert.equal(gain.matched - gain.rankable, ledger.observedCashflows.unresolvedAccounts)
assert.equal(comparable.rankable, 0)
function units(s) {
  assert.match(s, /^-?\d+(\.\d{1,40})?$/)
  const [whole, fraction = ''] = s.replace('-', '').split('.')
  return (s.startsWith('-') ? -1n : 1n) * BigInt(whole + fraction.padEnd(40, '0'))
}
for (const [rows, sign] of [
  [gain.wallets, 1n],
  [loss.wallets, -1n],
]) {
  assert.ok(sign * units(rows[0].reportedNetUsdc) >= sign * units(rows[1].reportedNetUsdc))
  const wallet = await load('/v1/wallets/' + rows[0].id, { snapshot: ledger.id })
  const reported = wallet.profits.map((p) => p.reportedCashflow)
  assert.ok(reported.length > 0)
  for (const p of reported) assert.equal(units(p.net), units(p.realized) - units(p.fee) + units(p.funding))
  assert.equal(
    units(rows[0].reportedNetUsdc),
    reported.reduce((s, p) => s + units(p.net), 0n),
  )
}
const markets = (await load('/v1/markets', { snapshot: triple.id, venue: 'gmx' })).markets
let activityEvents = 0
if (values.wallet) {
  const { profits } = await load('/v1/wallets/' + values.wallet, { snapshot: ledger.id })
  const totals = new Map(),
    seen = new Set()
  let cursor
  do {
    const response = await load('/v1/wallets/' + values.wallet + '/activity', {
      snapshot: ledger.id,
      limit: '100',
      ...(cursor ? { cursor } : {}),
    })
    assert.equal(response.partitions.length, 30)
    for (const row of response.rows) {
      assert.ok(!seen.has(row.native_id))
      seen.add(row.native_id)
      const current = totals.get(row.asset) ?? { realized: 0n, fee: 0n, funding: 0n }
      for (const field of ['realized', 'fee', 'funding']) current[field] += units(row[field] ?? '0')
      totals.set(row.asset, current)
      activityEvents++
    }
    cursor = response.nextCursor
  } while (cursor)
  assert.ok(activityEvents > 0)
  for (const p of profits) {
    const total = totals.get(p.asset)
    assert.ok(total)
    for (const field of ['realized', 'fee', 'funding'])
      assert.equal(total[field], units(p.reportedCashflow[field]))
  }
}
assert.ok(markets.length >= 2)
const selected = markets[0]
const slice = await load('/v1/overview', {
  snapshot: triple.id,
  venue: selected.venue,
  marketId: selected.market,
})
assert.equal(units(slice.totals.grossUsd), units(selected.grossUsd))
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
)
try {
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport }),
      errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(origin)
    await page.getByRole('link', { name: 'Explore wallet rankings' }).click()
    await page.getByRole('columnheader', { name: '30d net flow (USDC)' }).waitFor()
    await page.getByRole('combobox', { name: 'Sort wallets' }).selectOption('observedLoss')
    await page.waitForURL(/sort=observedLoss/)
    const address = loss.wallets[0].id
    await page
      .locator('.wallet-link[href*="' + address + '"]')
      .first()
      .click()
    await page.getByRole('heading', { name: 'Observed 30-day cash flows' }).waitFor()
    if (ledger.activity?.length) {
      await page.getByRole('button', { name: 'Older events' }).click()
      await page.getByRole('button', { name: 'Newest events' }).waitFor()
    }
    assert.ok(
      (await page.locator('td[title="' + loss.wallets[0].reportedNetUsdc + '"]').count()) ||
        (await page.getByRole('columnheader', { name: 'Net (USDC)' }).isVisible()),
    )
    assert.equal(new URL(page.url()).searchParams.get('snapshot'), ledger.id)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    await page.goto(new URL('/markets?snapshot=' + triple.id, origin).href)
    await page.getByRole('link', { name: selected.market, exact: true }).click()
    assert.equal(new URL(page.url()).searchParams.get('marketId'), selected.market)
    await page.locator('.wallet-link').first().waitFor()
    if (gmx) {
      await page.goto(new URL('/?snapshot=' + gmx.id, origin).href)
      await page.getByRole('link', { name: 'Inspect wallet executions' }).click()
      await page.getByRole('heading', { name: 'GMX position changes' }).waitFor()
      assert.equal(new URL(page.url()).searchParams.get('snapshot'), gmx.id)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
} finally {
  await browser.close()
}
console.log(
  JSON.stringify({
    exposure: triple.id,
    fourAndEightHourSnapshot: pair.id,
    ledger: ledger.id,
    observedAccounts: gain.matched,
    rankable: gain.rankable,
    unresolved: gain.matched - gain.rankable,
    checkedWallets: [gain.wallets[0].id, loss.wallets[0].id],
    viewports: 2,
    activityEvents,
    gmxEvents,
  }),
)
