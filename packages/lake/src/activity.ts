import { createReadStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { listValue } from '@duckdb/node-api'
import { usingProfitDb, marketList } from './hl-profit-io'
import { storeObject } from './objects'
import type { ActivityPart } from '@exposure/core'
export async function makeActivity(
  root: string,
  from: number,
  assets: string[],
  fills: string,
  funding: string,
) {
  const markets = marketList(assets)
  await mkdir(root, { recursive: true })
  const tmp = path.join(root, '.activity-' + randomUUID() + '.parquet')
  try {
    return await usingProfitDb(async (db) => {
      const args = { assetList: listValue(markets), lo: BigInt(from), hi: BigInt(from + 3600000) }
      await db.run(
        `create temporary table events as select lower("user") account,coin asset,epoch_ms(block_time) ts,block_number::bigint height,
    concat('fill/',coin,'/',tid,'/',lower("user")) native_id,dir kind,side,sz::varchar quantity,px::varchar price,closed_pnl::varchar realized,
    fee::varchar fee,fee_token currency,null::varchar funding,oid::varchar order_id from read_parquet($fills) where coin in (select unnest($assetList))
    union all select lower("user"),coin,epoch_ms(block_time),block_number,concat('funding/',block_number,'/',coin,'/',lower("user")), 'Funding',null,null,null,null,null,'USDC',funding_amount::varchar,null
     from read_parquet($funding) where coin in (select unnest($assetList))`,
        { assetList: args.assetList, fills, funding },
      )
      const [check] = (
        await db.runAndReadAll(
          `select count(*)=count(distinct native_id) and count(*)>0 and count(*) filter(where ts is null or ts<$lo or ts>=$hi or height is null or not regexp_full_match(account,'0x[0-9a-f]{40}'))=0 ok from events`,
          { lo: args.lo, hi: args.hi },
        )
      ).getRowObjectsJson()
      if (check.ok !== true) throw new Error('Empty, duplicate or out-of-bounds activity partition')
      await db.run(
        'copy (select * from events order by account,ts,height,native_id) to $tmp (format parquet, compression zstd, row_group_size 4096)',
        { tmp },
      )
      const object = await storeObject(root, createReadStream(tmp), 'parquet', 512 * 1024 * 1024)
      const accounts = (
        await db.runAndReadAll('select distinct account,asset from events order by account,asset')
      )
        .getRowObjectsJson()
        .map((r) => ({ id: String(r.account), asset: String(r.asset) }))
      const part: ActivityPart = {
        schema: 'hl-activity-v1',
        venue: 'hyperliquid',
        from: new Date(from).toISOString(),
        until: new Date(from + 3600000).toISOString(),
        assets: markets,
        sha256: object.sha256,
      }
      return { part, accounts }
    })
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  }
}
export async function walletActivity(
  root: string,
  parts: ActivityPart[],
  accounts: string[],
  asset: string | undefined,
  limit: number,
  before?: [number, string],
) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    parts.some(
      (p) => !['hl-activity-v1', 'hl-activity-v2'].includes(p.schema) || !/^[0-9a-f]{64}$/.test(p.sha256),
    )
  )
    throw new Error('Invalid activity query')
  const files = parts
    .filter((p) => !before || Date.parse(p.from) <= before[0])
    .map((p) => path.join(root, 'objects', p.sha256 + '.parquet'))
  if (!files.length || !accounts.length) return []
  const accountFilter = accounts.length === 1 ? 'account=$account' : 'account in (select unnest($accounts))'
  return usingProfitDb(async (db) =>
    (
      await db.runAndReadAll(
        `select * exclude(ts,height), ts::double timestamp_ms,height::varchar block from read_parquet($files)
   where ${accountFilter} and ($asset='' or asset=$asset) and (ts<$before or (ts=$before and native_id<$last))
   order by ts desc,native_id desc limit $limit`,
        {
          files: listValue(files),
          ...(accounts.length === 1 ? { account: accounts[0] } : { accounts: listValue(accounts) }),
          asset: asset ?? '',
          before: BigInt(before?.[0] ?? Number.MAX_SAFE_INTEGER),
          last: before?.[1] ?? '',
          limit: limit + 1,
        },
      )
    ).getRowObjectsJson(),
  )
}
