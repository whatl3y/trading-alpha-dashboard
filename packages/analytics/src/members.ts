import type { Member, Venue } from '@exposure/core'
import { venues } from '@exposure/core'
import { Decimal } from 'decimal.js'

export interface CohortCandidate extends Member {
  netRealized30dUsd: string | null
  activeDays: number
  reducingExecutions: number
  pooled: boolean
}

/** Inputs cover the 30 complete UTC days before the membership day. */
export function selectMembers(candidates: CohortCandidate[]): Member[] {
  return venues.flatMap((venue: Venue) => {
    const eligible = candidates.filter(
      (row) =>
        row.venue === venue &&
        row.netRealized30dUsd !== null &&
        !row.pooled &&
        row.activeDays >= 5 &&
        row.reducingExecutions >= 10,
    )
    if (eligible.length < 10) return []
    eligible.sort(
      (a, b) =>
        new Decimal(b.netRealized30dUsd!).cmp(a.netRealized30dUsd!) || a.walletId.localeCompare(b.walletId),
    )
    return eligible
      .slice(0, Math.ceil(eligible.length / 10))
      .filter((row) => new Decimal(row.netRealized30dUsd!).gt(0))
      .map((row) => ({ walletId: row.walletId, venue }))
  })
}
