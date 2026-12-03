# Exposure, profit and wallet identity

Use this specification for the database projections, public API, tooltips and test fixtures. Unless a view explicitly selects a venue-native measure, amounts are USD. The unit of exposure is a perpetual position. Spot balances, pending orders, LP shares, vault deposits and collateral holdings contribute zero position rows.

## Valuing a position

At an hourly UTC cutoff `T`, include finalized events with source time **strictly before T**. An event at 12:00:00 belongs to the hour ending at 13:00. Resolve equal timestamps by the venue's execution order. Use the last valid venue mark before the cutoff or the documented end-of-hour mark for that interval. Store the actual price time, source and staleness limit. A retrospective query must never use a future mark.

For a linear perp let `q` be signed underlying units after applying the market's size precision and contract multiplier exactly once. Let `p` be the venue's mark per underlying unit in USD, including quote/USD FX at the same cut. Set `v = q × p`. For a GMX V2 linear position derive sign from `isLong`, normalize `sizeInTokens` with the index-token decimals and price using the mid of the venue's oracle min/max bounds. Keep `sizeInUsd` as a separate native field. For V1, verify signed equivalent base units from native USD size and average entry with contract fixtures. Preserve native semantics for historical P&L. An unsupported payoff, unknown multiplier or unavailable price keeps the USD cell unavailable until an adapter supplies a tested conversion.

Define an instrument by deployment, native market ID and effective interval. Map only economically equivalent underlyings into cross-venue asset groups. Retain contract multiplier, settlement asset, FX convention, oracle source, market kind and mapping provenance. A shared ticker string is insufficient, especially for thousand-unit contracts, wrapped tokens, equities, synthetics and renamed/delisted markets. Market-level controls always use the native instrument. Display closed-market carry marks with venue status and as-of time. Distinguish an expected scheduled market close from a broken mark feed.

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
| Cohort divergence | Profitable cohort long share minus all-trader long share in the same asset/venues, in percentage points | Compare identical market scope, cutoff and price basis. Provide both dollar denominators. |
| Exchange-reported open interest | Independent native market observation, with unit, side convention and valuation basis | Reconcile each matched-book side to the corresponding one-sided control. For GMX compare trader longs and shorts separately on the same basis. Never add the control to trader positions. |

On a complete matched book, long and short contract quantities balance for each market when every counterparty is included. Valuing both sides with one mark preserves that equality. A venue-wide near-50% long share is expected on that book. GMX traders can lean heavily to one side against the liquidity pool. Show trader exposure and the pool model in GMX's row. Adding an inferred pool counter-position to trader totals would obscure that signal. Vaults or market makers with actual trading positions on a book are counterparties and belong in the complete view.

## Changes over 4h and 8h

Compare snapshots `T` and `T−h` on the same market universe and methodology. Show signed USD change for dollar amounts and percentage-point change for shares. Include entrants and exits, including a new position with zero prior size or a fully closed position with zero ending size. Suppress a comparison with a missing baseline or a broken reconciliation. Show added/retired markets or deployments as a scope change with an optional like-for-like comparison. Keep a separate `coverage_change` flag for data gaps.

For a comparable linear market, position change valued at the **prior** USD mark is `(q1−q0) × p0`. Price/FX revaluation is `q1 × (p1−p0)`. Their sum equals the change in signed marked exposure. For a long or short bar use the corresponding positive side quantity at each end. A flip then closes one side and opens the other. Show size-driven change by asset and side in the movers table. A move in marked notional alone cannot establish that anyone traded. Suppress the decomposition for new assets without an opening mark.

## Profit and rankings

Maintain a signed account ledger. Each execution can have several component rows, each keyed to its native earning/expense and currency. Convert at the economic event time to USD. Save native amount, scale, FX, sign, provenance, rule version and any inclusive parent component. Commit fees on opens as well as closes. The net realized result for `[a,b)` is the sum of:

- Realized price P&L on reductions, flips, expiries/settlements, liquidations and ADL, with execution price impact incorporated once.
- Funding credited less funding charged and borrowing charged.
- Trading, builder, integrator and liquidation fees actually borne, net of trading rebates. Split an inclusive parent amount into components or keep it whole. Never sum the parent and its parts.

Use venue attribution time for settled or unconditionally credited funding. An eventual withdrawal of an already credited amount adds zero. Define the comparable result as **net realized perpetual trading P&L before network gas**. Exclude deposits, withdrawals, transfers, collateral price appreciation, spot P&L, vault yield, token rewards and network/keeper execution gas from ranked profit. Record separable excluded components so users can inspect differences against a venue UI. Unknown mandatory components or initial basis produce an incomplete result with a reason.

Unrealized P&L uses the venue's position, entry and mark convention and is shown separately with its valuation basis. Display accrued, unsettled costs separately when identifiable. A rolling marked result is net realized during the window plus the change in unrealized P&L between its endpoints, with any accrual adjustments applied consistently once. A position's current unrealized P&L alone cannot be added to prior rolling returns as a change. Return on capital and win rate are outside the initial rank definition because leverage, deposits and execution splitting would change their interpretation.

Build 7d, 30d, 90d and all-history rankings at the selected cutoff. Include both open and closed traders. For fixed windows before inception, label the observed start and distinguish a genuinely new account from missing history. In all-history views, start at deployment inception or a proven first trade for that account with earlier population coverage. Keep negative profit sortable ascending. Unknown P&L is null and excluded from ranked results, with count and reason visible. A multi-venue wallet with a known missing component can show verified venue subtotals alongside an incomplete combined total. A flat account with a fully known zero ranks at zero.

## “Smart money” cohort, version 1

Use the visible label **Top profitable traders** and expose the rule in the UI. This is a historical profit cohort. Membership is platform-specific, so profit on Hyperliquid cannot qualify a wallet's Lighter exposure.

1. For UTC day `D`, score each verified trading wallet within each platform on the prior 30 complete days `[D−30d,D)`. Combine evidenced subaccounts and deployments of that platform first. Rank unresolved owners separately as native traders and identify them in cohort counts. Exclude known protocol-operated backstop accounts and pooled vault operators from the default ranked cohort, with explicit role evidence. Keep them in all-trader exposure and make the role filter inspectable.
2. Require a complete lookback for that platform and entity, at least ten distinct risk-reducing executions, and executions on five distinct UTC days. Combine split fills from the same parent execution when a native identifier exists. At inception, allow 30 days of warm-up. Include qualifying traders even if currently flat. Show eligible count, reason counts and membership policy version.
3. Among all eligible entities on the platform, rank by net realized USD profit descending. Choose the top `ceil(0.10 × eligible_count)` with **strictly positive** profit. Break ties by stable entity ID. If fewer than ten traders are eligible, withhold the cohort and show the count. Any unverified population-wide P&L interval makes the platform cohort incomplete. A rank among known accounts can be shown only as an explicitly partial preview.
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
