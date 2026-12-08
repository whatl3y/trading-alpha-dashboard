import { createHash } from 'node:crypto'
import type { Position, SnapshotData, Venue, WalletIdentity, WalletProfit } from '@exposure/core'
import { Decimal } from 'decimal.js'
import { selectMembers, type CohortCandidate } from './members'

const lastCut = Date.UTC(2026, 11, 7, 12)
const historyHours = 168
const hour = 3_600_000
const wallets: WalletIdentity[] = Array.from({ length: 311 }, (_, index) => {
  const suffix = createHash('sha256')
    .update('exposure:example-wallet:' + index)
    .digest('hex')
    .slice(0, 40)
  let address = '0x' + suffix
  if (index === 309) address = 'lighter:core:5309'
  if (index === 310) address = 'Demo111111111111111111111111111111111111111'
  return { id: address, address, label: 'Wallet ' + String(index + 1).padStart(3, '0') }
})

const profitableLongs = [42, 32, 22, 9, 7, 5, 3]
const profitableShorts = [54, 48, 42, 38, 28, 21, 13.8, 13.5, 13.2, 12.9, 12.6, 12.3, 12, 11.7, 10.8, 9, 7.2]

function primaryVenue(index: number): Venue {
  if (index === 0 || index === 7 || (index >= 292 && index < 310)) return 'lighter'
  return index < 310 ? 'hyperliquid' : 'gmx'
}

interface FixtureLeg {
  index: number
  venue: Venue
  size: number
}
const ethLegs: FixtureLeg[] = [
  ...profitableLongs.map((size, index) => ({ index, venue: primaryVenue(index), size })),
  ...profitableShorts.map((size, i) => ({ index: i + 7, venue: primaryVenue(i + 7), size: -size })),
  // The balance of each order book includes counterparties outside the cohort.
  ...[248, 185, 140, 103, 75, 61, -210, -146, -114, -75, -39].map((size, i) => ({
    index: 31 + i,
    venue: 'hyperliquid' as const,
    size,
  })),
  ...[32, 21, -19, -13, -9].map((size, i) => ({
    index: [31, 292, 293, 294, 309][i]!,
    venue: 'lighter' as const,
    size,
  })),
  { index: 31, venue: 'gmx', size: -12 },
  { index: 32, venue: 'gmx', size: 15 },
  { index: 310, venue: 'gmx', size: -5 },
]

function sampleProfit(index: number): number {
  return index < 31 ? 124_810 - index * 2_352 : Math.round(13_711 * Math.cos(index * 3.17) - 370)
}

const profits: WalletProfit[] = wallets.map((wallet, i) => ({
  walletId: wallet.id,
  venue: primaryVenue(i),
  asset: 'ETH',
  netRealized30dUsd: i === 310 ? null : String(sampleProfit(i)),
}))
profits.push(
  { walletId: wallets[31]!.id, venue: 'lighter', asset: 'ETH', netRealized30dUsd: '4521.60' },
  { walletId: wallets[31]!.id, venue: 'gmx', asset: 'ETH', netRealized30dUsd: '-8400' },
  { walletId: wallets[31]!.id, venue: 'gmx', asset: 'BTC', netRealized30dUsd: '12300' },
  { walletId: wallets[32]!.id, venue: 'gmx', asset: 'ETH', netRealized30dUsd: '620' },
  { walletId: wallets[40]!.id, venue: 'hyperliquid', asset: 'BTC', netRealized30dUsd: '-465.25' },
  { walletId: wallets[41]!.id, venue: 'hyperliquid', asset: 'BTC', netRealized30dUsd: '441.25' },
)

const candidates: CohortCandidate[] = wallets.map((wallet, index) => ({
  walletId: wallet.id,
  venue: primaryVenue(index),
  netRealized30dUsd: index === 310 ? null : String(sampleProfit(index)),
  activeDays: 12,
  reducingExecutions: 24,
  pooled: false,
}))
const members = selectMembers(candidates)

function deployment(venue: Venue, index: number): string {
  if (venue === 'hyperliquid') return 'HyperCore'
  if (venue === 'lighter') return 'Core'
  return index === 310 ? 'Solana' : 'Arbitrum'
}

function makePosition(index: number, venue: Venue, asset: string, size: Decimal, mark: number): Position {
  const wallet = wallets[index]!
  const network = deployment(venue, index)
  return {
    id: [venue, network, index, asset].join('/'),
    walletId: wallet.id,
    account: venue === 'lighter' ? String(5000 + index) : wallet.address,
    venue,
    deployment: network,
    asset,
    signedSize: size.toFixed(),
    markUsd: String(mark),
    entryUsd: String(asset === 'BTC' ? 82_200 : 1_940 + ((index * 17) % 147)),
  }
}

function makeSnapshot(step: number): SnapshotData {
  const ago = historyHours - step
  const time = lastCut - ago * hour
  const asOf = new Date(time).toISOString()
  const mark = 2000 + Math.round(12 * Math.sin(ago * 0.62) + 32 * Math.sin(ago * 0.097) - ago / 5)
  const factors = {
    hyperliquid: 10_000 - ago * 7 - Math.round(210 * Math.sin(ago * 0.14)),
    lighter: 10_000 - ago * 10 + Math.round(140 * Math.sin(ago * 0.24)),
    gmx: 10_000 - ago * 5 + Math.round(190 * Math.sin(ago * 0.28)),
  }
  const positions = ethLegs.map(({ index, venue, size }) =>
    makePosition(index, venue, 'ETH', new Decimal(size).times(factors[venue]).div(10_000), mark),
  )
  if (ago >= 48) {
    const btcMark = 84_500 + Math.round(410 * Math.sin(ago * 0.12))
    positions.push(makePosition(40, 'hyperliquid', 'BTC', new Decimal('0.625'), btcMark))
    positions.push(makePosition(41, 'hyperliquid', 'BTC', new Decimal('-0.625'), btcMark))
  }
  return {
    meta: {
      id: 'fixture-v1-' + asOf.slice(0, 13).replace(/[-T]/g, ''),
      asOf,
      publishedAt: new Date(time + 7 * 60_000).toISOString(),
      source: 'fixture',
      state: 'certified',
      coverage: 'complete',
      venues: ['hyperliquid', 'lighter', 'gmx'],
    },
    wallets,
    profits,
    members,
    positions,
  }
}

export function fixtureSnapshots(): SnapshotData[] {
  return Array.from({ length: historyHours + 1 }, (_, step) => makeSnapshot(step))
}
