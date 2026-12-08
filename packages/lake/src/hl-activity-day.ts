import { createReadStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { listValue } from '@duckdb/node-api'
import type { ActivityPart } from '@exposure/core'
import { DAY, fileDigest, usingProfitDb, verifyPartition, type ProfitPartition } from './hl-profit-io'
import { storeObject } from './objects'

/** Rebuild native executions and settlements for drilldown and reconcile them to the published ledger. */
export async function makeActivityDay(root: string, day: ProfitPartition) {
  if (day.until - day.from !== DAY) throw new Error('Expected a complete UTC ledger day')
  await verifyPartition(day)
  const file = (sha: string) => path.join(root, 'objects', sha + '.parquet')
  const sources = [...new Set(day.inputs.map((p) => p.sha256))]
  for (const sha of sources)
    if ((await fileDigest(file(sha))) !== sha) throw new Error('Activity source checksum mismatch')
  const fills = [...new Set(day.inputs.filter((_, i) => i % 4 !== 3).map((p) => file(p.sha256)))]
  const funding = day.inputs.filter((_, i) => i % 4 === 3).map((p) => file(p.sha256))
  const tmp = await mkdtemp(path.join(root, '.activity-day-'))
  try {
    return await usingProfitDb(async (db) => {
      await db.run('SET temp_directory = $tmp', { tmp })
      await db.run('SET preserve_insertion_order = false')
      await db.run('SET threads=1')
      await db.run("SET memory_limit='1536MB'")
      const args = { markets: listValue(day.markets), lo: BigInt(day.from), hi: BigInt(day.until) }
      await db.run(
        `create temp table executions as select distinct lower("user") account,coin asset,epoch_ms(block_time) ts,block_number::bigint height,
        tid,oid,side,sz quantity,px price,closed_pnl realized,fee,fee_token currency,dir kind from read_parquet($files,union_by_name=true)
        where coin in (select unnest($markets)) and epoch_ms(block_time)>=$lo and epoch_ms(block_time)<$hi`,
        { ...args, files: listValue(fills) },
      )
      await db.run(
        `create temp table settlements as select lower("user") account,coin asset,epoch_ms(block_time) ts,block_number::bigint height,
        funding_amount funding from read_parquet($files,union_by_name=true) where coin in (select unnest($markets))`,
        { files: listValue(funding), markets: args.markets },
      )
      const [check] = (
        await db.runAndReadAll(
          `with e as (select account,asset,sum(realized) realized,sum(fee) fee,count(*) legs from executions group by all),
        f as (select account,asset,sum(funding) funding from settlements group by all),
        actual as (select account,asset,coalesce(realized,0) realized,coalesce(fee,0) fee,coalesce(legs,0) legs,coalesce(funding,0) funding from e full join f using(account,asset)),
        expected as (select account,market asset,realized,fee,legs,funding from read_parquet($ledger))
        select (select count(*) from actual a full join expected b using(account,asset) where a.account is null or b.account is null or
          (a.realized,a.fee,a.legs,a.funding) is distinct from (b.realized,b.fee,b.legs,b.funding)) mismatches,
        (select count(*) from settlements where ts is null or ts<$lo or ts>=$hi) badTimes,
        (select count(*) from (select asset,tid,side from executions group by all having count(*)>1)) duplicateFills,
        (select count(*) from (select account,asset,height from settlements group by all having count(*)>1)) duplicateFunding,
        (select count(*) from executions) fills,(select count(*) from settlements) funding`,
          { ledger: day.file, lo: args.lo, hi: args.hi },
        )
      ).getRowObjectsJson()
      if (
        [check.mismatches, check.badTimes, check.duplicateFills, check.duplicateFunding].some(
          (n) => Number(n) !== 0,
        )
      )
        throw new Error(
          'Daily account activity disagrees with ledger or native event keys: ' + JSON.stringify(check),
        )
      const output = path.join(tmp, randomUUID() + '.parquet')
      await db.run(
        `copy (select * from (
          select account,asset,ts,height,concat('fill/',asset,'/',tid,'/',side,'/',account) native_id,kind,side,quantity::varchar quantity,
          price::varchar price,realized::varchar realized,fee::varchar fee,currency,null::varchar funding,oid::varchar order_id from executions
          union all select account,asset,ts,height,concat('funding/',height,'/',asset,'/',account),'Funding',null,null,null,null,null,'USDC',funding::varchar,null from settlements)
          order by account,ts,height,native_id) to $out (format parquet,compression zstd,row_group_size 4096)`,
        { out: output },
      )
      const object = await storeObject(root, createReadStream(output), 'parquet', 1024 * 1024 * 1024)
      const part: ActivityPart = {
        schema: 'hl-activity-v2',
        venue: 'hyperliquid',
        from: new Date(day.from).toISOString(),
        until: new Date(day.until).toISOString(),
        assets: day.markets,
        sha256: object.sha256,
      }
      return {
        part,
        ledgerSha256: day.sha256,
        fills: Number(check.fills),
        funding: Number(check.funding),
        bytes: object.bytes,
      }
    })
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
