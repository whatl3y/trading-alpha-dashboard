import { replicaFromEnv, replicate } from './replica'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { link, mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// The digest is computed from all bytes before an object becomes addressable.
export async function storeObject(
  root: string,
  input: Readable,
  extension: 'parquet' | 'json',
  limit: number,
  expectedBytes?: number,
) {
  const dir = path.join(root, 'objects')
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, '.' + randomUUID())
  const hash = createHash('sha256')
  let bytes = 0
  try {
    await pipeline(
      input,
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length
          if (bytes > limit) return done(new Error('Source object exceeds the byte limit'))
          hash.update(chunk)
          done(null, chunk)
        },
      }),
      createWriteStream(tmp, { flags: 'wx' }),
    )
    if (expectedBytes !== undefined && expectedBytes !== bytes) throw new Error('Source object size changed')
    const sha256 = hash.digest('hex')
    const file = path.join(dir, sha256 + '.' + extension)
    try {
      await link(tmp, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const replica = replicaFromEnv()
    if (replica) {
      try {
        await replicate(replica, file, sha256, bytes, extension)
      } finally {
        replica.client.destroy()
      }
    }
    return { file, sha256, bytes }
  } finally {
    await unlink(tmp).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}
