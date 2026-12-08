import { strict as assert } from 'node:assert'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digest, historyVersion, type LighterCheckpoint } from '@exposure/lake/lighter-history'
import { archivePart, loadOpening, saveOpening } from './lighter-history-cache'
test('immutable opening cursors survive retry and validate cached bytes offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exposure-hist-cache-'))
  try {
    const checkpoint: LighterCheckpoint = {
      version: historyVersion,
      network: 'core',
      asset: 'ETH',
      nextDate: '2025-01-18',
      market: { slot: 0, priceTicksPerDollar: 100, lotsPerUnit: 10000 },
      inputs: [],
      previous: null,
      lastBlock: '3',
      lastId: '1',
      accounts: [],
      gaps: [],
    }
    const saved = await saveOpening(root, checkpoint)
    assert.deepEqual(await saveOpening(root, checkpoint), saved)
    assert.deepEqual(await loadOpening(root, 'core', 'ETH', checkpoint.nextDate), saved)
    await assert.rejects(
      saveOpening(root, { ...checkpoint, lastBlock: '4' }),
      /Conflicting immutable pointer/,
    )
    await assert.rejects(loadOpening(root, 'robinhood', 'ETH', checkpoint.nextDate), /Missing opening/)
    await writeFile(path.join(root, 'objects', saved.sha256 + '.json'), 'changed')
    await assert.rejects(loadOpening(root, 'core', 'ETH', checkpoint.nextDate), /digest mismatch/)
    await assert.rejects(archivePart(root, 'core', '2025-01-17', 'oi', true), /Offline cache missing/)
    const bytes = 'test-source-object'
    const sha256 = digest(bytes)
    const uri =
      'https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/core/mainnet/open_interest_hourly/date=2025-01-17/oi.parquet'
    const dir = path.join(root, 'lighter-history', 'inputs', 'core', '2025-01-17')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'oi.json'), JSON.stringify({ uri, sha256, bytes: bytes.length }))
    const file = path.join(root, 'objects', sha256 + '.parquet')
    await writeFile(file, bytes)
    assert.equal((await archivePart(root, 'core', '2025-01-17', 'oi', true)).input.sha256, sha256)
    await writeFile(file, 'bad')
    await assert.rejects(archivePart(root, 'core', '2025-01-17', 'oi', true), /do not match pointer/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
