import { createHash } from 'node:crypto'
import type { LighterNetwork } from './lighter-genesis'
interface Listing {
  symbol: string
  slot: number
  perpetual: boolean
  sizeDecimals: number
  priceDecimals: number
  quoteMultiplier: number | null
  createdAt: string
  blockHash: string
  height: number
  tx: string
  logIndex: number
}
export interface ListingCatalog {
  network: LighterNetwork
  chainId: number
  contract: string
  throughTime: string
  transcript: string
  listings: Listing[]
}
export function listingAt(catalog: ListingCatalog, network: LighterNetwork, symbol: string, date: string) {
  const expected =
    network === 'core'
      ? [1, '0x3b4d794a66304f130a4db8f2551b0070dfcf5ca7']
      : [4663, '0x94bab9693ba2f6358507effcbd372b0660afff9d']
  const end = Date.parse(date + 'T00:00:00Z') + 86400000
  if (
    catalog.network !== network ||
    expected[0] !== catalog.chainId ||
    expected[1] !== catalog.contract.toLowerCase() ||
    !/^[0-9a-f]{64}$/.test(catalog.transcript) ||
    !(Date.parse(catalog.throughTime) >= end) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,40}$/.test(symbol)
  )
    throw new Error('Unconfirmed market catalog, symbol or day')
  const events = [...catalog.listings].sort((a, b) => a.height - b.height || a.logIndex - b.logIndex)
  const row = [...events]
    .reverse()
    .find((r) => r.perpetual && r.symbol === symbol && Date.parse(r.createdAt) < end)
  if (
    !row ||
    !Number.isInteger(row.slot) ||
    row.slot < 0 ||
    row.slot > 65535 ||
    !/^0x[0-9a-f]{64}$/i.test(row.tx) ||
    !/^0x[0-9a-f]{64}$/i.test(row.blockHash)
  )
    throw new Error('No matching perpetual listing in the selected epoch')
  if (events.slice(events.indexOf(row) + 1).some((r) => r.slot === row.slot && Date.parse(r.createdAt) < end))
    throw new Error('Market index was reassigned before this UTC close')
  const decimals = row.sizeDecimals + row.priceDecimals
  if (
    ![row.sizeDecimals, row.priceDecimals].every((n) => Number.isInteger(n) && n >= 0) ||
    decimals > 6 ||
    row.quoteMultiplier !== 10 ** (6 - decimals)
  )
    throw new Error('Unsupported on-chain quote multiplier')
  const epoch = createHash('sha256')
    .update(
      JSON.stringify([
        network,
        row.slot,
        symbol,
        row.sizeDecimals,
        row.priceDecimals,
        row.quoteMultiplier,
        row.height,
        row.blockHash,
        row.tx,
        row.logIndex,
      ]),
    )
    .digest('hex')
  return {
    slot: row.slot,
    lotsPerUnit: 10 ** row.sizeDecimals,
    priceTicksPerDollar: 10 ** row.priceDecimals,
    createdAt: row.createdAt,
    epoch,
    tx: row.tx,
  }
}
export type MarketEpoch = ReturnType<typeof listingAt>
