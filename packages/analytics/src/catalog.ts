import { Decimal } from 'decimal.js'
import { classifyAsset, type Scope, type SnapshotData } from '@exposure/core'
const Exact = Decimal.clone({ precision: 96 })
export function marketCatalog(cut: SnapshotData, scope: Scope = {}) {
  const markets = new Map<
    string,
    {
      id: string
      market: string
      venue: string
      deployment: string
      asset: string
      assetClass: string
      longUsd: Decimal
      shortUsd: Decimal
      positions: number
    }
  >()
  for (const p of cut.positions) {
    const assetClass = classifyAsset(p)
    if (
      (scope.venue && scope.venue !== p.venue) ||
      (scope.deployment && scope.deployment.toLowerCase() !== p.deployment.toLowerCase()) ||
      (scope.asset && scope.asset !== p.asset) ||
      (scope.assetClass && scope.assetClass !== assetClass)
    )
      continue
    const market = p.marketId ?? p.asset
    const id = Buffer.from(JSON.stringify([p.venue, p.deployment, market])).toString('base64url')
    const m = markets.get(id) ?? {
      id,
      market,
      venue: p.venue,
      deployment: p.deployment,
      asset: p.asset,
      assetClass,
      longUsd: new Exact(0),
      shortUsd: new Exact(0),
      positions: 0,
    }
    const signed = new Exact(p.signedSize).mul(p.markUsd)
    if (signed.gt(0)) m.longUsd = m.longUsd.plus(signed)
    else m.shortUsd = m.shortUsd.minus(signed)
    m.positions++
    markets.set(id, m)
  }
  return [...markets.values()]
    .sort((a, b) => b.longUsd.plus(b.shortUsd).cmp(a.longUsd.plus(a.shortUsd)) || a.id.localeCompare(b.id))
    .map((m) => ({
      ...m,
      longUsd: m.longUsd.toFixed(),
      shortUsd: m.shortUsd.toFixed(),
      grossUsd: m.longUsd.plus(m.shortUsd).toFixed(),
    }))
}
