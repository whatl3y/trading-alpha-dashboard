# GMTrade Solana valuation

GMTrade open positions can be marked at an observed finalized Solana slot. A complete canonical NATGAS market scan at **slot 478714203, 2026-12-07 20:00:47 UTC** returned ten open positions across nine wallets. A separate account response at precisely the same slot carried the market metadata, Store-selected TokenMap, native Chainlink Data Streams price feed and Clock. The native reference price was **$3.4225**. Its observation age was 281 seconds against the token’s configured 300-second heartbeat. [Finalized block](https://explorer.solana.com/block/478714203) · [Replayable market evidence](evidence/gmx-solana-mark-market-bank.json.gz)

| Direction | Positions | Marked USD |
| --- | ---: | ---: |
| Long | 6 | 25,501.0364348829525 |
| Short | 4 | 82,332.6608399671725 |

The evidence file decompresses to SHA-256 `7927f44af20f61c58433034bca031c94744c1eec07d43cbd6bf3e7732c0fe712`. The Store program had previously accepted the signed feed and persisted it at slot 478712898. The worker values raw index-token size using its configured decimals and the precision-truncated USD reference. The raw feed range was $3.422–$3.423. Entry USD size, the reference price and an executable order price are distinct metrics. [Signed report verification](https://github.com/gmsol-labs/gmx-solana/blob/15bedeb8be949184e248bd502a2d46b154176e0b/programs/store/src/instructions/oracle/custom.rs) · [Oracle decimal conversion](https://github.com/gmsol-labs/gmx-solana/blob/15bedeb8be949184e248bd502a2d46b154176e0b/crates/utils/src/price/decimal.rs)

## Capture and replay

```sh
pnpm sources:gmx:solana-marks --replay packages/adapters/evidence/gmx-solana-mark-market-bank.json.gz
pnpm sources:gmx:solana-marks --replay packages/adapters/evidence/gmx-solana-mark-bank.json.gz
```

For a live read, pass the normalized Solana census JSON printed by `pnpm sources:gmx solana`. The old census supplies candidate native market and position addresses. All values in a new observation are read again. Use the existing Alchemy key or a Solana `GMX_RPC_URL`.

```sh
pnpm sources:gmx:solana-marks --census path/to/normalized-solana-census.json --complete-market freshest
pnpm sources:gmx:solana-marks --census path/to/normalized-solana-census.json --complete-market HEdK5EakbdE2WppEKwoDT3y7jsEQnudGj8XUKLuDFgL1
pnpm sources:gmx:solana-marks --census path/to/normalized-solana-census.json --markets 12
```

- **Whole market.** `--complete-market` performs a finalized `getProgramAccounts` scan constrained by the native Position discriminator, canonical Store and market-token mint. A contextual `getMultipleAccounts` reads the corresponding market, Store, feed, TokenMap and Clock. The worker accepts the result only when the two RPC responses report the identical finalized slot and the finalized block time matches the Clock. It tries up to five pairs of reads; if their returned slots never intersect, it reports the observed slots and produces no cut.
- **Sampled accounts.** `--markets` picks up to three prior position addresses per market and rereads all selected positions and valuation inputs in one `getMultipleAccounts` call. At slot 478713363 the twelve-market sample had one eligible NATGAS mark and two still-open candidate positions. Eleven markets had stale marks. These deliberately selected candidates cannot estimate venue-wide mark coverage. [Finalized block](https://explorer.solana.com/block/478713363) · [Replayable sample](evidence/gmx-solana-mark-bank.json.gz)
- **Eligibility.** The worker verifies Solana genesis, program ownership, Store and market identifiers, native PDAs, selected feed ID/provider, enabled token config, Clock and positive prices. It applies the configured heartbeat, market-status flags, source timestamp and last-update interval. Missing or stale marks are unavailable. The implementation qualifies persistent, Store-owned Chainlink Data Streams feeds. It makes no Pyth, Hermes, GMTrade API or keeper-service calls. The pinned program also accepts Pyth V2 through a different path using an exact feed ID, publish time, posted slot, confidence and token configuration. That path needs a separate same-slot capture before promotion. [Native feed checks](https://github.com/gmsol-labs/gmx-solana/blob/15bedeb8be949184e248bd502a2d46b154176e0b/programs/store/src/states/oracle/feed.rs) · [Pyth checks](https://github.com/gmsol-labs/gmx-solana/blob/15bedeb8be949184e248bd502a2d46b154176e0b/programs/store/src/states/oracle/pyth.rs)

## Historical boundary

The earlier venue census at slot 478707131 contained 7,178 open positions in 94 markets, 59,100 program accounts before filtering flats, and no captured feed or token-configuration bytes. Its finalized block contained 429 transactions. None referenced the canonical GMTrade Store program in its resolved account keys. That block therefore supplies no GMTrade trade-event mark for the captured positions. Earlier executions, external price-feed updates or retained account versions could still supply historical evidence if independently joined to that slot. [Original census and digests](evidence/gmx-qualification.json) · [Original finalized block](https://explorer.solana.com/block/478707131)

The standard Solana RPC methods provide an observed bank plus a minimum acceptable slot. They do not retrieve arbitrary historical account bytes as of an exact requested slot. A newer read can contain revised token configuration, positions or prices. GMTrade's transient Oracle price map is cleared after execution, while signed custom PriceFeed PDAs update in place. Historical hourly valuation therefore requires a retained bank image or account journal with complete write coverage and a verified state anchor, or a separately qualified historical oracle reconstruction. A current mark must retain its observed time; the 20:00:47 capture cannot populate the 20:00:00 historical cut. [Solana account scan](https://solana.com/developers/docs/rpc/http/getprogramaccounts) · [Multiple-account context](https://solana.com/developers/docs/rpc/http/getmultipleaccounts) · [GMTrade oracle lifecycle](https://github.com/gmsol-labs/gmx-solana/blob/15bedeb8be949184e248bd502a2d46b154176e0b/programs/store/src/states/oracle/mod.rs)
