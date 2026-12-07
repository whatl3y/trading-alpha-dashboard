# Exposure, profit and wallet identity

Use this specification for the database projections, public API, tooltips and test fixtures. Unless a view explicitly selects a venue-native measure, amounts are USD. The unit of exposure is a perpetual position. Spot balances, pending orders, LP shares, vault deposits and collateral holdings contribute zero position rows.

## Valuing a position

At an hourly UTC cutoff `T`, include events up to the cut's watermark with source time **strictly before T**. A provisional revision uses the confirmed watermark and a certified revision the final one ([PLAN.md](PLAN.md), section 5). An event at 12:00:00 belongs to the hour ending at 13:00. On Hyperliquid the cut is the position state at the start of the funding block, which is stamped at most 130 ms after `T`, and fills in that block belong to the next hour. Resolve equal timestamps by the venue's execution order. Use the last valid venue mark before the cutoff or the documented end-of-hour mark for that interval. Store the actual price time, source and staleness limit. A retrospective query must never use a future mark. A backfilled Hyperliquid hour with no recorded mark is valued at the oracle price implied by that hour's funding rows, and says so.

For a linear perp let `q` be signed underlying units after applying the market's size precision and contract multiplier exactly once. Let `p` be the venue's mark per underlying unit in USD, including quote/USD FX at the same cut. Set `v = q × p`. For a GMX V2 linear position derive sign from `isLong`, normalize `sizeInTokens` with the index-token decimals and price using the mid of the venue's oracle min/max bounds. Keep `sizeInUsd` as a separate native field. For V1, verify signed equivalent base units from native USD size and average entry with contract fixtures. Preserve native semantics for historical P&L. An unsupported payoff, unknown multiplier or unavailable price keeps the USD cell unavailable until an adapter supplies a tested conversion.

Define an instrument by deployment, native market ID and effective interval. Map only economically equivalent underlyings into cross-venue asset groups. Give each market an asset class: crypto, equity, index, commodity or FX. Cohort and everyone-else aggregates are computed per asset and per asset class as well as for the whole scope. Retain contract multiplier, settlement asset, FX convention, oracle source, market kind and mapping provenance. A shared ticker string is insufficient, especially for thousand-unit contracts, wrapped tokens, equities, synthetics and renamed/delisted markets. Market-level controls always use the native instrument. Display closed-market carry marks with venue status and as-of time. Distinguish an expected scheduled market close from a broken mark feed.

| Display | Definition on selected position rows | Interpretation |
| --- | --- | --- |
| Long / short exposure | `L = Σ max(v,0)`, `S = Σ max(-v,0)` | Both are positive magnitudes. Sum each leg before wallet or venue netting. |
| Gross exposure | `G = L + S` | Both sides' marked notional. Counts both counterparties on a matched book. |
| Net exposure | `N = L − S` | Signed directional notional across this selection. Per-asset net is the most interpretable. |
| Long share / skew | `L/G`, `N/G` | Share is 0–100%. Skew is −100% to +100%. Return null on zero gross. |
| Long/short ratio | `L/S` | Secondary tooltip. If only longs exist show “longs only”. Both zero gives “no open exposure”. |
| Largest open position | `max(abs(v))` over individual native positions | Keep asset, venue, deployment, side and account link. Sort separately by wallet gross. |
| Trader breadth | Classify each wallet's filtered net as long, short or flat/hedged. Report counts and `long/(long+short)` with its denominator. | An active wallet with offsetting legs stays in the flat/hedged count. Historical, now-closed wallets stay in the directory. |
| Concentration | Top ten wallets' gross divided by selection gross, plus number of wallets contributing | Explains how much one trader or a vault can move a signal. |
| Cohort against everyone else | The cohort's long share beside the long share of everyone else, meaning all positions in the same scope that are not cohort positions | The comparison the page displays. On a matched book everyone else's net is the cohort's net with the sign reversed, so show the net once. |
| Cohort divergence | Profitable cohort long share minus all-trader long share in the same asset/venues, in percentage points | Compare identical market scope, cutoff and price basis. Provide both dollar denominators. |
| Exchange-reported open interest | Independent native market observation, with unit, side convention and valuation basis | Reconcile each matched-book side to the control under the side convention recorded for that source field, in the table below. For GMX compare trader longs and shorts separately on the same basis. Never add the control to trader positions. |

On a complete matched book, long and short contract quantities balance for each market when every counterparty is included. Valuing both sides with one mark preserves that equality. A venue-wide near-50% long share is expected on that book. GMX traders can lean heavily to one side against the liquidity pool. Show trader exposure and the pool model in GMX's row. Adding an inferred pool counter-position to trader totals would obscure that signal. Vaults or market makers with actual trading positions on a book are counterparties and belong in the complete view.

Collateral is not exposure. A short collateralized with the asset it shorts counts as a short at full size. On GMX's Arbitrum deployment on 2026-12-03, counting all non-stable collateral as long would have moved the ETH long share from 48% to about 60%, so GMX's row states the choice.

Open-interest fields do not share one side convention, and a control read with the wrong one is off by a factor of two:

| Source field | Convention |
| --- | --- |
| Hyperliquid `openInterest`, in the info API and the archived asset contexts | Two-sided, in base units: the sum of absolute position sizes over all accounts. Each side is half. |
| Lighter REST `open_interest`, base units, both networks | One-sided |
| Lighter Core REST `open_interest_usd` | Two-sided: exactly twice base times mark. Robinhood Chain's response has no USD field. |
| Lighter archive `open_interest_hourly`, base and USD, and the `exchangeMetrics` series | Two-sided |
| GMX market info and stats | Long and short reported separately, in tokens and in USD. On EVM chains the market-info USD fields are entry-valued, and tokens times oracle mid reproduces the stats summary, which is marked. The Solana feed is entry-valued. |

## Changes over 4h and 8h

Compare snapshots `T` and `T−h` on the same market universe and methodology. The default interval is 4h with 8h beside it, and 1h, 24h and 7d use the same calculation. Show signed USD change for dollar amounts and percentage-point change for shares. Include entrants and exits, including a new position with zero prior size or a fully closed position with zero ending size. Suppress a comparison with a missing baseline or a broken reconciliation. Show added/retired markets or deployments as a scope change with an optional like-for-like comparison. Keep a separate `coverage_change` flag for data gaps.

For a comparable linear market, position change valued at the **prior** USD mark is `(q1−q0) × p0`. Price/FX revaluation is `q1 × (p1−p0)`. Their sum equals the change in signed marked exposure. For a long or short bar use the corresponding positive side quantity at each end. A flip then closes one side and opens the other. Show size-driven change by asset and side in the movers table. A move in marked notional alone cannot establish that anyone traded. Suppress the decomposition for new assets without an opening mark.

## Profit and rankings

Maintain a signed account ledger. Each execution can have several component rows, each keyed to its native earning/expense and currency. Convert at the economic event time to USD. Save native amount, scale, FX, sign, provenance, rule version and any inclusive parent component. Commit fees on opens as well as closes. The net realized result for `[a,b)` is the sum of:

- Realized price P&L on reductions, flips, expiries/settlements, liquidations and ADL, with execution price impact incorporated once.
- Funding credited less funding charged and borrowing charged.
- Trading, builder, integrator and liquidation fees actually borne, net of trading rebates. Split an inclusive parent amount into components or keep it whole. Never sum the parent and its parts.

The components come from different fields on each venue:

| Venue | Realized price P&L | Fees | Funding and borrowing | Known exclusions |
| --- | --- | --- | --- | --- |
| Hyperliquid | `closed_pnl` on each fill | Signed `fee`, which already includes builder and deployer fees | `funding_amount` on each hourly funding row | Priority gas, and margin lost in backstop liquidations. `closed_pnl` is the venue's figure, about 0.1% of gross realized P&L away from cash-settled P&L in one sampled hour. |
| Lighter | The archive's per-trade P&L where present (Core from 2026-02-24, Robinhood Chain from its start), and position replay before that | Fee fields on each trade leg | Rebuilt from public hourly rates and replayed positions, because per-account funding needs the account's own authorization | Funding in delisted markets with no published rates |
| GMX V2 on EVM chains | Base P&L and price impact from the indexer, counted once. Capped P&L applies from 2026-11-12. | The indexer's fee total, which includes funding paid | Funding received is reported separately. Funding and borrowing settle only when a position is touched, and are attributed at that time. | Solana has no profit source yet |

Use venue attribution time for settled or unconditionally credited funding. An eventual withdrawal of an already credited amount adds zero. Define the comparable result as **net realized perpetual trading P&L before network gas**. Exclude deposits, withdrawals, transfers, collateral price appreciation, spot P&L, vault yield, token rewards and network/keeper execution gas from ranked profit. Record separable excluded components so users can inspect differences against a venue UI. Unknown mandatory components or initial basis produce an incomplete result with a reason.

Unrealized P&L uses the venue's position, entry and mark convention and is shown separately with its valuation basis. Display accrued, unsettled costs separately when identifiable. A rolling marked result is net realized during the window plus the change in unrealized P&L between its endpoints, with any accrual adjustments applied consistently once. A position's current unrealized P&L alone cannot be added to prior rolling returns as a change. Return on capital and win rate are outside the initial rank definition because leverage, deposits and execution splitting would change their interpretation.

Build 7d, 30d, 90d and all-history rankings at the selected cutoff. A window of N days is the N most recent complete UTC days plus the current day so far. Include both open and closed traders. For fixed windows before inception, label the observed start and distinguish a genuinely new account from missing history. In all-history views, start at deployment inception or a proven first trade for that account with earlier population coverage. Where a venue's data is not retrievable from inception, start at its verified floor ([PLAN.md](PLAN.md), section 2) and label that date. Keep negative profit sortable ascending. Unknown P&L is null and excluded from ranked results, with count and reason visible. A multi-venue wallet with a known missing component can show verified venue subtotals alongside an incomplete combined total. A flat account with a fully known zero ranks at zero.

## “Smart money” cohort, version 1

Use the visible label **Top profitable traders** and expose the rule in the UI. This is a historical profit cohort. Membership is platform-specific, so profit on Hyperliquid cannot qualify a wallet's Lighter exposure. The rule is a proposal until the validation in [PLAN.md](PLAN.md), section 8, has run on a venue. Record the rule that survives here as v1 or v2.

1. For UTC day `D`, score each verified trading wallet within each platform on the prior 30 complete days `[D−30d,D)`. Combine evidenced subaccounts and deployments of that platform first. Rank unresolved owners separately as native traders and identify them in cohort counts. Exclude known protocol-operated backstop accounts and pooled vault operators from the default ranked cohort, with explicit role evidence. Keep them in all-trader exposure and make the role filter inspectable.
2. Require a complete lookback for that platform and entity, at least ten distinct risk-reducing executions, and executions on five distinct UTC days. Combine split fills from the same parent execution when a native identifier exists. A risk-reducing execution is one that lowers the absolute size of a position, including the closing part of a flip. At inception, allow 30 days of warm-up. Include qualifying traders even if currently flat. Show eligible count, reason counts and membership policy version.
3. Among all eligible entities on the platform, rank by net realized USD profit descending. Choose the top `ceil(0.10 × eligible_count)` with **strictly positive** profit. Break ties by stable entity ID. If fewer than ten traders are eligible, withhold the cohort and show the count. An unverified population-wide P&L interval makes the platform cohort incomplete, unless it is shorter than 0.5% of the window, in which case the cohort is published with a visible flag. A rank among known accounts can be shown only as an explicitly partial preview.
4. Freeze membership for the UTC day. Store the input cutoff, qualification time, version and source revision. An hourly cohort exposure counts only member positions on their qualifying platforms. The combined view sums these legs once, then deduplicates wallet counts by evidenced identity. Publish member count, members with open positions, and cohort gross.
5. The historical level chart uses each day's contemporaneous membership. For a 4h/8h change crossing midnight, freeze members at the **start of the comparison** and revalue those same members at both cuts. Label this “same traders” and show membership turnover separately. Preserve originally published membership for as-published queries and version historical corrections.

## Account and wallet identity

Keep a native trading account ID even if its owner cannot be resolved. An account key contains platform, deployment and native address/index. A wallet ID has an address namespace. Normalize EVM addresses to bytes and display their checksum spelling. Preserve Solana pubkey bytes and case-sensitive base58 display. Group the same established EVM wallet across venues, verified Lighter subaccounts by L1 owner, and evidenced Hyperliquid master/subaccounts. Store proof, role and validity interval. For smart contracts at an identical address across chains, require matching ownership or explicit provider/protocol linkage before grouping. Never infer a person or cross-link an EVM and Solana owner from a nickname, funder or trading pattern.

Unresolved accounts have permanent detail URLs and remain in exposure totals. Display “unlinked trading accounts” alongside distinct linked-wallet counts. Where entity-level stats include those accounts, label the denominator “wallets + unlinked accounts”. A vault is a trading entity. Attribute its positions exclusively to its trading account. Every position resolves to exactly one trading entity at a cutoff. Any link correction changes rollups, ranks and cohort revisions, with the native position history intact.

## Acceptance fixtures

| Input | Expected display or invariant |
| --- | --- |
| ETH mark $2,000. Hyperliquid 60 ETH long / 60 short, Lighter 40 / 40, GMX 30 / 10. | $260k long, $220k short, $480k gross, +$40k net, 54.17% long. The two book markets each show 50%. |
| In that selection, a qualifying subset has 36 ETH long and 9 short. | $72k / $18k, 80% long, +25.83 pp relative to everyone. Drilldown returns exactly those $90k of eligible-platform positions. |
| One wallet holds 12 ETH long on Hyperliquid and 5 ETH short on GMX. | Two attributed rows, $34k gross, +$14k net and $24k largest position. If it qualifies only on Hyperliquid, its cohort contribution is $24k long. |
| That 12 ETH long becomes 15 while the mark moves from $2,000 to $2,100. | +$7,500 marked change, of which +$6,000 is size change and +$1,500 revaluation. |
| $100 realized, $4 total trading fee including $1 builder fee, $2 funding received, $3 borrow paid, $1,000 deposit. | +$95 net realized. Counting the builder fee twice would give $94. A separate $7 unrealized stays in its own column. |
| One 60 ETH long faces six 10 ETH shorts on the same book. | 50% long by notional and 1/7 long by directional wallet count, assuming seven independent wallets. |
| A stale venue, missing mark, zero-OI market, or missing funding history. | Stale/incomplete, unvalued, verified flat and unknown profit are four distinct states. A skipped venue never contributes an implicit zero. |
| Proportionate example. ETH mark $2,000. Hyperliquid 890 ETH long / 890 short, Lighter 95 / 95, GMX 15 / 17. | $2.000M long, $2.004M short, $4.004M gross, −$4k net, 49.95% long. GMX is 46.9% long on 1.6% of gross. Use these values for the wireframe. |
| In that selection a qualifying subset on the two books holds 120 ETH long and 360 short. | $240k / $720k, 25.0% long, −$480k net. Everyone else is $1.760M / $1.284M, 57.8% long, +$476k net. |
| That cohort has 31 members, 24 of them with open positions: 7 net long and 17 net short. Its ten largest wallets hold 71% of its gross. | The cohort block shows 24 of 31, 7 long and 17 short, and 71%. |
