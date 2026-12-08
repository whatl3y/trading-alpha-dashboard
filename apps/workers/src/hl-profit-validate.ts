import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  archivePrices,
  evaluatePanel,
  hash,
  horizons,
  register,
  type Registration,
  type Variant,
} from '@exposure/lake/hl-profit-validation'
import { fileDigest } from '@exposure/lake/hl-profit'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string' },
    config: { type: 'string' },
    registration: { type: 'string' },
    panel: { type: 'string' },
    variants: { type: 'string' },
    'entry-file': { type: 'string' },
    'exit-file': { type: 'string' },
    cutoff: { type: 'string' },
    hours: { type: 'string', default: '1' },
    assets: { type: 'string', default: 'BTC,ETH' },
    help: { type: 'boolean' },
  },
})
const dir = path.join(
  path.resolve(values.root ?? process.env.SOURCE_DATA_DIR ?? '.data/sources'),
  'hl-cohort',
)
async function immutable(file: string, body: string) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, body, { flag: 'wx' })
    try {
      await link(tmp, file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if ((await readFile(file, 'utf8')) !== body)
        throw new Error('Immutable registration, panel selection or report already differs at ' + file, {
          cause: e,
        })
    }
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  }
}
const command = positionals[0]
if (values.help)
  console.log(
    'register --config registration.json | training|holdout --registration <sha256> --panel rows.jsonl [--variants v1,...] | prices --cutoff <UTC> --hours 1 --entry-file ... --exit-file ...',
  )
else if (command === 'prices') {
  const cutoff = Date.parse(values.cutoff ?? ''),
    h = Number(values.hours),
    assets = values.assets.split(',')
  if (
    !Number.isSafeInteger(cutoff) ||
    cutoff % 3600000 ||
    !horizons.some((n) => n === h) ||
    !values['entry-file'] ||
    !values['exit-file']
  )
    throw new Error('Expected hourly UTC cutoff, supported horizon and two fills files')
  const entryTarget = cutoff + 900000,
    exitTarget = entryTarget + h * 3600000
  const [entry, exit] = await Promise.all([
    archivePrices(values['entry-file'], entryTarget, assets),
    archivePrices(values['exit-file'], exitTarget, assets),
  ])
  console.log(
    JSON.stringify({
      kind: 'price-observations',
      entryTarget,
      exitTarget,
      entryDigest: await fileDigest(values['entry-file']),
      exitDigest: await fileDigest(values['exit-file']),
      assets: assets.map((asset) => ({
        asset,
        entry: entry[asset] ?? null,
        exit: exit[asset] ?? null,
        forwardReturn:
          entry[asset] && exit[asset] ? Number(exit[asset].usd) / Number(entry[asset].usd) - 1 : null,
      })),
    }),
  )
} else if (command === 'register') {
  if (!values.config) throw new Error('Use --config')
  const config = JSON.parse(await readFile(values.config, 'utf8')) as Parameters<typeof register>[0]
  const registry = register(config),
    body = JSON.stringify(registry),
    id = hash(body)
  await immutable(path.join(dir, 'registrations', id + '.json'), body)
  console.log(JSON.stringify({ id, registry }))
} else if (command === 'training' || command === 'holdout') {
  if (!values.registration || !/^[a-f0-9]{64}$/.test(values.registration) || !values.panel)
    throw new Error('Registration SHA-256 and --panel are required')
  const id = values.registration,
    text = await readFile(path.join(dir, 'registrations', id + '.json'), 'utf8')
  if (hash(text) !== id) throw new Error('Registration digest mismatch')
  const registry = JSON.parse(text) as Registration
  const variants = (values.variants?.split(',') ??
    (command === 'training' ? registry.variants : ['v1'])) as Variant[]
  if (
    !variants.includes('v1') ||
    variants.some((v) => !registry.variants.includes(v)) ||
    new Set(variants).size !== variants.length ||
    (command === 'holdout' && variants.length > 3)
  )
    throw new Error('Invalid variant selection')
  if (command === 'holdout') {
    const receipt = JSON.parse(await readFile(path.join(dir, 'receipts', id, 'training.json'), 'utf8'))
    if (receipt.registration !== id || receipt.phase !== 'training' || !/^[a-f0-9]{64}$/.test(receipt.sha256))
      throw new Error('Invalid training receipt')
    const text = await readFile(path.join(dir, 'reports', receipt.sha256 + '.json'), 'utf8')
    const training = JSON.parse(text) as Awaited<ReturnType<typeof evaluatePanel>>
    if (
      hash(text) !== receipt.sha256 ||
      training.registrationSha256 !== id ||
      variants.some((v) => !training.variants.some((trained) => trained.id === v))
    )
      throw new Error('Holdout selection requires prior training of the same variants')
    // Bind variant choice before consuming holdout data. An interrupted attempt can safely retry the same choice.
    await immutable(
      path.join(dir, 'receipts', id, 'holdout-selection.json'),
      JSON.stringify({ variants, panelSha256: registry.panels.holdout }),
    )
  }
  const report = await evaluatePanel(registry, command, variants, values.panel),
    body = JSON.stringify(report),
    sha256 = hash(body)
  const reportPath = path.join(dir, 'reports', sha256 + '.json')
  await immutable(reportPath, body)
  await immutable(
    path.join(dir, 'receipts', id, command + '.json'),
    JSON.stringify({ registration: id, phase: command, sha256 }),
  )
  console.log(JSON.stringify({ reportPath, sha256, report }))
} else throw new Error('Expected register, training, holdout or prices')
