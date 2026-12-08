import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { connect, migrate, enqueue, claim, renew, finishJob, jobStatus } from '@exposure/db'
import { utcHour } from '@exposure/adapters'
const [command, ...args] = process.argv.slice(2)
const { values } = parseArgs({
  args,
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    source: { type: 'string', default: 'hyperliquid-archive' },
    market: { type: 'string', default: 'ETH' },
    catalog: { type: 'string' },
    scope: { type: 'string', multiple: true },
    approval: { type: 'string' },
    deployment: { type: 'string' },
    'dry-run': { type: 'boolean' },
    once: { type: 'boolean' },
    'lag-hours': { type: 'string', default: '7' },
  },
})
const db = values['dry-run'] ? null : connect(),
  hour = 3600000
const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
function execute(script: string, flags: string[], signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL(script, import.meta.url)), ...flags],
      { stdio: ['ignore', 'inherit', 'inherit'], signal },
    )
    p.once('error', reject)
    p.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Worker ${script} exited ${code}`))))
  })
}
try {
  if (db) await migrate(db)
  if (command === 'status') {
    if (!db) throw new Error('Status needs PostgreSQL')
    console.log(JSON.stringify(await jobStatus(db), null, 2))
  } else {
    if (command !== 'tail' && command !== 'backfill') throw new Error('Choose tail, backfill, or status')
    const kind = values.source
    if (
      ![
        'hyperliquid-archive',
        'hl-profit',
        'lighter-history',
        'gmx-evm',
        'alchemy-marks',
        'combined',
      ].includes(kind)
    )
      throw new Error('Unsupported ingest source')
    if (
      kind === 'hyperliquid-archive' &&
      !(values.market === 'all-native' || /^[A-Za-z0-9][A-Za-z0-9.-]{0,40}$/.test(values.market))
    )
      throw new Error('Choose a native perpetual symbol or all-native')
    if (
      kind === 'gmx-evm' &&
      (!['arbitrum', 'avalanche', 'megaeth'].includes(values.deployment ?? '') ||
        !['native', 'btc', 'synthetic-btc', 'all'].includes(values.market))
    )
      throw new Error(
        'GMX needs --deployment arbitrum|avalanche|megaeth and --market native|btc|synthetic-btc|all',
      )
    if (kind === 'lighter-history' && !['core', 'robinhood'].includes(values.deployment ?? ''))
      throw new Error('Lighter needs --deployment core|robinhood')
    if (values.catalog && (kind !== 'lighter-history' || values.market === 'all'))
      throw new Error('Dated --catalog requires a lighter-history job with one named market')
    const catalogDigest = values.catalog
      ? createHash('sha256')
          .update(await readFile(values.catalog))
          .digest('hex')
      : undefined
    const scopes = [...new Set(values.scope ?? [])].sort()
    if (kind === 'combined' && scopes.length < 2)
      throw new Error('Repeat --scope for at least two source scopes')
    if (kind === 'alchemy-marks' && (!values.approval || command === 'backfill'))
      throw new Error('Live Alchemy marks require tail and --approval')
    if (!values.from || (command === 'backfill' && !values.to))
      throw new Error('Provide --from UTC and an exclusive --to for backfill')
    const start = utcHour(values.from),
      end = values.to ? utcHour(values.to) : undefined
    const stepHours = kind === 'lighter-history' ? 24 : 1
    if (stepHours === 24 && (start % (hour * 24) !== 0 || (end !== undefined && end % (hour * 24) !== 0)))
      throw new Error('Daily archive jobs require UTC midnight boundaries')
    const lag = kind === 'alchemy-marks' ? 0 : Number(values['lag-hours'])
    if (!Number.isInteger(lag) || lag < 0 || (end !== undefined && end <= start))
      throw new Error('Invalid hour range or lag')
    const stream =
      kind +
      '/' +
      (values.deployment ? values.deployment + '/' : '') +
      (kind === 'combined' ? 'v3/' + scopes.join('+') : kind === 'alchemy-marks' ? 'all' : values.market) +
      (catalogDigest ? '/' + catalogDigest : '')
    do {
      const until =
        end ??
        (stepHours === 24
          ? Math.floor((Date.now() - lag * hour) / (24 * hour)) * 24 * hour
          : Math.floor(Date.now() / hour) * hour + (1 - lag) * hour)
      if (values['dry-run']) {
        console.log(
          JSON.stringify({
            stream,
            from: new Date(start),
            toExclusive: new Date(until),
            partitions: Math.max(0, (until - start) / (stepHours * hour)),
          }),
        )
        break
      }
      if (!db) throw new Error('DATABASE_URL is required')
      if (until > start) await enqueue(db, stream, new Date(start), new Date(until), stepHours)
      let failed = 0
      const failedCuts: string[] = []
      while (!controller.signal.aborted) {
        const job = await claim(
          db,
          stream,
          new Date(start),
          new Date(until),
          failedCuts,
          kind === 'lighter-history',
        )
        if (!job) break
        const child = new AbortController()
        const stop = () => child.abort()
        controller.signal.addEventListener('abort', stop, { once: true })
        const heartbeat = setInterval(() => {
          renew(db, job)
            .then((ok) => {
              if (!ok) stop()
            })
            .catch(stop)
        }, 30000)
        let error: string | null = null
        try {
          const cut = job.cut.toISOString()
          if (kind === 'combined')
            await execute(
              './publish.ts',
              ['--hour', cut, ...scopes.flatMap((v) => ['--scope', v]), '--publish'],
              child.signal,
            )
          else if (kind === 'hl-profit')
            await execute('./hl-profit.ts', ['hour', '--from', cut, '--markets', values.market], child.signal)
          else if (kind === 'lighter-history')
            await execute(
              './lighter-history.ts',
              [
                '--from',
                cut.slice(0, 10),
                '--through',
                cut.slice(0, 10),
                '--network',
                values.deployment!,
                '--market',
                values.market,
                ...(values.catalog && catalogDigest
                  ? ['--catalog', values.catalog, '--catalog-sha256', catalogDigest]
                  : []),
                '--publish',
              ],
              child.signal,
            )
          else if (kind === 'gmx-evm')
            await execute(
              './gmx.ts',
              [values.deployment!, '--asset', values.market, '--hour', cut, '--publish'],
              child.signal,
            )
          else if (kind === 'hyperliquid-archive')
            await execute(
              './hyperliquid.ts',
              ['--hour', cut, '--market', values.market, '--publish'],
              child.signal,
            )
          else {
            if (Math.abs(Date.now() - job.cut.getTime()) > 15 * 60000)
              throw new Error('Missed live mark capture window')
            await execute('./alchemy.ts', ['--marks', '--approval', values.approval!], child.signal)
          }
        } catch (e) {
          error = (e as Error).message
          failedCuts.push(job.cut.toISOString())
          failed++
        } finally {
          clearInterval(heartbeat)
          controller.signal.removeEventListener('abort', stop)
        }
        if (!(await finishJob(db, job, error))) throw new Error('Worker lost its publication lease')
        console.log(
          JSON.stringify({
            stream,
            cut: job.cut,
            attempt: job.attempts,
            status: error ? 'failed' : 'done',
            error,
          }),
        )
      }
      if (command === 'backfill' || values.once || end !== undefined) {
        const pending = await jobStatus(db, stream, new Date(start), new Date(until))
        if (
          failed ||
          pending.some((s) => s.status !== 'done' && s.first < new Date(until) && s.last >= new Date(start))
        )
          process.exitCode = 2
        break
      }
      if (!controller.signal.aborted)
        await sleep(30000, undefined, { signal: controller.signal }).catch(() => {})
    } while (!controller.signal.aborted)
  }
} finally {
  await db?.destroy()
}
