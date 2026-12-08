import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { S3Client } from '@aws-sdk/client-s3'
import { replicate, restoreObject } from './replica'
test('a remote immutable object can be retried and restored into a separate directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exposure-replica-'))
  const client = new S3Client({
    endpoint: 'http://127.0.0.1:9049',
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'exposure_local', secretAccessKey: 'exposure_local_storage' },
  })
  const cfg = { client, bucket: 'exposure', prefix: 'rehearsal' },
    body = Buffer.from('{"schema":"restore-test-v1"}')
  const sha = createHash('sha256').update(body).digest('hex'),
    src = path.join(root, randomUUID())
  try {
    await writeFile(src, body)
    await replicate(cfg, src, sha, body.length, 'json')
    await replicate(cfg, src, sha, body.length, 'json')
    const dest = await restoreObject(cfg, path.join(root, 'clean'), sha, 'json')
    assert.deepEqual(await readFile(dest), body)
    await restoreObject(cfg, path.join(root, 'clean'), sha, 'json')
    await writeFile(dest, 'corrupt')
    await assert.rejects(restoreObject(cfg, path.join(root, 'clean'), sha, 'json'), /corrupt/)
  } finally {
    client.destroy()
    await rm(root, { recursive: true, force: true })
  }
})
