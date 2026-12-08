import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { utcHour } from '@exposure/adapters'
import { combineCuts, type AccountLink } from '@exposure/analytics'
import { connect, createRepository, migrate, publishSnapshot } from '@exposure/db'
const { values } = parseArgs({
  options: {
    hour: { type: 'string' },
    scope: { type: 'string', multiple: true },
    links: { type: 'string' },
    publish: { type: 'boolean' },
  },
})
if (!values.hour || !values.scope || values.scope.length < 2)
  throw new Error('Supply --hour and repeat --scope for each nonoverlapping source cut')
const asOf = new Date(utcHour(values.hour)).toISOString()
const links: AccountLink[] = values.links ? JSON.parse(await readFile(values.links, 'utf8')) : []
const db = connect(),
  repo = createRepository(db, 'exchange')
try {
  await migrate(db)
  const cuts = await Promise.all(
    values.scope.map(async (scope) => {
      const rows = await repo.history(asOf, 0, undefined, scope)
      if (rows.length !== 1) throw new Error(`Missing ${scope} at ${asOf}`)
      return rows[0]
    }),
  )
  const merged = combineCuts(cuts, links, new Date().toISOString())
  const published = values.publish ? await publishSnapshot(db, merged) : false
  console.log(
    JSON.stringify({
      snapshot: merged.meta,
      accounts: merged.wallets.length,
      positions: merged.positions.length,
      published,
    }),
  )
} finally {
  await db.destroy()
}
