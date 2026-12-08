import { readFile, stat, statfs, mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  bracketPositions,
  nativeMarketNames,
  evaluateProfitWindow,
  fileDigest,
  inventoryWindow,
  rollupProfitHour,
} from '@exposure/lake/hl-profit'
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    hour: { type: 'string', default: '2025-09-27T10:00:00Z' },
    markets: { type: 'string', default: 'BTC,ETH' },
    exclude: { type: 'string' },
    fills: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
    funding: { type: 'string' },
    inventory: { type: 'string', default: '.data/archive-inventory' },
    from: { type: 'string' },
    to: { type: 'string' },
    root: { type: 'string' },
  },
})
const at = Date.parse(values.hour),
  hour = 3600000
if (!Number.isFinite(at) || at % hour) throw new Error('Expected aligned UTC hour')
const cmd = positionals[0],
  markets = values.markets.split(',')
if (cmd === 'bracket') {
  if (!values.fills || !values.before || !values.funding || markets.length !== 1)
    throw new Error('Supply before and after fill files, funding file and one market')
  const files = [values.before, values.fills, values.funding]
  const digests = await Promise.all(files.map(fileDigest))
  console.log(
    JSON.stringify({
      sourceDigests: digests,
      report: await bracketPositions(values.before, values.fills, values.funding, markets[0], at),
    }),
  )
} else if (cmd === 'benchmark') {
  if (!values.fills || !values.before || !values.after || !values.funding)
    throw new Error('Supply before, fills, after and funding')
  const root = values.root ?? (await mkdtemp(path.join(os.tmpdir(), 'hl-benchmark-')))
  const raw = async (file: string) => ({
    uri: 'file:' + path.basename(file),
    file,
    sha256: await fileDigest(file),
  })
  const fills = await raw(values.fills),
    funding = await raw(values.funding),
    previousFills = await raw(values.before),
    nextFills = await raw(values.after)
  const omitted = values.exclude?.split(',') ?? []
  const scoped = (
    values.markets === 'observed-native' ? await nativeMarketNames(funding.file) : markets
  ).filter((m) => !omitted.includes(m))
  const laps = []
  for (let i = 0; i < 3; i++) {
    const start = performance.now(),
      { partition, control } = await rollupProfitHour({
        root,
        from: at,
        markets: scoped,
        previousFills,
        fills,
        nextFills,
        funding,
      }),
      mid = performance.now()
    const w = await evaluateProfitWindow([partition], at, at + hour, scoped),
      stop = performance.now()
    laps.push({
      rollupMs: Math.round(mid - start),
      windowMs: Math.round(stop - mid),
      outputBytes: (await stat(partition.file)).size,
      rows: w.rows.length,
      control,
    })
  }
  console.log(
    JSON.stringify({
      marketCount: scoped.length,
      omitted,
      at,
      sourceDigests: [fills.sha256, funding.sha256],
      rawBytes: (await stat(fills.file)).size + (await stat(funding.file)).size,
      maxRssKiB: process.resourceUsage().maxRSS,
      laps,
    }),
  )
} else if (cmd === 'size') {
  const to = Date.parse(values.to ?? ''),
    from = Date.parse(values.from ?? '')
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from % hour || to % hour || from >= to)
    throw new Error('Expected UTC hour bounds')
  const series: Record<string, unknown> = {}
  for (const s of ['hl-fills', 'hl-funding']) {
    const listing = JSON.parse(await readFile(path.join(values.inventory, s + '-listing.json'), 'utf8'))
    series[s] = {
      listedAt: listing.listedAt,
      ...inventoryWindow(listing.entries, from, to),
      boundaryBytes:
        s === 'hl-fills'
          ? inventoryWindow(listing.entries, from - hour, from).bytes +
            inventoryWindow(listing.entries, to, to + hour).bytes
          : 0,
    }
  }
  const fs = await statfs('.', { bigint: true })
  console.log(JSON.stringify({ from, to, series, availableBytes: String(fs.bavail * fs.bsize) }))
} else throw new Error('Use bracket, benchmark, or size')
