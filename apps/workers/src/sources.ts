import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  captureHyperliquid,
  fundingKey,
  fundingRoot,
  listFundingDay,
  scanFundingHours,
  sourceManifest,
  utcHour,
} from '@exposure/adapters'
import { inspectFunding, reconcileFunding, storeObject } from '@exposure/lake'

const defaultRoot = fileURLToPath(new URL('../../../.data/sources/', import.meta.url))
const defaultHour = '2025-09-27T10:00:00Z'
const maxFile = 128 * 1024 * 1024

const options = {
  hour: { type: 'string' },
  market: { type: 'string' },
  file: { type: 'string' },
  control: { type: 'string' },
  root: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  approval: { type: 'string' },
  help: { type: 'boolean' },
} as const

const usage = [
  'sources probe [--hour <UTC>] [--market ETH] [--file local.parquet]',
  'sources scan --from <UTC> --to <exclusive UTC>',
  'sources reconcile --hour <UTC> --file local.parquet --control independent.json',
  'sources capture --approval owner-approval.json',
  'sources manifest',
  'Reports and immutable raw objects go to .data/sources. Override with --root.',
].join('\n')

export async function openFunding(root: string, hour: number, local?: string) {
  const key = fundingKey(hour)
  if (local) {
    const size = (await stat(local)).size
    if (size > maxFile) throw new Error('Local archive file exceeds the byte limit')
    return {
      ...(await storeObject(root, createReadStream(local), 'parquet', maxFile, size)),
      origin: 'local-replay',
      key,
      etag: null,
    }
  }
  const entry = (await listFundingDay(hour)).get(key)
  if (!entry) throw new Error('Missing funding object: ' + key)
  if (entry.bytes > maxFile) throw new Error('Remote archive file exceeds the byte limit')
  const url = fundingRoot + '/' + key
  const response = await fetch(url, {
    headers: { 'If-Match': entry.etag },
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok || !response.body) throw new Error('Funding download returned HTTP ' + response.status)
  return {
    ...(await storeObject(
      root,
      Readable.from(response.body as AsyncIterable<Uint8Array>),
      'parquet',
      maxFile,
      entry.bytes,
    )),
    origin: url,
    key,
    etag: entry.etag,
  }
}

export async function runSources(argv: string[]) {
  const [command, ...args] = argv
  const { values } = parseArgs({ args, options })
  if (!command || command === '--help' || values.help) return { text: usage, exitCode: 0 }
  const root = path.resolve(values.root ?? defaultRoot)
  const hour = utcHour(values.hour ?? defaultHour)
  let contents: Record<string, unknown>
  let exitCode = 0

  switch (command) {
    case 'manifest':
      return { text: JSON.stringify(sourceManifest, null, 2), exitCode: 0 }
    case 'scan': {
      if (!values.from || !values.to) throw new Error('Provide --from and exclusive --to')
      const hours = await scanFundingHours(utcHour(values.from), utcHour(values.to))
      contents = {
        dataset: 'hyperliquid/funding_payments',
        scope: 'object presence and footer row counts',
        hours,
      }
      if (hours.some((h) => h.state !== 'present')) exitCode = 2
      break
    }
    case 'probe':
    case 'reconcile': {
      if (command === 'reconcile' && (!values.control || !values.file || !values.hour)) {
        throw new Error('Reconciliation requires --file, --control and --hour')
      }
      const { file, ...ref } = await openFunding(root, hour, values.file)
      const artifact = { ...ref, object: path.relative(root, file) }
      if (command === 'probe') {
        contents = {
          dataset: 'hyperliquid/funding_payments',
          cut: new Date(hour).toISOString(),
          evidence: artifact,
          qualification: 'funding-rows-only',
          coverage: 'unverified',
          valuation: 'base-units',
          funding: await inspectFunding(file, hour, values.market ?? 'ETH'),
        }
      } else {
        const controlFile = values.control!
        if ((await stat(controlFile)).size > maxFile)
          throw new Error('Independent census exceeds the byte limit')
        const rawControl = await readFile(controlFile)
        const result = await reconcileFunding(file, hour, JSON.parse(rawControl.toString('utf8')))
        contents = {
          dataset: 'hyperliquid/funding_payments',
          cut: new Date(hour).toISOString(),
          evidence: artifact,
          controlSha256: createHash('sha256').update(rawControl).digest('hex'),
          scope: 'single-market same-block independent comparison',
          result,
        }
        if (!result.passed) exitCode = 2
      }
      break
    }
    case 'capture': {
      if (!values.approval) throw new Error('Provide --approval pointing to an owner-approved source record')
      const approval = JSON.parse(await readFile(values.approval, 'utf8'))
      contents = await captureHyperliquid(approval, async ({ bytes }) => {
        const obj = await storeObject(root, Readable.from([bytes]), 'json', maxFile, bytes.length)
        return { sha256: obj.sha256, bytes: obj.bytes }
      })
      break
    }
    default:
      throw new Error(usage)
  }
  const report = { version: 1, command, observedAt: new Date().toISOString(), ...contents }
  const body = JSON.stringify(report, null, 2) + '\n'
  const saved = await storeObject(root, Readable.from([body]), 'json', maxFile)
  return { text: JSON.stringify({ reportFile: saved.file, ...report }, null, 2), exitCode }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runSources(process.argv.slice(2))
    .then(({ text, exitCode }) => {
      console.log(text)
      process.exitCode = exitCode
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
