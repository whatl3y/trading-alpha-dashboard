# Dashboard and drilldowns

The landing route is the working dashboard. A visitor should be able to answer “where did traders change their positioning?” and reach the accounts responsible in two clicks. A common timestamp, asset scope and cohort follow the visitor from the headline to the position.

## Overview at desktop width

```text
Overview     Wallets     Methodology             Find wallet or account
All venues ▾   All perps ▾   All traders ▾      As of 12:00 UTC · Coverage

Long exposure       Short exposure       Net exposure       Long share
$260,000            $220,000             +$40,000           54.2%
     Each card carries a comparable 4h or 8h change and a drilldown.

Exposure over time                       Top profitable traders
[Long / Short] [Net]    7D  30D  All     Long share     80.0%
Two exposure series with a shared scale  All traders    54.2%
and an hourly crosshair                  Difference    +25.8 pp
                                         View qualifying wallets →

By venue                                 Position changes by asset
Venue          Long   Short   Long %     Asset    Size change   Price effect
Hyperliquid    120k   120k    50.0%      ETH      …             …
Lighter         80k    80k    50.0%
GMX             60k    20k    75.0%

Wallets behind this view                  View all wallets →
Wallet / account    Venue(s)    30d net realized    Gross    Largest position
```

The numbers above are a design fixture from [METRICS.md](METRICS.md). Production starts on the latest published hourly snapshot. Default comparison is 4h, with an adjacent 8h toggle. The chart period controls the visible history independently of the comparison interval. Show full available history with a range selector. For daily or weekly exposure charts use the closing snapshot per bin and label its actual cutoff. Leave gaps visible. Zoom recovers the hourly detail.

**Visual treatment.** Use a quiet graphite or near-white background, a restrained pair of accessible colors for long and short, thin rules, and aligned tabular figures. Use Geist or an existing project sans-serif for navigation and labels. Reserve saturated color for changes and selected series. Long/short colors encode direction, which is independent of profit/loss. Label both sides in text and use plus/minus signs for P&L. Desktop uses a wide primary chart and a narrower cohort panel. On mobile put totals and the cohort summary first, then the chart and a compact movers list. Move secondary table columns into row detail. Provide keyboard navigation, visible focus, chart data in a table and a readable chart summary.

**Interactions.** Venue, deployment, asset, cohort, comparison period, history range and snapshot are shareable URL parameters. Let a visitor isolate one market, drill into a profitable cohort, compare it to all traders at identical scope, or see which wallets account for a change. Show both net and gross when investigating a multi-market hedge. A change cell links to contributors sorted by signed size-driven change and includes positions closed during the comparison. Preserve the baseline cohort and both cuts in this drilldown. Clicking a stock or crypto ticker with several contracts opens the native venue/market breakdown.

**Timestamps and quality.** Display the data cutoff and publication time in UTC, plus deployment coverage and last successful hour. If a later candidate hour is incomplete, keep the last certified overview visible with its original timestamp and expose the newer partial view by explicit selection. A coverage panel lists affected venue, market, metric, time range, reason, history start, excluded count and OI reconciliation when available. Plot a gap in a broken series. Show an em dash with a reason for unavailable P&L, and a numeric zero for verified flat exposure. Refresh availability in the background. Keep a visitor's historical page or paginated list pinned until they choose the new snapshot.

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

## End-to-end design checks

- With the ETH fixture, clicking GMX's 75% long row opens its $60k long/$20k short market view. Drilling from there to a wallet reveals the native GMX position and retains the cutoff.
- Clicking the 80% profitable-cohort bar opens just its contributors. The long and short sums of every results page combined reproduce $72k and $18k. A qualifying wallet's position on a different, nonqualifying platform appears only when the visitor opens its unfiltered detail.
- A wallet search returns one evidenced EVM wallet with separate Hyperliquid, Lighter and GMX rows. A reused account index across Lighter deployments and a visually similar Solana identity remain distinguishable.
- A deep link to a closed account, a stale snapshot, a market with no positions and a chart preceding the first verified mark each produces its own explanation. Loading, offline/retry and empty-filter states preserve context and filters.
