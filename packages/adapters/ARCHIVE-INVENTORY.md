# Public archive inventory

A full public S3 listing on 2026-12-07 identified **26,929 in-window Parquet objects totaling 590,148,412,350 compressed bytes** across seven prefixes. The count includes both fill objects during the Hyperliquid filename transition. It excludes four zero-byte Lighter folder markers and one pre-floor Hyperliquid funding file. All 31 listing pages returned successfully. No key appeared twice across pages, no unknown filename appeared, and all selected footer reads succeeded. The maximum date below belongs to the individual dataset. [AWS dataset registry](https://registry.opendata.aws/aws-public-blockchain/)

| Dataset | Verified floor (UTC) | Latest delivered slot (UTC) | Present / expected slots | Objects | Compressed bytes | Rows verified across all delivered objects |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Hyperliquid fills | 2025-05-25 14h | 2026-12-07 14h | 13,464 / 13,465 hours | 13,465 | 333,278,158,949 | Sampled footers |
| Hyperliquid funding | 2025-09-27 10h | 2026-12-07 15h | 10,469 / 10,470 hours | 10,469 | 118,675,149,797 | Sampled footers |
| Hyperliquid native asset contexts | 2023-05-20 | 2026-12-02 | 1,289 / 1,293 days | 1,289 | 13,236,606,488 | 283,894,877 |
| Lighter Core trades | 2025-01-17 | 2026-12-06 | 689 / 689 days | 689 | 112,644,501,744 | 1,433,253,385 |
| Lighter Core OI and marks | 2025-01-17 | 2026-12-06 | 689 / 689 days | 689 | 46,898,981 | 1,972,266 |
| Lighter Robinhood Chain trades | 2026-06-26 | 2026-12-06 | 164 / 164 days | 164 | 12,262,478,258 | 135,749,663 |
| Lighter Robinhood Chain OI and marks | 2026-06-26 | 2026-12-06 | 164 / 164 days | 164 | 4,618,133 | 207,908 |

The archive holds **1,569,003,048 Lighter trade records** across the two mainnets. That is a source-record count across instruments, event types and date eras. Perp execution-leg counts require decoding. Every delivered Lighter trade and OI file had a positive row count. The Lighter replay found intraday control gaps inside positive files. [Core archive listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&prefix=v1.1%2Flighter%2Fcore%2Fmainnet%2F) · [Robinhood Chain archive listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&prefix=v1.1%2Flighter%2Frobinhood%2Fmainnet%2F) · [Observed market-hour checks](LIGHTER.md)

## Hyperliquid gaps and format changes

- **Fills.** The first observed fill was at 2025-05-25 14:32:53.109 UTC. The 2026-11-28 08h object is absent. There are 1,507 objects with the `node_fills-HH.parquet` filename and 11,958 with `node_fills_by_block-HH.parquet`. Both names occur at 2025-07-27 08h. A full query of both files found 162,815 old-format rows through 08:45:48.664 and 17,516 new-format rows starting at 08:50:10.273. The tuple of user, coin, native trade ID, order ID and side was unique within each file and had zero intersections between them. Read both. The interval between those observed fills needs independent evidence before asserting the source recorded all trades. [First fill object](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-05-25/node_fills-14.parquet) · [Old transition object](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-07-27/node_fills-08.parquet) · [New transition object](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/fills/date=2025-07-27/node_fills_by_block-08.parquet)
- **Funding.** The pre-floor 2025-09-27 09h object has zero rows. The 10h file is populated. The file for 2026-11-28 08h is absent and the 09h Parquet footer reports zero rows. Preserve both gaps when qualifying positions or profit windows. [First populated funding file](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/funding_payments/date=2025-09-27/10.parquet) · [November 28 listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&prefix=v1.1%2Fhyperliquid%2Fparquet%2Ffunding_payments%2Fdate%3D2026-11-28%2F) · [Empty 09h round](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/funding_payments/date=2026-11-28/09.parquet)
- **Native marks.** The first dated file contains 26,670 observations across 21 symbols, beginning at 2023-05-20 02:50:04 UTC. No keys were present for 2026-07-08, 2026-11-28, 2026-11-29 or 2026-12-01. The latest delivered date was 2026-12-02 when fills and funding had reached December 7. Missing dates following the last delivered object are reported separately as lag. Each daily file found had rows. Coverage by symbol and minute still requires a separate valuation check. [First native asset-context file](https://aws-public-blockchain.s3.amazonaws.com/v1.1/hyperliquid/parquet/asset_ctxs/date=2023-05-20/data.parquet) · [December contexts listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&prefix=v1.1%2Fhyperliquid%2Fparquet%2Fasset_ctxs%2Fdate%3D2026-12)

## Reproduce the inventory

```sh
pnpm sources:inventory --concurrency 10
pnpm sources:inventory --dataset hl-fills --all-footers --concurrency 8
node --import tsx --test packages/adapters/src/inventory.test.ts
```

The first command follows S3 continuation tokens to completion, checks every expected UTC slot from the dataset floor through its last listed object, and detects overlapping formats and literal repeated keys. It reads all Lighter and native-context Parquet footers. For Hyperliquid hourly fills and funding it reads every object at most 64 KiB, the smallest and boundary objects for each filename format, the floor and pre-floor sentinels, and every overlapping slot. Five fill footers and three in-window funding footers met the default criteria in this run. Other hourly files were inventoried by key, size and ETag. Their row counts and internal completeness remain unverified. The second command extends row counts to all delivered fill objects.

The output directory defaults to `.data/archive-inventory/`. Each listing retains raw keys, compressed byte counts, ETags, modification times, page counts and a digest over the ordered manifest. Each footer proof retains row count, schema fingerprint, bytes requested and object identity. Range reads require HTTP 206 and use `If-Match` on the listed ETag. A resumed run reuses footer proofs if key, ETag and byte length match. Summary JSON includes actual gaps, pre-floor keys, unknown names, both transition formats, unverified counts and individual failures. Use `--out` for a separate historical run. An ETag is an S3 version check and is recorded separately from manifest SHA-256.

The byte total describes a one-copy compressed source backfill across these prefixes. It provides a starting point for download time and disk provisioning. Database projections, staging, replicas, backups, other venue data and any future archives add to that footprint. Event-level deduplication, source rights and independent wallet reconciliation are separate release checks.
