import { createHash } from 'node:crypto'
import { Decimal } from 'decimal.js'
import { venues, type SnapshotData, type WalletIdentity, type WalletProfit } from '@exposure/core'

/** Each source supplies an exchange account, or an external wallet with evidenced control of that account. */
export interface AccountLink {
  scope: string
  accountId: string
  wallet: string
  from: string
  to: string | null
  observedAt: string
  evidence: string
}
const requiredDeployments = [
  'hyperliquid:all-perps',
  'lighter:core',
  'lighter:robinhood',
  'gmx:v2:arbitrum',
  'gmx:v2:avalanche',
  'gmx:v2:megaeth',
  'gmx:solana',
]
const Exact = Decimal.clone({ precision: 96 })
const evm = /^0x[\da-f]{40}$/i
const canon = (id: string) => (evm.test(id) ? id.toLowerCase() : id)
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

export function combineCuts(parts: SnapshotData[], links: AccountLink[], publishedAt: string): SnapshotData {
  if (parts.length < 2) throw new Error('A combined cut requires at least two source scopes')
  const asOf = parts[0].meta.asOf
  const time = Date.parse(asOf)
  const ordered = [...parts].sort((a, b) =>
    (a.meta.coverageKey ?? '').localeCompare(b.meta.coverageKey ?? ''),
  )
  const scopes = new Set<string>()
  const instruments = new Map<string, string>()
  const identities = new Map<string, WalletIdentity>()
  const profits = new Map<string, WalletProfit>()
  const members = new Map<string, SnapshotData['members'][number]>()
  const positions: SnapshotData['positions'] = []
  const sourceCuts: NonNullable<SnapshotData['meta']['sourceCuts']> = []
  const mapped = new Map<string, string>()
  const usedLinks = new Set<string>()
  const linkRows = new Map<string, AccountLink>()
  const profitPartitions = new Map<string, string>()
  for (const l of links) {
    if (
      !l.scope ||
      !l.accountId ||
      !evm.test(l.wallet) ||
      !l.evidence?.trim() ||
      !Number.isFinite(Date.parse(l.observedAt)) ||
      !Number.isFinite(Date.parse(l.from)) ||
      (l.to !== null && !(Date.parse(l.to) > Date.parse(l.from)))
    )
      throw new Error('Invalid dated wallet link')
    if (Date.parse(l.from) > time || (l.to && Date.parse(l.to) <= time) || Date.parse(l.observedAt) > time)
      continue
    const key = JSON.stringify([l.scope, l.accountId])
    const wallet = canon(l.wallet)
    if (mapped.has(key) && mapped.get(key) !== wallet) throw new Error('Conflicting wallet ownership at cut')
    mapped.set(key, wallet)
    const row = {
      scope: l.scope,
      accountId: l.accountId,
      wallet,
      from: l.from,
      to: l.to,
      observedAt: l.observedAt,
      evidence: l.evidence,
    }
    const previous = linkRows.get(key)
    if (!previous || JSON.stringify(row) < JSON.stringify(previous)) linkRows.set(key, row)
  }
  for (const cut of ordered) {
    const { meta } = cut
    const scope = meta.coverageKey
    if (!scope || scopes.has(scope) || meta.sourceCuts || meta.source !== 'exchange' || meta.asOf !== asOf)
      throw new Error('Use distinct exchange source scopes at the same UTC hour')
    scopes.add(scope)
    sourceCuts.push({
      scope,
      snapshotId: meta.id,
      venues: meta.venues,
      methodologyVersion: meta.methodologyVersion ?? 'original',
    })
    const walletIds = new Map<string, string>()
    for (const w of cut.wallets) {
      const target = mapped.get(JSON.stringify([scope, w.id])) ?? canon(w.id)
      if (linkRows.has(JSON.stringify([scope, w.id]))) usedLinks.add(JSON.stringify([scope, w.id]))
      walletIds.set(w.id, target)
      if (!identities.has(target))
        identities.set(
          target,
          target === canon(w.id)
            ? { id: target, address: canon(w.address), label: w.label }
            : { id: target, address: target, label: '' },
        )
    }
    function wallet(id: string) {
      const result = walletIds.get(id)
      if (!result) throw new Error('Unknown source wallet')
      return result
    }
    for (const p of cut.positions) {
      const instrument = JSON.stringify([p.venue, p.deployment, p.marketId ?? p.asset])
      if (instruments.has(instrument) && instruments.get(instrument) !== scope)
        throw new Error('Overlapping source market: ' + instrument)
      instruments.set(instrument, scope)
      positions.push({ ...p, id: JSON.stringify([scope, p.id]), walletId: wallet(p.walletId) })
    }
    for (const p of cut.profits) {
      const id = wallet(p.walletId),
        key = JSON.stringify([id, p.venue, p.asset]),
        old = profits.get(key)
      if (profitPartitions.has(key) && profitPartitions.get(key) !== scope)
        throw new Error('Overlapping profit attribution between source scopes')
      profitPartitions.set(key, scope)
      const amount = old
        ? old.netRealized30dUsd === null || p.netRealized30dUsd === null
          ? null
          : new Exact(old.netRealized30dUsd).plus(p.netRealized30dUsd).toFixed()
        : p.netRealized30dUsd
      const windows: WalletProfit['netRealizedUsdByWindow'] = {}
      if (old)
        for (const horizon of ['7d', '90d', 'all'] as const) {
          const a = old.netRealizedUsdByWindow?.[horizon],
            b = p.netRealizedUsdByWindow?.[horizon]
          windows[horizon] = a == null || b == null ? null : new Exact(a).plus(b).toFixed()
        }
      const mergedProfit: WalletProfit = {
        ...p,
        ...(old ? { netRealizedUsdByWindow: windows } : {}),
        walletId: id,
        netRealized30dUsd: amount,
      }
      delete mergedProfit.reportedCashflow
      profits.set(key, mergedProfit)
    }
    for (const m of cut.members) {
      const id = wallet(m.walletId)
      members.set(JSON.stringify([id, m.venue]), { ...m, walletId: id })
    }
  }
  const allVenues = venues.filter((v) => parts.some((p) => p.meta.venues.includes(v)))
  const coverage = parts.flatMap((p) => p.meta.deploymentCoverage ?? [])
  const covered = new Set(
    coverage
      .filter(
        (c) =>
          c.complete &&
          c.cursor &&
          /^[a-f0-9]{64}$/.test(c.censusDigest) &&
          /^[a-f0-9]{64}$/.test(c.valuationDigest),
      )
      .map((c) => c.id),
  )
  const complete =
    allVenues.length === venues.length &&
    requiredDeployments.every((id) => covered.has(id)) &&
    parts.every((p) => p.meta.coverage === 'complete')
  const activityEnds = new Map<string, string>()
  for (const p of parts
    .flatMap((part) => part.meta.activity ?? [])
    .sort((a, b) => a.from.localeCompare(b.from)))
    for (const asset of p.assets) {
      const key = JSON.stringify([p.venue, asset])
      if (p.from >= p.until || (activityEnds.get(key) ?? '') > p.from)
        throw new Error('Overlapping or invalid activity partitions')
      activityEnds.set(key, p.until)
    }
  const ownershipEvidence = [...usedLinks].sort().map((k) => linkRows.get(k)!)
  const methodologyVersion = 'combined-v3'
  const id = digest(
    JSON.stringify([methodologyVersion, sourceCuts.map((c) => c.snapshotId), ownershipEvidence]),
  )
  const inputs = new Map(parts.flatMap((p) => p.meta.inputs ?? []).map((i) => [i.uri + '#' + i.sha256, i]))
  return {
    meta: {
      id: 'combined-' + id,
      asOf,
      publishedAt,
      source: 'exchange',
      methodologyVersion,
      ...(ownershipEvidence.length ? { ownershipEvidence } : {}),
      venues: allVenues,
      coverage: complete ? 'complete' : 'partial',
      coverageKey:
        'combined/' +
        digest(JSON.stringify(sourceCuts.map((c) => [c.scope, c.methodologyVersion]))).slice(0, 20),
      state: parts.every((p) => p.meta.state === 'certified') ? 'certified' : 'provisional',
      cohortAvailable: !ownershipEvidence.length && parts.every((p) => p.meta.cohortAvailable === true),
      sourceCuts,
      ...(parts.some((p) => p.meta.activity?.length)
        ? {
            activity: [
              ...new Map(
                parts.flatMap((p) => p.meta.activity ?? []).map((part) => [part.sha256, part]),
              ).values(),
            ],
          }
        : {}),
      inputs: [...inputs.values()],
      deploymentCoverage: coverage,
      limitations: [
        ...new Set(parts.flatMap((p) => p.meta.limitations ?? [])),
        ...(complete
          ? []
          : [
              'Only the listed source cuts contribute to these totals. Missing deployments have no assigned exposure.',
            ]),
      ],
    },
    wallets: [...identities.values()],
    positions,
    profits: [...profits.values()],
    members: [...members.values()],
  }
}
