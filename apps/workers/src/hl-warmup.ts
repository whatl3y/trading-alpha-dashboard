import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { utcHour } from '@exposure/adapters'
import { claim, connect, enqueue, finishJob, jobStatus, migrate, renew } from '@exposure/db'
import { marketList } from '@exposure/lake/hl-profit'
const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    markets: { type: 'string', default: 'BTC,ETH' },
    parallel: { type: 'string', default: '2' },
  },
})
if (!values.from || !values.to) throw new Error('Supply --from and exclusive --to at UTC midnight')
const from = utcHour(values.from),
  to = utcHour(values.to),
  parallel = Number(values.parallel),
  day = 86400000
if (from % day || to % day || to <= from || !Number.isInteger(parallel) || parallel < 1 || parallel > 4)
  throw new Error('Invalid day interval or concurrency')
const markets = marketList(values.markets.split(',')).join(','),
  stream = 'hl-profit-days/v2/' + markets
const db = connect(),
  aborted = new AbortController()
process.once('SIGINT', () => aborted.abort())
process.once('SIGTERM', () => aborted.abort())
function execute(args: string[], signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./hl-profit.ts', import.meta.url)), ...args],
      { stdio: ['ignore', 'ignore', 'inherit'], signal },
    )
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('Profit worker exited ' + code))))
  })
}
const failedDates = new Set<string>()
async function run() {
  while (!aborted.signal.aborted) {
    const job = await claim(db, stream, new Date(from), new Date(to), [...failedDates])
    if (!job) return
    const t = job.cut.getTime(),
      start = job.cut.toISOString(),
      local = new AbortController()
    const signal = AbortSignal.any([aborted.signal, local.signal])
    const timer = setInterval(() => {
      renew(db, job)
        .then((ok) => {
          if (!ok) local.abort()
        })
        .catch(() => local.abort())
    }, 30000)
    let error: string | null = null
    try {
      await execute(
        ['hour', '--from', start, '--to', new Date(t + day).toISOString(), '--markets', markets],
        signal,
      )
      await execute(['day', '--from', start, '--markets', markets], signal)
    } catch (e) {
      error = (e as Error).message
    } finally {
      clearInterval(timer)
    }
    if (error) failedDates.add(start)
    if (!(await finishJob(db, job, error))) throw new Error('Lost daily ledger job lease')
    console.log(JSON.stringify({ date: start, markets, status: error ? 'failed' : 'done', error }))
  }
}
try {
  await migrate(db)
  await enqueue(db, stream, new Date(from), new Date(to), 24)
  await Promise.all(Array.from({ length: parallel }, run))
  const statuses = await jobStatus(db, stream, new Date(from), new Date(to))
  console.log(JSON.stringify(statuses))
  if (statuses.some((s) => s.status !== 'done')) process.exitCode = 2
} finally {
  await db.destroy()
}
