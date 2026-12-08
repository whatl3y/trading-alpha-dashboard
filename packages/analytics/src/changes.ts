import { Decimal } from 'decimal.js'
import type { AssetMove, Contributors, ExposureChange, Position, SnapshotData } from '@exposure/core'

const Exact = Decimal.clone({ precision: 96 })
const zero = new Exact(0)
type Amounts = { gross: Decimal; longSize: Decimal; shortSize: Decimal; price: Decimal; priced: boolean }
const empty = (): Amounts => ({ gross: zero, longSize: zero, shortSize: zero, price: zero, priced: true })
const market = (p: Position) => [p.venue, p.deployment, p.asset, p.marketId ?? p.asset]
const leg = (p: Position) => JSON.stringify([...market(p), p.walletId, p.account, p.id])

// A new position can use another account's opening mark only for the same native market.
function priorMarks(positions: Position[]) {
  const marks = new Map<string, Decimal | null>()
  for (const p of positions) {
    const key = JSON.stringify(market(p))
    const price = new Exact(p.markUsd)
    const existing = marks.get(key)
    if (existing === undefined) marks.set(key, price)
    else if (existing && !existing.eq(price)) marks.set(key, null)
  }
  return marks
}

function aggregate(rows: Map<string, Amounts>, key: string, value: Amounts) {
  const sum = rows.get(key) ?? empty()
  sum.gross = sum.gross.plus(value.gross)
  sum.price = sum.price.plus(value.price)
  sum.longSize = sum.longSize.plus(value.longSize)
  sum.shortSize = sum.shortSize.plus(value.shortSize)
  sum.priced &&= value.priced
  rows.set(key, sum)
}

function serialize(s: Amounts): ExposureChange {
  return {
    grossChangeUsd: s.gross.toFixed(),
    sizeChangeUsd: s.priced ? s.longSize.plus(s.shortSize).toFixed() : null,
    longSizeChangeUsd: s.priced ? s.longSize.toFixed() : null,
    shortSizeChangeUsd: s.priced ? s.shortSize.toFixed() : null,
    priceChangeUsd: s.priced ? s.price.toFixed() : null,
  }
}

export type ChangeOrder = 'largest' | 'increases' | 'decreases'
function compare(a: ExposureChange, b: ExposureChange, order: ChangeOrder) {
  if (a.sizeChangeUsd === null || b.sizeChangeUsd === null) {
    if (a.sizeChangeUsd !== b.sizeChangeUsd) return a.sizeChangeUsd === null ? 1 : -1
  } else {
    const x = new Exact(a.sizeChangeUsd)
    const y = new Exact(b.sizeChangeUsd)
    const result = order === 'increases' ? y.cmp(x) : order === 'decreases' ? x.cmp(y) : y.abs().cmp(x.abs())
    if (result !== 0) return result
  }
  return new Exact(b.grossChangeUsd).abs().cmp(new Exact(a.grossChangeUsd).abs())
}

export function attributeChanges(
  current: SnapshotData,
  baseline: SnapshotData,
  include: (p: Position) => boolean,
  order: ChangeOrder,
) {
  const prior = new Map(baseline.positions.filter(include).map((p) => [leg(p), p]))
  const end = new Map(current.positions.filter(include).map((p) => [leg(p), p]))
  const marks = priorMarks(baseline.positions)
  const byWallet = new Map<string, Amounts>()
  const byAsset = new Map<string, Amounts>()
  for (const id of new Set([...prior.keys(), ...end.keys()])) {
    const before = prior.get(id)
    const after = end.get(id)
    const row = (before ?? after)!
    const q0 = new Exact(before?.signedSize ?? 0)
    const q1 = new Exact(after?.signedSize ?? 0)
    const p0 = before ? new Exact(before.markUsd) : marks.get(JSON.stringify(market(row)))
    const p1 = new Exact(after?.markUsd ?? 0)
    const amounts = empty()
    amounts.gross = q1
      .abs()
      .times(p1)
      .minus(q0.abs().times(before?.markUsd ?? 0))
    if (p0) {
      amounts.longSize = Exact.max(q1, 0).minus(Exact.max(q0, 0)).times(p0)
      amounts.shortSize = Exact.max(q1.neg(), 0).minus(Exact.max(q0.neg(), 0)).times(p0)
      amounts.price = q1.abs().times(p1.minus(p0))
    } else amounts.priced = false
    if (amounts.priced && amounts.longSize.isZero() && amounts.shortSize.isZero() && amounts.price.isZero())
      continue
    aggregate(byAsset, row.asset, amounts)
    aggregate(byWallet, row.walletId, amounts)
  }
  const movers: AssetMove[] = Array.from(byAsset, ([asset, amounts]) => ({ asset, ...serialize(amounts) }))
  const wallets = new Map([...baseline.wallets, ...current.wallets].map((w) => [w.id, w]))
  const rows: Contributors['rows'] = Array.from(byWallet, ([id, amounts]) => {
    const wallet = wallets.get(id)
    if (!wallet) throw new Error('Compared position has no wallet identity')
    return { id: wallet.id, address: wallet.address, label: wallet.label, ...serialize(amounts) }
  })
  movers.sort((a, b) => compare(a, b, order) || a.asset.localeCompare(b.asset))
  rows.sort((a, b) => compare(a, b, order) || a.id.localeCompare(b.id))
  return { movers, rows }
}
