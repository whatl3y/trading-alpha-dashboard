import { ingestionMigration } from './jobs'
import { cashflowMigration, hourTotalsMigration, rankMigration } from './ranks'
import { sql, type Kysely } from 'kysely'
import type { SnapshotMeta, WalletIdentity, WalletProfit, Position, Member } from '@exposure/core'

export interface Tables {
  dashboard_snapshot: {
    id: string
    as_of: Date
    published_at: Date
    source: SnapshotMeta['source']
    meta: SnapshotMeta
    checksum: string
  }
  snapshot_wallet: { snapshot_id: string; wallet_id: string; payload: WalletIdentity }
  snapshot_position: { snapshot_id: string; position_id: string; wallet_id: string; payload: Position }
  snapshot_profit: {
    snapshot_id: string
    wallet_id: string
    venue: string
    asset: string
    payload: WalletProfit
  }
  snapshot_member: { snapshot_id: string; wallet_id: string; venue: string; payload: Member }
}

const migrations = [
  `CREATE TABLE dashboard_snapshot (
    id text PRIMARY KEY, as_of timestamptz NOT NULL, published_at timestamptz NOT NULL,
    source text NOT NULL CHECK (source IN ('fixture', 'exchange')),
    meta jsonb NOT NULL, checksum text NOT NULL, CHECK (published_at >= as_of)
  );
  CREATE INDEX dashboard_snapshot_cut ON dashboard_snapshot(source, as_of DESC, published_at DESC, id);
  CREATE TABLE snapshot_wallet (
    snapshot_id text NOT NULL REFERENCES dashboard_snapshot, wallet_id text NOT NULL, payload jsonb NOT NULL,
    PRIMARY KEY (snapshot_id, wallet_id)
  );
  CREATE TABLE snapshot_position (
    snapshot_id text NOT NULL, position_id text NOT NULL, wallet_id text NOT NULL, payload jsonb NOT NULL,
    PRIMARY KEY (snapshot_id, position_id), FOREIGN KEY (snapshot_id, wallet_id) REFERENCES snapshot_wallet
  );
  CREATE INDEX snapshot_position_account ON snapshot_position(snapshot_id, wallet_id);
  CREATE TABLE snapshot_profit (
    snapshot_id text NOT NULL, wallet_id text NOT NULL, venue text NOT NULL, asset text NOT NULL, payload jsonb NOT NULL,
    PRIMARY KEY (snapshot_id, wallet_id, venue, asset), FOREIGN KEY (snapshot_id, wallet_id) REFERENCES snapshot_wallet
  );
  CREATE TABLE snapshot_member (
    snapshot_id text NOT NULL, wallet_id text NOT NULL, venue text NOT NULL, payload jsonb NOT NULL,
    PRIMARY KEY (snapshot_id, wallet_id, venue), FOREIGN KEY (snapshot_id, wallet_id) REFERENCES snapshot_wallet
  );`,
  rankMigration,
  ingestionMigration,
  hourTotalsMigration,
  cashflowMigration,
]
export async function migrate(db: Kysely<Tables>) {
  await db.transaction().execute(async (tx) => {
    await sql`select pg_advisory_xact_lock(hashtext('exposure:db:migrations'))`.execute(tx)
    await sql`create table if not exists dashboard_migration (version integer primary key, applied_at timestamptz not null default now())`.execute(
      tx,
    )
    const result = await sql<{
      version: number
    }>`select version from dashboard_migration order by version`.execute(tx)
    if (result.rows.some((row, i) => row.version !== i + 1 || row.version > migrations.length)) {
      throw new Error('Unsupported database migration history')
    }
    for (let i = result.rows.length; i < migrations.length; i++) {
      await sql.raw(migrations[i]).execute(tx)
      await sql`insert into dashboard_migration(version) values (${i + 1})`.execute(tx)
    }
  })
}
