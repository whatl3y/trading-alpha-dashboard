import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const sourceRoot = resolve(
  fileURLToPath(new URL('../../../', import.meta.url)),
  process.env.SOURCE_DATA_DIR ?? '.data/sources',
)
export async function publishedTrackRecord(
  source: 'fixture' | 'exchange',
  root = sourceRoot,
  registration = process.env.HL_COHORT_REGISTRATION,
) {
  const waiting = {
    status: 'unavailable' as const,
    report: null,
    reason:
      source === 'fixture'
        ? 'The fixture has synthetic memberships and no historical validation.'
        : 'A verified Hyperliquid holdout report has not been published.',
  }
  if (source === 'fixture' || !registration) return waiting
  if (!/^[a-f0-9]{64}$/.test(registration)) throw new Error('Invalid configured validation registration')
  const dir = join(root, 'hl-cohort')
  let receipt: { registration: string; phase: string; sha256: string }
  try {
    receipt = JSON.parse(await readFile(join(dir, 'receipts', registration, 'holdout.json'), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return waiting
    throw e
  }
  if (
    receipt.registration !== registration ||
    receipt.phase !== 'holdout' ||
    !/^[a-f0-9]{64}$/.test(receipt.sha256)
  )
    throw new Error('Invalid validation receipt')
  const bytes = await readFile(join(dir, 'reports', receipt.sha256 + '.json'))
  if (createHash('sha256').update(bytes).digest('hex') !== receipt.sha256)
    throw new Error('Validation report checksum mismatch')
  const report = JSON.parse(bytes.toString('utf8'))
  if (
    report.registrationSha256 !== registration ||
    report.cohortId !== 'hyperliquid-profit' ||
    report.phase !== 'holdout' ||
    report.schema !== 'hl-cohort-track-record/v1' ||
    !Array.isArray(report.variants)
  )
    throw new Error('Unexpected published validation report')
  return { status: 'observed' as const, report, sha256: receipt.sha256 }
}
