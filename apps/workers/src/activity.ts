import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { utcHour } from '@exposure/adapters'
import { makeActivity } from '@exposure/lake/activity'
import { fileDigest } from '@exposure/lake/hl-profit'
import { connect, createRepository, migrate, publishSnapshot } from '@exposure/db'
const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    fills: { type: 'string' },
    funding: { type: 'string' },
    from: { type: 'string' },
    markets: { type: 'string' },
    publish: { type: 'boolean' },
  },
})
if (!values.snapshot || !values.fills || !values.funding || !values.from || !values.markets)
  throw new Error('Supply --snapshot, --from, --markets, --fills and --funding')
const db = connect()
try {
  await migrate(db)
  const cut = await createRepository(db, 'exchange').get(values.snapshot)
  const from = utcHour(values.from)
  if (
    !cut ||
    cut.meta.venues.join() !== 'hyperliquid' ||
    cut.meta.sourceCuts ||
    from + 3600000 > Date.parse(cut.meta.asOf)
  )
    throw new Error('Activity must precede the selected Hyperliquid source cutoff')
  const root = process.env.SOURCE_DATA_DIR ?? '.data/sources'
  const assets = values.markets.split(',')
  if (assets.some((asset) => !cut.positions.some((p) => p.asset === asset)))
    throw new Error('Asset is outside the selected position snapshot')
  const { part, accounts } = await makeActivity(root, from, assets, values.fills, values.funding)
  const inputs = await Promise.all(
    [values.fills, values.funding].map(async (f) => {
      const sha256 = await fileDigest(f)
      return { uri: 'urn:sha256:' + sha256, sha256 }
    }),
  )
  const prev = cut.meta.activity ?? []
  if (prev.some((p) => p.sha256 === part.sha256)) {
    console.log(JSON.stringify({ snapshot: cut.meta.id, published: false }))
    process.exitCode = 0
  } else {
    if (
      prev.some((p) => p.from < part.until && part.from < p.until && p.assets.some((a) => assets.includes(a)))
    )
      throw new Error('Pin the parent source revision to replace an overlapping activity partition')
    const wallets = new Set(cut.wallets.map((w) => w.id))
    const pnl = new Set(cut.profits.map((p) => p.walletId + '|' + p.asset))
    for (const a of accounts) {
      if (!wallets.has(a.id)) {
        cut.wallets.push({ id: a.id, address: a.id, label: '' })
        wallets.add(a.id)
      }
      const k = a.id + '|' + a.asset
      if (!pnl.has(k)) {
        cut.profits.push({ walletId: a.id, venue: 'hyperliquid', asset: a.asset, netRealized30dUsd: null })
        pnl.add(k)
      }
    }
    const parent = cut.meta.id
    cut.meta = {
      ...cut.meta,
      id:
        'activity-' +
        createHash('sha256')
          .update(JSON.stringify([parent, part.sha256, inputs]))
          .digest('hex'),
      publishedAt: new Date().toISOString(),
      activity: [...prev, part],
      inputs: [...(cut.meta.inputs ?? []), ...inputs],
    }
    const published = values.publish ? await publishSnapshot(db, cut) : false
    console.log(JSON.stringify({ snapshot: cut.meta.id, parent, part, published }))
  }
} finally {
  await db.destroy()
}
