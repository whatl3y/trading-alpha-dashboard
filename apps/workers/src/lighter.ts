import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { connect, migrate, publishSnapshot } from '@exposure/db'
import { storeObject } from '@exposure/lake'
import { genesisMarkets, replayGenesisMarket } from '@exposure/lake/lighter-genesis'

type ArchiveKind = 'trades' | 'oi'
const observedDigests = {
  core: {
    oi: '240ac8fb481840f729569f424bb8d5e288c3a126cd10f56cc3288f4aca76bc0e',
    trades: 'c0b3cfb7aa15ae393587ca5b0eefedd9175b56f4a068784e83ca1a85baca60d5',
  },
  robinhood: {
    oi: '9dd4ac8c1086ab554f167a7e16ab6916ae8d9597652a0881539cd959da8f7370',
    trades: '06253d54250a1b987c893c29bc997b00dd4e421ba316b27f1233443ce1b20016',
  },
}
const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'core' },
    'local-dir': { type: 'string' },
    publish: { type: 'boolean', default: false },
  },
})
const network = values.network
if (network !== 'core' && network !== 'robinhood') throw new Error('Choose --network core or robinhood')
const spec = genesisMarkets[network]

async function readArchive(kind: ArchiveKind, network: keyof typeof genesisMarkets) {
  const folder = kind === 'trades' ? 'trades' : 'open_interest_hourly'
  const uri = `https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/${network}/mainnet/${folder}/date=${spec.date}/${kind}.parquet`
  let stream: Readable
  if (values['local-dir']) {
    stream = createReadStream(join(values['local-dir'], `${network}-${kind}.parquet`))
  } else {
    const response = await fetch(uri, { signal: AbortSignal.timeout(30000) })
    if (!response.ok || !response.body) throw new Error(`AWS archive returned ${response.status} for ${uri}`)
    stream = Readable.from(response.body as AsyncIterable<Uint8Array>)
  }
  const result = await storeObject(process.env.SOURCE_DATA_DIR ?? '.data', stream, 'parquet', 8 * 1024 * 1024)
  if (values['local-dir'] && result.sha256 !== observedDigests[network][kind]) {
    throw new Error(
      'Local bytes differ from the observed AWS partition. Re-run without --local-dir to read the current source.',
    )
  }
  return { file: result.file, input: { uri, sha256: result.sha256 } }
}
const [trades, controls] = await Promise.all([readArchive('trades', network), readArchive('oi', network)])
const inputs = [trades.input, controls.input]
const { snapshots, ...report } = await replayGenesisMarket(
  network,
  trades.file,
  controls.file,
  inputs,
  new Date().toISOString(),
)
if (!snapshots.length) throw new Error('No observed hour reconciled to its archived OI')
let published = 0
if (values.publish) {
  const db = connect()
  try {
    await migrate(db)
    for (const cut of snapshots) {
      if (await publishSnapshot(db, cut)) published++
    }
  } finally {
    await db.destroy()
  }
}
console.log(
  JSON.stringify(
    { ...report, inputs, reconciledHours: snapshots.length, published, latest: snapshots.at(-1)?.meta.id },
    null,
    2,
  ),
)
if (report.checks.some((c) => !c.match)) process.exitCode = 2
