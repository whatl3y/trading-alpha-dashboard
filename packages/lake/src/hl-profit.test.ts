import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { link, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { SnapshotData } from '@exposure/core'
import {
  fileDigest,
  applyProfitWindows,
  evaluateProfitWindow,
  rollupProfitDay,
  rollupProfitHour,
  type ProfitAttestation,
  type ProfitPartition,
  type ProfitWindow,
} from './hl-profit'
import { DAY, HOUR, usingProfitDb } from './hl-profit-io'
import { makeActivityDay } from './hl-activity-day'
import { walletActivity } from './activity'

const a = '0x' + '0'.repeat(39) + '1',
  b = '0x' + '0'.repeat(39) + '2'
async function makeRaw(root: string, h: number, broken = false) {
  const fills = path.join(root, 'fills-' + h + '.parquet'),
    funding = path.join(root, 'funding-' + h + '.parquet')
  await usingProfitDb(async (db) => {
    await db.run(
      `COPY (SELECT v.account "user",'ETH' coin,make_timestamptz($hour::BIGINT*1000+1000000) block_time,
      (3+$hour::bigint//3600000)::bigint block_number,(10+$hour::bigint//3600000)::bigint tid,v.oid,v.side,1::DECIMAL(38,10) sz,v.start_position,
      v.closed_pnl,v.fee,'USDC' fee_token,v.dir,3000::DECIMAL(38,10) px, {'method': NULL::VARCHAR} liquidation FROM
      (VALUES ($a,55::BIGINT,'A',1,5.25::DECIMAL(38,10),0.25::DECIMAL(38,10),'Close Long'),
      ($b,60::BIGINT,'B',0,0::DECIMAL(38,10),-0.01::DECIMAL(38,10),'Open Long')) v(account,oid,side,start_position,closed_pnl,fee,dir)
      WHERE NOT $broken OR side='B') TO $file (FORMAT parquet)`,
      { hour: BigInt(h), a, b, broken, file: fills },
    )
    await db.run(
      `COPY (SELECT v.account "user",'ETH' coin,make_timestamptz($hour::BIGINT*1000+21000) block_time,(2+$hour::bigint//3600000)::bigint block_number,
      v.amount::DECIMAL(38,10) funding_amount,v.szi FROM (VALUES ($a,0.12,1),($b,-0.12,-1)) v(account,amount,szi)) TO $file (FORMAT parquet)`,
      { hour: BigInt(h), a, b, file: funding },
    )
  })
  async function source(file: string) {
    return { file, uri: 'fixture:' + path.basename(file), sha256: await fileDigest(file) }
  }
  return { fills: await source(fills), funding: await source(funding) }
}

test('native archive SQL preserves signed fees, closed accounts, day boundaries and split reducing orders', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hl-profit-'))
  try {
    const parts: ProfitPartition[] = []
    const raws = []
    for (let i = -1; i <= 25; i++) raws.push(await makeRaw(root, i * HOUR))
    for (let h = 0; h < 24; h++) {
      const raw = { ...raws[h + 1], previousFills: raws[h].fills, nextFills: raws[h + 2].fills }
      parts.push((await rollupProfitHour({ from: h * HOUR, markets: ['ETH'], root, ...raw })).partition)
    }
    const daily = await rollupProfitDay(root, parts)
    for (const raw of raws.flatMap((r) => [r.fills, r.funding])) {
      await link(raw.file, path.join(root, 'objects', raw.sha256 + '.parquet'))
    }
    const activity = await makeActivityDay(root, daily)
    assert.equal(activity.fills, 48)
    assert.equal(activity.funding, 48)
    const events = await walletActivity(root, [activity.part], [a], 'ETH', 100)
    assert.equal(events.length, 48)
    assert.equal(new Set(events.map((e) => e.native_id)).size, 48)
    assert.equal(events.filter((e) => e.kind === 'Funding').length, 24)
    const hourly = await evaluateProfitWindow(parts, 0, DAY, ['ETH'])
    const window = await evaluateProfitWindow([daily, ...parts], 0, DAY, ['ETH'])
    assert.deepEqual(window, hourly)
    assert.deepEqual(
      window.rows.map((r) => [r.account, r.net, r.legs, r.reducingOrders, r.days]),
      [
        [a, '122.88', 24, 1, [0]],
        [b, '-2.64', 24, 0, [0]],
      ],
    )
    const missing = await evaluateProfitWindow([daily], 0, DAY + HOUR, ['ETH'])
    assert.deepEqual(missing.missingHours, [DAY])
    assert.equal(missing.completePartitions, false)
    assert.equal((await evaluateProfitWindow([daily, ...parts], HOUR, DAY, ['ETH'])).rows[0].legs, 23)
    const changed = { ...parts[3], inputs: parts[3].inputs.map((i) => ({ ...i, uri: i.uri + '/corrected' })) }
    await assert.rejects(evaluateProfitWindow([daily, changed], 0, DAY, ['ETH']), /conflicts/)
    await assert.rejects(rollupProfitDay(root, parts.slice(0, 23)), /24 consecutive/)
    const bad = await makeRaw(root, DAY, true)
    await assert.rejects(
      rollupProfitHour({
        root,
        from: DAY,
        markets: ['ETH'],
        ...bad,
        previousFills: raws[24].fills,
        nextFills: raws[26].fills,
      }),
      /controls failed/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const account = (i: number) => '0x' + i.toString(16).padStart(40, '0')
function qualifiedFixture() {
  const cutoff = 30 * DAY
  const rows = Array.from({ length: 11 }, (_, i) => ({
    account: account(i),
    market: 'ETH',
    realized: String(i),
    fee: '0',
    funding: '0',
    net: String(i),
    legs: 12,
    days: [DAY, 2 * DAY, 3 * DAY, 4 * DAY, 5 * DAY],
    reducingOrders: 10,
  }))
  const accountDigest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  const window: ProfitWindow = {
    from: 0,
    until: cutoff,
    markets: ['ETH'],
    rows,
    completePartitions: true,
    missingHours: [],
    partitionDigest: 'a'.repeat(64),
    accountDigest,
  }
  const proof: ProfitAttestation = {
    source: 'independent-test-control',
    from: 0,
    until: cutoff,
    markets: ['ETH'],
    partitionDigest: window.partitionDigest,
    independentAccountDigest: accountDigest,
    verifiedAt: new Date(cutoff).toISOString(),
    marketScope: 'platform',
    evidence: {
      population: 'test',
      closedPnlFeesFunding: 'test',
      quoteToUsd: 'test',
      backstopAndPoolRoles: 'test',
      ownerMappings: 'test',
    },
    accounts: Object.fromEntries(
      rows.map((r, i) => [r.account, { owner: null, role: i === 10 ? 'pool' : 'trader' }]),
    ),
  }
  const cut: SnapshotData = {
    meta: {
      id: 's',
      source: 'exchange',
      asOf: new Date(cutoff).toISOString(),
      publishedAt: new Date(cutoff).toISOString(),
      coverage: 'partial',
      state: 'provisional',
      venues: ['hyperliquid'],
    },
    positions: [],
    profits: [],
    wallets: [],
    members: [],
  }
  return { window, proof, cut }
}
test('profit publication requires exact full windows, independent account checks, and platform-specific eligibility', () => {
  const { window, proof, cut } = qualifiedFixture()
  const apply = (
    w = window,
    p: ProfitAttestation | undefined = proof,
    c: ProfitAttestation | undefined = proof,
  ) => applyProfitWindows(cut, w, window, p, c, ['ETH'], cut.meta.publishedAt)
  const result = apply()
  assert.equal(result.profits.length, 11)
  assert.deepEqual(result.members, [{ walletId: account(9), venue: 'hyperliquid' }])
  assert.equal(result.meta.cohortAvailable, true)
  assert(result.wallets.some((w) => w.id === account(9)))
  assert.deepEqual(result.positions, [])
  assert.throws(() => apply({ ...window, missingHours: [HOUR] }), /coverage/)
  assert.throws(() => apply(window, { ...proof, independentAccountDigest: 'bad' }), /coverage/)
  assert.throws(() => apply({ ...window, rows: window.rows.slice(1) }), /coverage/)
  assert.throws(() => apply(window, { ...proof, verifiedAt: new Date(100 * DAY).toISOString() }), /coverage/)
  const unranked = apply(window, proof, { ...proof, marketScope: 'markets' })
  assert.equal(unranked.profits.length, 11)
  assert.equal(unranked.meta.cohortAvailable, false)
  assert.deepEqual(unranked.members, [])
})

test('a special leg keeps the owner result unknown when later subaccounts have ordinary flows', () => {
  const { window, proof, cut } = qualifiedFixture()
  window.rows[0].unresolvedLegs = 1
  window.accountDigest = createHash('sha256').update(JSON.stringify(window.rows)).digest('hex')
  proof.independentAccountDigest = window.accountDigest
  proof.accounts[account(1)].owner = account(0)
  const result = applyProfitWindows(cut, window, window, proof, proof, ['ETH'], cut.meta.publishedAt)
  assert.equal(result.profits.find((p) => p.walletId === account(0))?.netRealized30dUsd, null)
  assert.equal(result.profits.find((p) => p.walletId === account(2))?.netRealized30dUsd, '2')
  assert.equal(result.meta.cohortAvailable, false)
  assert.deepEqual(result.members, [])
})

test('Sep 27 LINK execution physically stored in 10Z is assigned once to 09Z, including its closing fee', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hl-cross-file-'))
  const ten = Date.parse('2025-09-27T10:00:00Z')
  try {
    const inputs = []
    for (let i = -2; i <= 1; i++) inputs.push(await makeRaw(root, ten + i * HOUR))
    // These are the two scoped fill records for public trade 870110870407176. Surrounding rows and the funding round are test data.
    async function withLink(base: { file: string }, name: string, conflict = false) {
      const output = path.join(root, name + '.parquet')
      await usingProfitDb(async (db) =>
        db.run(
          `COPY (SELECT * FROM read_parquet($file) UNION ALL BY NAME SELECT v.account "user",'LINK' coin,
        make_timestamptz(1758967199931000) block_time,744240301::BIGINT block_number,870110870407176::BIGINT tid,v.oid,v.side,
        10::DECIMAL(38,10) sz,v.start_position,v.closed_pnl,v.fee,'USDC' fee_token,v.dir,21.005::DECIMAL(38,10) px,{'method':NULL::VARCHAR} liquidation FROM
        (VALUES ('0x010461c14e146ac35fe42271bdc1134ee31c703a',177201266312::BIGINT,'A',-3028.7,0,0,'Open Short'),
        ('0x5c9b5f1f13aa845d46a16a4036f1ba7eff7de431',177201295052::BIGINT,'B',-5960,34.8822,CASE WHEN $conflict THEN 0.1 ELSE 0.071417 END,'Close Short')) v(account,oid,side,start_position,closed_pnl,fee,dir)) TO $out (FORMAT parquet)`,
          { file: base.file, out: output, conflict },
        ),
      )
      return { file: output, uri: 'fixture:' + name, sha256: await fileDigest(output) }
    }
    async function asLink(base: { file: string }, name: string) {
      const file = path.join(root, name + '.parquet')
      await usingProfitDb(async (db) =>
        db.run("COPY (SELECT * REPLACE('LINK' AS coin) FROM read_parquet($base)) TO $file (FORMAT parquet)", {
          file,
          base: base.file,
        }),
      )
      return { file, uri: 'fixture:' + name, sha256: await fileDigest(file) }
    }
    const neighboring = await withLink(inputs[2].fills, 'ten-carry')
    const nine = {
      root,
      from: ten - HOUR,
      markets: ['LINK'],
      previousFills: inputs[0].fills,
      fills: inputs[1].fills,
      nextFills: neighboring,
      funding: await asLink(inputs[1].funding, 'nine-fund'),
    }
    const moved = await rollupProfitHour(nine)
    assert.equal(moved.control.fill_legs, 2)
    assert.equal(moved.control.neighboring_fill_legs, 2)
    const w = await evaluateProfitWindow([moved.partition], ten - HOUR, ten, ['LINK'])
    assert.equal(
      w.rows.find((r) => r.account === '0x5c9b5f1f13aa845d46a16a4036f1ba7eff7de431')?.net,
      '34.810783',
    )
    const tenResult = await rollupProfitHour({
      root,
      from: ten,
      markets: ['LINK'],
      previousFills: inputs[1].fills,
      fills: neighboring,
      nextFills: inputs[3].fills,
      funding: await asLink(inputs[2].funding, 'ten-fund'),
    })
    assert.equal(tenResult.control.fill_legs, 0)
    const replicated = await rollupProfitHour({
      ...nine,
      fills: await withLink(inputs[1].fills, 'nine-dupe'),
    })
    assert.equal(replicated.control.fill_legs, 2)
    assert.equal(replicated.control.duplicate_copies, 2)
    await assert.rejects(
      rollupProfitHour({ ...nine, fills: await withLink(inputs[1].fills, 'nine-conflict', true) }),
      /controls failed/,
    )
    await assert.rejects(rollupProfitHour({ ...nine, previousFills: inputs[3].fills }), /mislabeled/)
    await assert.rejects(rollupProfitHour({ ...nine, nextFills: nine.fills }), /distinct neighboring/)
    await assert.rejects(
      evaluateProfitWindow([replicated.partition, tenResult.partition], ten - HOUR, ten + HOUR, ['LINK']),
      /shared fill-file revision/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
