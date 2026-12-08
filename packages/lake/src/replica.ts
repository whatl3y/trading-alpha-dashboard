import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, mkdir, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { Transform, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3'
export interface ReplicaConfig {
  bucket: string
  prefix: string
  client: S3Client
}
export function replicaFromEnv(): ReplicaConfig | null {
  const bucket = process.env.LAKE_S3_BUCKET
  if (!bucket) return null
  return {
    bucket,
    prefix: (process.env.LAKE_S3_PREFIX ?? 'exposure').replace(/^\/+|\/+$/g, ''),
    client: new S3Client({
      region: process.env.AWS_REGION ?? 'us-east-1',
      endpoint: process.env.LAKE_S3_ENDPOINT || undefined,
      forcePathStyle: !!process.env.LAKE_S3_ENDPOINT,
    }),
  }
}
function objectKey(cfg: ReplicaConfig, sha: string, ext: string) {
  if (!/^[a-f0-9]{64}$/.test(sha) || !['json', 'parquet'].includes(ext))
    throw new Error('Invalid archive object identity')
  return [cfg.prefix, 'objects', sha + '.' + ext].filter(Boolean).join('/')
}
export async function replicate(cfg: ReplicaConfig, file: string, sha: string, bytes: number, ext: string) {
  const args = { Bucket: cfg.bucket, Key: objectKey(cfg, sha, ext) }
  try {
    await cfg.client.send(
      new PutObjectCommand({
        ...args,
        Body: createReadStream(file),
        ContentLength: bytes,
        IfNoneMatch: '*',
        ChecksumSHA256: Buffer.from(sha, 'hex').toString('base64'),
        Metadata: { sha256: sha },
      }),
    )
  } catch (e) {
    if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw e
    const existing = await cfg.client.send(new HeadObjectCommand(args))
    if (existing.ContentLength !== bytes || existing.Metadata?.sha256 !== sha)
      throw new Error('Existing S3 object conflicts with the expected checksum', { cause: e })
  }
}
export async function restoreObject(cfg: ReplicaConfig, root: string, sha: string, ext: 'json' | 'parquet') {
  const key = objectKey(cfg, sha, ext)
  const dir = path.join(root, 'objects')
  await mkdir(dir, { recursive: true })
  const temp = path.join(dir, '.restore-' + randomUUID()),
    dest = path.join(dir, sha + '.' + ext),
    hash = createHash('sha256')
  const response = await cfg.client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }))
  if (!response.Body) throw new Error('S3 object has no body')
  try {
    await pipeline(
      response.Body as Readable,
      new Transform({
        transform(chunk, _, done) {
          hash.update(chunk)
          done(null, chunk)
        },
      }),
      createWriteStream(temp, { flags: 'wx' }),
    )
    if (hash.digest('hex') !== sha) throw new Error('Restored object failed the expected SHA-256 digest')
    try {
      await link(temp, dest)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const local = createHash('sha256')
      for await (const b of createReadStream(dest)) local.update(b)
      if (local.digest('hex') !== sha) throw new Error('Local archive object is corrupt', { cause: e })
    }
    return dest
  } finally {
    await unlink(temp).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  }
}
