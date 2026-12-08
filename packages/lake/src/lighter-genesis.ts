import { DuckDBInstance } from '@duckdb/node-api'
import { Decimal } from 'decimal.js'
import { createHash } from 'node:crypto'
import type { SnapshotData, SnapshotMeta, Position, WalletIdentity } from '@exposure/core'

const Exact = Decimal.clone({ precision: 80 })
export const genesisMarkets = {
  core: { date: '2025-01-17', asset: 'ETH', slot: 0, lotsPerUnit: 10000, priceTicksPerDollar: 100 },
  robinhood: { date: '2026-06-26', asset: 'BTC', slot: 1, lotsPerUnit: 100000, priceTicksPerDollar: 10 },
} as const
export type LighterNetwork = keyof typeof genesisMarkets
type Account = { quantity: Decimal; entry: Decimal }
type Trade = {
  id: string
  ts: number
  ask: string
  bid: string
  lots: string
  ticks: string
  tradeType: string
  quote: string
}
type Mark = { hour: number; mark: string; openInterest: string }
const HOUR = 3600000

function apply(positions: Map<string, Account>, id: string, delta: Decimal, price: Decimal) {
  const prior = positions.get(id) ?? { quantity: new Exact(0), entry: new Exact(0) }
  const quantity = prior.quantity.plus(delta)
  let entry = prior.entry
  if (quantity.isZero()) entry = new Exact(0)
  else if (prior.quantity.isZero() || quantity.isPositive() !== prior.quantity.isPositive()) entry = price
  else if (delta.isPositive() === prior.quantity.isPositive()) {
    entry = prior.entry.mul(prior.quantity.abs()).plus(price.mul(delta.abs())).div(quantity.abs())
  }
  positions.set(id, { quantity, entry })
}

// Zero opening sizes are justified only for these bounded genesis partitions.
export async function replayGenesisMarket(
  network: LighterNetwork,
  tradesFile: string,
  oiFile: string,
  inputs: NonNullable<SnapshotMeta['inputs']>,
  publishedAt: string,
) {
  const spec = genesisMarkets[network]
  const start = Date.parse(spec.date + 'T00:00:00Z')
  const instance = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '256MB' })
  const db = await instance.connect()
  let trades: Trade[]
  let marks: Mark[]
  try {
    await db.run("SET TimeZone='UTC'")
    const rows = (
      await db.runAndReadAll(
        `select id::varchar id, timestamp ts,
      ask_account_id::varchar ask, bid_account_id::varchar bid, size::varchar lots,
      price::varchar ticks, usdc_amount::varchar quote, trade_type trade_type
      from read_parquet($file) as trade where market_id=$slot order by trade.l2_block_height, trade.id`,
        { file: tradesFile, slot: spec.slot },
      )
    ).getRowObjectsJson()
    trades = rows.map((r) => ({
      id: String(r.id),
      ts: Number(r.ts),
      ask: String(r.ask),
      bid: String(r.bid),
      lots: String(r.lots),
      ticks: String(r.ticks),
      quote: String(r.quote),
      tradeType: String(r.trade_type),
    }))
    const controls = (
      await db.runAndReadAll(
        `select epoch_ms(hour) ts, mark_price::varchar mark,
      open_interest::varchar oi from read_parquet($file) where symbol=$asset order by hour`,
        { file: oiFile, asset: spec.asset },
      )
    ).getRowObjectsJson()
    marks = controls.map((r) => ({ hour: Number(r.ts), mark: String(r.mark), openInterest: String(r.oi) }))
  } finally {
    db.closeSync()
    instance.closeSync()
  }
  if (!trades.length || !marks.length) throw new Error('Empty market or OI partition')
  const ids = new Set()
  let prevTime = start
  for (const trade of trades) {
    if (
      trade.ts < prevTime ||
      trade.ts >= start + 24 * HOUR ||
      ids.has(trade.id) ||
      trade.tradeType !== 'trade' ||
      !/^\d+$/.test(trade.ask) ||
      !/^\d+$/.test(trade.bid) ||
      !new Exact(trade.lots).gt(0) ||
      !new Exact(trade.ticks).gt(0)
    )
      throw new Error('Unexpected genesis trade or execution order')
    const usd = new Exact(trade.lots).div(spec.lotsPerUnit).mul(trade.ticks).div(spec.priceTicksPerDollar)
    if (!usd.mul(1000000).eq(trade.quote))
      throw new Error('Market unit conversion disagrees with native quote amount')
    ids.add(trade.id)
    prevTime = trade.ts
  }
  const positions = new Map<string, Account>()
  const snapshots: SnapshotData[] = []
  const checks: { asOf: string; grossBase: string; controlBase: string | null; match: boolean }[] = []
  const markByHour = new Map(marks.map((m) => [m.hour, m]))
  if (marks.length !== markByHour.size) throw new Error('Duplicate OI observation')
  const digest = createHash('sha256')
    .update('lighter-genesis-v1' + inputs.map((i) => i.sha256).join('/'))
    .digest('hex')
    .slice(0, 20)
  let index = 0
  for (let hour = start; hour < start + 24 * HOUR; hour += HOUR) {
    const end = hour + HOUR
    while (index < trades.length && trades[index].ts < end) {
      const t = trades[index++]
      const q = new Exact(t.lots).div(spec.lotsPerUnit)
      const p = new Exact(t.ticks).div(spec.priceTicksPerDollar)
      if (t.ask !== t.bid) {
        apply(positions, t.bid, q, p)
        apply(positions, t.ask, q.neg(), p)
      }
    }
    if (index === 0) continue
    const asOf = new Date(end).toISOString()
    const control = markByHour.get(hour)
    const gross = Array.from(positions.values()).reduce((sum, p) => sum.plus(p.quantity.abs()), new Exact(0))
    const match = !!control && new Exact(control.mark).gt(0) && gross.eq(control.openInterest)
    checks.push({ asOf, grossBase: gross.toFixed(), controlBase: control?.openInterest ?? null, match })
    if (!match || !control) continue
    const wallets: WalletIdentity[] = []
    const legs: Position[] = []
    for (const [account, p] of positions) {
      const id = 'lighter:' + network + ':' + account
      wallets.push({ id, address: id, label: 'Account ' + account })
      if (!p.quantity.isZero())
        legs.push({
          id: id + '/' + spec.asset,
          walletId: id,
          account,
          venue: 'lighter',
          deployment: network,
          asset: spec.asset,
          signedSize: p.quantity.toFixed(),
          markUsd: control.mark,
          entryUsd: p.entry.toFixed(18),
        })
    }
    snapshots.push({
      meta: {
        id: `lighter-${network}-${spec.asset}-${end}-${digest}`,
        asOf,
        publishedAt,
        source: 'exchange',
        state: 'provisional',
        coverage: 'partial',
        venues: ['lighter'],
        coverageKey: `lighter/${network}/${spec.asset}/perp`,
        cohortAvailable: false,
        inputs,
        limitations: [
          `Historical AWS replay · Lighter ${network} · ${spec.asset} only`,
          'Native trading accounts have no verified wallet-owner links in this replay.',
          'Exposure uses the archived end-of-hour mark and assumes quote parity with USD. Funding and net profit are unverified.',
        ],
      },
      wallets,
      positions: legs,
      members: [],
      profits: wallets.map((w) => ({
        walletId: w.id,
        venue: 'lighter',
        asset: spec.asset,
        netRealized30dUsd: null,
      })),
    })
  }
  return { network, asset: spec.asset, date: spec.date, trades: trades.length, checks, snapshots }
}
