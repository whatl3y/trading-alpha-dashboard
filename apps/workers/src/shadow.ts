import { parseArgs } from 'node:util'
import { utcHour } from '@exposure/adapters'
import { connect, shadowReport } from '@exposure/db'
const { values } = parseArgs({ options: { through: { type: 'string' } } })
// Allow the current hour to reach finality before counting it.
const through = values.through
  ? utcHour(values.through)
  : Math.floor((Date.now() - 3600000) / 3600000) * 3600000
const db = connect()
try {
  const report = await shadowReport(db, new Date(through))
  console.log(JSON.stringify(report, null, 2))
  if (!report.passed) process.exitCode = 2
} finally {
  await db.destroy()
}
