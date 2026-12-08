# HyperCore census and replay sizing

## September 27, 2025 ETH census

**Full population remains unverified.** The 10:00 funding round claims 16,096 open native ETH positions, 9,860 long and 6,236 short. The 347,457.132 ETH on each side reconcile to the venue's gross OI control. A separate account-level source must enumerate the full position map to establish who held that size. The checks below were performed on December 7, 2026. [Prior funding evidence](evidence/hyperliquid-qualification.json)

| Public explorer observation | Height | UTC time | Consensus block hash |
| --- | ---: | --- | --- |
| Funding block | 744240302 | 2025-09-27 10:00:00.021 | `0x66fefb37483ab4e08d0c125dbafe958b0c602f576818b8aa0e1afef31777a057` |
| Immediately preceding height | 744240301 | 2025-09-27 09:59:59.931 | `0xd607308facadd48031fe592496f0a151c91e737b60c2e11fb9d8b4bfd666fd88` |

Reproduce either explorer read with `POST https://rpc.hyperliquid.xyz/explorer`, `Content-Type: application/json` and `{"type":"blockDetails","height":744240302}` or the preceding height. Both returned `blockDetails`. They corroborate the observed height and timestamp and give hashes an operator can pin. The responses include actions and omit a complete position map and explicit parent-state commitment. [Hyperliquid node project explorer example](https://github.com/hyperliquid-dex/node/issues/32)

**Account-level corroboration.** The 09:00 and 10:00 public fill Parquets contain per-leg opening size, fill size, side and native block number. For each native ETH address that traded, the probe takes its last observed pre-block size after the fill and/or its first observed post-boundary size before the fill. Multiple legs for an account at the nearest height have ambiguous within-block order and are skipped at that edge. The two sides of the comparison agreed for all 221 accounts with both unambiguous edges. Across the union, 698 nonzero positions exactly matched funding, 279 independently observed flat sizes had no funding position, and zero comparable sizes differed. There were 351 ambiguous account/edge groups and no ETH fill legs in the funding block. **15,398 of the 16,096 open positions had neither usable edge.** This control assumes the observed fills bracket all intervening size changes for an account. It uses a different event table from the same public provider. A silent position omitted from both sources remains invisible. [Public archive listing](https://registry.opendata.aws/aws-public-blockchain/)

```sh
node --import tsx apps/workers/src/hl-profit-research.ts bracket --markets ETH \
  --before /path/to/node_fills_by_block-09.parquet --fills /path/to/node_fills_by_block-10.parquet \
  --funding /path/to/funding_payments-10.parquet
```

**Historical source search.**

| Source checked | What was available for that block |
| --- | --- |
| Official node output | The operator's `periodic_abci_states/YYYYMMDD/<height>.rmp` is a full state snapshot every 10,000 blocks. `replica_cmds` contains the transactions. No local `~/hl/data/periodic_abci_states` or `replica_cmds` was available, and no operator state path was configured. [Node operator documentation](https://github.com/hyperliquid-dex/node/blob/main/README.md) |
| AWS Open Data | An anonymous S3 `ListObjectsV2` with delimiter `/` returned `asset_ctxs`, `fills`, `funding_payments` and `ledger_updates` under `v1.1/hyperliquid/parquet/`. Under `v1.1/hyperliquid/mainnet/` it returned contexts, explorer blocks, market data, miscellaneous events, fills and trades. Neither listing contained a full checkpoint and ordered-rerun bundle. [Open-data bucket](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&delimiter=%2F&prefix=v1.1%2Fhyperliquid%2Fmainnet%2F) |
| Official historical node bucket | An unsigned metadata request for `hl-mainnet-node-data/periodic_abci_states/20250927/` returned HTTP 403 `AccessDenied`, with S3's anonymous Requester Pays message. This establishes access behavior only. The official catalog documents historical explorer blocks and replica commands; it does not promise that this checkpoint exists. No signed or requester-pays request was made. [Official archive guide](https://hyperliquid.gitbook.io/hyperliquid-docs/historical-data) |
| Configured Alchemy access | The existing authenticated read-only probe returned chain ID 999 and the DEX registries. Its marks request returned 422 and its all-fills stream handshake returned 403. The documented clearinghouse route takes a user address; even a historical response for a known address cannot enumerate silent accounts. We found no documented all-trader, height-pinned HyperCore checkpoint method. Historical HyperEVM reads cannot enumerate arbitrary prior HyperCore state through its read precompiles. [Alchemy clearinghouse state](https://www.alchemy.com/docs/data/hypercore/rest-api/hyper-core-data-api-endpoints/get-clearinghouse-state) · [Hyperliquid JSON-RPC limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/json-rpc) |
| Independent archives | Dwellir documents periodic ABCI history from April 14, 2026. Bitquery documents roughly seven days of full-state snapshots. Hydromancer's public snapshot dataset starts December 15, 2025. All three are later than the sample. Their state exports can help qualify other dates when their exact native height and provenance are available. [Dwellir coverage](https://www.dwellir.com/blog/hyperliquid-archival-data) · [Bitquery retention](https://docs.bitquery.io/docs/graphql/data-coverage-retention/) · [Hydromancer snapshot coverage](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir) |

**What closes this gate.** Supply an independently sourced native ETH position map at the start of block 744240302, or an end-of-block state for the verified preceding canonical block. A retained 744240000 checkpoint plus all canonical replica commands through 744240301 is another path. Match the replay engine to the historical protocol, verify checkpoint provenance, confirm the height and block lineage, and extract every nonzero account and signed base-unit size. An older checkpoint also works with a longer uninterrupted command range. `pnpm reconcile` performs the exact full outer join against the funding Parquet. Success certifies that market and boundary only. The source requirements and control JSON format are in [the adapter runbook](README.md).

## Raw inventory, disk and cost

The complete AWS listings were collected December 7, 2026. MB and GB below are decimal. A filesystem `statfs` indicated **741,376,000,000 bytes available** when the size probe ran. No full-history download was started. [Inventory runner and known gaps](ARCHIVE-INVENTORY.md)

| Window, UTC exclusive end | Fills | Funding | Unique edge-fill overhead | Total raw with v2 edges | Listed hour pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| First usable 30-day warmup, Sep 28–Oct 28, 2025 | 16.085 GB | 5.842 GB | 0.031 GB | **21.958 GB** | 720/720 |
| Recent 30 days, Nov 7–Dec 7, 2026 | 29.377 GB | 11.931 GB | 0.072 GB | **41.380 GB** | 719/720 |
| Full warmup and research period, Sep 28, 2025–Dec 7, 2026 | 273.946 GB | 118.302 GB | 0.068 GB | **392.316 GB** | 10,439/10,440 |
| Dec 6–7, 2026 | 0.827 GB | 0.362 GB | 0.085 GB | **1.274 GB** for an isolated day | 24/24 |

Hourly files neighboring the interval are shared between adjacent hours. A continuously running decoder needs about **1.189 GB/day** at the observed Dec 6 rate as edges are reused. Files present in the listing can still be empty or contain partial event spans. November 28, 2026 includes a missing 08:00 object and an empty 09:00 funding file. With the new neighbor requirement, increments on either side also need their source checks. The research window still contains source gaps before any statistical holdout is usable.

```sh
pnpm sources:inventory --dataset hl-fills --dataset hl-funding --list-only
node --import tsx apps/workers/src/hl-profit-research.ts size \
  --inventory .data/archive-inventory --from 2025-09-28T00:00:00Z --to 2025-10-28T00:00:00Z
```

**Single-hour local measurements.** Three serial rollups and single-hour evaluations used the actual local Parquet files, 2 DuckDB threads, a 512 MB DuckDB working-memory setting, and the same v2 neighbor routing as the worker. RSS includes Node, native bindings and materialized account-window results. Reported time is median elapsed wall time across three iterations. Raw bytes refer to the nominal fill file plus funding, excluding the neighbors already cached on disk.

| UTC hour and scope | Nominal raw | Derived Parquet | Account-market rows | Rollup | One-hour evaluation | Peak process RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sep 27, 2025 10:00, all 178 observed native markets | 23.265 MB | 3.055 MB | 213,154 | 0.345 s | 0.809 s | 1,008 MiB |
| Dec 1, 2026 10:00, 178 observed native markets excluding ACE | 53.473 MB | 3.911 MB | 285,638 | 0.608 s | 1.442 s | 1,235 MiB |

The first dataset passed internal controls after routing two LINK legs to 09:00. The second imported eight in-scope legs from neighboring files. The benchmark used the earlier decoder, which rejected eight ACE `Net Child Vaults` events. The current decoder retains exception counts and withholds the affected account-market results. ACE and non-native HIP-3 handling need independently reconciled accounting before a full-platform profit observation can qualify. All 178-market timings describe candidate native ledgers, with the indicated exclusion in the second sample.

```sh
node --import tsx apps/workers/src/hl-profit-research.ts benchmark \
  --hour 2025-09-27T10:00:00Z --markets observed-native \
  --before /path/to/node_fills_by_block-09.parquet --fills /path/to/node_fills_by_block-10.parquet \
  --after /path/to/node_fills_by_block-11.parquet --funding /path/to/funding_payments-10.parquet
```

**Planning estimates using those two hourly rates.** A sequential hourly rollup-only warmup takes an estimated **4.1–7.3 minutes of local wall time** from staged source files (720 × 0.345–0.608 s). Running the CLI's per-hour account preview adds **9.7–17.3 minutes**. All 10,440 source hours at those rates would take **1.0–1.8 hours** for rollups and **2.3–4.2 hours** for previews; missing or unsupported hours need separate repair. At an assumed sustained 10–50 MB/s, the first raw download alone takes 7–37 minutes, and the full raw download 2.2–10.9 hours. These durations can overlap in a pipelined deployment. They omit request latency, retry time, and independent source acquisition. The observed four-file public cold BTC/ETH worker run completed in about 4.6 seconds on this machine, including network and initialization.

The two tested output densities project **2.2–2.8 GB** of hourly ledgers for the 30-day warmup or **31.9–40.8 GB** for the full historical interval, before daily compaction, marks, PostgreSQL, temporary work files, backups and replicas. This amounts to roughly **424–433 GB** for one raw plus hourly-derived local copy of the full candidate replay, leaving **308–317 GB** against the measured space. At an illustrative S3 Standard rate of $0.023 per binary GB-month, an extra cloud copy of raw warmup is roughly **$0.47/month**, raw full history **$8.40/month**, and full raw plus hourly outputs roughly **$9.09–$9.28/month**. This assumes one copy, excludes requests, transfer, compute, engineering and provider charges, and uses the existing local machine for processing. A full-platform daily 30-day membership evaluation scans up to 30 daily partitions per UTC day. The full span yields up to 405 post-warmup membership days before coverage exclusions. Their compute, historical ownership mapping, HIP-3 valuation, the statistical panel build and full holdout runtime have **not** been measured from a qualified dataset. [AWS storage billing units and pricing](https://aws.amazon.com/s3/pricing/) · [AWS sample S3 Standard price](https://aws.amazon.com/blogs/aws/aws-storage-update-s3-glacier-price-reductions/)
