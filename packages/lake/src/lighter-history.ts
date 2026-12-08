import { DuckDBInstance } from '@duckdb/node-api'
import { Decimal } from 'decimal.js'
import { createHash } from 'node:crypto'
import type { SnapshotData, SnapshotMeta } from '@exposure/core'
import { genesisMarkets, type LighterNetwork } from './lighter-genesis'
import type { MarketEpoch } from './lighter-listing'
export { listingAt, type ListingCatalog } from './lighter-listing'

const MathD = Decimal.clone({ precision: 80 })
const hour = 3600000
const quoteScale = 1_000_000n
type Input = { uri: string; sha256: string }
// Native v1.1 slots are deployment-scoped. The lots × ticks conversion is checked against
// every archived quote. Position quantities are independently checked against each symbol's OI.
const units = (slot: number, priceTicksPerDollar: number) => ({
  slot,
  priceTicksPerDollar,
  lotsPerUnit: 1_000_000 / priceTicksPerDollar,
})
export const historyMarkets = {
  core: {
    ETH: genesisMarkets.core,
    BTC: genesisMarkets.robinhood,
    SOL: units(2, 1000),
    DOGE: units(3, 1_000_000),
    '1000PEPE': units(4, 1_000_000),
    WIF: units(5, 100_000),
    WLD: units(6, 100_000),
    XRP: units(7, 1_000_000),
    LINK: units(8, 100_000),
    AVAX: units(9, 10_000),
    NEAR: units(10, 100_000),
    DOT: units(11, 100_000),
    GRAM: units(12, 100_000),
    TAO: units(13, 1000),
    POL: units(14, 1_000_000),
  },
  robinhood: {
    ETH: genesisMarkets.core,
    BTC: genesisMarkets.robinhood,
    HYPE: units(2, 1000),
    SOL: units(3, 1000),
  },
} as const
export type HistoryAsset = string
export function marketAsset(network: LighterNetwork, input: string): HistoryAsset {
  if (!Object.hasOwn(historyMarkets[network], input))
    throw new Error(
      'Configured assets for ' + network + ': ' + Object.keys(historyMarkets[network]).join(', '),
    )
  return input as HistoryAsset
}
export const historyVersion = 'lighter-history-v3'
type Row = Record<string, unknown>

export function dayStart(date: string) {
  const time = Date.parse(date + 'T00:00:00.000Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date)
    throw new Error('Invalid UTC date: ' + date)
  return time
}
export const offsetDay = (date: string, days: number) =>
  new Date(dayStart(date) + days * 24 * hour).toISOString().slice(0, 10)
export const digest = (content: string) => createHash('sha256').update(content).digest('hex')

interface Ledger {
  account: string
  lots: string
  entryQuoteAtomsPerLot: string | null
  reconstructedClosePnlUsd: string | null
  unpricedDeleverages?: number
  reportedPnlAtoms: string | null
  reportedSides: number
  closingSides: number
  missingClosingPnl: number
  comparedClosingSides: number
  withinOneQuoteAtom: number
  feeFieldsMissing: number
  nonzeroFeeFields: number
}
export interface LighterCheckpoint {
  version: typeof historyVersion
  network: LighterNetwork
  asset: HistoryAsset
  nextDate: string
  market: { slot: number; lotsPerUnit: number; priceTicksPerDollar: number; epoch?: string }
  inputs: Input[]
  previous: string | null
  emptySinceListing?: true
  lastId: string | null
  lastBlock: string | null
  accounts: Ledger[]
  gaps: { asOf: string; reason: string; replayGrossBase?: string; archivedGrossBase?: string }[]
}
interface ReplayParams {
  listing?: MarketEpoch
  network: LighterNetwork
  date: string
  asset: HistoryAsset
  tradeFile: string
  oiFile: string
  inputs: Input[]
  previous?: { checkpoint: LighterCheckpoint; sha256: string }
  publishedAt: string
  onSnapshot?: (data: SnapshotData) => Promise<void>
}
function integer(value: unknown, name: string) {
  if (value === null || value === undefined || !/^-?\d+$/.test(String(value)))
    throw new Error('Invalid native ' + name)
  return BigInt(String(value))
}
const emptyLedger = (account: string): Ledger => ({
  account,
  lots: '0',
  entryQuoteAtomsPerLot: '0',
  reconstructedClosePnlUsd: '0',
  reportedPnlAtoms: null,
  reportedSides: 0,
  closingSides: 0,
  missingClosingPnl: 0,
  comparedClosingSides: 0,
  withinOneQuoteAtom: 0,
  feeFieldsMissing: 0,
  nonzeroFeeFields: 0,
})
function tradeSide(
  ledger: Ledger,
  delta: bigint,
  quotePerLot: Decimal | null,
  row: Row,
  side: 'ask' | 'bid',
) {
  const role = row.is_maker_ask === (side === 'ask') ? 'maker' : 'taker'
  const before = BigInt(ledger.lots)
  const after = before + delta
  const nativeBefore = row[role + '_position_size_before']
  if (nativeBefore != null && integer(nativeBefore, 'pretrade position') !== before) {
    throw new Error(
      'Archived pretrade lots disagree with checkpoint at trade ' + row.id + ', account ' + ledger.account,
    )
  }
  let basis = ledger.entryQuoteAtomsPerLot === null ? null : new MathD(ledger.entryQuoteAtomsPerLot)
  const entryQuote = row[role + '_entry_quote_before']
  if (nativeBefore != null && entryQuote != null && before !== 0n) {
    if (integer(entryQuote, 'entry quote') < 0n) throw new Error('Unexpected signed native quote basis')
    basis = new MathD(String(entryQuote)).div(before.toString()).abs()
  }
  const closing = before !== 0n && before > 0n !== delta > 0n
  if (quotePerLot === null) {
    if (ledger.account !== '281474976710654' && (!closing || (after !== 0n && after > 0n !== before > 0n)))
      throw new Error('Unpriced deleverage did not reduce the historical position')
    ledger.unpricedDeleverages = (ledger.unpricedDeleverages ?? 0) + 1
  }
  const reported = row[side + '_account_pnl']
  if (reported != null) {
    ledger.reportedPnlAtoms = (
      BigInt(ledger.reportedPnlAtoms ?? '0') + integer(reported, 'side P&L')
    ).toString()
    ledger.reportedSides++
  }
  if (closing) {
    const filled = Decimal.min(new MathD(before.toString()).abs(), new MathD(delta.toString()).abs())
    const realized =
      quotePerLot && basis
        ? quotePerLot
            .minus(basis)
            .mul(filled)
            .mul(before > 0n ? 1 : -1)
            .div(quoteScale.toString())
        : null
    ledger.reconstructedClosePnlUsd =
      realized && ledger.reconstructedClosePnlUsd !== null
        ? new MathD(ledger.reconstructedClosePnlUsd).plus(realized).toFixed()
        : null
    ledger.closingSides++
    if (reported == null) ledger.missingClosingPnl++
    else if (realized) {
      ledger.comparedClosingSides++
      if (realized.mul(quoteScale.toString()).minus(String(reported)).abs().lte(1))
        ledger.withinOneQuoteAtom++
    }
  }
  for (const field of [role + '_fee', 'integrator_' + role + '_fee']) {
    if (row[field] == null) ledger.feeFieldsMissing++
    else if (integer(row[field], 'fee field') !== 0n) ledger.nonzeroFeeFields++
  }
  if (after === 0n) basis = new MathD(0)
  else if (before === 0n || after > 0n !== before > 0n) basis = quotePerLot
  else if (!closing)
    basis =
      basis && quotePerLot
        ? basis
            .mul(new MathD(before.toString()).abs())
            .plus(quotePerLot.mul(new MathD(delta.toString()).abs()))
            .div(new MathD(after.toString()).abs())
        : null
  ledger.lots = after.toString()
  ledger.entryQuoteAtomsPerLot = basis?.toFixed() ?? null
}

export async function replayLighterDay(params: ReplayParams) {
  const { network, date, asset, previous, inputs } = params
  const spec =
    params.listing ??
    (historyMarkets[network] as Record<string, ReturnType<typeof units>>)[marketAsset(network, asset)]
  const market = {
    slot: spec.slot,
    lotsPerUnit: spec.lotsPerUnit,
    priceTicksPerDollar: spec.priceTicksPerDollar,
    ...(params.listing ? { epoch: params.listing.epoch } : {}),
  }
  const start = dayStart(date)
  if (previous) {
    const seed = previous.checkpoint
    if (
      seed.version !== historyVersion ||
      seed.network !== network ||
      seed.asset !== asset ||
      seed.market.slot !== market.slot ||
      seed.market.epoch !== market.epoch ||
      seed.market.lotsPerUnit !== market.lotsPerUnit ||
      seed.market.priceTicksPerDollar !== market.priceTicksPerDollar ||
      seed.nextDate !== date ||
      digest(JSON.stringify(seed)) !== previous.sha256
    ) {
      throw new Error('Checkpoint hash, market or UTC boundary mismatch')
    }
  } else if (date !== (params.listing?.createdAt.slice(0, 10) ?? genesisMarkets[network].date))
    throw new Error('An adjacent, verified historical checkpoint is required')
  if (inputs.length !== 2 || inputs.some((x) => !/^[a-f0-9]{64}$/.test(x.sha256)))
    throw new Error('Trade and OI digests required')
  const accounts = new Map((previous?.checkpoint.accounts ?? []).map((a) => [a.account, { ...a }]))
  let lastId = previous?.checkpoint.lastId ? BigInt(previous.checkpoint.lastId) : null
  let lastBlock = previous?.checkpoint.lastBlock ? BigInt(previous.checkpoint.lastBlock) : null
  const chain = previous?.sha256 ?? null
  const identity = digest(
    JSON.stringify([
      historyVersion,
      network,
      asset,
      spec.slot,
      spec.lotsPerUnit,
      spec.priceTicksPerDollar,
      date,
      inputs,
      chain,
      ...(params.listing ? [params.listing.epoch] : []),
    ]),
  )
  const lineage: NonNullable<SnapshotMeta['inputs']> = [...inputs]
  if (params.listing)
    lineage.push({ uri: 'urn:lighter:market-creation:' + params.listing.tx, sha256: params.listing.epoch })
  if (chain) lineage.push({ uri: 'urn:sha256:' + chain, sha256: chain })
  const gaps: LighterCheckpoint['gaps'] = []
  let trades = 0,
    liquidations = 0,
    tradeSidesReported = 0
  let markCount = 0,
    lastTime = start
  let end = start + hour
  const checks: { asOf: string; positions: number; grossBase: string; markUsd: string }[] = []
  const instance = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '384MB' })
  try {
    const db = await instance.connect()
    try {
      await db.run("SET TimeZone='UTC'")
      const oi = (
        await db.runAndReadAll(
          'select epoch_ms(hour) ts, open_interest::varchar oi, mark_price::varchar mark from read_parquet($file) where symbol=$asset order by hour',
          { file: params.oiFile, asset },
        )
      ).getRowObjectsJson()
      const controls = new Map(oi.map((r) => [Number(r.ts), r]))
      if (
        controls.size !== oi.length ||
        oi.some((r) => Number(r.ts) % hour || Number(r.ts) < start || Number(r.ts) >= start + 24 * hour)
      )
        throw new Error('Duplicate or misaligned OI observation')
      async function closeHour() {
        if (params.listing && end <= Date.parse(params.listing.createdAt)) return
        const control = controls.get(end - hour)
        if (!accounts.size && (!control || (control.oi != null && new MathD(String(control.oi)).isZero())))
          return
        const asOf = new Date(end).toISOString()
        if (
          !control ||
          control.oi == null ||
          control.mark == null ||
          !new MathD(String(control.mark)).isFinite() ||
          !new MathD(String(control.mark)).gt(0)
        ) {
          gaps.push({ asOf, reason: 'Missing archived OI or valid mark' })
          return
        }
        let longs = 0n,
          shorts = 0n
        const legs: SnapshotData['positions'] = []
        const wallets: SnapshotData['wallets'] = []
        let openPositions = 0
        for (const a of accounts.values()) {
          const id = 'lighter:' + network + ':' + a.account
          if (params.onSnapshot) wallets.push({ id, address: id, label: 'Account ' + a.account })
          const lots = BigInt(a.lots)
          if (lots === 0n) continue
          if (lots > 0n) longs += lots
          else shorts -= lots
          openPositions++
          if (!params.onSnapshot) continue
          legs.push({
            id: id + '/' + asset,
            marketId: String(spec.slot),
            walletId: id,
            account: a.account,
            venue: 'lighter',
            deployment: network,
            asset,
            signedSize: new MathD(a.lots).div(spec.lotsPerUnit).toFixed(),
            markUsd: String(control.mark),
            entryUsd:
              a.entryQuoteAtomsPerLot === null
                ? null
                : new MathD(a.entryQuoteAtomsPerLot)
                    .mul(spec.lotsPerUnit)
                    .div(quoteScale.toString())
                    .toFixed(),
          })
        }
        const grossBase = new MathD((longs + shorts).toString()).div(spec.lotsPerUnit).toFixed()
        if (longs !== shorts) throw new Error('Unbalanced matched market')
        if (!new MathD(grossBase).eq(String(control.oi))) {
          gaps.push({
            asOf,
            reason: 'Gross OI mismatch',
            replayGrossBase: grossBase,
            archivedGrossBase: String(control.oi),
          })
          return
        }
        checks.push({ asOf, positions: openPositions, grossBase, markUsd: String(control.mark) })
        markCount++
        if (params.onSnapshot)
          await params.onSnapshot({
            meta: {
              id: `lh-${network}-${asset}-${end}-${identity.slice(0, 24)}`,
              asOf,
              publishedAt: params.publishedAt,
              source: 'exchange',
              state: 'provisional',
              coverage: 'partial',
              coverageKey: `lighter/${network}/${asset}/perp`,
              methodologyVersion: params.listing
                ? 'lighter-listed-v1/' + params.listing.epoch
                : historyVersion,
              venues: ['lighter'],
              cohortAvailable: false,
              inputs: lineage,
              limitations: [
                `Archived Lighter ${network} ${asset} native accounts only. Quote amounts assume USD parity.`,
                'Wallet ownership, account funding and complete net realized profit are unverified. Reported trade P&L components are retained separately in the daily checkpoint.',
                ...([...accounts.values()].some((a) => a.unpricedDeleverages)
                  ? [
                      'Unpriced deleverage transfers contribute native size. Unknown execution prices and affected cumulative closing P&L are unavailable.',
                    ]
                  : []),
              ],
            },
            wallets,
            positions: legs,
            members: [],
            profits: wallets.map((w) => ({
              walletId: w.id,
              venue: 'lighter',
              asset,
              netRealized30dUsd: null,
            })),
          })
      }
      const result = await db.stream(
        'select * from read_parquet($file) as t where market_id=$slot order by t.l2_block_height,t.id',
        { file: params.tradeFile, slot: spec.slot },
      )
      try {
        for await (const batch of result.yieldRowObjectJson())
          for (const row of batch) {
            if (
              params.listing &&
              Number(integer(row.timestamp, 'timestamp')) < Date.parse(params.listing.createdAt)
            )
              continue
            if (
              row.public_market_index != null &&
              (!params.listing || Number(row.public_market_index) !== params.listing.slot)
            ) {
              throw new Error(
                'Public market index is present; qualify this slot-to-market epoch before resuming',
              )
            }
            const ts = Number(integer(row.timestamp, 'timestamp')),
              id = integer(row.id, 'id'),
              block = integer(row.l2_block_height, 'block')
            if (
              ts < lastTime ||
              ts >= start + 24 * hour ||
              (lastId !== null && id <= lastId) ||
              (lastBlock !== null && block < lastBlock)
            )
              throw new Error('Trade ID, timestamp or block discontinuity')
            while (ts >= end) {
              await closeHour()
              end += hour
            }
            const lots = integer(row.size, 'size'),
              ticks = integer(row.price, 'price'),
              quote = integer(row.usdc_amount, 'quote')
            const deleverage = row.trade_type === 'deleverage' && ticks === 0n
            if (
              lots <= 0n ||
              quote <= 0n ||
              (!deleverage &&
                (ticks <= 0n ||
                  quote * BigInt(spec.lotsPerUnit * spec.priceTicksPerDollar) !== lots * ticks * quoteScale))
            )
              throw new Error('Archived quote disagrees with configured market units')
            if (row.trade_type !== 'trade' && row.trade_type !== 'liquidation' && !deleverage)
              throw new Error('Unsupported archived trade type: ' + row.trade_type)
            if (typeof row.is_maker_ask !== 'boolean') throw new Error('Missing maker side')
            const ask = integer(row.ask_account_id, 'ask'),
              bid = integer(row.bid_account_id, 'bid')
            if (ask < 0n || bid < 0n || ask === bid || ask === 281474976710655n || bid === 281474976710655n)
              throw new Error('Unsupported settlement account or self execution')
            if (deleverage && (row.is_maker_ask ? ask : bid) !== 281474976710654n)
              throw new Error('Unsupported counterparty for unpriced deleverage')
            const price = deleverage ? null : new MathD(quote.toString()).div(lots.toString())
            for (const side of ['ask', 'bid'] as const) {
              const account = (side === 'ask' ? ask : bid).toString()
              const ledger = accounts.get(account) ?? emptyLedger(account)
              tradeSide(ledger, side === 'ask' ? -lots : lots, price, row, side)
              accounts.set(account, ledger)
              if (row[side + '_account_pnl'] != null) tradeSidesReported++
            }
            if (row.trade_type === 'liquidation') liquidations++
            trades++
            lastBlock = block
            lastId = id
            lastTime = ts
          }
      } finally {
        result.closeSync()
      }
      while (end <= start + 24 * hour) {
        await closeHour()
        end += hour
      }
    } finally {
      db.closeSync()
    }
  } finally {
    instance.closeSync()
  }
  // The full daily partition can precede the first trade in a settlement-listed market.
  // An empty state can seed the next day, but it never produces a marked observation.
  const emptySinceListing =
    !!params.listing &&
    !accounts.size &&
    !trades &&
    !gaps.length &&
    (!previous || previous.checkpoint.emptySinceListing === true)
  if (!markCount && !emptySinceListing) throw new Error('No reconciled market hour in this UTC day')
  if (!emptySinceListing && checks.at(-1)?.asOf !== new Date(start + 24 * hour).toISOString())
    throw new Error('Day-end OI did not reconcile. No checkpoint may advance: ' + JSON.stringify(gaps.at(-1)))
  const checkpoint: LighterCheckpoint = {
    version: historyVersion,
    network,
    asset,
    nextDate: offsetDay(date, 1),
    market,
    inputs,
    gaps,
    previous: chain,
    ...(emptySinceListing ? { emptySinceListing: true as const } : {}),
    lastId: lastId?.toString() ?? null,
    lastBlock: lastBlock?.toString() ?? null,
    accounts: Array.from(accounts.values()).sort((a, b) => a.account.localeCompare(b.account, 'en')),
  }
  return { checkpoint, checks, trades, liquidations, tradeSidesReported }
}
