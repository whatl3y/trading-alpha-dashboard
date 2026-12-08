# Hyperliquid historical trading profit

The worker builds cash-flow ledgers for explicitly selected HyperCore USDC perpetuals. Its hourly output includes accounts that trade during an hour, accounts that receive or pay funding, and accounts that close before the snapshot. The measured public replays include a single-hour control and a subsequent complete 30-day BTC and ETH USDC ledger. Qualifying a 30-day ranking requires independent coverage and account evidence.

## Replay the public sample

```sh
pnpm replay:hl-profit hour --from 2025-09-27T10:00:00Z --markets BTC,ETH
pnpm replay:hl-profit window --from 2025-09-27T10:00:00Z --to 2025-09-27T11:00:00Z --markets BTC,ETH
```

The first command streams three neighboring public fill objects and one funding object to content-addressed storage, checks their SHA-256 digests, and writes a sorted account-by-market Parquet file. The second prints a summary. `--out window.json` includes native account rows and the exact missing hour list. `--root directory` overrides `.data/sources`. `--previous-fills prev.parquet --fills nominal.parquet --next-fills next.parquet --funding funding.parquet` replays the same schemas offline for one hour and records local-file provenance. The source provider is Hyperliquid. [AWS registry](https://registry.opendata.aws/aws-public-blockchain/)

### Measured on December 7, 2026

| 2025-09-27 10:00–11:00 UTC, BTC and ETH | Result |
| --- | ---: |
| Native fill legs | 16,332 |
| Matched trades with equal opposing size, price and block | 8,166 |
| Funding entries | 35,672 |
| Duplicate funding keys, unbalanced trades or invalid scoped rows | 0 |
| Distinct native trading accounts across both inputs | 29,238 |
| Account-market rows, including funding-only rows | 36,041 |
| Account-market rows with executions | 1,392 |
| Distinct risk-reducing account/market/order keys | 4,225 |

| Asset | Sum of archive closed P&L | Signed fees | Signed funding | Maker/rebate legs with a negative fee | Flip legs |
| --- | ---: | ---: | ---: | ---: | ---: |
| BTC | 86,254.936739 | 11,753.685028 | −0.002093 | 1,816 | 93 |
| ETH | −39,783.2514219999 | 10,612.339221 | +0.001762 | 2,979 | 125 |

Amounts in this table are native USDC. The SQL retains the archive's decimal precision. Funding can have a small rounding residual across counterparties. Secondary fee components are descriptive. A fill's inclusive signed `fee` enters the result once, so rebates increase net profit. [Fill fields and fee convention](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) · [Funding](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding)

| Object or control | SHA-256 |
| --- | --- |
| [Preceding fills](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-09-27/node_fills_by_block-09.parquet) | `7916e90db31368726b160b90c9319716c0d9b0576e87b93824672e64a1e9cd2f` |
| [Following fills](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-09-27/node_fills_by_block-11.parquet) | `c4864d5f471ed625e8963d401dd9f02bbef33ecc1b1c9b1c511b8f5f1562a59e` |
| [Public fills](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-09-27/node_fills_by_block-10.parquet) | `d3b7dc802b0716460862f6b0ffdb89cc34501ad23116d03f769920b71de7b51f` |
| [Public funding](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/funding_payments/date=2025-09-27/10.parquet) | `6c5af9493a5e2ef330ad1d6e5ad5696afb2ba3669221ce56d724537bba9fdb32` |
| Derived sorted Parquet, DuckDB Node 2.0.1-r.1 | `b219bff0b5e75963fcc41b88d0a38a78cf5df874febf49dfc8ce69344a9c6ea7` |
| Ordered account-market row digest | `d1ff1e3f3a298b6fb921d4b3ac6866cedbbd8b0c2fc7d3b487ec8d5e845c9359` |
| Ordered raw object URI/digest pairs for this public replay | `3d7e170d1b3e3260b973df7c2f381a5c6b40e870475a70e852555625383859b0` |

## Replay and aggregate a longer interval

`hour` accepts 1–24 hours per invocation. Backfill in bounded chunks and retain the manifests and raw objects. `day` compacts one complete UTC day. `window` uses full daily parts plus hourly edges within the requested half-open interval. A one-day dispatch looks like this.

```sh
pnpm replay:hl-profit hour --from 2025-09-28T00:00:00Z --to 2025-09-29T00:00:00Z --markets BTC,ETH
pnpm replay:hl-profit day --from 2025-09-28T00:00:00Z --markets BTC,ETH
```

Each hourly partition joins executions to funding with a full outer join on address and market. Fill legs from the same matched trade retain their respective accounts, signed fees and realized P&L. Closing legs and the closing portion of flips qualify as risk reductions. The worker checks this interpretation against the signed opening position and fill side. It counts a reducing parent order once per native account/market across the entire window, even if split fills cross an hour or a day. Active days require an execution. Funding-only activity contributes to profit and leaves the active-day count unchanged.

Every selected market must have a funding round. Recognized backstop, ADL and vault-netting legs carry an unresolved count for their affected account and market. Other accounts retain their ordinary results. Missing settlement, unrecognized event semantics or directions, missing mandatory components, unpaired fill legs, different dates, unexpected fee tokens, or altered object bytes stop the partition. No-trade periods can be accepted by internal checks if a funding round exists. A separately reconciled source is necessary to distinguish a truly quiet hour from an omitted fill stream. A current file never supplies missing past prices or cashflows. The initial adapter handles native USDC markets; HIP-3 instrument names, non-USDC settlement, historical FX adjustments, and separate backstop margin cashflows need their own decoders. These constraints can withhold an entire affected window.

`window` exits 2 and reports missing hours for incomplete input. When the local lake held only the initial hour, `[2025-09-27T10:00Z, 2025-10-27T10:00Z)` contained 719 missing hours and had no publishable net profit. Publication currently requires every hour in the lookback. Pin explicit revisions with `--manifests path/to/partition-array.json` when the archive reissues an input. A stale daily rollup disagrees with a revised hourly input and fails. Recapture all affected days and choose a consistent set for the correction. Derived files reside in `objects/` and manifests in `hl-profit/manifests/` under the source root.

## Publish qualified profit and daily membership

`apply` accepts a single-venue Hyperliquid `SnapshotData` cut, exact scope assets and independent reconciliation receipts. It can write an enriched JSON cut or persist an immutable PostgreSQL revision with `--publish`. The snapshot retains its declared position coverage. An earned dollar stays in the account's own platform and asset. Qualified accounts that are flat still appear in the directory. Verified subaccounts roll up to their evidenced owner. Unresolved traders retain the native address. A market-scoped profit receipt can populate that market's wallet results. Membership requires separately qualified, full-platform data at the UTC midnight cutoff, including all relevant deployments at that date.

```sh
pnpm replay:hl-profit apply --cut snapshot.json --snapshot-assets ETH \
  --markets BTC,ETH --profit-proof independent-profit.json \
  --platform-markets BTC,ETH --cohort-proof independent-midnight.json \
  --out enriched-snapshot.json
```

The example market list must be replaced with the historical universe actually covered by the independent source. Two verified markets on a multi-market venue cannot substantiate platform-wide membership. The 30-day profit window ends at the hourly cutoff. The distinct 30-day qualification window ends at that day's midnight. Roles cover traders, pools and protocol backstops. The latter two remain in the exposure population. The eligibility rule uses at least five active UTC days and ten distinct reducing executions, requires ten eligible entities, then selects the strictly profitable top decile. The replay has not validated a predictive signal. [Cohort methodology and independent account acceptance checks](../../docs/PLAN.md)

The independent process must reproduce the complete per-account ledger and activity over exactly the same interval. Supply `ProfitAttestation` with its named source, scope, ordered markets, input partition digest, verification timestamp, evidenced owner and role mappings, references for census/fees/funding/FX/backstop checks, and its own `independentAccountDigest`. The `[from,until)` values and active-day keys are UTC Unix milliseconds. Append `unresolvedLegs` as the final numeric key on a row with recognized exceptional legs. The digest is SHA-256 of UTF-8 compact JSON for rows sorted lexicographically by `(account,market)` with these keys in order: `account`, `market`, `realized`, `fee`, `funding`, `net`, `legs`, `days`, `reducingOrders`. Decimal fields use ordinary decimal strings without insignificant trailing zeros, dates are sorted, and `net = realized − fee + funding`. A receipt's independent values must substantiate the USD valuation used in publication. Native USDC observations alone establish only USDC-denominated cashflows. Preserve the underlying independent data and inspect its provenance. The CLI trusts a supplied receipt after structural, temporal, scope and digest checks. The public sample produced no such receipt. [Receipt and window types](../lake/src/hl-profit-window.ts)

## Observed 30-day BTC and ETH rankings

The native Hyperliquid replay covered all 720 hours from September 28, 2025 at 00:00 UTC until October 28 at 00:00 UTC. The dashboard includes 121,226 accounts with recorded activity, including flat accounts. It ranks 114,758 by observed USDC cash flow. Exceptional legs leave 6,468 account totals unresolved. The 166,085 account-market rows include 6,811 with an unresolved leg. Both ends of the ranking were checked against individual wallet details. Each displayed resolved value equals closed execution P&L minus signed fees plus signed funding. Account roles, full venue scope and an independent 30-day ledger are outstanding. [Window and digest receipt](evidence/hl-observed-window.json)

```sh
pnpm replay:hl-warmup --from 2025-09-28T00:00:00Z --to 2025-10-28T00:00:00Z --markets BTC,ETH --parallel 2
pnpm replay:hyperliquid --hour 2025-10-28T00:00:00Z --market all-native --publish
pnpm replay:hl-profit observed --snapshot <native-snapshot-id-from-previous-command> --markets BTC,ETH --publish
```

Open the snapshot's wallet directory with `sort=observedGain` or `sort=observedLoss`. The amount is denominated in USDC. The separate USD profit rankings require independent reconciliation. The local observed snapshot is `hl-observed-c8718528b7cab6b4bc81e059d91b71fc83c62f6b92bf0223feb1f53140da28fa`.

Run `pnpm replay:hl-profit activity --snapshot <observed-snapshot-id> --publish` to build daily activity files from the same raw archives. This checks all source digests and reconciles every account-market’s fill count, closed P&L, signed fees and funding to its daily ledger. The December 7 run produced 43,151,604 fill legs and 26,232,962 funding entries over 30 days, occupying 1,528,390,349 bytes of indexed Parquet. The published wallet drilldown is `hl-activity-c790398d02e5be0f2f06e257af4b8935b62e9110068ce10a2b870c15173f7334`. Daily checkpoints allow a restart. The worker uses one DuckDB thread and a 1,536 MB working-memory budget for a daily sort. The original source window and the event-enriched revision remain addressable. [Window and daily receipts](evidence/hl-observed-window.json)

## Pre-registered cohort research

`validate:hl-cohort` evaluates a separately qualified, chronologically sorted research panel. Register the date bounds, opaque training and holdout file digests, variant list, panel producer's source revision digest, and data availability basis before anyone examines the holdout. Store the registration digest in an independently dated repository or research record. Local files support reproducible evaluation and cannot establish who accessed source data earlier.

```sh
pnpm validate:hl-cohort register --config registration.json
pnpm validate:hl-cohort training --registration <registration-sha256> --panel training.jsonl
pnpm validate:hl-cohort holdout --registration <registration-sha256> --panel holdout.jsonl --variants v1
```

A registration config has the following shape. Replace each placeholder with an actual digest, source, or preselected alternative. `from` is inclusive and `until` exclusive, both UTC midnight Unix milliseconds. The runner allocates the first `floor(0.6 × calendar days)` to training. Each phase purges forward outcomes whose target touches or passes that phase's exclusive end.

```json
{
  "from": 1761609600000,
  "until": 1793491200000,
  "variants": ["v1", "fixed100"],
  "basis": "historical-replay",
  "source": "qualified research panel and reconstruction revision",
  "panelMethodDigest": "<64 lowercase hex characters>",
  "panels": {"training": "<sha256>", "holdout": "<different sha256>"}
}
```

Each JSONL row represents one UTC **hour and asset**. The producer must supply the fixed, point-in-time market universe each hour, including failed source controls as `qualified: false`. Missing clock hours withhold statistical passes. The runner cannot detect selective omission of individual assets from a supplied panel. Audit the producer's per-hour universe, eligible sets, revision watermarks and archive manifests against the committed methodology. Native ownership links, realized P&L accounts, variants and marks in the panel remain the producer's responsibility. The two-file public sample below supplies price observations only.

| Panel field | Producer calculation |
| --- | --- |
| `cutoff`, `sourceCutoff` | Identical canonical UTC cutoff in Unix milliseconds. Include trading state known by the cutoff. Exclude executions in the funding block that opens the next interval. |
| `availableAt` | For `as-published` records, timestamp of the first publication that supplied this reading. Only observations available by `cutoff + 15m` may enter that test. `historical-replay` labels the 15-minute delay as a reconstruction assumption. |
| `asset`, `oneSideOiUsd` | Historical asset and exact decimal one-sided open interest in USD. Use the independent native control, its side convention and a qualified USD conversion at the cutoff. Assets below $5M are removed. |
| `qualified`, `completeForwardHistory` | Coverage flags checked against signed-off source inputs. Mark affected observations incomplete when any required component or the forward price history has a gap. `null` per-horizon prices exclude only the affected outcomes. |
| `readings` | Map from registered variant ID to `{longUsd,shortUsd}` decimal strings. Sum qualifying wallet legs in the asset, with that variant's evidence and weighting. Use the midnight-frozen platform cohort. Zero gross is a known flat direction; its long-share rank is undefined. |
| `random` | Comparable exposures for the deterministic random decile of **all eligible** entities. Use exported `randomDecile(eligibleWalletIds, utcDay)` and the corresponding native positions. It ranks the SHA-256 of a fixed seed, day and identity. Missing control exposure is `null`. |
| `entry`, `exits` | Price points `{ms,usd}`. Entry targets `T+15m`. Exit keys `1,4,8,24,168` target entry time plus the specified hours. For each point use the latest trade in the inclusive preceding five minutes. Supply `null` when unavailable. The Parquet price helper suppresses simultaneous conflicting last prices lacking native order. |

Score every horizon against both tests. Cross-sectional Spearman correlation uses average ranks for ties, at least three eligible priced assets per hour, and drops flat cross-sections. Its mean weights each retained hour equally. The t-statistic uses Newey–West with a Bartlett kernel and `horizonHours−1` hourly lags, matching actual UTC lags across gaps. The direction statistic averages BTC and ETH equally in each hour with both measured. It compares each cohort's signed exposure times the forward return with the same rule for its random eligible control. Its 99% interval uses 2,000 seeded moving-block bootstrap replicates from contiguous seven-calendar-day blocks. The v1 evaluator requires at least 30 observed UTC days for the t-statistic and 56 for the directional interval, with at least eight available seven-day blocks. These minimums and bootstrap settings are implementation choices to fix before opening a real holdout. The report retains the observation counts and interval bounds.

Only 4h determines an outcome. Asset selection requires mean rank correlation ≥0.03 and t ≥3. Direction requires a 99% lower bound greater than zero. Training yields descriptive output. A holdout accepts v1 and at most two alternatives already present in the training report. The initial holdout choice is immutable. A retry with the same inputs can reproduce its report. Alternative variants need separately derived, precommitted scores, such as marked P&L or a capped wallet weight, before evaluation. The worker does not infer a better rule from the holdout. [Pre-registered tests and pass bars](../../docs/PLAN.md)

Registrations and reports use compact JSON with SHA-256 content IDs under `<source root>/hl-cohort/registrations/` and `reports/`. Immutable `receipts/<registration>/training.json` and `holdout.json` bind each report to its registration. `holdout-selection.json` records the choices before that panel is read. The `TrackRecordReport` type includes date bounds, basis, panel and registration digests, exclusions, all horizon statistics, and independent decisions for each test. Pin a reviewed real report by SHA before exposing its track record. No holdout result has been produced from the one-hour live sample. [Typed panel, registration and report](../lake/src/hl-profit-validation.ts)

### Forward price observation from public trades

For the 2025-09-27 10:00 UTC observation, the reader queried the last trade before 10:15 and 11:15 UTC. The public 11:00 fills object's SHA-256 was `c4864d5f471ed625e8963d401dd9f02bbef33ecc1b1c9b1c511b8f5f1562a59e`. [10:00 fills](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-09-27/node_fills_by_block-10.parquet) · [11:00 fills](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-09-27/node_fills_by_block-11.parquet)

| Asset | Entry trade UTC | Entry USD* | Exit trade UTC | Exit USD* | 1h return |
| --- | --- | ---: | --- | ---: | ---: |
| BTC | 10:14:58.790 | 109,235 | 11:14:54.646 | 109,289 | +0.04943% |
| ETH | 10:14:59.049 | 3,991.1 | 11:14:59.081 | 4,005.5 | +0.36080% |

\* Quoted in native USDC, assuming parity for this price example. It has no contemporaneous qualified cohort or measured trading strategy return.

```sh
pnpm validate:hl-cohort prices --cutoff 2025-09-27T10:00:00Z --hours 1 \
  --entry-file /path/to/node_fills_by_block-10.parquet \
  --exit-file /path/to/node_fills_by_block-11.parquet
```

## Source-hour spillover

The physical filename can differ from the execution's canonical UTC hour. In the 10:00 public Parquet, LINK trade `870110870407176` has two legs from block `744240301` at **09:59:59.931 UTC**. The buy leg reports 34.8822 USDC of realized profit and a 0.071417 USDC fee. The closing account's contribution of 34.810783 belongs in the preceding hour. The actual preceding funding partition is empty, so this example establishes fill routing only. An offline regression uses those two recorded legs and a test funding round to exercise both hours, exact duplicate copies, conflicting copies and a mislabeled neighbor.

The v2 reader requires three distinct, digest-checked physical fill objects and the corresponding funding settlement, then routes by `block_time` into `[T,T+1h)`. Each physical object must contain at least one execution in its named hour, and all its observed executions must fall in its own or an immediately neighboring hour. Missing objects or wider date discrepancies stop the replay. Scoped duplicates across physical objects collapse on matching attribution fields. Repeated legs in one object or incompatible copies of a matched trade fail the rollup. Adjacent derived hours must share their overlapping source revisions even when stitched across UTC days. Cashflows or gaps extending beyond the observed neighborhood require independent source qualification. Rebuild any v1 rollups before supplying a v2 profit window.

## Census and capacity

Find the funding-block explorer hashes, neighboring-fill cross-check, alternative sources, measured disk and runtime, and storage scenarios in [Hyperliquid census and replay sizing](HL-CENSUS-CAPACITY.md).
