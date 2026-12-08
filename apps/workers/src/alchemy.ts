import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  alchemyRegistry,
  alchemyChain,
  alchemyMarks,
  readAlchemyFills,
  alchemyInfoSource,
  alchemyStreamSource,
} from '@exposure/adapters'
import { storeObject } from '@exposure/lake'
import { connect, migrate, streamCursor, saveStreamPart } from '@exposure/db'
const { values } = parseArgs({
  options: {
    stream: { type: 'boolean' },
    marks: { type: 'boolean' },
    approval: { type: 'string' },
    coins: { type: 'string', default: 'BTC' },
    blocks: { type: 'string' },
  },
})
const key = process.env.ALCHEMY_API_KEY ?? ''
if (!key) throw new Error('Configure ALCHEMY_API_KEY in the root .env')
const coins = values.coins === 'all' ? [] : [...new Set(values.coins.split(','))].sort()
if (coins.some((c) => !c || c.length > 128)) throw new Error('Invalid coin filter')
const limit = values.blocks ? Number(values.blocks) : undefined
if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
  throw new Error('Expected positive --blocks')
const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
const root = process.env.SOURCE_DATA_DIR ?? '.data/sources'
async function approved(source: string) {
  if (!values.approval) throw new Error('Supply --approval for retained Alchemy observations')
  const a = JSON.parse(await readFile(values.approval, 'utf8'))
  if (
    a.decision !== 'approved' ||
    !a.approvedBy?.trim() ||
    !(Date.parse(a.approvedAt) <= Date.now()) ||
    !Array.isArray(a.purposes) ||
    !['collect', 'retain'].every((v) => a.purposes.includes(v)) ||
    !Array.isArray(a.sources) ||
    !a.sources.includes(source)
  )
    throw new Error('Approval does not cover this source and use')
}
async function store(input: unknown) {
  return storeObject(root, Readable.from([JSON.stringify(input)]), 'json', 64 * 1024 * 1024)
}
if (!values.stream && !values.marks) {
  const chain = await alchemyChain(key)
  const registry = await alchemyRegistry(key)
  let marks: string
  try {
    marks = `observed ${(await alchemyMarks(key)).length} DEXs`
  } catch (e) {
    marks = (e as Error).message
  }
  let stream: string
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const n = await readAlchemyFills(key, {
      coins,
      limit: 1,
      signal: controller.signal,
      onBlock: async () => {},
      onGap: async () => {},
    })
    stream = n ? 'observed' : 'no fill observed in probe window'
  } catch (e) {
    stream = (e as Error).message
  } finally {
    clearTimeout(timer)
  }
  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        chain,
        registry,
        marks,
        stream,
        coins,
        populationCensus: 'not demonstrated',
      },
      null,
      2,
    ),
  )
} else if (values.marks) {
  await approved(alchemyInfoSource)
  const observations = await alchemyMarks(key)
  const object = await store({ source: alchemyInfoSource, observations })
  console.log(JSON.stringify({ object, dexes: observations.length }))
} else {
  await approved(alchemyStreamSource)
  const stream = 'alchemy/allFills/' + (coins.join(',') || 'all'),
    db = connect()
  let consumed = 0,
    retries = 0
  try {
    await migrate(db)
    while (!controller.signal.aborted && (!limit || consumed < limit)) {
      const cursor = await streamCursor(db, stream)
      try {
        await readAlchemyFills(key, {
          coins,
          fromBlock: cursor === null ? undefined : cursor + 1,
          signal: controller.signal,
          limit: limit ? limit - consumed : undefined,
          async onBlock(block) {
            const object = await store({ block: block.block, time: block.time, fills: block.fills })
            await saveStreamPart(db, stream, block.block, block.block, object.sha256, 'fills')
            consumed++
            retries = 0
          },
          async onGap(gap) {
            const object = await store(gap)
            await saveStreamPart(db, stream, gap.fromBlock, gap.toBlock, object.sha256, 'gap')
          },
        })
      } catch (e) {
        if (controller.signal.aborted) break
        const message = (e as Error).message
        console.error(message)
        if (/HTTP (401|403)|subscription error: (invalid_params|limit_reached)|Conflicting/.test(message))
          throw e
        await sleep(Math.min(30000, 500 * 2 ** Math.min(6, retries++)), undefined, {
          signal: controller.signal,
        }).catch(() => {})
      }
    }
  } finally {
    await db.destroy()
  }
}
