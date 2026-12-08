export const venues = ['hyperliquid', 'lighter', 'gmx'] as const
export type Venue = (typeof venues)[number]
export const venueNames: Record<Venue, string> = {
  hyperliquid: 'Hyperliquid',
  lighter: 'Lighter',
  gmx: 'GMX',
}
export type DecimalString = string
export interface ActivityPart {
  schema: 'hl-activity-v1' | 'hl-activity-v2'
  venue: Venue
  from: string
  until: string
  assets: string[]
  sha256: string
}
export interface SnapshotMeta {
  id: string
  asOf: string
  publishedAt: string
  source: 'fixture' | 'exchange'
  state: 'provisional' | 'certified'
  coverage: 'complete' | 'partial'
  venues: Venue[]
  coverageKey?: string
  cohortAvailable?: boolean
  limitations?: string[]
  inputs?: { uri: string; sha256: string }[]
  observedCashflows?: {
    from: string
    until: string
    assets: string[]
    currency: 'USDC'
    unresolvedAccounts: number
  }
  activity?: ActivityPart[]
  gmxExecutionWindow?: {
    from: string
    until: string
    deployment: string
    ledger: string
    traderCount: number
    events: number
    exampleWallet: string | null
  }
  sourceCuts?: { scope: string; snapshotId: string; venues: Venue[]; methodologyVersion?: string }[]
  deploymentCoverage?: {
    id: string
    cursor: string
    censusDigest: string
    valuationDigest: string
    complete: boolean
  }[]
  methodologyVersion?: string
  ownershipEvidence?: {
    scope: string
    accountId: string
    wallet: string
    from: string
    to: string | null
    observedAt: string
    evidence: string
  }[]
}
export interface SnapshotScope {
  key: string
  hours: number
  first: string
  latest: SnapshotMeta
}
export interface WalletIdentity {
  id: string
  address: string
  label: string
}
export const assetClasses = ['crypto', 'equity', 'index', 'commodity', 'fx', 'unknown'] as const
export type AssetClass = (typeof assetClasses)[number]
export type PnlWindow = '7d' | '30d' | '90d' | 'all'
const knownCrypto = new Set([
  'BTC',
  'ETH',
  'SOL',
  'AVAX',
  'DOGE',
  'SUI',
  'POL',
  'WBTC',
  'WETH',
  'WAVAX',
  '1000PEPE',
  'WIF',
  'WLD',
  'XRP',
  'LINK',
  'NEAR',
  'DOT',
  'GRAM',
  'TAO',
  'HYPE',
])
export function classifyAsset(row: { asset: string; assetClass?: AssetClass }): AssetClass {
  return row.assetClass ?? (knownCrypto.has(row.asset) ? 'crypto' : 'unknown')
}
export interface Position {
  id: string
  assetClass?: AssetClass
  marketId?: string
  walletId: string
  account: string
  venue: Venue
  deployment: string
  asset: string
  signedSize: DecimalString
  markUsd: DecimalString
  entryUsd: DecimalString | null
}
export interface WalletProfit {
  marketId?: string
  reportedCashflow?: {
    realized: string
    fee: string
    funding: string
    net: string | null
    unresolvedLegs: number
  }
  deployment?: string
  assetClass?: AssetClass
  netRealizedUsdByWindow?: Partial<Record<PnlWindow, string | null>>
  walletId: string
  venue: Venue
  asset: string
  netRealized30dUsd: DecimalString | null
}
export interface Member {
  walletId: string
  venue: Venue
}
export interface SnapshotData {
  meta: SnapshotMeta
  wallets: (WalletIdentity & { gmxExecutions?: GmxWalletExecution[] })[]
  positions: Position[]
  profits: WalletProfit[]
  members: Member[]
}
export interface GmxWalletExecution {
  marketId: string
  venue: 'gmx'
  deployment: string
  asset: string
  walletId: string
  side: 'long' | 'short'
  tx: string
  logIndex: number
  block: number
  action: 'increase' | 'decrease'
  sizeDeltaUsd: string
  basePnlUsd: string
  reportedCostUsdAtMin: string | null
  exceptionalSettlement: boolean
}
export interface Exposure {
  longUsd: DecimalString
  shortUsd: DecimalString
  grossUsd: DecimalString
  netUsd: DecimalString
  longShare: number | null // fraction in [0, 1]
}
export interface Scope {
  marketId?: string
  deployment?: string
  assetClass?: AssetClass
  pnlWindow?: PnlWindow
  venue?: Venue
  asset?: string
  side?: 'long' | 'short'
  cohort?: 'members' | 'others'
}
export interface Overview {
  snapshot: SnapshotMeta
  comparisonStart: SnapshotMeta | null
  movers: AssetMove[]
  totals: Exposure
  venues: (Exposure & { venue: Venue })[]
  cohort: { members: Exposure; others: Exposure; memberCount: number; openMemberCount: number } | null
  breadth: { long: number; short: number; flat: number; topTenShare: number | null }
  series: {
    snapshotId: string
    asOf: string
    longUsd: DecimalString
    shortUsd: DecimalString
    grossUsd: DecimalString
    netUsd: DecimalString
  }[]
  change: {
    hours: number
    longUsd: DecimalString
    shortUsd: DecimalString
    grossUsd: DecimalString
    netUsd: DecimalString
  } | null
  assets: string[]
}
export interface WalletRow extends WalletIdentity, Exposure {
  reportedNetUsdc?: string | null
  netRealizedUsd?: string | null
  venues: Venue[]
  largestUsd: DecimalString
  netRealized30dUsd: DecimalString | null
  openPositions: number
  memberVenues: Venue[]
}
export type WalletSort = 'profit' | 'loss' | 'largest' | 'gross' | 'net' | 'observedGain' | 'observedLoss'
export interface Directory {
  matched?: number
  rankable?: number
  snapshot: SnapshotMeta
  wallets: WalletRow[]
  total: number
  nextCursor: string | null
}
export interface WalletDetail {
  gmxExecutions?: GmxWalletExecution[]
  snapshot: SnapshotMeta
  wallet: WalletRow
  positions: (Position & { notionalUsd: DecimalString; unrealizedUsd: DecimalString | null })[]
  profits: WalletProfit[]
}
export interface ExposureChange {
  grossChangeUsd: DecimalString
  sizeChangeUsd: DecimalString | null
  priceChangeUsd: DecimalString | null
  longSizeChangeUsd: DecimalString | null
  shortSizeChangeUsd: DecimalString | null
}
export interface AssetMove extends ExposureChange {
  asset: string
}
export interface Contributors {
  snapshot: SnapshotMeta
  comparisonStart: SnapshotMeta | null
  hours: number
  rows: (WalletIdentity & ExposureChange)[]
  total: number
  nextCursor: string | null
}
