import { randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { Tables } from './schema'
export const ingestionMigration = `CREATE TABLE ingestion_job(
  stream text NOT NULL,cut timestamptz NOT NULL,status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0, token uuid, lease_until timestamptz, retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text,updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(stream,cut));
CREATE INDEX ingestion_ready ON ingestion_job(stream,retry_at,cut) WHERE status<>'done';
CREATE TABLE stream_partition(stream text NOT NULL,first_block bigint NOT NULL,last_block bigint NOT NULL,kind text NOT NULL CHECK(kind IN ('fills','gap')),
 sha256 text NOT NULL, PRIMARY KEY(stream,first_block,last_block,kind), CHECK(last_block>=first_block));`
export async function streamCursor(db: Kysely<Tables>, stream: string) {
  const [r] = (
    await sql<{
      cursor: string | null
    }>`select max(last_block)::text cursor from stream_partition where stream=${stream}`.execute(db)
  ).rows
  return r.cursor === null ? null : Number(r.cursor)
}
export async function saveStreamPart(
  db: Kysely<Tables>,
  stream: string,
  first: number,
  last: number,
  sha: string,
  kind: 'fills' | 'gap',
) {
  const r =
    await sql`insert into stream_partition values (${stream},${first},${last},${kind},${sha}) on conflict(stream,first_block,last_block,kind) do update set sha256=stream_partition.sha256 where stream_partition.sha256=excluded.sha256 returning first_block`.execute(
      db,
    )
  if (!r.rows.length) throw new Error('Conflicting provider data at a previously recorded block')
}
export async function enqueue(db: Kysely<Tables>, stream: string, start: Date, end: Date, stepHours = 1) {
  if (!Number.isInteger(stepHours) || stepHours < 1 || start >= end)
    throw new Error('Invalid ingestion range')
  return (
    await sql`insert into ingestion_job(stream,cut) select ${stream},t from generate_series(${start}::timestamptz,${end}::timestamptz-interval '1 millisecond',make_interval(hours=>${stepHours}::int)) t on conflict do nothing`.execute(
      db,
    )
  ).numAffectedRows
}
export async function claim(
  db: Kysely<Tables>,
  stream: string,
  start: Date,
  end: Date,
  excluded: readonly string[] = [],
  ordered = false,
) {
  const token = randomUUID()
  const [job] = (
    await sql<{
      cut: Date
      attempts: number
    }>`with candidate as (select cut from ingestion_job pending where stream=${stream} and cut>=${start} and cut<${end}
 ${ordered ? sql`and not exists (select 1 from ingestion_job earlier where earlier.stream=pending.stream and earlier.cut<pending.cut and earlier.status<>'done')` : sql``}
 and cut <> all(${excluded}::timestamptz[]) and
 ((status in ('queued','failed') and retry_at<=now()) or (status='running' and lease_until<now())) order by cut for update skip locked limit 1)
 update ingestion_job j set status='running',token=${token}::uuid,attempts=attempts+1,lease_until=now()+interval '2 minutes',updated_at=now() from candidate c where j.stream=${stream} and j.cut=c.cut returning j.cut,j.attempts`.execute(
      db,
    )
  ).rows
  return job ? { ...job, token, stream } : null
}
export type Job = NonNullable<Awaited<ReturnType<typeof claim>>>
export async function renew(db: Kysely<Tables>, j: Job) {
  const r =
    await sql`update ingestion_job set lease_until=now()+interval '2 minutes' where stream=${j.stream} and cut=${j.cut} and token=${j.token}::uuid and status='running' and lease_until>now()`.execute(
      db,
    )
  return r.numAffectedRows === 1n
}
export async function finishJob(db: Kysely<Tables>, j: Job, error: string | null) {
  const r =
    await sql`update ingestion_job set status=${error ? 'failed' : 'done'},token=null,lease_until=null,last_error=${error?.slice(0, 600) ?? null},
 updated_at=now(),retry_at=now()+make_interval(secs=>${Math.min(3600, 15 * 2 ** Math.min(8, j.attempts - 1))}::int) where stream=${j.stream} and cut=${j.cut} and token=${j.token}::uuid and status='running' and lease_until>now()`.execute(
      db,
    )
  return r.numAffectedRows === 1n
}
export async function jobStatus(db: Kysely<Tables>, stream?: string, start?: Date, end?: Date) {
  return (
    await sql<{
      stream: string
      status: string
      count: number
      first: Date
      last: Date
    }>`select stream,status,count(*)::int count,min(cut) first,max(cut) last from ingestion_job where true ${stream ? sql`and stream=${stream}` : sql``} ${start ? sql`and cut>=${start}` : sql``} ${end ? sql`and cut<${end}` : sql``} group by stream,status order by stream,status`.execute(
      db,
    )
  ).rows
}
