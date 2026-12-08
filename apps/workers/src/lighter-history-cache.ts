import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { storeObject } from '@exposure/lake'
import {
  digest,
  historyVersion,
  type HistoryAsset,
  type LighterCheckpoint,
} from '@exposure/lake/lighter-history'
import type { LighterNetwork } from '@exposure/lake/lighter-genesis'

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
async function pointer<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (e) {
    if (!isMissing(e)) throw e
  }
}
// A pointer appears only after its whole object is durable in the local content store.
// Concurrent fetches of different versions never overwrite the selected input.
async function install(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  const content = JSON.stringify(value)
  const tmp = file + '.' + randomUUID()
  try {
    await writeFile(tmp, content, { flag: 'wx' })
    try {
      await link(tmp, file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if ((await readFile(file, 'utf8')) !== content)
        throw new Error('Conflicting immutable pointer: ' + file, { cause: e })
    }
  } finally {
    await unlink(tmp).catch((e) => {
      if (!isMissing(e)) throw e
    })
  }
}
export async function archivePart(
  root: string,
  network: LighterNetwork,
  date: string,
  kind: 'oi' | 'trades',
  offline: boolean,
) {
  const name = kind === 'oi' ? 'open_interest_hourly' : 'trades'
  const uri = `https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/${network}/mainnet/${name}/date=${date}/${kind}.parquet`
  const index = path.join(root, 'lighter-history', 'inputs', network, date, kind + '.json')
  const cached = await pointer<{ uri: string; sha256: string; bytes: number }>(index)
  if (cached) {
    if (cached.uri !== uri || !/^[a-f0-9]{64}$/.test(cached.sha256))
      throw new Error('Invalid archive pointer: ' + index)
    const file = path.join(root, 'objects', cached.sha256 + '.parquet')
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk)
      size += chunk.length
    }
    if (hash.digest('hex') !== cached.sha256 || size !== cached.bytes)
      throw new Error('Cached archive bytes do not match pointer: ' + uri)
    return { file, input: { uri, sha256: cached.sha256 } }
  }
  if (offline) throw new Error('Offline cache missing ' + uri)
  const response = await fetch(uri, { signal: AbortSignal.timeout(180000) })
  if (!response.ok || !response.body) throw new Error(`AWS archive returned ${response.status} for ${uri}`)
  const bytes = response.headers.get('content-length')
  const stored = await storeObject(
    root,
    Readable.from(response.body as AsyncIterable<Uint8Array>),
    'parquet',
    2 * 1024 ** 3,
    bytes === null ? undefined : Number(bytes),
  )
  await install(index, { uri, sha256: stored.sha256, bytes: stored.bytes })
  return { file: stored.file, input: { uri, sha256: stored.sha256 } }
}
const checkpointFile = (
  root: string,
  network: LighterNetwork,
  asset: HistoryAsset,
  nextDate: string,
  epoch?: string,
) => {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,40}$/.test(asset) ||
    (epoch && !/^[a-f0-9]{64}$/.test(epoch)) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)
  )
    throw new Error('Invalid Lighter checkpoint identity')
  return path.join(
    root,
    'lighter-history',
    historyVersion,
    network,
    asset,
    ...(epoch ? [epoch] : []),
    'opening-' + nextDate + '.json',
  )
}
export async function loadOpening(
  root: string,
  network: LighterNetwork,
  asset: HistoryAsset,
  date: string,
  epoch?: string,
) {
  const index = await pointer<{ sha256: string }>(checkpointFile(root, network, asset, date, epoch))
  if (!index || !/^[a-f0-9]{64}$/.test(index.sha256))
    throw new Error(
      'Missing opening checkpoint for ' + network + ' ' + asset + ' ' + date + '. Replay the preceding days.',
    )
  const content = await readFile(path.join(root, 'objects', index.sha256 + '.json'), 'utf8')
  if (digest(content) !== index.sha256) throw new Error('Opening checkpoint content digest mismatch')
  return { checkpoint: JSON.parse(content) as LighterCheckpoint, sha256: index.sha256 }
}
export async function saveOpening(root: string, checkpoint: LighterCheckpoint) {
  const object = await storeObject(root, Readable.from([JSON.stringify(checkpoint)]), 'json', 1024 ** 3)
  await install(
    checkpointFile(root, checkpoint.network, checkpoint.asset, checkpoint.nextDate, checkpoint.market.epoch),
    {
      sha256: object.sha256,
    },
  )
  return { checkpoint, sha256: object.sha256 }
}
