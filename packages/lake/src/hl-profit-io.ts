import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { DuckDBInstance, listValue, type DuckDBConnection } from '@duckdb/node-api'
import { storeObject } from './objects'

export const HOUR = 3600000
export const DAY = 24 * HOUR
export const PROFIT_VERSION = 'hl-native-usdc-pnl-v2'
export const INPUTS_PER_HOUR = 4
export interface ProfitInput {
  uri: string
  sha256: string
}
export interface ProfitPartition {
  version: typeof PROFIT_VERSION
  from: number
  until: number
  markets: string[]
  inputs: ProfitInput[]
  file: string
  sha256: string
  rows: number
}
export function marketList(markets: string[]) {
  const list = [...new Set(markets)].sort()
  if (!list.length || list.some((m) => !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,40}$/.test(m)))
    throw new Error('Expected native USDC perpetual market symbols')
  return list
}
export async function fileDigest(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
export function validateInput(input: ProfitInput) {
  if (!input.uri || !/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error('Invalid source provenance')
}
export async function verifyPartition(p: ProfitPartition) {
  if (
    p.version !== PROFIT_VERSION ||
    !Number.isSafeInteger(p.from) ||
    p.from % HOUR ||
    ![DAY, HOUR].includes(p.until - p.from) ||
    (p.until - p.from === DAY && p.from % DAY) ||
    JSON.stringify(marketList(p.markets)) !== JSON.stringify(p.markets) ||
    p.inputs.length !== (INPUTS_PER_HOUR * (p.until - p.from)) / HOUR
  )
    throw new Error('Invalid profit partition')
  p.inputs.forEach(validateInput)
  if ((await fileDigest(p.file)) !== p.sha256) throw new Error('Derived profit object digest mismatch')
}
export async function usingProfitDb<T>(run: (db: DuckDBConnection) => Promise<T>) {
  const instance = await DuckDBInstance.create(':memory:', { threads: '2', memory_limit: '512MB' })
  try {
    const db = await instance.connect()
    try {
      await db.run("SET TimeZone = 'UTC'")
      return await run(db)
    } finally {
      db.closeSync()
    }
  } finally {
    instance.closeSync()
  }
}
export async function saveLedger(
  db: DuckDBConnection,
  root: string,
  meta: Pick<ProfitPartition, 'from' | 'until' | 'markets' | 'inputs'>,
): Promise<ProfitPartition> {
  await mkdir(root, { recursive: true })
  const tmp = path.join(root, '.ledger-' + randomUUID() + '.parquet')
  try {
    await db.run(
      'COPY (SELECT * FROM ledger ORDER BY account,market) TO $file (FORMAT parquet, COMPRESSION zstd)',
      { file: tmp },
    )
    const stored = await storeObject(root, createReadStream(tmp), 'parquet', 512 * 1024 * 1024)
    const [row] = (await db.runAndReadAll('SELECT count(*)::INTEGER rows FROM ledger')).getRowObjectsJson()
    return {
      version: PROFIT_VERSION,
      ...meta,
      rows: Number(row.rows),
      file: path.resolve(stored.file),
      sha256: stored.sha256,
    }
  } finally {
    await unlink(tmp).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

export function consistentSources(previous: ProfitPartition, current: ProfitPartition) {
  const end = previous.inputs.slice(-INPUTS_PER_HOUR)
  if (
    previous.until === current.from &&
    (end[1]?.sha256 !== current.inputs[0]?.sha256 || end[2]?.sha256 !== current.inputs[1]?.sha256)
  )
    throw new Error('Adjacent hours disagree on their shared fill-file revision')
}

export async function hasSpecialLegs(db: DuckDBConnection, files: string[]) {
  const columns = (
    await db.runAndReadAll('describe select * from read_parquet($files,union_by_name=true)', {
      files: listValue(files),
    })
  ).getRowObjectsJson()
  return columns.some((c) => c.column_name === 'unresolved_legs')
}
