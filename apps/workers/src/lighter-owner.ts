import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { utcHour } from '@exposure/adapters'
import { lighterSettlement, lighterOwnerEvidence } from '@exposure/adapters/lighter-owner'
import { storeObject } from '@exposure/lake'
import { recordGmx } from './gmx'
const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'core' },
    hour: { type: 'string' },
    market: { type: 'string', default: 'BTC' },
    addresses: { type: 'string' },
    blocks: { type: 'string', default: '20' },
    'page-blocks': { type: 'string', default: '10' },
    out: { type: 'string' },
  },
})
const network = values.network
if (!['core', 'robinhood'].includes(network) || !values.hour || !/^[A-Za-z0-9.-]+$/.test(values.market))
  throw new Error('Provide --network core|robinhood, --hour and a native --market')
const cfg = lighterSettlement[network as keyof typeof lighterSettlement],
  key = process.env.ALCHEMY_API_KEY
const endpoint =
  process.env.LIGHTER_SETTLEMENT_RPC_URL ??
  (key ? 'https://' + cfg.host + '.g.alchemy.com/v2/' + encodeURIComponent(key) : undefined)
if (!endpoint) throw new Error('Configure a settlement-chain RPC')
const addresses = values.addresses ? JSON.parse(await readFile(values.addresses, 'utf8')) : []
if (!Array.isArray(addresses) || addresses.some((a) => typeof a !== 'string'))
  throw new Error('Expected JSON array of candidate addresses')
const batches: Parameters<typeof recordGmx>[1] = [],
  cut = utcHour(values.hour)
const evidence = await lighterOwnerEvidence(
  network as keyof typeof lighterSettlement,
  cut,
  recordGmx(endpoint, batches),
  addresses,
  Number(values.blocks),
  Number(values['page-blocks']),
)
const record = await storeObject(
  process.env.SOURCE_DATA_DIR ?? '.data/sources',
  Readable.from([JSON.stringify({ evidence, batches })]),
  'json',
  128 * 1024 * 1024,
)
const links = evidence.accounts.map((r) => ({
  accountId: 'lighter:' + network + ':' + r.index,
  scope: 'lighter/' + network + '/' + values.market + '/perp',
  wallet: r.owner,
  observedAt: evidence.asOf,
  from: evidence.asOf,
  to: new Date(cut + 1).toISOString(),
  evidence: 'urn:sha256:' + record.sha256,
}))
if (values.out) await writeFile(values.out, JSON.stringify(links, null, 2))
console.log(JSON.stringify({ evidence, sha256: record.sha256, links: links.length }))
