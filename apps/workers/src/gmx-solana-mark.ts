import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { storeObject } from '@exposure/lake'
import type { GmxCensus } from '@exposure/adapters/gmx'
import { collectGmxMarkBank, qualifyGmxMarkBank, type GmxMarkBank } from '@exposure/adapters/gmx-solana-mark'
import { recordGmx } from './gmx'

const { values } = parseArgs({
  options: {
    census: { type: 'string' },
    replay: { type: 'string' },
    markets: { type: 'string', default: '8' },
    'complete-market': { type: 'string' },
    root: { type: 'string', default: '.data/gmx-solana-mark' },
  },
})
if (Boolean(values.census) === Boolean(values.replay))
  throw new Error('Provide --census <normalized-census.json> or --replay <bank.json>')
let bank: GmxMarkBank
if (values.replay) {
  const raw = await readFile(values.replay)
  bank = JSON.parse((values.replay.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'))
}
else {
  const census: GmxCensus = JSON.parse(await readFile(values.census!, 'utf8'))
  const key = process.env.ALCHEMY_API_KEY
  const url = process.env.GMX_RPC_URL ?? (key ? 'https://solana-mainnet.g.alchemy.com/v2/' + key : null)
  if (!url) throw new Error('Set GMX_RPC_URL to the Solana RPC or supply ALCHEMY_API_KEY')
  bank = await collectGmxMarkBank(
    recordGmx(url, []),
    census,
    Number(values.markets),
    values['complete-market'],
  )
}
const result = qualifyGmxMarkBank(bank)
const evidence = await storeObject(values.root, Readable.from([JSON.stringify(bank)]), 'json', 16 * 1024 ** 2)
const report = {
  slot: bank.slot,
  blockTime: bank.blockTime,
  blockhash: bank.blockhash,
  bank: evidence,
  scope: bank.marketScan ?? 'sampled position accounts',
  sampledMarkets: result.length,
  eligibleMarkets: result.filter((r) => r.available).length,
  valuedPositions: result.reduce((n, r) => n + (r.available ? r.positions.length : 0), 0),
  markets: result,
}
console.log(JSON.stringify(report))
