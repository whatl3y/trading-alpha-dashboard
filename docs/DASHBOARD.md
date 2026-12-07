# Dashboard and drilldowns

The landing route is the working dashboard. A visitor should be able to answer “where did traders change their positioning?” and reach the accounts responsible in two clicks. A common timestamp, asset scope and cohort follow the visitor from the headline to the position.

## Overview at desktop width

```text
Overview     Wallets     Track record     Methodology        Find wallet or account
All venues ▾   All assets ▾   All classes ▾   4h ▾   As of 12:00 UTC · Provisional · Coverage

Top profitable traders against everyone else              ETH · all venues
Cohort long share     25.0%      Cohort net   −$480,000   Members with positions   24 of 31
Everyone else         57.8%                               Net long 7 · net short 17
4h change shown beside each figure                        Ten largest hold 71% of cohort gross
View qualifying wallets →

Position changes by asset                 Breadth and concentration, all traders
Asset    Size change    Price effect      Wallets net long / net short / flat
ETH      …              …                 Top ten share of gross

Gross exposure   $4,004,000               By venue       Gross         Long %
[Gross] [Cohort net]    7D  30D  All      Hyperliquid    $3,560,000    50.0%
One hourly series, gaps left visible      Lighter          $380,000    50.0%
                                          GMX               $64,000    46.9%

Wallets behind this view                  View all wallets →
Wallet / account    Venue(s)    30d net realized    Gross    Largest position
```

The numbers above are the proportionate design fixture from [METRICS.md](METRICS.md). The cohort block leads only if the cohort rule passed its validation ([PLAN.md](PLAN.md), section 8). If it did not, position changes and breadth lead, gross exposure and the venue table follow, and the cohort block sits below them as context with no signal wording. Production starts on the latest published hourly snapshot. Default comparison is 4h, with an adjacent 8h toggle and 1h, 24h and 7d in the same control. The chart period controls the visible history independently of the comparison interval. Show full available history with a range selector. For daily or weekly exposure charts use the closing snapshot per bin and label its actual cutoff. Leave gaps visible. Zoom recovers the hourly detail.

**Cohort block.** Show eligible and member counts, members with open positions, the cohort's own breadth and its top-ten concentration beside the long share and net. Show everyone else's long share in the same scope, and the cohort's net once. Flag an asset where five wallets hold more than 40% of the cohort's gross. A venue whose cohort has not passed the validation stays out of the cross-venue reading and appears under the neutral label below it.

**Visual treatment.** Use a quiet graphite or near-white background, a restrained pair of accessible colors for long and short, thin rules, and aligned tabular figures. Use Geist or an existing project sans-serif for navigation and labels. Reserve saturated color for changes and selected series. Long/short colors encode direction, which is independent of profit/loss. Label both sides in text and use plus/minus signs for P&L. Desktop uses a wide primary chart and a narrower cohort panel. On mobile put totals and the cohort summary first, then the chart and a compact movers list. Move secondary table columns into row detail. Provide keyboard navigation, visible focus, chart data in a table and a readable chart summary.

**Interactions.** Venue, deployment, asset, asset class, cohort, comparison period, history range and snapshot are shareable URL parameters. Let a visitor isolate one market, drill into a profitable cohort, compare it to all traders at identical scope, or see which wallets account for a change. Show both net and gross when investigating a multi-market hedge. A change cell links to contributors sorted by signed size-driven change and includes positions closed during the comparison. Preserve the baseline cohort and both cuts in this drilldown. Clicking a stock or crypto ticker with several contracts opens the native venue/market breakdown.

**Timestamps and quality.** Display the data cutoff and publication time in UTC, plus deployment coverage and last successful hour. The overview shows the newest revision that passed its gates and labels it provisional or certified ([PLAN.md](PLAN.md), section 5). If a later candidate hour failed a gate, keep the last passing overview visible with its original timestamp and expose the newer partial view by explicit selection. A source whose hour is late shows as pending on its own row and is left out of totals, and the total names the source it excludes. A coverage panel lists affected venue, market, metric, time range, reason, history start, excluded count and OI reconciliation when available. Plot a gap in a broken series. Show an em dash with a reason for unavailable P&L, and a numeric zero for verified flat exposure. Refresh availability in the background. Keep a visitor's historical page or paginated list pinned until they choose the new snapshot.

## Wallet directory

Default to all ever-observed perp traders in the selected published history, including closed accounts. Provide **Biggest profits**, **Biggest losses**, **Largest open position**, **Largest gross exposure** and **Biggest position changes** as sort presets. The first two use net realized USD for the selected profit window. Largest position identifies a single venue leg. Changes take the signed size-driven 4h/8h comparison. Allow positive and negative movers and show which side grew or shrank.

| Visible field | Interaction or detail |
| --- | --- |
| Wallet / native ID | Display namespace, shortened address, copy control and persistent detail link. Search full EVM address, Solana pubkey, or deployment-qualified Lighter index. For ambiguous indices list the deployments. |
| Platforms | Venue badges open the filtered detail. Multi-platform rows aggregate only the accounts evidenced under that wallet. |
| Net realized profit | 7d, 30d, 90d or all history, with the effective start. Default 30d. Link to the venue breakdown and any unknown component. |
| Long, short, gross, net | Values respect active filters. Include count of open positions, largest position with asset/side/venue, and last perp trade. |
| Cohort | State each qualifying platform, rank window, eligible count and membership date. |

Support exact-ID search, venue/deployment, asset, profitable cohort, trader role and open-only filters. An asset filter on historical profits applies to ledger entries for that asset. If an entry cannot be attributed, show the unattributed amount separately and mark affected asset profits incomplete. Filters that select wallets by current holdings must say “currently holds”, so users can still find the historical losers who have exited. Sort server-side with a stable ID tie-breaker. Keep filters, sort direction, scroll and snapshot on Back. Show the ranked population and number lacking comparable P&L.

## Wallet detail

Start with the copyable wallet identity, confirmed linked accounts, role, coverage and selected cutoff. Show gross and net exposure, largest position and windowed net realized profit. Render a chart of historical exposure and profit, followed by:

1. A platform breakdown with native account ID, network/DEX/version, long/short amounts, realized P&L, unrealized P&L and smart-money qualification. Show cashflows independently.
2. An open-position table with underlying, contract, direction, native size, USD exposure, entry, mark/time, venue, collateral and unrealized P&L. Pair GMX positions by their position keys so an opposing leg or different collateral always remains visible.
3. A lifetime activity tab with executions, increases/reductions, liquidations, fees, funding and settlements. Each row has time, native source reference and platform. Link a verified explorer when possible, and otherwise supply a copyable native event ID. Historical users with zero open positions still see their ledger, past positions and ranks.
4. A methodology panel explaining exactly which accounts were linked, unmatched native accounts, the profit basis, incomplete windows and which deployments contributed. A Solana account is navigable even when it has no EVM identity.

## Track record and policy pages

The track record page lists each past cohort reading beside the returns that followed it, using the same measure as the validation in [PLAN.md](PLAN.md), section 8. It is published whatever the result was. The methodology page states that nothing on the site is investment advice, and the same line appears in the footer. Wallet pages show public on-chain data only. The wording of that statement, the wallet-page policy and the takedown contact come from the rights memo in milestone 0.

## End-to-end design checks

- With the ETH fixture, clicking GMX's 75% long row opens its $60k long/$20k short market view. Drilling from there to a wallet reveals the native GMX position and retains the cutoff.
- Clicking the 80% profitable-cohort bar opens just its contributors. The long and short sums of every results page combined reproduce $72k and $18k. A qualifying wallet's position on a different, nonqualifying platform appears only when the visitor opens its unfiltered detail.
- A wallet search returns one evidenced EVM wallet with separate Hyperliquid, Lighter and GMX rows. A reused account index across Lighter deployments and a visually similar Solana identity remain distinguishable.
- A deep link to a closed account, a stale snapshot, a market with no positions and a chart preceding the first verified mark each produces its own explanation. Loading, offline/retry and empty-filter states preserve context and filters.
- With the proportionate fixture, the cohort block reads 25.0% against 57.8% for everyone else. Clicking it opens contributors that sum to $240k long and $720k short, and the venue table shows 50.0%, 50.0% and 46.9%.
