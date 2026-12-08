import { Decimal } from 'decimal.js'
import { attributeChanges, type ChangeOrder } from './changes'
import {
  classifyAsset,
  venues,
  type Exposure,
  type Member,
  type Overview,
  type Position,
  type Scope,
  type SnapshotData,
  type WalletDetail,
  type WalletProfit,
  type WalletRow,
  type WalletSort,
} from '@exposure/core'

const Exact = Decimal.clone({ precision: 96 })
const empty = () => ({ long: new Exact(0), short: new Exact(0) })
const pair = (row: Member) => row.venue + ':' + row.walletId

function filters(scope: Scope, members: Member[]) {
  const memberSet = new Set(members.map(pair))
  const isMember = (row: Member) => memberSet.has(pair(row))
  function matches(
    row: Pick<WalletProfit, 'venue' | 'walletId' | 'asset' | 'marketId' | 'deployment' | 'assetClass'>,
  ) {
    return (
      (!scope.venue || row.venue === scope.venue) &&
      (!scope.asset || row.asset === scope.asset) &&
      (!scope.marketId || (row.marketId ?? row.asset) === scope.marketId) &&
      (!scope.assetClass || classifyAsset(row) === scope.assetClass) &&
      (!scope.deployment || row.deployment?.toLowerCase() === scope.deployment.toLowerCase()) &&
      (!scope.cohort || (scope.cohort === 'members') === isMember(row))
    )
  }
  function matchesPosition(row: Position) {
    const sign = new Exact(row.signedSize).cmp(0)
    return sign !== 0 && matches(row) && (!scope.side || (scope.side === 'long' ? sign > 0 : sign < 0))
  }
  return { matches, matchesPosition, isMember }
}

function marked(row: Position): Decimal {
  return new Exact(row.signedSize).times(row.markUsd)
}

function exposure(rows: Position[]): Exposure {
  const sums = empty()
  for (const row of rows) {
    const signed = marked(row)
    if (signed.gt(0)) sums.long = sums.long.plus(signed)
    else sums.short = sums.short.minus(signed)
  }
  const gross = sums.long.plus(sums.short)
  return {
    longUsd: sums.long.toFixed(),
    shortUsd: sums.short.toFixed(),
    grossUsd: gross.toFixed(),
    netUsd: sums.long.minus(sums.short).toFixed(),
    longShare: gross.isZero() ? null : sums.long.div(gross).toNumber(),
  }
}

function groupByWallet<T extends { walletId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const group = groups.get(row.walletId)
    if (group) group.push(row)
    else groups.set(row.walletId, [row])
  }
  return groups
}

function depositFreePnl(
  rows: WalletProfit[],
  positions: Position[],
  window: Scope['pnlWindow'] = '30d',
): string | null {
  const values = rows.map((row) =>
    window === '30d' ? row.netRealized30dUsd : (row.netRealizedUsdByWindow?.[window] ?? null),
  )
  if (!rows.length || values.some((v) => v === null)) return null
  const covered = new Set(rows.map((row) => row.venue + '/' + row.asset))
  if (positions.some((row) => !covered.has(row.venue + '/' + row.asset))) return null
  return values.reduce<Decimal>((sum, v) => sum.plus(v!), new Exact(0)).toFixed()
}

function venueSet(data: SnapshotData, scope: Scope) {
  return data.meta.venues
    .filter((venue) => !scope.venue || venue === scope.venue)
    .sort()
    .join(',')
}

function comparable(current: SnapshotData, previous: SnapshotData, scope: Scope) {
  const a = current.meta
  const b = previous.meta
  if (scope.cohort && (a.cohortAvailable === false || b.cohortAvailable === false)) return false
  if (
    a.source !== b.source ||
    a.methodologyVersion !== b.methodologyVersion ||
    a.coverage !== b.coverage ||
    venueSet(current, scope) !== venueSet(previous, scope)
  )
    return false
  return (
    a.id === b.id ||
    (a.coverageKey || b.coverageKey ? a.coverageKey === b.coverageKey : a.coverage === 'complete')
  )
}

export function comparison(
  data: SnapshotData,
  history: SnapshotData[],
  scope: Scope,
  hours: number,
  order: ChangeOrder = 'largest',
) {
  const target = Date.parse(data.meta.asOf) - hours * 3_600_000
  const baseline = history.find((cut) => Date.parse(cut.meta.asOf) === target && comparable(data, cut, scope))
  if (!baseline) return { comparisonStart: null, change: null, movers: [], rows: [] }
  const frozen = filters(scope, baseline.members)
  const start = exposure(baseline.positions.filter(frozen.matchesPosition))
  const end = exposure(data.positions.filter(frozen.matchesPosition))
  const delta = (key: 'longUsd' | 'shortUsd' | 'grossUsd' | 'netUsd') =>
    new Exact(end[key]).minus(start[key]).toFixed()
  return {
    comparisonStart: baseline.meta,
    change: {
      hours,
      longUsd: delta('longUsd'),
      shortUsd: delta('shortUsd'),
      grossUsd: delta('grossUsd'),
      netUsd: delta('netUsd'),
    },
    ...attributeChanges(data, baseline, frozen.matchesPosition, order),
  }
}

export function overview(
  data: SnapshotData,
  history: SnapshotData[],
  scope: Scope,
  compareHours: number,
): Overview {
  const f = filters(scope, data.members)
  const positions = data.positions.filter(f.matchesPosition)
  const totals = exposure(positions)
  const inCohort = positions.filter(f.isMember)
  const openMembers = new Set(inCohort.map((row) => row.walletId))
  const inMarket = new Set(
    [...data.positions, ...data.profits]
      .filter(
        (row) =>
          (!scope.asset || row.asset === scope.asset) &&
          (!scope.marketId || (row.marketId ?? row.asset) === scope.marketId) &&
          (!scope.venue || row.venue === scope.venue) &&
          (!scope.assetClass || classifyAsset(row) === scope.assetClass) &&
          (!scope.deployment || row.deployment?.toLowerCase() === scope.deployment.toLowerCase()),
      )
      .map(pair),
  )
  const members = data.members.filter(
    (row) =>
      (!scope.venue || row.venue === scope.venue) &&
      (!(scope.marketId || scope.asset || scope.assetClass || scope.deployment) || inMarket.has(pair(row))),
  )
  const memberCount = scope.cohort === 'others' ? 0 : new Set(members.map((row) => row.walletId)).size
  const walletTotals = Array.from(groupByWallet(positions).values(), exposure)
  const byGross = walletTotals.sort((a, b) => new Exact(b.grossUsd).cmp(a.grossUsd))
  const top = byGross.slice(0, 10).reduce((sum, row) => sum.plus(row.grossUsd), new Exact(0))
  const { comparisonStart, movers, change } = comparison(data, history, scope, compareHours)
  return {
    snapshot: data.meta,
    totals,
    venues: venues
      .filter((v) => data.meta.venues.includes(v) && (!scope.venue || scope.venue === v))
      .map((venue) => ({ venue, ...exposure(positions.filter((row) => row.venue === venue)) })),
    cohort:
      data.meta.cohortAvailable === false
        ? null
        : {
            members: exposure(inCohort),
            others: exposure(positions.filter((row) => !f.isMember(row))),
            memberCount,
            openMemberCount: openMembers.size,
          },
    breadth: {
      long: walletTotals.filter((row) => new Exact(row.netUsd).gt(0)).length,
      short: walletTotals.filter((row) => new Exact(row.netUsd).lt(0)).length,
      flat: walletTotals.filter((row) => new Exact(row.netUsd).eq(0)).length,
      topTenShare: top.isZero() ? null : top.div(totals.grossUsd).toNumber(),
    },
    assets: [...new Set([...data.positions, ...data.profits].map((row) => row.asset))].sort(),
    series: history
      .filter((cut) => comparable(data, cut, scope))
      .map((cut) => {
        const { longUsd, shortUsd, netUsd, grossUsd } = exposure(
          cut.positions.filter(filters(scope, cut.members).matchesPosition),
        )
        return { snapshotId: cut.meta.id, asOf: cut.meta.asOf, longUsd, shortUsd, netUsd, grossUsd }
      }),
    comparisonStart,
    movers,
    change,
  }
}

export interface DirectoryOptions {
  scope: Scope
  sort: WalletSort
  q: string
  openOnly: boolean
}

function addressMatch(value: string, search: string) {
  return value.startsWith('0x') ? value.toLowerCase().includes(search.toLowerCase()) : value.includes(search)
}

function selectedRows(data: SnapshotData, scope: Scope) {
  const f = filters(scope, data.members)
  const positions = groupByWallet(data.positions.filter(f.matchesPosition))
  const profits = groupByWallet(data.profits.filter(f.matches))
  const memberships = groupByWallet(data.members.filter((row) => !scope.venue || scope.venue === row.venue))
  return { positions, profits, memberships }
}

function walletRow(
  identity: SnapshotData['wallets'][number],
  positions: Position[],
  profits: WalletProfit[],
  members: Member[],
  window: Scope['pnlWindow'] = '30d',
): WalletRow {
  const largest = positions.reduce((max, row) => Exact.max(max, marked(row).abs()), new Exact(0))
  return {
    id: identity.id,
    address: identity.address,
    label: identity.label,
    ...exposure(positions),
    openPositions: positions.length,
    venues: [...new Set([...positions, ...profits].map((row) => row.venue))].sort(),
    largestUsd: largest.toFixed(),
    ...(profits.some((p) => p.reportedCashflow)
      ? {
          reportedNetUsdc:
            profits.every((p) => p.reportedCashflow?.net != null) &&
            positions.every((p) => profits.some((e) => e.venue === p.venue && e.asset === p.asset))
              ? profits.reduce((s, p) => s.plus(p.reportedCashflow!.net!), new Exact(0)).toFixed()
              : null,
        }
      : {}),
    netRealized30dUsd: depositFreePnl(profits, positions),
    netRealizedUsd: depositFreePnl(profits, positions, window),
    memberVenues: [...new Set(members.map((row) => row.venue))].sort(),
  }
}

export function rankedDirectory(data: SnapshotData, options: DirectoryOptions) {
  const { scope, sort, q, openOnly } = options
  const selected = selectedRows(data, scope)
  const rows: WalletRow[] = []
  for (const wallet of data.wallets) {
    const positions = selected.positions.get(wallet.id) ?? []
    const profits = selected.profits.get(wallet.id) ?? []
    if ((openOnly || scope.side) && !positions.length) continue
    if (
      (scope.marketId ||
        scope.asset ||
        scope.assetClass ||
        scope.deployment ||
        scope.venue ||
        scope.cohort) &&
      !positions.length &&
      !profits.length
    )
      continue
    if (
      q &&
      !addressMatch(wallet.address, q) &&
      !addressMatch(wallet.id, q) &&
      !wallet.label.toLowerCase().includes(q.toLowerCase()) &&
      !positions.some(
        (p) => p.account === q || p.venue + ':' + p.deployment.toLowerCase() + ':' + p.account === q,
      )
    )
      continue
    const row = walletRow(
      wallet,
      positions,
      profits,
      selected.memberships.get(wallet.id) ?? [],
      scope.pnlWindow,
    )
    rows.push(row)
  }
  const key = {
    observedGain: 'reportedNetUsdc',
    observedLoss: 'reportedNetUsdc',
    gross: 'grossUsd',
    largest: 'largestUsd',
    net: 'netUsd',
    profit: 'netRealizedUsd',
    loss: 'netRealizedUsd',
  } as const
  const field = key[sort]
  const observed = sort === 'observedGain' || sort === 'observedLoss'
  const rankable = rows.filter((r) => (observed ? r.reportedNetUsdc != null : r.netRealizedUsd != null))
  const sorted = (sort === 'profit' || sort === 'loss' || observed ? rankable : rows).sort((a, b) => {
    const cmp = new Exact(a[field]!).cmp(b[field]!)
    return (
      (sort === 'loss' || sort === 'observedLoss' ? cmp : -cmp) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
  })
  return { rows: sorted, matched: rows.length, rankable: rankable.length }
}

export function directory(data: SnapshotData, options: DirectoryOptions) {
  return rankedDirectory(data, options).rows
}

export function walletDetail(data: SnapshotData, id: string, scope: Scope): WalletDetail | null {
  const walletId = id.startsWith('0x') ? id.toLowerCase() : id
  const wallet = data.wallets.find((w) => w.id === walletId)
  if (!wallet) return null
  const selected = selectedRows(data, scope)
  const positions = selected.positions.get(wallet.id) ?? []
  const profits = selected.profits.get(wallet.id) ?? []
  const eventFilter = data.meta.gmxExecutionWindow ? filters(scope, data.members).matches : undefined
  return {
    snapshot: data.meta,
    wallet: walletRow(wallet, positions, profits, selected.memberships.get(wallet.id) ?? [], scope.pnlWindow),
    ...(eventFilter
      ? {
          gmxExecutions: (wallet.gmxExecutions ?? []).filter(
            (e) => eventFilter(e) && (!scope.side || scope.side === e.side),
          ),
        }
      : {}),
    profits,
    positions: positions
      .map((row) => ({
        ...row,
        notionalUsd: marked(row).abs().toFixed(),
        unrealizedUsd:
          row.entryUsd === null
            ? null
            : new Exact(row.signedSize).times(new Exact(row.markUsd).minus(row.entryUsd)).toFixed(),
      }))
      .sort((a, b) => new Exact(b.notionalUsd).cmp(a.notionalUsd) || a.id.localeCompare(b.id)),
  }
}
