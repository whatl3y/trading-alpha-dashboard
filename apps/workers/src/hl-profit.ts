import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { SnapshotData } from '@exposure/core'
import { fundingKey, fundingRoot, utcHour } from '@exposure/adapters'
import { connect, createRepository, migrate, publishSnapshot } from '@exposure/db'
import { storeObject } from '@exposure/lake'
import { makeActivityDay } from '@exposure/lake/hl-activity-day'
import {
  applyProfitWindows,
  PROFIT_VERSION,
  evaluateProfitWindow,
  fileDigest,
  rollupProfitDay,
  rollupProfitHour,
  type ProfitAttestation,
  type ProfitPartition,
  type ProfitWindow,
} from '@exposure/lake/hl-profit'

const DAY = 86400000,
  HOUR = 3600000
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    markets: { type: 'string', default: 'ETH,BTC' },
    root: { type: 'string' },
    fills: { type: 'string' },
    'previous-fills': { type: 'string' },
    'next-fills': { type: 'string' },
    funding: { type: 'string' },
    out: { type: 'string' },
    cut: { type: 'string' },
    snapshot: { type: 'string' },
    'profit-proof': { type: 'string' },
    'cohort-proof': { type: 'string' },
    'platform-markets': { type: 'string' },
    'snapshot-assets': { type: 'string' },
    manifests: { type: 'string' },
    publish: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const root = path.resolve(values.root ?? process.env.SOURCE_DATA_DIR ?? '.data/sources')
const dir = path.join(root, 'hl-profit', 'manifests')
const markets = values.markets.split(',').sort()
const start = utcHour(values.from ?? '2025-09-27T10:00:00Z')
const command = positionals[0] ?? 'hour'
async function json<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T
}
async function writeJson(file: string, data: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  await rename(tmp, file)
}
async function manifests() {
  if (values.manifests) return json<ProfitPartition[]>(values.manifests)
  await mkdir(dir, { recursive: true })
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
  const parsed: ProfitPartition[] = []
  for (let offset = 0; offset < names.length; offset += 32)
    parsed.push(
      ...(await Promise.all(
        names.slice(offset, offset + 32).map((n) => json<ProfitPartition>(path.join(dir, n))),
      )),
    )
  return parsed.filter((p) => p.version === PROFIT_VERSION)
}
async function record(p: ProfitPartition) {
  const key = createHash('sha256')
    .update(JSON.stringify([p.from, p.until, p.markets, p.inputs, p.sha256]))
    .digest('hex')
  await writeJson(path.join(dir, key + '.json'), p)
}
async function take(source: string, local?: string) {
  if (local)
    return { file: local, uri: pathToFileURL(path.resolve(local)).href, sha256: await fileDigest(local) }
  const response = await fetch(source, { signal: AbortSignal.timeout(90000) })
  if (!response.ok || !response.body)
    throw new Error('Public archive read failed ' + response.status + ' ' + source)
  const bytes = response.headers.get('content-length')
  return {
    ...(await storeObject(
      root,
      Readable.from(response.body as AsyncIterable<Uint8Array>),
      'parquet',
      384 * 1024 * 1024,
      bytes ? Number(bytes) : undefined,
    )),
    uri: source,
  }
}
function report(w: ProfitWindow) {
  return {
    from: new Date(w.from).toISOString(),
    until: new Date(w.until).toISOString(),
    markets: w.markets,
    missingHours: w.missingHours.length,
    completePartitions: w.completePartitions,
    accountMarketRows: w.rows.length,
    traders: new Set(w.rows.map((r) => r.account)).size,
    unresolvedAccountMarkets: w.rows.filter((r) => r.unresolvedLegs).length,
    tradingAccountMarkets: w.rows.filter((r) => r.legs > 0).length,
    reducingOrderMarketCount: w.rows.reduce((s, r) => s + r.reducingOrders, 0),
    accountDigest: w.accountDigest,
    partitionDigest: w.partitionDigest,
  }
}
if (values.help)
  console.log(
    'hl-profit hour|day|window|observed|activity|apply. Use observed --snapshot <native-id> --markets BTC,ETH --publish for the archived 30-day USDC ledger. See packages/adapters/HL-PROFIT.md.',
  )
else if (command === 'hour') {
  const end = values.to ? utcHour(values.to) : start + HOUR
  const paths = [values['previous-fills'], values.fills, values['next-fills'], values.funding]
  if (
    end <= start ||
    end - start > 24 * HOUR ||
    (paths.some(Boolean) && (end - start !== HOUR || paths.some((p) => !p)))
  )
    throw new Error(
      'Use 1–24 hours. Offline replay needs previous-fills, fills, next-fills and funding for one hour.',
    )
  const cache = new Map<number, Promise<Awaited<ReturnType<typeof take>>>>()
  function acquire(t: number, local?: string) {
    const iso = new Date(t).toISOString()
    const fillKey = `v1.1/hyperliquid/parquet/fills/date=${iso.slice(0, 10)}/node_fills_by_block-${iso.slice(11, 13)}.parquet`
    let pending = cache.get(t)
    if (!pending) {
      pending = take(fundingRoot + '/' + fillKey, local)
      cache.set(t, pending)
    }
    return pending
  }
  for (let t = start; t < end; t += HOUR) {
    const [previousFills, fills, nextFills, funding] = await Promise.all([
      acquire(t - HOUR, paths[0]),
      acquire(t, paths[1]),
      acquire(t + HOUR, paths[2]),
      take(fundingRoot + '/' + fundingKey(t), paths[3]),
    ])
    cache.delete(t - HOUR)
    const { partition, control } = await rollupProfitHour({
      root,
      from: t,
      markets,
      previousFills,
      fills,
      nextFills,
      funding,
    })
    await record(partition)
    console.log(
      JSON.stringify({
        partition,
        control,
        preview: report(await evaluateProfitWindow([partition], t, t + HOUR, markets)),
      }),
    )
  }
} else if (command === 'day') {
  const ps = (await manifests()).filter(
    (p) =>
      p.from >= start &&
      p.until <= start + DAY &&
      p.until - p.from === HOUR &&
      JSON.stringify(markets) === JSON.stringify(p.markets),
  )
  const result = await rollupProfitDay(root, ps)
  await record(result)
  console.log(JSON.stringify(result))
} else if (command === 'window') {
  const end = utcHour(values.to ?? new Date(start + 30 * DAY).toISOString())
  const window = await evaluateProfitWindow(await manifests(), start, end, markets)
  if (values.out) await writeJson(values.out, window)
  console.log(JSON.stringify(report(window)))
  if (!window.completePartitions) process.exitCode = 2
} else if (command === 'activity') {
  if (!values.snapshot || !values.publish)
    throw new Error('Provide --snapshot and --publish for a 30-day observed ledger')
  const db = connect()
  try {
    await migrate(db)
    const source = await createRepository(db, 'exchange').get(values.snapshot)
    const window = source?.meta.observedCashflows
    if (!source || !window || source.meta.activity?.length || source.meta.venues.join() !== 'hyperliquid')
      throw new Error('Expected the original observed Hyperliquid ledger')
    const first = Date.parse(window.from),
      end = Date.parse(window.until)
    const daily = (await manifests())
      .filter(
        (p) =>
          p.until - p.from === DAY &&
          p.from >= first &&
          p.until <= end &&
          JSON.stringify(p.markets) === JSON.stringify(window.assets),
      )
      .sort((a, b) => a.from - b.from)
    if (daily.length !== 30 || daily.some((p, i) => p.from !== first + i * DAY))
      throw new Error('Expected 30 consecutive daily ledger manifests')
    const digest = createHash('sha256')
      .update(JSON.stringify(daily.flatMap((p) => p.inputs.map((i) => [i.uri, i.sha256]))))
      .digest('hex')
    if (!source.meta.inputs?.some((i) => i.uri === 'urn:hl-profit:source-window' && i.sha256 === digest))
      throw new Error('Source revisions differ from the observed ledger')
    const summaries = []
    for (const day of daily) {
      const marker = path.join(root, 'hl-activity', 'v2', day.sha256 + '.json')
      let result: Awaited<ReturnType<typeof makeActivityDay>>
      try {
        result = await json(marker)
        if (
          result.ledgerSha256 !== day.sha256 ||
          result.part.schema !== 'hl-activity-v2' ||
          !/^[0-9a-f]{64}$/.test(result.part.sha256)
        )
          throw new Error('Invalid daily activity checkpoint')
        if (
          (await fileDigest(path.join(root, 'objects', result.part.sha256 + '.parquet'))) !==
          result.part.sha256
        )
          throw new Error('Daily activity checkpoint digest mismatch')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        result = await makeActivityDay(root, day)
        await writeJson(marker, result)
      }
      summaries.push(result)
      console.log(JSON.stringify(result))
    }
    const activity = summaries.map((r) => r.part)
    const id =
      'hl-activity-' +
      createHash('sha256')
        .update(JSON.stringify([source.meta.id, activity]))
        .digest('hex')
    const snapshot = {
      ...source,
      meta: {
        ...source.meta,
        id,
        publishedAt: new Date().toISOString(),
        activity,
        inputs: [
          ...(source.meta.inputs ?? []),
          ...activity.map((p) => ({ uri: 'urn:hl-activity:' + p.from, sha256: p.sha256 })),
        ],
      },
    }
    const published = await publishSnapshot(db, snapshot)
    console.log(
      JSON.stringify({
        snapshot: id,
        parent: source.meta.id,
        published,
        days: daily.length,
        fills: summaries.reduce((n, r) => n + r.fills, 0),
        funding: summaries.reduce((n, r) => n + r.funding, 0),
        bytes: summaries.reduce((n, r) => n + r.bytes, 0),
      }),
    )
  } finally {
    await db.destroy()
  }
} else if (command === 'observed') {
  if (!values.snapshot || !values.publish)
    throw new Error('Provide --snapshot and --publish for the scoped historical trading ledger')
  const db = connect()
  try {
    await migrate(db)
    const source = await createRepository(db, 'exchange').get(values.snapshot)
    if (
      !source ||
      source.meta.venues.join() !== 'hyperliquid' ||
      source.meta.sourceCuts ||
      source.meta.observedCashflows
    )
      throw new Error('Expected a native Hyperliquid position snapshot')
    const at = Date.parse(source.meta.asOf)
    const ledger = await evaluateProfitWindow(await manifests(), at - 30 * DAY, at, markets)
    if (!ledger.completePartitions || ledger.missingHours.length)
      throw new Error('Missing hours in the 30-day ledger')
    if (markets.some((m) => !source.positions.some((p) => p.asset === m)))
      throw new Error('Position source does not cover every requested market')
    const positions = source.positions.filter((p) => markets.includes(p.asset))
    const ids = [
      ...new Set([...positions.map((p) => p.walletId), ...ledger.rows.map((p) => p.account)]),
    ].sort()
    const unresolvedAccounts = new Set(ledger.rows.filter((r) => r.unresolvedLegs).map((r) => r.account)).size
    const observedCashflows = {
      from: new Date(ledger.from).toISOString(),
      until: source.meta.asOf,
      assets: markets,
      currency: 'USDC' as const,
      unresolvedAccounts,
    }
    const id =
      'hl-observed-' +
      createHash('sha256')
        .update(JSON.stringify([source.meta.id, ledger.accountDigest, ledger.partitionDigest, markets]))
        .digest('hex')
    const snapshot: SnapshotData = {
      meta: {
        ...source.meta,
        id,
        publishedAt: new Date().toISOString(),
        observedCashflows,
        cohortAvailable: false,
        coverage: 'partial',
        coverageKey: 'hyperliquid/core/' + markets.join('+') + '/observed-usdc',
        inputs: [
          ...(source.meta.inputs ?? []),
          { uri: 'urn:hl-profit:source-window', sha256: ledger.partitionDigest },
        ],
        limitations: [
          `Only ${markets.join(', ')} native perpetual books are included. Archived USDC cash flows are closed trade P&L minus fees plus signed funding. Backstop, ADL and vault-netting legs leave the affected account-market result unavailable. External reconciliation, wallet roles and platform-wide membership are pending.`,
          ...(source.meta.limitations ?? []).map((l) => 'Parent position source: ' + l),
        ],
      },
      wallets: ids.map((id) => ({ id, address: id, label: '' })),
      positions,
      members: [],
      profits: ledger.rows.map((r) => ({
        walletId: r.account,
        venue: 'hyperliquid',
        deployment: 'HyperCore',
        asset: r.market,
        netRealized30dUsd: null,
        reportedCashflow: {
          realized: r.realized,
          fee: r.fee,
          funding: r.funding,
          net: r.unresolvedLegs ? null : r.net,
          unresolvedLegs: r.unresolvedLegs ?? 0,
        },
      })),
    }
    const published = await publishSnapshot(db, snapshot)
    console.log(
      JSON.stringify({
        snapshot: id,
        published,
        wallets: ids.length,
        positions: positions.length,
        unresolvedAccounts,
        window: report(ledger),
      }),
    )
  } finally {
    await db.destroy()
  }
} else if (command === 'apply') {
  if (
    !values.cut ||
    !values['profit-proof'] ||
    !values['snapshot-assets'] ||
    (!values.out && !values.publish)
  )
    throw new Error('Use --cut, --profit-proof, --snapshot-assets and --out or --publish')
  const cut = await json<SnapshotData>(values.cut),
    ps = await manifests(),
    at = Date.parse(cut.meta.asOf),
    day = Math.floor(at / DAY) * DAY
  const profit = await evaluateProfitWindow(ps, at - 30 * DAY, at, markets)
  const otherMarkets = (values['platform-markets'] ?? values.markets).split(',').sort()
  const membership =
    at === day && JSON.stringify(markets) === JSON.stringify(otherMarkets)
      ? profit
      : await evaluateProfitWindow(ps, day - 30 * DAY, day, otherMarkets)
  const proof = await json<ProfitAttestation>(values['profit-proof'])
  const cohort = values['cohort-proof'] ? await json<ProfitAttestation>(values['cohort-proof']) : undefined
  const result = applyProfitWindows(
    cut,
    profit,
    membership,
    proof,
    cohort,
    values['snapshot-assets'].split(','),
    new Date().toISOString(),
  )
  if (values.out) await writeJson(values.out, result)
  if (values.publish) {
    const db = connect()
    try {
      await migrate(db)
      await publishSnapshot(db, result)
    } finally {
      await db.destroy()
    }
  }
  console.log(
    JSON.stringify({ snapshot: result.meta, profits: result.profits.length, members: result.members.length }),
  )
} else throw new Error('Unknown command. Expected hour, day, window, observed, activity or apply.')
