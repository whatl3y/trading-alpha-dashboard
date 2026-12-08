# Source qualification

Run these commands from the workspace root. `sources:probe` and `sources:scan` read the anonymous AWS archive. Neither operation requires exchange credentials. The Node workers write immutable, SHA-256-addressed raw files and JSON reports under `.data/sources/objects/`. Use `--root` for another local store.

```sh
pnpm sources:probe --hour 2025-09-27T10:00:00Z --market ETH
pnpm sources:scan --from 2026-11-28T07:00:00Z --to 2026-11-28T11:00:00Z
node --import tsx apps/workers/src/sources.ts manifest
```

The probe downloads one bounded funding partition, checks the advertised ETag and length, hashes the bytes, and groups signed base-unit sizes using DuckDB decimals. Duplicate account/market keys, multiple blocks, invalid addresses and wrong-hour observations fail the probe. `--file path/to/object.parquet` replays a local file offline. A successful funding probe demonstrates internal consistency of that file. Independent position-population, market-price and P&L coverage are separate checks. A market with no reported positions returns null size sums.

The scan inspects footer row counts with range requests over 1–168 UTC hours. Its end is exclusive. It distinguishes absent and empty funding rounds and returns exit code 2 for either. A positive row count verifies file presence only. Failed source reads or malformed input return 1. Scan each subsequent bounded window to inspect longer history. Re-running picks up repaired objects. [Archive registry](https://registry.opendata.aws/aws-public-blockchain/)

In the checked 2025-09-27 10:00 UTC round, 72,728 addresses had 211,086 funding entries across 178 markets. ETH had 9,860 long and 6,236 short positions, totaling 347,457.132 ETH on each side. The November gap scan found a missing 08:00 object and an empty 09:00 file. [Recorded commands' results, object keys, digests and ETags](evidence/hyperliquid-qualification.json)

## Independent census

Supply every open account for **one native market at the start of the exact funding block**. Obtain the control independently from a node state or provider snapshot. For a provider that exports end-of-block state, use the parent block's state and verify its relationship to the funding block. Record that provider's immutable checkpoint identifier in `source`. Preserve the DEX prefix on HIP-3 instruments. Include open positions with zero funding. Quantities use decimal strings and accounts use EVM hex addresses. The control file has this shape.

```json
{
  "source": "provider name and immutable checkpoint identity",
  "blockNumber": "744240302",
  "boundary": "start-of-block",
  "market": "ETH",
  "positions": [
    { "account": "0x0000000000000000000000000000000000000001", "signedSize": "1.25" }
  ]
}
```

```sh
pnpm reconcile --hour 2025-09-27T10:00:00Z --file .data/sources/objects/6c5af9493a5e2ef330ad1d6e5ad5696afb2ba3669221ce56d724537bba9fdb32.parquet --control path/to/independent.json
```

The comparison hashes both inputs and performs a full outer join of account keys with exact native sizes. It returns counts missing from funding, missing from the control, and present on both sides with unequal size. Any difference returns exit code 2. A match applies only to the named market and block. The independent census for the historic example remains outstanding.

## Live source collection

The deployment manifest records the required networks and unresolved source rights. The live command requires the owner's actual approval record for Hyperliquid collection and retention. Use it under an external hourly scheduler once the source has been qualified.

```sh
pnpm capture:marks --approval path/to/approved-sources.json
```

Required fields are `deployment` (value `hyperliquid:all-perps`), `decision` (value `approved`), `approvedBy`, `approvedAt` (ISO timestamp), `purposes` (including `collect` and `retain`) and `sources` (including `https://api.hyperliquid.xyz/info` and `https://stats-data.hyperliquid.xyz/Mainnet/leaderboard`). The caller supplies real approval details. A sample approval is deliberately omitted.

Each run captures the live DEX registry, each DEX's universe and asset contexts, and the public leaderboard to separate immutable objects. Marks are associated by the same response's universe index. Every object carries request and receipt times. These sequential API observations have different acquisition times and cannot be treated as an atomic historical snapshot. Missing marks stay null and the leaderboard is a comparison source only. [Perpetuals API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)

Hyperliquid's June 15, 2026 interface terms were inspected on December 7. Section 3.1.8 restricts automation that exceeds reasonable use or disrupts the service. Confirm the provider agreement and the rights to collect, retain, publicly display and commercially distribute each feed before its intended use. The manifest preserves the reviewed interface terms bundle digest. Live API collection and public redistribution await the owner's decision. [Interface terms](https://app.hyperliquid.xyz/terms)
