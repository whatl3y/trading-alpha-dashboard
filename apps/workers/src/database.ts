import { buildWalletRanks, connect, migrate, publishSnapshot } from '@exposure/db'
import { fixtureSnapshots } from '@exposure/analytics'

const command = process.argv[2]
if (command !== 'migrate' && command !== 'seed' && command !== 'project')
  throw new Error('Expected migrate, project or seed')
const db = connect()
try {
  await migrate(db)
  if (command === 'project') {
    const ids = await db.selectFrom('dashboard_snapshot').select('id').orderBy('as_of', 'desc').execute()
    let count = 0
    for (const { id } of ids) if (await db.transaction().execute((tx) => buildWalletRanks(tx, id))) count++
    console.log(`Projected ${count} snapshot rankings (${ids.length} checked)`)
  } else if (command === 'seed') {
    let count = 0
    const snapshots = fixtureSnapshots()
    for (const cut of snapshots) {
      if (cut.meta.source !== 'fixture') throw new Error('The seed requires fixture snapshots')
      if (await publishSnapshot(db, cut)) count++
    }
    console.log(`Published ${count} fixture snapshots (${snapshots.length} checked)`)
  } else console.log('Database migrations applied')
} finally {
  await db.destroy()
}
