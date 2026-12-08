import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { fundingRoot, utcHour } from '@exposure/adapters'
import type { SnapshotData } from '@exposure/core'
import { connect, migrate, publishSnapshot } from '@exposure/db'
import { nativeFundingBook, readMarkedFunding, storeObject } from '@exposure/lake'
import { openFunding } from './sources'

const { values } = parseArgs({
  options: {
    hour: { type: 'string', default: '2025-09-27T10:00:00Z' },
    to: { type: 'string' },
    market: { type: 'string', default: 'ETH' },
    publish: { type: 'boolean', default: false },
  },
})
const market = values.market
if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,40}$/.test(market)) throw new Error('Expected native market or all-native')
const start = utcHour(values.hour)
const HOUR = 3600000
const end = values.to ? utcHour(values.to) : start + HOUR
if (end <= start || end - start > 24 * HOUR)
  throw new Error('Choose a window of 1–24 hours. --to is exclusive.')
const root = process.env.SOURCE_DATA_DIR ?? '.data/sources'
async function openContext(day: string) {
  const uri = `${fundingRoot}/v1.1/hyperliquid/parquet/asset_ctxs/date=${day}/data.parquet`
  const res = await fetch(uri, { signal: AbortSignal.timeout(90000) })
  if (!res.ok || !res.body) throw new Error(`Mark archive returned HTTP ${res.status} for ${uri}`)
  const bytes = res.headers.get('content-length')
  const object = await storeObject(
    root,
    Readable.from(res.body as AsyncIterable<Uint8Array>),
    'parquet',
    128 * 1024 * 1024,
    bytes ? Number(bytes) : undefined,
  )
  return { ...object, uri }
}
const db = values.publish ? connect() : null
const contexts = new Map<string, Awaited<ReturnType<typeof openContext>>>()
try {
  if (db) await migrate(db)
  for (let hour = start; hour < end; hour += HOUR) {
    const asOf = new Date(hour).toISOString()
    const day = asOf.slice(0, 10)
    try {
      const context = contexts.get(day) ?? (await openContext(day))
      contexts.set(day, context)
      const funding = await openFunding(root, hour)
      const allNative = market === 'all-native'
      const book = allNative ? await nativeFundingBook(funding.file, context.file, hour) : null
      const single = book ? null : await readMarkedFunding(funding.file, context.file, hour, market)
      const accounts =
        book?.accounts ?? single!.accounts.map((a) => ({ ...a, market, markUsd: single!.markUsd }))
      const check = book?.funding ?? single!.funding
      const marketKey = book
        ? 'observed-native-' + createHash('sha256').update(book.markets.join('/')).digest('hex').slice(0, 16)
        : market
      const inputs = [
        { uri: funding.origin, sha256: funding.sha256 },
        { uri: context.uri, sha256: context.sha256 },
      ]
      const digest = createHash('sha256')
        .update('hl-native-funding-mark-v1/' + inputs.map((i) => i.sha256).join('/'))
        .digest('hex')
        .slice(0, 20)
      const snapshot: SnapshotData = {
        meta: {
          id: `hyperliquid-core-${marketKey}-${hour}-${digest}`,
          asOf,
          publishedAt: new Date().toISOString(),
          venues: ['hyperliquid'],
          coverage: 'partial',
          coverageKey: `hyperliquid/core/${marketKey}/perp`,
          source: 'exchange',
          state: 'provisional',
          cohortAvailable: false,
          inputs,
          limitations: [
            `HyperCore ${market} funding participants at block ${check.blockNumber}. Native sizes balance and reconcile to the archived open interest.`,
            'Valuation uses the UTC minute mark and assumes USD quote parity. Entry basis, profit history and parent-wallet links are unavailable.',
            ...(book
              ? [
                  `${book.markets.length} native markets have a priced, reconciled, nonempty book. HIP-3 markets are outside this scope.`,
                  ...book.exceptions.map((e) => e.market + ' excluded: ' + e.reason),
                ]
              : []),
            'The list of accounts awaits validation against an independent same-block position census.',
          ],
        },
        wallets: [...new Set(accounts.map((r) => r.account))].map((account) => ({
          id: account,
          address: account,
          label: '',
        })),
        positions: accounts.map(({ account, signedSize, market, markUsd }) => ({
          id: `${account}/${market}`,
          account,
          walletId: account,
          venue: 'hyperliquid',
          deployment: 'HyperCore',
          asset: market,
          signedSize,
          markUsd,
          entryUsd: null,
        })),
        profits: [],
        members: [],
      }
      const published = db ? await publishSnapshot(db, snapshot) : false
      console.log(
        JSON.stringify({
          snapshot: snapshot.meta,
          accounts: snapshot.wallets.length,
          positions: accounts.length,
          grossBase: single?.grossBase,
          markUsd: single?.markUsd,
          markets: book?.markets.length,
          exceptions: book?.exceptions.length,
          published,
        }),
      )
    } catch (error) {
      console.error(
        JSON.stringify({ asOf, market, error: error instanceof Error ? error.message : String(error) }),
      )
      process.exitCode = 1
    }
  }
} finally {
  await db?.destroy()
}
