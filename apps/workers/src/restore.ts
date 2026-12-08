import { parseArgs } from 'node:util'
import { restoreObject, replicaFromEnv } from '@exposure/lake'
const { values } = parseArgs({
  options: {
    sha256: { type: 'string' },
    ext: { type: 'string' },
    root: { type: 'string', default: '.data/sources' },
  },
})
const cfg = replicaFromEnv()
if (!cfg || !values.sha256 || (values.ext !== 'json' && values.ext !== 'parquet'))
  throw new Error('Configure LAKE_S3_BUCKET and pass --sha256 and --ext json|parquet')
try {
  console.log(await restoreObject(cfg, values.root, values.sha256, values.ext))
} finally {
  cfg.client.destroy()
}
