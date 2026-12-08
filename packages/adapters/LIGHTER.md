# Lighter archived position replay

The history worker replays consecutive UTC trade partitions on the Core and Robinhood Chain mainnets, one native market at a time. It emits provisional hourly snapshots that pass the archived mark and gross open-interest checks. It also writes an immutable daily account ledger with the inputs and predecessor needed to reproduce each cutoff. The published wallet identifier is the deployment-qualified trading account index. The archive does not establish a link to an L1 owner.

## Run and resume

From the repository root, start either mainnet at its first archived trade date. The upper date is inclusive. A dry run downloads each public Parquet input once and stores checkpoints. PostgreSQL publication requires `--publish` and the application's `DATABASE_URL`.

```sh
pnpm replay:lighter:history --network core --market all --through 2025-01-18
pnpm replay:lighter:history --network robinhood --market all --through 2026-06-27
pnpm replay:lighter:history --network robinhood --market BTC --from 2026-06-28 --through 2026-06-28 --publish
pnpm replay:lighter:history --network robinhood --market BTC --from 2026-06-28 --through 2026-06-28 --offline
```

A later starting date requires the preceding day's opening-state pointer for the requested date. `--offline` rechecks the SHA-256 and length of cached bytes and makes no network requests. Repeating the same inputs produces the same cutoff IDs and checkpoint hashes. Use a fresh `SOURCE_DATA_DIR` when comparing an upstream revision against an earlier capture. The default local object root is `.data`.

Each output line describes one market-day, including source digests, snapshot count, accounted trades, liquidations, native P&L observation count, withheld cutoffs and the next checkpoint. A missing or mismatched hour is omitted from publication. A failing day-end check stops checkpoint advancement for that market and sets exit code 2. Earlier passing hours from the same day can already have been published. A run with `--market all` continues the other configured markets.

## Inputs and coverage

Both anonymously readable prefixes contained two datasets at inspection on 2026-12-07. The `trades/date=YYYY-MM-DD/trades.parquet` files carry both account indices, lot and tick amounts, decimal quote atoms, execution IDs and L2 heights. The `open_interest_hourly/date=YYYY-MM-DD/oi.parquet` files carry symbol, UTC hour, gross base OI and mark. The first file date was 2025-01-17 on Core and 2026-06-26 on Robinhood Chain. No separate funding dataset appeared under either prefix. [Core archive listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&delimiter=%2F&prefix=v1.1%2Flighter%2Fcore%2Fmainnet%2F) · [Robinhood Chain archive listing](https://aws-public-blockchain.s3.amazonaws.com/?list-type=2&delimiter=%2F&prefix=v1.1%2Flighter%2Frobinhood%2Fmainnet%2F)

The genesis configuration covers all slots carrying trades on each first date. Core includes ETH, BTC, SOL, DOGE, 1000PEPE, WIF, WLD, XRP, LINK, AVAX, NEAR, DOT, GRAM, TAO and POL. Robinhood Chain includes ETH, BTC, HYPE and SOL. These archived symbols and scales are deployment-specific. For example, SOL is Core slot 2 and Robinhood slot 3. Each native quote is checked against the configured scales. Hourly gross quantities must match the corresponding archive symbol. The history worker selects only the configured slots. A public market index requires a dated listing and agreement with the verified slot. Unsupported settlement events halt the affected market. The settlement catalog supplies separate historical identity and precision for later listings. [Core first trade partition](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/core/mainnet/trades/date=2025-01-17/trades.parquet) · [Robinhood first trade partition](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/robinhood/mainnet/trades/date=2026-06-26/trades.parquet)

The two input pointers live under `lighter-history/inputs/<network>/<date>/`. Parquet and JSON objects live in `objects/<sha256>.<extension>`. Each `lighter-history/<methodology version>/<network>/<asset>/opening-<date>.json` pointer selects a content-addressed checkpoint. It records source URIs, both digests, previous checkpoint digest, native market configuration, last trade ID/block, all observed accounts, flat accounts, ledger components and the day's withheld hours. Published cutoffs carry the two current source references, the previous checkpoint digest when applicable, and a per-market coverage key such as `lighter/core/ETH/perp`.

## Position and profit semantics

- A closing hourly cut includes trades strictly before that UTC boundary. It uses the OI row labeled by the preceding hour. Both sides of a regular trade or liquidation are replayed in L2 block and trade-ID order. The worker rejects unrecognized event types, duplicate or reversed IDs, unexpected account shapes, unsupported self-execution, timestamp inversions and quote conversion discrepancies. Archived maker/taker pre-position lots must agree with the carried state whenever available.
- Lots remain integers. A cut requires equal total long and absolute short base amounts, a positive archived mark, and exact agreement between their sum and the archived gross base OI. Missing control rows and mismatches produce explicit gaps. A pass at midnight allows its historical state to seed the next UTC date. OI is from the same provider as the execution history and does not prove complete ownership, every fee, or the absence of an offsetting pair of missing trades.
- Per-account `reportedPnlAtoms` accumulates only actual non-null values in `ask_account_pnl` and `bid_account_pnl`. It stays null until the first observation. `reportedSides`, `closingSides` and `missingClosingPnl` retain the relevant denominators. One quote atom is one millionth of the quote unit in these configured markets.
- `reconstructedClosePnlUsd` carries a modeled gross closing P&L using reversed signed size, execution quote and weighted entry basis. The archived pre-entry quote takes precedence when available. `comparedClosingSides` and `withinOneQuoteAtom` compare the source's side amount with this calculation at execution. The archived mark supplies open-position valuation. USD presentation assumes quote parity.
- For a zero-price `deleverage` the archived maker must be the observed special counterparty `281474976710654`, and the other position must reduce or close. The worker preserves signed lots and reported P&L, rechecks native pretrade positions, and leaves affected modeled closing P&L and newly unknown entry basis null. An ordinary trade still requires exact price, size and quote agreement.
- The worker counts missing and nonzero native fee fields separately. It does not interpret fee fields as paid dollar amounts. Anonymous hourly OI provides no account settlement, funding rate or transfer ledger. Net 30-day realized profit stays null and profitable-cohort scoring is unavailable in every published cut. Archived per-side observations and modeled closing P&L remain inspectable in the checkpoint.

## Observed replay

The table covers the first three UTC trade partitions on both deployments, replayed through the worker on 2026-12-07. A market-hour is one market at one cutoff. Counts include only market-days that produced a closing checkpoint. Early hours preceding first trading are excluded. [Core subsequent trades](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/core/mainnet/trades/date=2025-01-18/trades.parquet) · [Robinhood subsequent OI](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/robinhood/mainnet/open_interest_hourly/date=2026-06-27/oi.parquet)

| Network and source date | Market-days checkpointed | Executions | Reconciled market-hours | Withheld market-hours | Native side P&L observations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Core 2025-01-17 | 15 of 15 | 10,618 | 84 | 0 | 0 |
| Core 2025-01-18 | 15 of 15 | 57,974 | 355 | 5 | 0 |
| Core 2025-01-19 | 14 of 15 | 56,639 | 333 | 3 | 0 |
| Robinhood 2026-06-26 | 4 of 4 | 2,900 | 16 | 0 | 2,897 |
| Robinhood 2026-06-27 | 4 of 4 | 14,825 | 77 | 19 | 14,827 |
| Robinhood 2026-06-28 | 4 of 4 | 18,142 | 96 | 0 | 18,140 |

Core POL did not advance beyond 2025-01-19. At the 2025-01-20 00:00 UTC cut the trade replay yielded 5,684 POL gross against 5,716 in the archived control. Its last usable opening checkpoint is 2025-01-19. On Robinhood the June 27 OI partition had no rows for labels 19:00 through 22:00 UTC, which withheld the corresponding 20:00 through 23:00 closing cuts on each market. The closing control at midnight was present. Over the three Robinhood days, all 35,864 reported closing-side amounts agreed with the reconstructed trade P&L within one quote atom; there were no missing closing-side amounts in that sample. Account funding remains unknown. [Core POL OI partition](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/core/mainnet/open_interest_hourly/date=2025-01-19/oi.parquet) · [Robinhood June 27 OI](https://aws-public-blockchain.s3.amazonaws.com/v1.1/lighter/robinhood/mainnet/open_interest_hourly/date=2026-06-27/oi.parquet)

The checked-in offline tests generate local Parquet tables and exercise a UTC rollover, a liquidation, partial size reduction, a missing native P&L, ledger comparison, a mark/OI gap, pre-position mismatch, content tampering and interrupted or conflicting checkpoint selection. The resumable CLI also ran from the cached public files without network access. A separate local PostgreSQL integration run published all 24 Robinhood BTC hours for June 28, then published zero additional rows when restarted from the same opening checkpoint.

```sh
node --import tsx --test packages/lake/src/lighter-history.test.ts apps/workers/src/lighter-history-cache.test.ts
```


## Dated settlement listings and longer backfills

The Core catalog covers Ethereum through block 26,579,993. It has 126 perpetual creation events, 125 distinct symbols and 123 distinct perpetual slots. The Robinhood Chain catalog through block 132,533,236 has 83 such events, 82 distinct symbols and 81 distinct perpetual slots. Counts of settlement events include repeated emissions and reassignments. The historical event signature first appears on the Core deployment in December 2025. The genesis dictionary supplies its earlier verified markets. [Core catalog](evidence/lighter-core-market-listings.json) · [Robinhood Chain catalog](evidence/lighter-robinhood-market-listings.json) · [Protocol event ABI](https://github.com/elliottech/lighter-contracts/blob/fa72ab82fa53f567bfd83c9d2f4b5935b865c131/contracts/interfaces/IEvents.sol) · [Market data fields](https://github.com/elliottech/lighter-contracts/blob/fa72ab82fa53f567bfd83c9d2f4b5935b865c131/contracts/lib/TxTypes.sol)

The node capture verifies the chain, finalized anchor, contract, log sequence and canonical block hash for each creation. A listed market starts at its creation time, uses the emitted lot, price and quote precision, and stops when the slot is reassigned. For example, Core slot 124 held FOGO and later XTEN with a different lot precision. The checkpoint binds the creation transaction, log and block. `--listing-days` checks each period's first daily partition. A verified listing with no executed rows, no previous activity and no contrary OI can carry an empty opening state forward. It produces no priced dashboard hours. A missing input file, positive unexplained OI, incompatible public index or unrecognized settlement remains an explicit gap.

```sh
pnpm sources:lighter:markets --network core --through 26579993 --out .data/core-markets.json
pnpm replay:lighter:history --network core --market all --catalog packages/adapters/evidence/lighter-core-market-listings.json --listing-days --through 2026-12-06
pnpm replay:lighter:history --network core --market XLM --catalog packages/adapters/evidence/lighter-core-market-listings.json --from 2025-12-11 --through 2025-12-12 --publish
pnpm ingest:backfill --source lighter-history --deployment core --market XLM --catalog packages/adapters/evidence/lighter-core-market-listings.json --from 2025-12-11T00:00:00Z --to 2025-12-13T00:00:00Z
```

Omit `--listing-days` with `--market all --catalog <file>` to replay the active dated markets across continuous days. A failed daily close stops the affected symbol and listing period. Other markets continue. The catalog must extend through the end of the last requested UTC day. Set `LIGHTER_SETTLEMENT_RPC_URL` to an archive-capable settlement node for catalog acquisition. The checked-in files allow offline replay from cached Parquet inputs.

After the first three dates, the 19 genesis markets generated 1,072 additional closing checkpoints, 25,244 passing market-hours and 8,923,180 executions. These counts include 58 newly recovered ETH days on Core and Robinhood. The two dates with the first unpriced deleveraging events produced 48 published hourly observations. The first subsequent ETH daily-close failures were Core March 15, 2025 (3,018.1284 gross against 3,018.1302 ETH) and Robinhood September 5, 2026 (11,534.516 against 11,532.376 ETH). On the separate post-launch Core path, XLM, STABLE and LIT produced 62 published hours over five market-days and 55,001 executions. Each number counts the actual passing scope and preserves withheld hours.

Across all distinct launch dates recorded by the two modern catalogs, 70 Core and 24 Robinhood market periods produced 430 and 126 verified hourly observations respectively. All 556 are available in the local database. Another 93 opening states remained empty and produced no dashboard observation. Six Core and 15 Robinhood listing periods remained blocked. The [qualification receipt](evidence/lighter-history-qualification.json) records the affected assets and dates.

Robinhood SOL was replayed from its on-chain listing on June 26 through the December 6 archive, covering 164 consecutive daily partitions, 2,653,744 trades and 3,862 verified hourly observations. The daily series spans the introduction of the public market index. Every continuing day's closing quantity reconciled. The 24 December 6 hours were published locally, with 10,963 distinct accounts carried into the closing state. Individual mid-day gaps remain visible in the daily ledgers.

To verify the settlement decoder without a network call, supply the saved raw transcript to `sources:lighter:markets --replay <file>` together with the original network, through block and page size. The checked-in Core output used 2,000,000 blocks per query and Robinhood used 1,000,000. Offline replays reproduced both catalog files byte for byte.

## Verify master accounts via settlement-chain RPC

`pnpm sources:lighter:owners --network core --market BTC --hour 2026-12-07T18:00:00Z --blocks 60 --out .data/core-owner-links.json` obtains candidate addresses from canonical contract events. It reads `addressToAccountIndex(address)` for each candidate at the finalized settlement block strictly before the UTC cutoff, verifies the successor, and checks the anchor hash after the calls. Only nonzero unique master indices produce links. The deposit sender can differ from the owner. An emitted event proposes a candidate, and the historical state lookup establishes the index. The evidence applies only at that cutoff. A named file of candidate addresses can be supplied with `--addresses` and an archive chain node with `LIGHTER_SETTLEMENT_RPC_URL`. This worker uses no Lighter API. [Contract storage and special accounts](https://github.com/elliottech/lighter-contracts/blob/fa72ab82fa53f567bfd83c9d2f4b5935b865c131/contracts/Storage.sol) · [Event ABI](https://github.com/elliottech/lighter-contracts/blob/fa72ab82fa53f567bfd83c9d2f4b5935b865c131/contracts/interfaces/IEvents.sol)

The Ethereum sample confirmed 11 master accounts. System accounts, subaccounts and accounts outside the candidate set remain unresolved. The historical Robinhood Chain sample reached block 245708 at the June 26 23:00 cutoff. The configured Alchemy endpoint returned HTTP 403. The public Robinhood RPC could return historical logs but reported unavailable archive state for the matching contract getter. The historical dashboard therefore retains the native identities for the two BTC positions. [Qualification receipt](evidence/lighter-settlement-qualification.json) · [Robinhood contract deployment](https://docs.robinhood.com/chain/lighter-domains/) · [Node endpoints](https://docs.robinhood.com/chain/connecting/)
