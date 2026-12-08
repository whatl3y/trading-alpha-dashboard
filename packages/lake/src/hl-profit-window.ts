import { listValue } from '@duckdb/node-api'
import { selectMembers } from '@exposure/analytics'
import { createHash } from 'node:crypto'
import { Decimal } from 'decimal.js'
import type { SnapshotData, WalletIdentity } from '@exposure/core'
import {
  DAY,
  HOUR,
  INPUTS_PER_HOUR,
  consistentSources,
  hasSpecialLegs,
  marketList,
  verifyPartition,
  usingProfitDb,
  type ProfitPartition,
} from './hl-profit-io'

const Exact = Decimal.clone({ precision: 80 })
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export interface ProfitWindowRow {
  unresolvedLegs?: number
  account: string
  market: string
  realized: string
  fee: string
  funding: string
  net: string
  legs: number
  days: number[]
  reducingOrders: number
}
export interface ProfitWindow {
  from: number
  until: number
  markets: string[]
  completePartitions: boolean
  missingHours: number[]
  partitionDigest: string
  accountDigest: string
  rows: ProfitWindowRow[]
}
export async function evaluateProfitWindow(
  parts: ProfitPartition[],
  from: number,
  until: number,
  scope: string[],
): Promise<ProfitWindow> {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(until) ||
    from % HOUR ||
    until % HOUR ||
    from >= until ||
    until - from > 30 * DAY
  )
    throw new Error('Expected aligned UTC window up to 30 days')
  const markets = marketList(scope)
  const indexed = new Map<number, ProfitPartition[]>()
  for (const p of parts) {
    if (p.from < from || p.until > until || JSON.stringify(p.markets) !== JSON.stringify(markets)) continue
    if (p.until <= p.from || (p.until - p.from !== DAY && p.until - p.from !== HOUR))
      throw new Error('Invalid partition duration')
    const candidates = indexed.get(p.from) ?? []
    if (
      candidates.some(
        (c) => c.until === p.until && (c.sha256 !== p.sha256 || digest(c.inputs) !== digest(p.inputs)),
      )
    )
      throw new Error('Ambiguous profit partition revisions. Pin one revision per interval.')
    candidates.push(p)
    indexed.set(p.from, candidates)
  }
  const chosen: ProfitPartition[] = []
  const missingHours: number[] = []
  for (let t = from; t < until;) {
    const p = indexed.get(t)?.sort((a, b) => b.until - a.until)[0]
    if (!p) {
      missingHours.push(t)
      t += HOUR
      continue
    }
    if (p.until - p.from === DAY)
      for (let h = 0; h < 24; h++) {
        const hourly = indexed.get(p.from + h * HOUR)?.find((x) => x.until - x.from === HOUR)
        if (
          hourly &&
          digest(hourly.inputs) !== digest(p.inputs.slice(h * INPUTS_PER_HOUR, (h + 1) * INPUTS_PER_HOUR))
        )
          throw new Error('Daily rollup conflicts with an hourly revision. Pin matching manifests.')
      }
    await verifyPartition(p)
    if (chosen.length) consistentSources(chosen[chosen.length - 1], p)
    chosen.push(p)
    t = p.until
  }
  const partitionDigest = digest(chosen.flatMap((p) => p.inputs.map((i) => [i.uri, i.sha256])))
  const rows: ProfitWindowRow[] = chosen.length
    ? await usingProfitDb(async (db) => {
        const unresolved = await hasSpecialLegs(
          db,
          chosen.map((p) => p.file),
        )
        const result = await db.runAndReadAll(
          `WITH grouped AS (SELECT account,market,sum(realized) realized,sum(fee) fee,sum(funding) funding,
      sum(legs)::BIGINT legs,list_sort(list_distinct(flatten(list(active_days)))) AS active_days,len(list_distinct(flatten(list(orders))))::INTEGER reductions
      ${unresolved ? ',sum(coalesce(unresolved_legs,0))::bigint unresolved' : ''}
      FROM read_parquet($files,union_by_name=true) GROUP BY account,market)
      SELECT *,realized-fee+funding net FROM grouped ORDER BY account,market`,
          { files: listValue(chosen.map((p) => p.file)) },
        )
        return result.getRowObjectsJson().map((r) => ({
          account: String(r.account),
          market: String(r.market),
          realized: new Exact(String(r.realized)).toFixed(),
          fee: new Exact(String(r.fee)).toFixed(),
          funding: new Exact(String(r.funding)).toFixed(),
          net: new Exact(String(r.net)).toFixed(),
          legs: Number(r.legs),
          days: (r.active_days as string[]).map(Number),
          reducingOrders: Number(r.reductions),
          ...(Number(r.unresolved) > 0 ? { unresolvedLegs: Number(r.unresolved) } : {}),
        }))
      })
    : []
  return {
    from,
    until,
    markets,
    completePartitions: !missingHours.length,
    missingHours,
    partitionDigest,
    accountDigest: digest(rows),
    rows,
  }
}

// The verifier is an independent same-scope ledger/census process. No archive-only command creates this attestation.
export interface ProfitAttestation {
  source: string
  from: number
  until: number
  markets: string[]
  partitionDigest: string
  independentAccountDigest: string
  verifiedAt: string
  marketScope: 'platform' | 'markets'
  evidence: {
    population: string
    closedPnlFeesFunding: string
    quoteToUsd: string
    backstopAndPoolRoles: string
    ownerMappings: string
  }
  accounts: Record<string, { owner: string | null; role: 'trader' | 'pool' | 'backstop' }>
}
function verify(w: ProfitWindow, a: ProfitAttestation | undefined) {
  if (
    !a ||
    !w.completePartitions ||
    w.missingHours.length ||
    digest(w.rows) !== w.accountDigest ||
    w.until - w.from !== 30 * DAY ||
    a.from !== w.from ||
    a.until !== w.until ||
    !a.source ||
    !Number.isFinite(Date.parse(a.verifiedAt)) ||
    Date.parse(a.verifiedAt) < w.until ||
    a.partitionDigest !== w.partitionDigest ||
    a.independentAccountDigest !== w.accountDigest ||
    JSON.stringify(a.markets) !== JSON.stringify(w.markets) ||
    !a.evidence ||
    !['population', 'closedPnlFeesFunding', 'quoteToUsd', 'backstopAndPoolRoles', 'ownerMappings'].every(
      (k) => Boolean(a.evidence[k as keyof typeof a.evidence]),
    ) ||
    !a.accounts ||
    !['platform', 'markets'].includes(a.marketScope)
  )
    return false
  return w.rows.every((r) => {
    const c = a.accounts[r.account]
    return (
      c &&
      ['trader', 'pool', 'backstop'].includes(c.role) &&
      (c.owner === null || /^0x[0-9a-f]{40}$/.test(c.owner))
    )
  })
}

/** A bounded replay is available for inspection. Only independently qualified 30-day windows can enrich published reads. */
export function applyProfitWindows(
  cut: SnapshotData,
  profit: ProfitWindow,
  membership: ProfitWindow,
  profitProof: ProfitAttestation | undefined,
  cohortProof: ProfitAttestation | undefined,
  assets: string[],
  publishedAt: string,
): SnapshotData {
  if (cut.meta.source !== 'exchange' || cut.meta.venues.length !== 1 || cut.meta.venues[0] !== 'hyperliquid')
    throw new Error('Expected an exchange-backed Hyperliquid snapshot')
  const at = Date.parse(cut.meta.asOf),
    midnight = Math.floor(at / DAY) * DAY
  const assetScope = marketList(assets)
  if (
    profit.until !== at ||
    membership.until !== midnight ||
    !Number.isFinite(Date.parse(publishedAt)) ||
    Date.parse(publishedAt) < at ||
    cut.positions.some((p) => !assetScope.includes(p.asset)) ||
    assetScope.some((m) => !profit.markets.includes(m))
  )
    throw new Error('Profit window or market scope does not match the snapshot')
  if (
    !verify(profit, profitProof) ||
    !profitProof ||
    Date.parse(profitProof.verifiedAt) > Date.parse(publishedAt)
  )
    throw new Error('30-day profit window lacks complete independently verified coverage')
  const qualified =
    verify(membership, cohortProof) &&
    cohortProof?.marketScope === 'platform' &&
    Date.parse(cohortProof.verifiedAt) <= Date.parse(publishedAt)
  const owners = (proof: ProfitAttestation, account: string) => proof.accounts[account]?.owner ?? account
  const walletMap = new Map<string, WalletIdentity>()
  function addWallet(id: string, label = '') {
    const stored = walletMap.get(id)
    if (!stored) walletMap.set(id, { id, address: id, label })
    else if (!stored.label && label) stored.label = label
  }
  const positions = cut.positions.map((p) => {
    const account = p.account.toLowerCase()
    if (!profitProof.accounts[account]) throw new Error('Position account lacks identity and role coverage')
    const walletId = owners(profitProof, account)
    addWallet(walletId)
    return { ...p, walletId }
  })
  for (const w of cut.wallets) addWallet(owners(profitProof, w.id), w.label)
  const summed = new Map<
    string,
    { walletId: string; venue: 'hyperliquid'; asset: string; netRealized30dUsd: string | null }
  >()
  for (const row of profit.rows.filter((r) => assetScope.includes(r.market))) {
    const walletId = owners(profitProof, row.account)
    addWallet(walletId)
    const key = walletId + '/' + row.market
    const prev = summed.get(key)?.netRealized30dUsd ?? '0'
    summed.set(key, {
      walletId,
      venue: 'hyperliquid',
      asset: row.market,
      netRealized30dUsd:
        row.unresolvedLegs || summed.get(key)?.netRealized30dUsd === null
          ? null
          : new Exact(prev).plus(row.net).toFixed(),
    })
  }
  const stats = new Map<string, { days: Set<number>; reductions: number; net: Decimal; excluded: boolean }>()
  if (qualified && cohortProof)
    for (const row of membership.rows) {
      const id = owners(cohortProof, row.account),
        role = cohortProof.accounts[row.account].role
      const s = stats.get(id) ?? {
        days: new Set<number>(),
        reductions: 0,
        net: new Exact(0),
        excluded: false,
      }
      for (const d of row.days) s.days.add(d)
      s.reductions += row.reducingOrders
      s.net = s.net.plus(row.net)
      s.excluded ||= role !== 'trader' || Boolean(row.unresolvedLegs)
      stats.set(id, s)
    }
  const eligible = [...stats].filter(([, s]) => !s.excluded && s.days.size >= 5 && s.reductions >= 10)
  const cohortAvailable = Boolean(
    qualified &&
    eligible.length >= 10 &&
    !membership.rows.some((r) => r.unresolvedLegs && cohortProof?.accounts[r.account]?.role === 'trader'),
  )
  const members = cohortAvailable
    ? selectMembers(
        eligible.map(([walletId, s]) => ({
          walletId,
          venue: 'hyperliquid',
          netRealized30dUsd: s.net.toFixed(),
          activeDays: s.days.size,
          reducingExecutions: s.reductions,
          pooled: s.excluded,
        })),
      )
    : []
  for (const m of members) addWallet(m.walletId)
  const revision = digest([
    cut.meta.id,
    assetScope,
    profit.partitionDigest,
    profit.accountDigest,
    profitProof,
    qualified ? cohortProof : null,
  ])
  const limitations = [
    ...(cut.meta.limitations ?? []).map((limitation) => 'Original position-source note: ' + limitation),
    ...(profit.rows.some((r) => r.unresolvedLegs)
      ? [
          'Backstop, ADL and vault-netting cash flows remain unavailable for comparable profit in affected account-markets.',
        ]
      : []),
    `30-day realized profit independently reconciled for ${assetScope.join(', ')} (${profitProof.source}).`,
    cohortAvailable
      ? `UTC-frozen platform cohort from ${eligible.length} eligible traders.`
      : 'Cohort withheld pending a qualified full-platform window with at least ten eligible entities.',
  ]
  return {
    meta: {
      ...cut.meta,
      id: 'hl-profit-' + revision,
      publishedAt,
      cohortAvailable,
      limitations,
      inputs: [
        ...(cut.meta.inputs ?? []),
        { uri: 'urn:hl-profit:source-window', sha256: profit.partitionDigest },
        { uri: 'urn:hl-profit:independent-ledger', sha256: profit.accountDigest },
      ],
    },
    wallets: [...walletMap.values()],
    positions,
    profits: [...summed.values()],
    members,
  }
}
