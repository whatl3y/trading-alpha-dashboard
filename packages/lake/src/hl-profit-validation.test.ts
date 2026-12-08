import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { DAY, HOUR } from './hl-profit-io'
import {
  evaluatePanel,
  hash,
  horizons,
  randomDecile,
  register,
  spearman,
  type PanelRow,
} from './hl-profit-validation'

function panel(first: number, last: number) {
  const lines: string[] = []
  for (let t = first; t < last; t += HOUR)
    for (const [i, asset] of ['BTC', 'ETH', 'SOL'].entries()) {
      const entry = t + 900000
      const r: PanelRow = {
        cutoff: t,
        asset,
        sourceCutoff: t,
        availableAt: entry,
        qualified: true,
        completeForwardHistory: true,
        oneSideOiUsd: '5000000',
        entry: { ms: entry - 150, usd: '100' },
        exits: Object.fromEntries(
          horizons.map((h) => [h, { ms: entry + h * HOUR - 100, usd: String(99 + i) }]),
        ),
        readings: { v1: { longUsd: String(i + 1), shortUsd: String(3 - i) } },
        random: { longUsd: '1', shortUsd: '1' },
      }
      lines.push(JSON.stringify(r))
    }
  return lines.join('\n') + '\n'
}
test('ranking handles ties, random controls are order-independent and only include a decile', () => {
  assert.equal(spearman([1, 1, 2], [9, 9, 10]), 1)
  assert.equal(spearman([1, 1, 1], [9, 8, 7]), null)
  const eligible = Array.from({ length: 51 }, (_, i) => 'id' + i),
    control = randomDecile(eligible, 0)
  assert.equal(control.length, 6)
  assert.deepEqual(control, randomDecile(eligible.reverse(), 0))
  assert.notDeepEqual(control, randomDecile(eligible, DAY))
})
test('panel evaluation purges split-crossing returns, refuses uncommitted inputs and future-looking marks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cohort-evaluation-')),
    file = path.join(root, 'evaluation.jsonl')
  try {
    const train = panel(0, 3 * DAY),
      holdout = panel(3 * DAY, 5 * DAY)
    const reg = register({
      from: 0,
      until: 5 * DAY,
      variants: ['v1'],
      source: 'synthetic-fixture',
      panelMethodDigest: 'b'.repeat(64),
      panels: { training: hash(train), holdout: hash(holdout) },
      basis: 'as-published',
    })
    await writeFile(file, holdout)
    const r = await evaluatePanel(reg, 'holdout', ['v1'], file)
    const primary = r.variants[0].horizons.find((h) => h.hours === 4)!
    assert.deepEqual(r.variants[0].decision, {
      assetSelection: 'insufficient',
      marketDirection: 'insufficient',
    })
    assert.equal(r.counts.missingPanelHours, 0)
    assert.equal(primary.assetSelection.hours, 44)
    assert.equal(primary.assetSelection.mean, 1)
    assert(primary.marketDirection.mean! > 0)
    assert.equal(r.variants[0].horizons.find((h) => h.hours === 168)!.assetSelection.hours, 0)
    await assert.rejects(
      evaluatePanel({ ...reg, panels: { ...reg.panels, holdout: '0'.repeat(64) } }, 'holdout', ['v1'], file),
      /digest/,
    )
    const bad = JSON.parse(holdout.split('\n')[0]) as PanelRow
    bad.entry!.ms = bad.cutoff + 900001
    await writeFile(file, JSON.stringify(bad))
    await assert.rejects(evaluatePanel(reg, 'holdout', ['v1'], file), /five-minute/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test('registered phases write content-addressed reports and an immutable holdout selection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cohort-reports-')),
    cwd = fileURLToPath(new URL('../../../', import.meta.url))
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/workers/src/hl-profit-validate.ts', ...args, '--root', root],
      { encoding: 'utf8', cwd },
    )
  try {
    const training = panel(0, DAY),
      holdout = panel(DAY, 2 * DAY)
    await writeFile(path.join(root, 'a'), training)
    await writeFile(path.join(root, 'b'), holdout)
    await writeFile(
      path.join(root, 'c'),
      JSON.stringify({
        from: 0,
        until: 2 * DAY,
        variants: ['v1', 'fixed100'],
        source: 'synthetic-fixture',
        panelMethodDigest: 'b'.repeat(64),
        panels: { training: hash(training), holdout: hash(holdout) },
        basis: 'historical-replay',
      }),
    )
    const reg = run(['register', '--config', path.join(root, 'c')])
    assert.equal(reg.status, 0, reg.stderr)
    const id = JSON.parse(reg.stdout).id
    const evaluate = (phase: string, file: string, variants: string) =>
      run([phase, '--registration', id, '--panel', path.join(root, file), '--variants', variants])
    const train = evaluate('training', 'a', 'v1,fixed100')
    assert.equal(train.status, 0, train.stderr)
    const held = evaluate('holdout', 'b', 'v1')
    assert.equal(held.status, 0, held.stderr)
    const { sha256, reportPath } = JSON.parse(held.stdout)
    assert.equal(hash(await readFile(reportPath, 'utf8')), sha256)
    assert.equal(JSON.parse(evaluate('holdout', 'b', 'v1').stdout).sha256, sha256)
    const changed = evaluate('holdout', 'b', 'v1,fixed100')
    assert.notEqual(changed.status, 0)
    assert.match(changed.stderr, /Immutable/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('holdout decisions use overlapping-hour errors and a deterministic weekly interval, and withhold a missing panel hour', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cohort-holdout-')),
    file = path.join(root, 'data.jsonl')
  try {
    const first = 90 * DAY,
      end = 150 * DAY
    const lines = panel(first, end)
      .trim()
      .split('\n')
      .map((line) => {
        const row = JSON.parse(line) as PanelRow
        if ((row.cutoff / HOUR) % 6 === 0 && row.asset === 'SOL') {
          for (const h of horizons) row.exits[h]!.usd = '98'
        }
        return JSON.stringify(row)
      })
    const input = lines.join('\n') + '\n'
    const registration = register({
      from: 0,
      until: end,
      variants: ['v1'],
      source: 'synthetic-fixture',
      panelMethodDigest: 'b'.repeat(64),
      panels: { training: 'a'.repeat(64), holdout: hash(input) },
      basis: 'as-published',
    })
    await writeFile(file, input)
    const report = await evaluatePanel(registration, 'holdout', ['v1'], file)
    assert.deepEqual(report.variants[0].decision, { assetSelection: 'pass', marketDirection: 'pass' })
    const stats = report.variants[0].horizons.find((h) => h.hours === 4)!
    assert(stats.assetSelection.t! >= 3)
    assert(stats.marketDirection.lower99! > 0)
    const incomplete = lines.slice(3).join('\n') + '\n'
    await writeFile(file, incomplete)
    const partial = await evaluatePanel(
      { ...registration, panels: { ...registration.panels, holdout: hash(incomplete) } },
      'holdout',
      ['v1'],
      file,
    )
    assert.equal(partial.counts.missingPanelHours, 1)
    assert.deepEqual(partial.variants[0].decision, {
      assetSelection: 'insufficient',
      marketDirection: 'insufficient',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
