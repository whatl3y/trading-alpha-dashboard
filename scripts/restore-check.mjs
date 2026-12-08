import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'

// Rehearse the repository's Compose service. Each run owns a new database and backup file.
const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    backup: { type: 'string' },
    out: { type: 'string', default: '.data/backups' },
  },
})
if (!values.snapshot || !/^[a-zA-Z0-9_-]{1,200}$/.test(values.snapshot))
  throw new Error('Provide --snapshot with an immutable local snapshot ID')
const run = randomUUID().replaceAll('-', '')
const target = 'exposure_restore_' + run
const backup = values.backup ?? join(values.out, run + '.dump')
const signature = `SELECT checksum,
  (SELECT count(*) FROM snapshot_wallet WHERE snapshot_id=s.id),
  (SELECT count(*) FROM snapshot_position WHERE snapshot_id=s.id),
  (SELECT count(*) FROM snapshot_profit WHERE snapshot_id=s.id),
  (SELECT count(*) FROM snapshot_member WHERE snapshot_id=s.id),
  (SELECT row(long_usd,short_usd)::text FROM exposure_hour WHERE snapshot_id=s.id AND venue='' AND asset=''),
  (SELECT count(observed_net) FROM wallet_rank WHERE snapshot_id=s.id AND venue='' AND asset='')
  FROM dashboard_snapshot s WHERE id='${values.snapshot}'`
async function pg(args, { input, output } = {}) {
  const proc = spawn('docker', ['compose', 'exec', '-T', 'postgres', ...args], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const completed = new Promise((resolve, reject) => {
    proc.once('error', reject)
    proc.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(args[0] + ' exited ' + code))))
  })
  if (!input) proc.stdin.end()
  const chunks = []
  if (!output) proc.stdout.on('data', (chunk) => chunks.push(chunk))
  await Promise.all([
    completed,
    input && pipeline(input, proc.stdin),
    output && pipeline(proc.stdout, output),
  ])
  return Buffer.concat(chunks).toString('utf8').trim()
}
const inspect = (db) =>
  pg(['psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'exposure', '-d', db, '-c', signature])
const expected = await inspect('exposure')
assert.ok(expected, 'The requested snapshot must exist in the source')
if (!values.backup) {
  await mkdir(values.out, { recursive: true })
  await pg(
    [
      'pg_dump',
      '-U',
      'exposure',
      '-d',
      'exposure',
      '-n',
      'public',
      '-Fc',
      '-Z',
      '1',
      '--no-owner',
      '--no-acl',
    ],
    { output: createWriteStream(backup + '.partial', { flags: 'wx', mode: 0o600 }) },
  )
  await rename(backup + '.partial', backup)
}
const hash = createHash('sha256')
for await (const chunk of createReadStream(backup)) hash.update(chunk)
await pg(['createdb', '-U', 'exposure', '-T', 'template0', target])
try {
  await pg([
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'exposure',
    '-d',
    target,
    '-c',
    'DROP SCHEMA public',
  ])
  await pg(['pg_restore', '-U', 'exposure', '-d', target, '--exit-on-error', '--no-owner', '--no-acl'], {
    input: createReadStream(backup),
  })
  assert.equal(await inspect(target), expected, 'Restored snapshot counts, totals and checksum must agree')
  console.log(
    JSON.stringify({
      backup,
      bytes: (await stat(backup)).size,
      sha256: hash.digest('hex'),
      snapshot: values.snapshot,
      restoredSignature: expected,
    }),
  )
} finally {
  await pg(['dropdb', '-U', 'exposure', target])
}
