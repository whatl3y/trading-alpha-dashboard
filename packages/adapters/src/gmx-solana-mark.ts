import { createHash } from 'node:crypto'
import { decodeBase58, encodeBase58, formatUnits, toBeHex } from 'ethers'
import { decodeGmxSolanaAccount, solanaStore, type GmxCensus, type GmxRpc } from './gmx'

const clockKey = 'SysvarC1ock11111111111111111111111111111111'
const ids = {
  market: [219, 190, 213, 55, 0, 227, 198, 154],
  feed: [189, 103, 252, 23, 152, 35, 243, 156],
  tokenMap: [107, 43, 27, 24, 245, 62, 145, 126],
  store: [130, 48, 247, 244, 182, 191, 30, 26],
}
interface Account {
  owner: string
  executable: boolean
  data: [string, string]
}
interface ProgramRow {
  pubkey: string
  account: Account
}
interface Choice {
  market: string
  feed: string
  positions: string[]
}
export interface GmxMarkBank {
  genesis: string
  slot: number
  blockhash: string
  blockTime: number
  clock: string
  tokenMap: string
  choices: Choice[]
  marketScan?: { slot: number; marketMint: string; accounts: number }
  keys: string[]
  accounts: (Account | null)[]
}
const pub = (b: Buffer, o: number) => encodeBase58(b.subarray(o, o + 32))
const base = (s: string) => Buffer.from(toBeHex(decodeBase58(s), 32).slice(2), 'hex')
function bytes(a: Account, kind: keyof typeof ids, min: number) {
  if (a.owner !== solanaStore.program || a.executable || a.data[1] !== 'base64')
    throw new Error('Invalid GMTrade account owner or encoding')
  const b = Buffer.from(a.data[0], 'base64')
  if (
    b.toString('base64') !== a.data[0] ||
    b.length < min ||
    !b.subarray(0, 8).equals(Buffer.from(ids[kind]))
  )
    throw new Error('Invalid GMTrade ' + kind + ' layout')
  return b
}
function pda(key: string, seeds: Buffer[], bump: number) {
  const h = createHash('sha256')
  seeds.forEach((s) => h.update(s))
  h.update(Buffer.of(bump)).update(base(solanaStore.program)).update('ProgramDerivedAddress')
  if (encodeBase58(h.digest()) !== key) throw new Error('GMTrade PDA derivation mismatch')
}
function marketData(r: ProgramRow) {
  const b = bytes(r.account, 'market', 248)
  if (b[8] !== 0 || pub(b, 216) !== solanaStore.store) throw new Error('Invalid GMTrade market Store/version')
  const mint = pub(b, 88)
  pda(r.pubkey, [Buffer.from('market'), base(solanaStore.store), base(mint)], b[9])
  return { mint, index: pub(b, 120) }
}
function getConfigs(a: Account) {
  const b = bytes(a, 'tokenMap', 8564),
    count = b.readUInt32LE(8496)
  if (b[8] !== 0 || pub(b, 16) !== solanaStore.store || count > 256 || b.length < 8564 + count * 328)
    throw new Error('Invalid GMTrade TokenMap header')
  const tokens = new Map<
    string,
    {
      name: string
      decimals: number
      precision: number
      provider: number
      feed: string
      heartbeat: number
      flags: number
      policy: number
    }
  >()
  const indexes = new Set<number>()
  for (let i = 0; i < count; i++) {
    const start = 48 + i * 33,
      idx = b[start + 32],
      s = 8564 + 328 * idx,
      token = pub(b, start)
    if (idx >= count || indexes.has(idx) || tokens.has(token))
      throw new Error('Duplicate or invalid TokenMap entry')
    indexes.add(idx)
    const provider = b[s + 35]
    if (provider >= 4) throw new Error('Unknown expected provider index')
    const feed = s + 36 + 64 * provider
    tokens.set(token, {
      name: b
        .subarray(s, s + 32)
        .toString('utf8')
        .replace(/\0+$/, ''),
      flags: b[s + 32],
      decimals: b[s + 33],
      precision: b[s + 34],
      provider,
      feed: pub(b, feed),
      heartbeat: b.readUInt32LE(s + 292),
      policy: b[feed + 40],
    })
  }
  return tokens
}
function feedData(r: ProgramRow, verifyPda = true) {
  const b = bytes(r.account, 'feed', 232)
  if (pub(b, 24) !== solanaStore.store) throw new Error('Wrong price feed Store')
  const token = pub(b, 88),
    provider = b[9]
  if (verifyPda)
    pda(
      r.pubkey,
      [
        Buffer.from('price_feed'),
        base(solanaStore.store),
        b.subarray(56, 88),
        b.subarray(10, 12),
        Buffer.of(provider),
        base(token),
      ],
      b[8],
    )
  const read128 = (o: number) => b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n)
  return {
    token,
    provider,
    feed: pub(b, 120),
    postedSlot: Number(b.readBigUInt64LE(152)),
    postedTime: Number(b.readBigInt64LE(160)),
    scale: b[168],
    flags: b[169],
    status: b[170],
    lastUpdateDiff: b.readUInt32LE(172),
    time: Number(b.readBigInt64LE(176)),
    reference: read128(184),
    low: read128(200),
    high: read128(216),
  }
}
function marketOpen(status: number, mask: number) {
  return (
    status === 0 ||
    (status <= 6 && status >= 1 && (status === 3 ? (mask & 4) === 0 : (mask & (1 << (status - 1))) !== 0))
  )
}
const missing = (reason: string) => ({ available: false as const, reason })
export function qualifyGmxMarkBank(view: GmxMarkBank) {
  if (
    view.genesis !== solanaStore.genesis ||
    !Number.isSafeInteger(view.slot) ||
    view.slot < 0 ||
    !view.blockhash ||
    !Number.isSafeInteger(view.blockTime) ||
    view.clock !== clockKey ||
    view.accounts.length !== view.keys.length ||
    new Set(view.keys).size !== view.keys.length
  )
    throw new Error('Invalid finalized bank capture')
  const byKey = new Map(view.keys.map((key, i) => [key, view.accounts[i]]))
  const account = (key: string) => {
    const a = byKey.get(key)
    if (!a) throw new Error('Missing bank account ' + key)
    return a
  }
  const store = bytes(account(solanaStore.store), 'store', 4600)
  if (store[8] !== 0 || pub(store, 4568) !== view.tokenMap)
    throw new Error('Store selects a different TokenMap')
  const clock = account(clockKey),
    data = Buffer.from(clock.data[0], 'base64')
  if (
    clock.owner !== 'Sysvar1111111111111111111111111111111111111' ||
    clock.data[1] !== 'base64' ||
    data.length !== 40 ||
    Number(data.readBigUInt64LE(0)) !== view.slot
  )
    throw new Error('Clock does not identify this bank')
  const now = Number(data.readBigInt64LE(32))
  if (now !== view.blockTime) throw new Error('Finalized header disagrees with Clock')
  const configs = getConfigs(account(view.tokenMap))
  if (
    view.marketScan &&
    (view.choices.length !== 1 ||
      view.marketScan.slot !== view.slot ||
      view.marketScan.accounts !== view.choices[0].positions.length ||
      marketData({ pubkey: view.choices[0].market, account: account(view.choices[0].market) }).mint !==
        view.marketScan.marketMint)
  )
    throw new Error('Market census does not identify this bank and market')
  const checked = new Set<string>()
  return view.choices.map((ch) => {
    const m = marketData({ pubkey: ch.market, account: account(ch.market) })
    const cfg = configs.get(m.index)
    if (!cfg) throw new Error('Missing Store token config')
    const feed = feedData({ pubkey: ch.feed, account: account(ch.feed) })
    const info = {
      market: m.mint,
      indexToken: m.index,
      asset: cfg.name,
      feedAccount: ch.feed,
      postedSlot: feed.postedSlot,
      sourceTime: feed.time,
      heartbeat: cfg.heartbeat,
    }
    if (
      feed.token !== m.index ||
      cfg.feed !== feed.feed ||
      cfg.provider !== 0 ||
      feed.provider !== 0 ||
      (cfg.flags & 3) !== 3
    )
      return { ...info, ...missing('Feed, token or enabled provider mismatch') }
    if (
      !Number.isSafeInteger(feed.postedSlot) ||
      feed.postedSlot > view.slot ||
      feed.postedTime > now ||
      feed.time > now ||
      feed.postedSlot <= 0 ||
      feed.time <= 0 ||
      now - feed.time > cfg.heartbeat
    )
      return { ...info, ...missing('Source observation outside configured heartbeat or bank cutoff') }
    const age = now - feed.time,
      extra =
        (feed.flags & 2) === 0
          ? 0
          : (feed.flags & 4) !== 0
            ? feed.lastUpdateDiff
            : Math.ceil(feed.lastUpdateDiff / 1e9)
    if ((feed.flags & 1) === 0 || !marketOpen(feed.status, cfg.policy) || age + extra > cfg.heartbeat)
      return { ...info, ...missing('Native feed market status or last update age is ineligible') }
    if (
      feed.low <= 0n ||
      feed.low > feed.reference ||
      feed.high < feed.reference ||
      cfg.decimals + cfg.precision > 20 ||
      feed.scale > 20
    )
      return { ...info, ...missing('Invalid native reference or range') }
    const scaled = (n: bigint) => (n * 10n ** BigInt(cfg.precision)) / 10n ** BigInt(feed.scale)
    const ref = scaled(feed.reference)
    if (ref <= 0n || scaled(feed.high) > 4294967295n)
      return { ...info, ...missing('Reference outside native Decimal representation') }
    const legs = ch.positions.flatMap((k) => {
      if (checked.has(k)) throw new Error('Duplicate position in bank capture')
      checked.add(k)
      if (!byKey.has(k)) throw new Error('Position missing from bank response')
      const row = byKey.get(k)
      if (!row) return []
      const p = decodeGmxSolanaAccount({ pubkey: k, account: row }, view.slot)
      if (!p) return []
      if (p.market !== m.mint) throw new Error('Position and market token disagree')
      return [
        {
          key: k,
          wallet: p.account,
          side: p.side,
          sizeInTokens: p.sizeInTokens,
          baseSize: formatUnits(BigInt(p.sizeInTokens), cfg.decimals),
          markedUsd: formatUnits(BigInt(p.sizeInTokens) * ref, cfg.decimals + cfg.precision),
        },
      ]
    })
    let long = 0n,
      short = 0n
    for (const p of legs) {
      const notional = BigInt(p.sizeInTokens) * ref
      if (p.side === 'long') long += notional
      else short += notional
    }
    return {
      ...info,
      available: true as const,
      provider: 'Chainlink Data Streams',
      referenceUsd: formatUnits(ref, cfg.precision),
      longUsd: formatUnits(long, cfg.decimals + cfg.precision),
      shortUsd: formatUnits(short, cfg.decimals + cfg.precision),
      rawFeedMinUsd: formatUnits(feed.low, feed.scale),
      rawFeedMaxUsd: formatUnits(feed.high, feed.scale),
      positions: legs,
    }
  })
}
export async function collectGmxMarkBank(
  rpc: GmxRpc,
  census: GmxCensus,
  limit = 8,
  completeMarket?: string,
): Promise<GmxMarkBank> {
  if (census.deployment !== 'gmx:solana' || !Number.isInteger(limit) || limit < 1 || limit > 12)
    throw new Error('Expected Solana candidate census and a 1..12 market limit')
  const [genesis] = await rpc([{ method: 'getGenesisHash', params: [] }])
  if (genesis !== solanaStore.genesis) throw new Error('Wrong Solana genesis')
  const programQuery = (kind: 'market' | 'feed' | 'tokenMap', offset: number, length?: number) => ({
    method: 'getProgramAccounts',
    params: [
      solanaStore.program,
      {
        commitment: 'finalized',
        withContext: true,
        encoding: 'base64',
        filters: [
          { memcmp: { offset: 0, bytes: encodeBase58(Uint8Array.from(ids[kind])) } },
          { memcmp: { offset, bytes: solanaStore.store } },
        ],
        ...(length ? { dataSlice: { offset: 0, length } } : {}),
      },
    ],
  })
  const [markets, feeds, maps] = (await rpc([
    programQuery('market', 216, 248),
    programQuery('feed', 24, 232),
    programQuery('tokenMap', 16),
  ])) as { context: { slot: number }; value: ProgramRow[] }[]
  if (maps.value.length !== 1) throw new Error('Expected one canonical Store token map for discovery')
  const configs = getConfigs(maps.value[0].account)
  const freshest = new Map<string, { pubkey: string; time: number }>()
  for (const row of feeds.value) {
    const f = feedData(row, false),
      cfg = configs.get(f.token)
    if (f.provider !== 0 || cfg?.provider !== 0 || cfg.feed !== f.feed || (cfg.flags & 3) !== 3) continue
    if (f.time > (freshest.get(f.token)?.time ?? 0))
      freshest.set(f.token, { pubkey: row.pubkey, time: f.time })
  }
  const positions = new Map<string, string[]>()
  for (const p of census.positions) {
    const list = positions.get(p.market) ?? []
    if (list.length < 3) list.push(p.key)
    positions.set(p.market, list)
  }
  const candidates = markets.value.flatMap((row) => {
    const m = marketData(row),
      feed = freshest.get(m.index),
      ps = positions.get(m.mint)
    return feed && ps && (!completeMarket || completeMarket === 'freshest' || m.mint === completeMarket)
      ? [{ time: feed.time, mint: m.mint, market: row.pubkey, feed: feed.pubkey, positions: ps }]
      : []
  })
  candidates.sort((a, b) => b.time - a.time || a.market.localeCompare(b.market))
  const choices = candidates
    .slice(0, completeMarket ? 1 : limit)
    .map(({ market, feed, positions }) => ({ market, feed, positions }))
  if (!choices.length) throw new Error('No eligible candidate market with historical positions')
  const tokenMap = maps.value[0].pubkey
  const keys = [
    ...new Set([
      solanaStore.store,
      tokenMap,
      clockKey,
      ...choices.flatMap((c) => [c.market, c.feed, ...(completeMarket ? [] : c.positions)]),
    ]),
  ]
  const minContextSlot = Math.max(markets.context.slot, feeds.context.slot, maps.context.slot)
  const query = { encoding: 'base64', commitment: 'finalized', minContextSlot }
  const scan = completeMarket
    ? {
        method: 'getProgramAccounts',
        params: [
          solanaStore.program,
          {
            ...query,
            withContext: true,
            filters: [
              { memcmp: { offset: 0, bytes: encodeBase58(solanaStore.discriminator) } },
              { memcmp: { offset: 10, bytes: solanaStore.store } },
              { memcmp: { offset: 88, bytes: candidates[0].mint } },
            ],
          },
        ],
      }
    : undefined
  let bank: { context: { slot: number }; value: (Account | null)[] } | undefined
  let marketScan: GmxMarkBank['marketScan']
  const banks = new Map<number, (Account | null)[]>()
  const scans = new Map<number, ProgramRow[]>()
  for (let tries = 0; tries < (scan ? 5 : 1); tries++) {
    const [context, positions] = await rpc([
      { method: 'getMultipleAccounts', params: [keys, query] },
      ...(scan ? [scan] : []),
    ])
    const values = context as { context: { slot: number }; value: (Account | null)[] }
    if (
      !Number.isSafeInteger(values.context.slot) ||
      values.context.slot < minContextSlot ||
      values.value.length !== keys.length
    )
      throw new Error('Invalid finalized account response')
    if (scan) {
      const census = positions as { context: { slot: number }; value: ProgramRow[] }
      if (
        !Number.isSafeInteger(census.context.slot) ||
        census.context.slot < minContextSlot ||
        !Array.isArray(census.value) ||
        census.value.length > 100_000
      )
        throw new Error('Invalid market census')
      banks.set(values.context.slot, values.value)
      scans.set(census.context.slot, census.value)
      const slot = [...scans.keys()].reverse().find((s) => banks.has(s))
      if (slot === undefined) continue
      const rows = scans.get(slot)!
      choices[0].positions = rows.map((v) => v.pubkey)
      keys.push(...choices[0].positions)
      bank = { context: { slot }, value: [...banks.get(slot)!, ...rows.map((v) => v.account)] }
      marketScan = { slot, marketMint: candidates[0].mint, accounts: rows.length }
    } else bank = values
    break
  }
  if (!bank)
    throw new Error(
      'No common finalized slot. Census observed ' +
        [...scans.keys()].join(', ') +
        '. Marks observed ' +
        [...banks.keys()].join(', '),
    )
  const slot = bank.context.slot
  const [block] = (await rpc([
    {
      method: 'getBlock',
      params: [slot, { commitment: 'finalized', transactionDetails: 'none', rewards: false }],
    },
  ])) as { blockhash: string; blockTime: number }[]
  return {
    genesis,
    slot,
    blockhash: block.blockhash,
    blockTime: block.blockTime,
    clock: clockKey,
    tokenMap,
    choices,
    ...(marketScan ? { marketScan } : {}),
    keys,
    accounts: bank.value,
  }
}
