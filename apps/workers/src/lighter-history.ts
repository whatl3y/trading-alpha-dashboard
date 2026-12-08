import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { connect, migrate, publishSnapshot } from '@exposure/db'
import { genesisMarkets } from '@exposure/lake/lighter-genesis'
import {
  dayStart,
  historyMarkets,
  listingAt,
  type ListingCatalog,
  marketAsset,
  offsetDay,
  replayLighterDay,
  type HistoryAsset,
} from '@exposure/lake/lighter-history'
import { archivePart, loadOpening, saveOpening } from './lighter-history-cache'
const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'core' },
    market: { type: 'string', default: 'ETH' },
    from: { type: 'string' },
    through: { type: 'string' },
    catalog: { type: 'string' },
    'listing-days': { type: 'boolean', default: false },
    'catalog-sha256': { type: 'string' },
    offline: { type: 'boolean', default: false },
    publish: { type: 'boolean', default: false },
  },
})
const { network, market, through } = values
if (network !== 'core' && network !== 'robinhood') throw new Error('Choose --network core or robinhood')
const catalogBytes = values.catalog ? await readFile(values.catalog) : undefined
if (
  values['catalog-sha256'] &&
  (!catalogBytes || createHash('sha256').update(catalogBytes).digest('hex') !== values['catalog-sha256'])
)
  throw new Error('Market catalog changed after job creation')
const catalog: ListingCatalog | undefined = catalogBytes
  ? JSON.parse(catalogBytes.toString('utf8'))
  : undefined
if (values['listing-days'] && (!catalog || market !== 'all'))
  throw new Error('--listing-days requires --catalog and --market all')
if (catalog && market !== 'all' && !values.from) throw new Error('Dated single-market replay requires --from')
const markets = catalog
  ? market === 'all'
    ? [...new Set(catalog.listings.filter((r) => r.perpetual).map((r) => r.symbol))]
    : [market]
  : (market === 'all' ? Object.keys(historyMarkets[network]) : [market]).map((v) => marketAsset(network, v))
const first =
  values.from ??
  (catalog
    ? catalog.listings
        .filter((r) => r.perpetual)
        .map((r) => r.createdAt.slice(0, 10))
        .sort()[0]
    : genesisMarkets[network].date)
if (!through || dayStart(first) > dayStart(through) || first < genesisMarkets[network].date)
  throw new Error('Specify an inclusive --through YYYY-MM-DD on or after --from and network genesis')
const root = process.env.SOURCE_DATA_DIR ?? '.data'
const db = values.publish ? connect() : undefined
if (
  catalog &&
  (catalog.network !== network || dayStart(through) + 86400000 > Date.parse(catalog.throughTime))
)
  throw new Error('Date range exceeds the confirmed settlement catalog')
const blocked = new Set<string>()
try {
  if (db) await migrate(db)
  for (let date = first; date <= through; date = offsetDay(date, 1)) {
    let active = markets
    if (catalog && market === 'all') {
      const bySlot = new Map<number, ListingCatalog['listings'][number]>()
      for (const row of [...catalog.listings].sort((a, b) => a.height - b.height || a.logIndex - b.logIndex))
        if (row.createdAt.slice(0, 10) <= date) bySlot.set(row.slot, row)
      active = [
        ...new Set(
          [...bySlot.values()]
            .filter((r) => r.perpetual && (!values['listing-days'] || r.createdAt.slice(0, 10) === date))
            .map((r) => r.symbol),
        ),
      ]
    }
    if (!active.length) continue
    if (!catalog && active.every((a) => blocked.has(a))) break
    let files: Promise<Awaited<ReturnType<typeof archivePart>>[]> | undefined
    for (const asset of active) {
      let key: HistoryAsset = asset
      if (blocked.has(key)) continue
      let published = 0
      try {
        const listing = catalog ? listingAt(catalog, network, asset, date) : undefined
        if (listing) key = asset + '/' + listing.epoch
        if (blocked.has(key)) continue
        const inception = listing?.createdAt.slice(0, 10) ?? genesisMarkets[network].date
        const previous =
          date === inception ? undefined : await loadOpening(root, network, asset, date, listing?.epoch)
        files ??= Promise.all([
          archivePart(root, network, date, 'trades', values.offline),
          archivePart(root, network, date, 'oi', values.offline),
        ])
        const [trades, oi] = await files
        const result = await replayLighterDay({
          network,
          asset,
          listing,
          date,
          tradeFile: trades.file,
          oiFile: oi.file,
          previous,
          inputs: [trades.input, oi.input],
          publishedAt: new Date().toISOString(),
          onSnapshot: db
            ? async (cut) => {
                if (await publishSnapshot(db, cut)) published++
              }
            : undefined,
        })
        const saved = await saveOpening(root, result.checkpoint)
        console.log(
          JSON.stringify({
            network,
            asset,
            date,
            openingCheckpoint: result.checkpoint.previous,
            nextCheckpoint: saved.sha256,
            inputs: result.checkpoint.inputs,
            eligibleHours: result.checks.length,
            ...(result.checkpoint.emptySinceListing ? { emptySinceListing: true } : {}),
            gaps: result.checkpoint.gaps,
            accounts: result.checkpoint.accounts.length,
            trades: result.trades,
            liquidations: result.liquidations,
            tradeSidesWithReportedPnl: result.tradeSidesReported,
            published,
          }),
        )
      } catch (e) {
        process.exitCode = 2
        blocked.add(key)
        console.error(
          JSON.stringify({
            network,
            asset,
            date,
            published,
            error: e instanceof Error ? e.message : String(e),
          }),
        )
      }
    }
  }
} finally {
  await db?.destroy()
}
