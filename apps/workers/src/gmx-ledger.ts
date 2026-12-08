import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { utcHour } from '@exposure/adapters'
import { gmxEvm, type EvmNetwork } from '@exposure/adapters/gmx'
import { readGmxLedger, gmxUsd30 } from '@exposure/adapters/gmx-ledger'
import { createHash } from 'node:crypto'
import { connect, createRepository, migrate, publishSnapshot } from '@exposure/db'
import type { SnapshotData } from '@exposure/core'
import { storeObject } from '@exposure/lake'
import { recordGmx, replayGmx } from './gmx'
const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'arbitrum' },
    hour: { type: 'string' },
    replay: { type: 'string' },
    snapshot: { type: 'string' },
    publish: { type: 'boolean' },
  },
})
if (values.publish && !values.snapshot)
  throw new Error('Ledger publication requires a priced GMX source --snapshot')
const raw = values.replay ? JSON.parse(await readFile(values.replay, 'utf8')) : undefined
const network = (raw?.network ?? values.network) as EvmNetwork,
  hour = raw?.hour ?? values.hour
if (!Object.hasOwn(gmxEvm, network) || !hour)
  throw new Error('Provide --network arbitrum|avalanche|megaeth --hour <UTC> or --replay <transcript>')
if (raw && raw.operation !== 'gmx-position-ledger-v1') throw new Error('Unexpected transcript')
const batches: Parameters<typeof recordGmx>[1] = [],
  replay = raw ? replayGmx(raw) : undefined
const host = { arbitrum: 'arb-mainnet', avalanche: 'avax-mainnet', megaeth: 'megaeth-mainnet' }[network],
  key = process.env.ALCHEMY_API_KEY
const url =
  process.env.GMX_RPC_URL ?? (key && 'https://' + host + '.g.alchemy.com/v2/' + encodeURIComponent(key))
if (!url && !replay) throw new Error('Set GMX_RPC_URL or ALCHEMY_API_KEY')
const result = await readGmxLedger(network, replay?.rpc ?? recordGmx(url!, batches), utcHour(hour) / 1000)
replay?.finish()
const root = process.env.SOURCE_DATA_DIR ?? '.data/gmx'
const save = (x: unknown) => storeObject(root, Readable.from([JSON.stringify(x)]), 'json', 128 * 1024 * 1024)
const transcript = await save(
  raw ?? { version: 1, operation: 'gmx-position-ledger-v1', network, hour, batches },
)
const ledger = await save({ ...result, transcript: transcript.sha256 })
let publication
if (values.snapshot) {
  const db = connect()
  try {
    await migrate(db)
    const cut = await createRepository(db, 'exchange').get(values.snapshot)
    const deployment = 'gmx:v2:' + network
    if (
      !cut ||
      cut.meta.venues.join() !== 'gmx' ||
      cut.meta.sourceCuts ||
      cut.meta.asOf !== result.summary.until ||
      !cut.meta.inputs?.some((i) => i.sha256 === result.summary.closing.censusSha256) ||
      !cut.positions.length ||
      cut.positions.some((p) => p.deployment !== deployment) ||
      cut.meta.gmxExecutionWindow
    )
      throw new Error('Pin the original GMX source snapshot with the same closing census')
    const markets = new Map(cut.positions.map((p) => [p.marketId, p.asset]))
    const wallets = new Map(cut.wallets.map((w) => [w.id, w])),
      profits = new Set(cut.profits.map((p) => p.walletId + '/' + p.asset))
    const active = new Set<string>()
    let events = 0
    for (const r of result.events) {
      const asset = markets.get(r.market)
      if (!asset) continue
      const w: SnapshotData['wallets'][number] = wallets.get(r.account) ?? {
        id: r.account,
        address: r.account,
        label: '',
      }
      w.gmxExecutions ??= []
      w.gmxExecutions.push({
        walletId: r.account,
        venue: 'gmx',
        asset,
        deployment,
        marketId: r.market,
        side: r.long ? 'long' : 'short',
        block: r.block,
        tx: r.tx,
        logIndex: r.logIndex,
        action: r.increase ? 'increase' : 'decrease',
        sizeDeltaUsd: gmxUsd30(r.sizeDeltaUsd),
        basePnlUsd: gmxUsd30(r.basePnlUsd30),
        reportedCostUsdAtMin:
          r.fee && !r.exceptionalSettlement
            ? gmxUsd30(BigInt(r.fee.totalCostAtoms) * BigInt(r.fee.collateralMinPrice))
            : null,
        exceptionalSettlement: r.exceptionalSettlement,
      })
      active.add(w.id)
      wallets.set(w.id, w)
      events++
      if (!profits.has(w.id + '/' + asset)) {
        cut.profits.push({ walletId: w.id, asset, venue: 'gmx', deployment, netRealized30dUsd: null })
        profits.add(w.id + '/' + asset)
      }
    }
    cut.wallets = [...wallets.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))
    cut.positions.sort((a, b) => a.id.localeCompare(b.id, 'en'))
    cut.profits.sort(
      (a, b) => a.walletId.localeCompare(b.walletId, 'en') || a.asset.localeCompare(b.asset, 'en'),
    )
    const parent = cut.meta.id
    cut.meta = {
      ...cut.meta,
      id:
        'gmx-ledger-' +
        createHash('sha256')
          .update(JSON.stringify([parent, ledger.sha256]))
          .digest('hex'),
      publishedAt: new Date().toISOString(),
      inputs: [...cut.meta.inputs!, { uri: 'urn:sha256:' + ledger.sha256, sha256: ledger.sha256 }],
      gmxExecutionWindow: {
        from: result.summary.from,
        until: result.summary.until,
        deployment,
        ledger: ledger.sha256,
        traderCount: active.size,
        events,
        exampleWallet:
          [...active].sort(
            (a, b) =>
              (wallets.get(b)?.gmxExecutions?.length ?? 0) - (wallets.get(a)?.gmxExecutions?.length ?? 0) ||
              a.localeCompare(b, 'en'),
          )[0] ?? null,
      },
    }
    publication = {
      snapshot: cut.meta.id,
      parent,
      ...cut.meta.gmxExecutionWindow,
      published: values.publish ? await publishSnapshot(db, cut) : false,
    }
  } finally {
    await db.destroy()
  }
}
console.log(
  JSON.stringify({ ...result.summary, transcript: transcript.sha256, ledger: ledger.sha256, publication }),
)
