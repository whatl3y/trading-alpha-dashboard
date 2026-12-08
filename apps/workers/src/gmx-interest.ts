import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { type EvmNetwork, type GmxCensus, gmxEvm } from '@exposure/adapters/gmx'
import { checkGmxInterest } from '@exposure/adapters/gmx-interest'
import { storeObject } from '@exposure/lake'
import { recordGmx, replayGmx } from './gmx'

const { values } = parseArgs({ options: { census: { type: 'string' }, replay: { type: 'string' } } })
if (!values.census) throw new Error('Provide --census <normalized EVM census file>')
const bytes = await readFile(values.census),
  census: GmxCensus = JSON.parse(bytes.toString())
const censusSha256 = createHash('sha256').update(bytes).digest('hex')
const network = census.deployment.split(':')[2] as EvmNetwork
if (!Object.hasOwn(gmxEvm, network)) throw new Error('Unsupported EVM network')
const batches: Parameters<typeof recordGmx>[1] = []
const hosts = { arbitrum: 'arb-mainnet', avalanche: 'avax-mainnet', megaeth: 'megaeth-mainnet' }
const apiKey = process.env.ALCHEMY_API_KEY
const url =
  process.env.GMX_RPC_URL ??
  (apiKey && 'https://' + hosts[network] + '.g.alchemy.com/v2/' + encodeURIComponent(apiKey))
const transcript = values.replay ? JSON.parse(await readFile(values.replay, 'utf8')) : null
if (transcript && (transcript.censusSha256 !== censusSha256 || transcript.network !== network))
  throw new Error('Transcript does not match the census')
if (!transcript && !url) throw new Error('Set GMX_RPC_URL or ALCHEMY_API_KEY')
const replay = transcript && replayGmx(transcript)
const report = await checkGmxInterest(network, census, replay?.rpc ?? recordGmx(url!, batches))
replay?.finish()
const captured = await storeObject(
  process.env.SOURCE_DATA_DIR ?? '.data/sources',
  Readable.from([JSON.stringify(transcript ?? { version: 1, network, censusSha256, batches })]),
  'json',
  128 * 1024 * 1024,
)
console.log(JSON.stringify({ ...report, censusSha256, transcriptSha256: captured.sha256 }))
if (report.mismatches.length) process.exitCode = 2
