import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const origin = process.env.BENCH_URL ?? 'http://127.0.0.1:4110'
const snapshot = process.env.BENCH_SNAPSHOT
if (!snapshot) throw new Error('Provide BENCH_SNAPSHOT for reproducible measurements')
const concurrency = Number(process.env.BENCH_CONCURRENCY ?? 50)
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100)
  throw new Error('Concurrency must be 1–100')
async function read(endpoint) {
  const url = new URL(endpoint, origin)
  url.searchParams.set('snapshot', snapshot)
  const start = performance.now()
  const res = await fetch(url)
  const data = await res.json()
  assert.equal(res.status, 200, JSON.stringify(data.error))
  assert.equal(data.snapshot.id, snapshot)
  return { data, ms: performance.now() - start }
}
const directory = await read('/v1/wallets?limit=100')
const wallets = directory.data.wallets
assert.ok(wallets.length)
const metrics = {
  snapshot,
  concurrency,
  wallets: directory.data.total,
  firstDirectoryMs: Math.round(directory.ms),
}
for (const [label, endpoint] of Object.entries({
  overview: () => '/v1/overview',
  directory: () => '/v1/wallets?limit=50',
  wallet: (i) => '/v1/wallets/' + encodeURIComponent(wallets[i % wallets.length].id),
})) {
  const batch = async () => {
    const times = await Promise.all(
      Array.from({ length: concurrency }, (_, i) => read(endpoint(i)).then((r) => r.ms)),
    )
    times.sort((a, b) => a - b)
    return {
      p50Ms: Math.round(times[Math.ceil(times.length * 0.5) - 1]),
      p95Ms: Math.round(times[Math.ceil(times.length * 0.95) - 1]),
      maxMs: Math.round(times.at(-1)),
    }
  }
  metrics[label] = { firstPass: await batch(), repeated: await batch() }
}
console.log(JSON.stringify(metrics, null, 2))
