import { createHash } from 'node:crypto'
import {
  AbiCoder,
  decodeBase58,
  encodeBase58,
  Interface,
  keccak256,
  toBeHex,
  toQuantity,
  ZeroAddress,
} from 'ethers'
import juneAbi from './gmx-abi-june.json' with { type: 'json' }
import abi from './gmx-abi.json' with { type: 'json' }

export const gmxEvmRevision = '5891b295a41bc3d2b383882708d2f52f4eed006e'
export const gmxSolanaRevision = '15bedeb8be949184e248bd502a2d46b154176e0b'
export const gmxEvm = {
  arbitrum: {
    chainId: 42161,
    store: '0xFD70de6b91282D8017aA4E741e9Ae325CAb992d8',
    reader: '0xAda708aFf0f1D784D28cd8Ff4d6D977fF9599e5D',
    readerBlock: 517361704,
  },
  avalanche: {
    chainId: 43114,
    store: '0x2F0b22339414ADeD7D5F06f9D604c7fF5b2fe3f6',
    reader: '0x9390285097B4a1997B91F61AF756DCD2509FcD0F',
    readerBlock: 98279382,
  },
  megaeth: {
    chainId: 4326,
    store: '0xE43C7B694f6b652a9F4A0f275C008d18758Dce35',
    reader: '0x12c4E1A499f2fFcB55683F682549049e29d70Cba',
    readerBlock: 29947744,
  },
} as const
export const solanaStore = {
  program: 'Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo',
  store: 'CTDLvGGXnoxvqLyTpGzdGLg9pD6JexKxKXSV8tqqo8bN',
  genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  discriminator: Buffer.from([170, 188, 143, 228, 122, 64, 247, 208]),
  bytes: 680,
}
export const gmxAbi = new Interface(abi)
const juneReader = new Interface(juneAbi)
export const juneRevision = 'f1c0125dd385028f05b357eb259a018c21855478'
const june = {
  arbitrum: {
    reader: '0x470fbC46bcC0f16532691Df360A07d8Bf5ee0789',
    readerBlock: 401120009,
    oracle: '0x7F01614cA5198Ec979B1aAd1DAF0DE7e0a215BDF',
  },
  avalanche: {
    reader: '0x62Cb8740E6986B29dC671B2EB596676f60590A5B',
    readerBlock: 72099599,
    oracle: '0xE1d5a068c5b75E0c7Ea1A9Fe8EA056f9356C6fFD',
  },
}
export function readerFloor(network: EvmNetwork) {
  return network === 'megaeth' ? gmxEvm.megaeth.readerBlock : june[network].readerBlock
}
export function readerFor(network: EvmNetwork, height: bigint) {
  if (height < BigInt(readerFloor(network))) throw new Error('Unsupported Reader revision at block')
  if (network !== 'megaeth' && height < BigInt(gmxEvm[network].readerBlock))
    return { ...june[network], revision: juneRevision, abi: juneReader }
  return { ...gmxEvm[network], revision: gmxEvmRevision, abi: gmxAbi, oracle: undefined }
}
const coder = AbiCoder.defaultAbiCoder()
export const positionList = keccak256(coder.encode(['string'], ['POSITION_LIST']))
export type EvmNetwork = keyof typeof gmxEvm
export type GmxCall = { method: string; params: unknown[] }
export type GmxRpc = (calls: GmxCall[]) => Promise<unknown[]>
export type GmxPosition = {
  key: string
  account: string
  market: string
  collateralToken: string
  side: 'long' | 'short'
  sizeInTokens: string
  sizeInUsd: string
  collateralAmount: string
}
export type GmxCensus = {
  deployment: string
  height: string
  hash: string
  observedAt: string
  revision: string
  usdDecimals: number
  sourceAccounts: number
  emptyAccounts: number
  positions: GmxPosition[]
}
const hexData = /^0x(?:[\da-f]{2})+$/i
function header(value: unknown) {
  const block = value as { number: string; hash: string; timestamp: string } | null
  if (
    !block ||
    !/^0x[\da-f]+$/i.test(block.number) ||
    !/^0x[\da-f]{64}$/i.test(block.hash) ||
    !/^0x[\da-f]+$/i.test(block.timestamp)
  )
    throw new Error('RPC returned an invalid EVM header')
  return block
}

export function evmPositionKey(account: string, market: string, collateral: string, isLong: boolean) {
  return keccak256(
    coder.encode(['address', 'address', 'address', 'bool'], [account, market, collateral, isLong]),
  )
}

export async function readGmxEvm(network: EvmNetwork, rpc: GmxRpc, block?: string): Promise<GmxCensus> {
  const dep = gmxEvm[network]
  const [chain, tip] = await rpc([
    { method: 'eth_chainId', params: [] },
    { method: 'eth_getBlockByNumber', params: ['finalized', false] },
  ])
  if (typeof chain !== 'string' || BigInt(chain) !== BigInt(dep.chainId)) throw new Error('Wrong EVM chain')
  const finalized = header(tip)
  if (block !== undefined && !/^\d+$/.test(block)) throw new Error('Expected decimal block number')
  const tag = block === undefined ? finalized.number : toQuantity(BigInt(block))
  if (BigInt(tag) > BigInt(finalized.number) || BigInt(tag) < BigInt(readerFloor(network))) {
    throw new Error('Requested block is outside the finalized, supported Reader era')
  }
  const getHeader = async () =>
    header((await rpc([{ method: 'eth_getBlockByNumber', params: [tag, false] }]))[0])
  const cut = block === undefined ? finalized : await getHeader()
  if (BigInt(cut.number) !== BigInt(tag)) throw new Error('Header height mismatch')
  const reader = readerFor(network, BigInt(tag))
  const abi = reader.abi
  const call = (to: string, name: string, args: unknown[]) => ({
    method: 'eth_call',
    params: [{ to, data: abi.encodeFunctionData(name, args) }, tag],
  })
  const read = (name: string, raw: unknown) => {
    if (typeof raw !== 'string' || !hexData.test(raw)) throw new Error('Missing contract result for ' + name)
    const result = abi.decodeFunctionResult(name, raw)
    if (abi.encodeFunctionResult(name, result).toLowerCase() !== raw.toLowerCase()) {
      throw new Error('Unexpected contract return layout for ' + name)
    }
    return result[0]
  }
  const [rawCount] = await rpc([call(dep.store, 'getBytes32Count', [positionList])])
  const count = Number(read('getBytes32Count', rawCount))
  if (!Number.isSafeInteger(count) || count < 0 || count > 100_000)
    throw new Error('Position count exceeds bounded scan')
  const positions: GmxPosition[] = []
  const seen = new Set<string>()
  for (let start = 0; start < count; start += 100) {
    const end = Math.min(start + 100, count)
    const [page] = await rpc([call(dep.store, 'getBytes32ValuesAt', [positionList, start, end])])
    const keys: string[] = [...read('getBytes32ValuesAt', page)]
    if (keys.length !== end - start) throw new Error('Incomplete POSITION_LIST page')
    for (let offset = 0; offset < keys.length; offset += 20) {
      const group = keys.slice(offset, offset + 20)
      const rows = await rpc(group.map((key) => call(reader.reader, 'getPosition', [dep.store, key])))
      if (rows.length !== group.length) throw new Error('Incomplete Reader batch')
      group.forEach((key, index) => {
        if (seen.has(key)) throw new Error('Duplicate POSITION_LIST key')
        seen.add(key)
        const { addresses, numbers, flags } = read('getPosition', rows[index])
        const [account, market, collateralToken] = [...addresses].map((s: string) => s.toLowerCase())
        if (
          [account, market, collateralToken].includes(ZeroAddress) ||
          numbers.sizeInUsd <= 0n ||
          evmPositionKey(account, market, collateralToken, flags.isLong) !== key
        )
          throw new Error('Position key or open state mismatch')
        positions.push({
          key,
          account,
          market,
          collateralToken,
          side: flags.isLong ? 'long' : 'short',
          sizeInTokens: String(numbers.sizeInTokens),
          sizeInUsd: String(numbers.sizeInUsd),
          collateralAmount: String(numbers.collateralAmount),
        })
      })
    }
  }
  if ((await getHeader()).hash !== cut.hash) throw new Error('Canonical block hash changed during census')
  return {
    deployment: 'gmx:v2:' + network,
    height: String(BigInt(cut.number)),
    hash: cut.hash,
    revision: reader.revision,
    observedAt: new Date(Number(BigInt(cut.timestamp)) * 1000).toISOString(),
    usdDecimals: 30,
    sourceAccounts: count,
    emptyAccounts: 0,
    positions,
  }
}

function bytes58(key: string) {
  const bytes = Buffer.from(toBeHex(decodeBase58(key), 32).slice(2), 'hex')
  if (encodeBase58(bytes) !== key) throw new Error('Non-canonical Solana public key')
  return bytes
}

type ProgramAccount = {
  pubkey: string
  account: { owner: string; executable: boolean; data: [string, string] }
}
function u128(data: Buffer, offset: number) {
  return data.readBigUInt64LE(offset) + (data.readBigUInt64LE(offset + 8) << 64n)
}

export function decodeGmxSolanaAccount(row: ProgramAccount, slot: number): GmxPosition | null {
  if (
    row.account.owner !== solanaStore.program ||
    row.account.executable !== false ||
    row.account.data[1] !== 'base64'
  ) {
    throw new Error('Solana account owner, encoding or type mismatch')
  }
  const data = Buffer.from(row.account.data[0], 'base64')
  if (
    data.length !== solanaStore.bytes ||
    data.toString('base64') !== row.account.data[0] ||
    !data.subarray(0, 8).equals(solanaStore.discriminator) ||
    data[8] !== 0
  )
    throw new Error('Unsupported Solana Position layout/version')
  const store = data.subarray(10, 42)
  const kind = data[42]
  if (encodeBase58(store) !== solanaStore.store || ![1, 2].includes(kind))
    throw new Error('Unexpected Store or PositionKind')
  const owner = data.subarray(56, 88)
  const market = data.subarray(88, 120)
  const collateral = data.subarray(120, 152)
  const key = createHash('sha256')
    .update('position')
    .update(store)
    .update(owner)
    .update(market)
    .update(collateral)
    .update(Buffer.of(kind, data[9]))
    .update(bytes58(solanaStore.program))
    .update('ProgramDerivedAddress')
    .digest()
  if (encodeBase58(key) !== row.pubkey)
    throw new Error('Solana position address does not match stored fields')
  if (data.readBigUInt64LE(168) > BigInt(slot)) throw new Error('Position update is newer than scan slot')
  const sizeInTokens = u128(data, 184),
    sizeInUsd = u128(data, 216)
  if (sizeInUsd === 0n) {
    if (sizeInTokens !== 0n) throw new Error('Inconsistent zero USD position')
    return null
  }
  return {
    key: row.pubkey,
    account: encodeBase58(owner),
    market: encodeBase58(market),
    collateralToken: encodeBase58(collateral),
    side: kind === 1 ? 'long' : 'short',
    sizeInTokens: String(sizeInTokens),
    sizeInUsd: String(sizeInUsd),
    collateralAmount: String(u128(data, 200)),
  }
}

export async function readGmxSolana(rpc: GmxRpc): Promise<GmxCensus> {
  const [genesis] = await rpc([{ method: 'getGenesisHash', params: [] }])
  if (genesis !== solanaStore.genesis) throw new Error('Wrong Solana genesis hash')
  const [response] = await rpc([
    {
      method: 'getProgramAccounts',
      params: [
        solanaStore.program,
        {
          commitment: 'finalized',
          encoding: 'base64',
          withContext: true,
          filters: [
            { memcmp: { offset: 0, bytes: encodeBase58(solanaStore.discriminator) } },
            { memcmp: { offset: 10, bytes: solanaStore.store } },
          ],
        },
      ],
    },
  ])
  const result = response as { context: { slot: number }; value: ProgramAccount[] }
  const slot = result?.context?.slot
  if (
    !Number.isSafeInteger(slot) ||
    slot <= 0 ||
    !Array.isArray(result.value) ||
    result.value.length > 100_000
  ) {
    throw new Error('Invalid contextual Solana scan')
  }
  const [rawBlock] = await rpc([
    {
      method: 'getBlock',
      params: [
        slot,
        {
          commitment: 'finalized',
          transactionDetails: 'none',
          rewards: false,
          maxSupportedTransactionVersion: 0,
        },
      ],
    },
  ])
  const block = rawBlock as { blockTime: number; blockhash: string } | null
  if (!block || !Number.isSafeInteger(block.blockTime) || !block.blockhash)
    throw new Error('Missing finalized Solana slot metadata')
  bytes58(block.blockhash)
  const seen = new Set<string>()
  const positions: GmxPosition[] = []
  for (const row of result.value) {
    if (seen.has(row.pubkey)) throw new Error('Duplicate Solana position account')
    seen.add(row.pubkey)
    const position = decodeGmxSolanaAccount(row, slot)
    if (position) positions.push(position)
  }
  return {
    deployment: 'gmx:solana',
    height: String(slot),
    hash: block.blockhash,
    revision: gmxSolanaRevision,
    observedAt: new Date(block.blockTime * 1000).toISOString(),
    usdDecimals: 20,
    sourceAccounts: seen.size,
    emptyAccounts: seen.size - positions.length,
    positions,
  }
}

export { gmxBoundary, valueNativeIndex, nativeIndex, parseOracleMark, gmxMarkAbi } from './gmx-marks'

export function compareGmx(left: GmxCensus, right: GmxCensus) {
  const validDeployments = ['gmx:solana', ...Object.keys(gmxEvm).map((n) => 'gmx:v2:' + n)]
  if (!left || !right || !validDeployments.includes(left.deployment) || !/^[1-9]\d*$/.test(left.height))
    throw new Error('Invalid control deployment or cursor')
  if (left.deployment === 'gmx:solana') {
    bytes58(left.hash)
    if (left.usdDecimals !== 20) throw new Error('Invalid Solana USD scale')
  } else if (!/^0x[\da-f]{64}$/i.test(left.hash) || left.usdDecimals !== 30)
    throw new Error('Invalid EVM block hash or USD scale')
  if (
    left.deployment !== right.deployment ||
    left.height !== right.height ||
    left.hash !== right.hash ||
    left.usdDecimals !== right.usdDecimals
  ) {
    throw new Error('Controls must have the same deployment, block hash, height, and units')
  }
  const index = (positions: GmxPosition[]) => {
    if (!Array.isArray(positions)) throw new Error('Missing position list')
    const map = new Map<string, GmxPosition>()
    for (const p of positions) {
      if (
        !p.key ||
        !p.account ||
        !p.market ||
        !p.collateralToken ||
        !['long', 'short'].includes(p.side) ||
        ![p.sizeInUsd, p.sizeInTokens, p.collateralAmount].every(
          (v) => typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v),
        )
      ) {
        throw new Error('Invalid control position fields')
      }
      if (map.has(p.key)) throw new Error('Duplicate control position key')
      map.set(p.key, p)
    }
    return map
  }
  const source = index(left.positions),
    control = index(right.positions)
  const missing = [...control.keys()].filter((k) => !source.has(k))
  const extra = [...source.keys()].filter((k) => !control.has(k))
  const fields: (keyof GmxPosition)[] = [
    'account',
    'market',
    'collateralToken',
    'side',
    'sizeInTokens',
    'sizeInUsd',
    'collateralAmount',
  ]
  const differing = [...source].flatMap(([key, p]) => {
    const other = control.get(key)
    if (!other) return []
    const mismatches = fields.filter((f) => p[f] !== other[f])
    return mismatches.length ? [{ key, fields: mismatches }] : []
  })
  return {
    match: !missing.length && !extra.length && !differing.length,
    sourceCount: source.size,
    controlCount: control.size,
    missing,
    extra,
    differing,
  }
}
