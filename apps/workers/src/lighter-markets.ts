import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { lighterSettlement } from '@exposure/adapters/lighter-owner'
import { readLighterMarkets } from '@exposure/adapters/lighter-markets'
import { storeObject } from '@exposure/lake'
import { recordGmx, replayGmx } from './gmx'

const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'core' },
    through: { type: 'string' },
    'page-blocks': { type: 'string', default: '1000000' },
    out: { type: 'string' },
    replay: { type: 'string' },
  },
})
if (!values.through || (values.network !== 'core' && values.network !== 'robinhood'))
  throw new Error('Specify --network and a finalized --through block')
const network = values.network,
  key = process.env.ALCHEMY_API_KEY
const url =
  process.env.LIGHTER_SETTLEMENT_RPC_URL ??
  (key && 'https://' + lighterSettlement[network].host + '.g.alchemy.com/v2/' + encodeURIComponent(key))
if (!url && !values.replay) throw new Error('Set LIGHTER_SETTLEMENT_RPC_URL or ALCHEMY_API_KEY')
const batches: Parameters<typeof recordGmx>[1] = []
const saved = values.replay ? await readFile(values.replay) : undefined
const capture = saved ? JSON.parse(saved.toString('utf8')) : undefined
if (capture && (capture.network !== network || !Array.isArray(capture.batches)))
  throw new Error('Unexpected settlement transcript')
const playback = capture ? replayGmx({ version: 1, network, batches: capture.batches }) : undefined
const result = await readLighterMarkets(
  network,
  Number(values.through),
  playback?.rpc ?? recordGmx(url!, batches),
  Number(values['page-blocks']),
)
playback?.finish()
const root = process.env.SOURCE_DATA_DIR ?? '.data/sources'
const evidence = await storeObject(
  root,
  Readable.from([saved ?? JSON.stringify({ network, batches })]),
  'json',
  128 * 1024 * 1024,
)
const registry = { ...result, transcript: evidence.sha256 }
if (values.out) await writeFile(values.out, JSON.stringify(registry, null, 2) + '\n')
console.log(
  JSON.stringify({
    network,
    through: result.through,
    hash: result.hash,
    events: result.listings.length,
    perpetuals: result.listings.filter((r) => r.perpetual).length,
    transcript: evidence.sha256,
  }),
)
