import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { checkGmxInterest } from './gmx-interest'
import { type GmxCall, type GmxCensus, type GmxRpc } from './gmx'
import { gmxTokens } from './gmx-all-marks'

test('pinned protocol totals reconcile a full MegaETH census and reveal an omitted position', async () => {
  const file = new URL('../evidence/gmx-mega-interest.json.gz', import.meta.url)
  const fixture = JSON.parse(gunzipSync(await readFile(file)).toString()) as {
    census: GmxCensus
    capture: { batches: { calls: GmxCall[]; results: unknown[] }[] }
  }
  async function check(census: GmxCensus) {
    let offset = 0
    const rpc: GmxRpc = async (calls) => {
      const batch = fixture.capture.batches[offset++]
      assert.deepEqual(calls, batch.calls)
      return batch.results
    }
    const result = await checkGmxInterest('megaeth', census, rpc)
    assert.equal(offset, fixture.capture.batches.length)
    return result
  }
  const result = await check(fixture.census)
  assert.equal(result.positions, 15)
  assert.equal(result.comparedValues, 28)
  assert.deepEqual(result.mismatches, [])
  const first = fixture.census.positions[0]
  const incomplete = await check({
    ...fixture.census,
    sourceAccounts: 14,
    positions: fixture.census.positions.slice(1),
  })
  assert.equal(incomplete.mismatches.length, 1)
  assert.equal(
    BigInt(incomplete.mismatches[0].storedTokens) - BigInt(incomplete.mismatches[0].listedTokens),
    BigInt(first.sizeInTokens),
  )
})

test('the historical token dictionary selects the correct wrapped and synthetic index decimals', () => {
  const { tokens } = gmxTokens('arbitrum', 477691382n)
  assert.equal(tokens.get('0x82af49447d8a07e3bd95bd0d56f35241523fbab1')?.decimals, 18)
  const btc = [...tokens.values()].filter((t) => t.symbol === 'BTC')
  assert.equal(btc.length, 1)
  assert.equal(btc[0].decimals, 8)
  assert.notEqual(btc[0].token, '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f')
})
