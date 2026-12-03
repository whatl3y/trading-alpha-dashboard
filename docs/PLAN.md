# Cross-exchange perpetual exposure dashboard

**Build brief · December 2, 2026**

Build a public, read-only dashboard that lets a visitor see the long and short exposure of traders on Hyperliquid, Lighter and GMX, compare it with the positioning of historically profitable traders, and identify the wallets behind a move. The shortest path through the product is **overview → filtered wallet list → individual positions with venue attribution**.

The first public release targets complete account coverage, **all available history from each deployment's launch**, and an **hourly UTC snapshot with 4h and 8h comparisons**. The owner has multiple nodes or a multi-venue provider available. Exact networks, retained history and data entitlements still need qualification. Public access comes first, with paid features later. The build belongs in this repository as a pnpm TypeScript monorepo, with PostgreSQL for durable application state and Redis for caching.

| Companion specification | Use it for |
| --- | --- |
| [Exchange research](DATA-SOURCES.md) | Primary sources, live read results, archive inventory, native endpoint and field choices, provider qualification |
| [Metric definitions](METRICS.md) | Position valuation, gross/net exposure, realized P&L, ranked cohort, identity, comparison formulas and numerical acceptance fixtures |
| [Dashboard specification](DASHBOARD.md) | Landing-page wireframe, directory columns/sorts, drilldowns, mobile and accessibility behavior |

## 1. The product decision

Show gross long and short dollars first. Pair them with **which traders hold the risk and who changed size**. On a fully matched order book, every outstanding contract has a long and a short counterparty. At a common mark a complete book should balance, even when one long trader faces hundreds of shorts. GMX's pool model allows trader-side imbalance. A combined skew can therefore be driven by GMX while profitable traders on Hyperliquid or Lighter are materially long or short. Use venue rows, asset filters, wallet breadth and a profitable-cohort comparison to make that distinction visible. [Hyperliquid order book](https://hyperliquid.gitbook.io/hyperliquid-docs/hypercore/order-book) · [Lighter protocol](https://assets.lighter.xyz/whitepaper.pdf) · [GMX trading overview](https://docs.gmx.io/docs/trading/overview/)

| Visitor's question | Answer on the landing page | Next action |
| --- | --- | --- |
| How much risk is open, and on which side? | Gross long, gross short, net, long share and 4h/8h deltas | Open the selected venue or asset, then its contributing wallets |
| Are historically profitable traders positioned differently? | Top profitable traders' long share, net dollars, membership, share difference in percentage points | Inspect qualifying wallets, their platform ranks and positions |
| Did traders add size, or did prices just move? | Changes by asset, split into size change and price/FX revaluation | Sort contributors by the change at a fixed mark, including positions since closed |
| Is the move broad or concentrated? | Directional wallet counts and top-ten share of gross | Open the wallet list with the same filters and snapshot |
| Who made/lost the most or has the biggest bet? | Wallet directory sorted by realized profit/loss, single open position, or gross | Open the wallet's history and its native account/venue breakdown |

**Launch surface.** Public overview, asset/venue drilldown, wallet directory, wallet/account detail and data coverage/methodology. Every figure has an as-of time, a definition and a route to its constituents. Account-level pages are read-only. After launch, saved screens, alerts and metered exports/API access are candidates for paid features. Keep public reads independent of login. Add billing and user-specific storage when a paid feature is selected.

## 2. Universe and historical coverage

| Platform | Required deployment inventory | Historical and hourly source path |
| --- | --- | --- |
| Hyperliquid | Native HyperCore perp DEX and all HIP-3 perp DEXs over their lifetimes | Node/provider ABCI snapshot plus block-ordered fills, miscellaneous/system events and marks. Backfill older archive formats and compare replay to checkpoint state. |
| Lighter | Core mainnet and the separate Robinhood Chain mainnet, including historical markets | Genesis daily trade Parquet, hourly OI, market/account reference data, portfolio state and market/account funding. Tail each network's trades and marks between daily exports. |
| GMX | V2 Arbitrum, Avalanche, MegaETH and GMX on Solana. Include legacy V2 Botanix and V1 Arbitrum/Avalanche history and check residual positions. | EVM archive logs and block-pinned state by contract era, plus official indexed history. Botanix requires retired-chain archives. Use finalized Solana program state and historical program transactions for the Solana adapter. |

Dynamic registries must detect new and retired perp markets, DEXs, deployments and program/contract upgrades. Maintain an effective start/end and a status for each. Delisted markets, closed traders, vault trading accounts and system counterparties with positions belong to the population. Pure spot, options/outcomes, unfilled orders, LP inventory, collateral-only accounts and depositors' indirect exposure are outside this perp measure. Keep counterparty roles available for filtering. [Exchange inventory and evidence](DATA-SOURCES.md)

**History contract.** Start at the first canonical deployment block, slot or genesis archive for each source. Collect all available executions, settled P&L components, relevant system events, market metadata and prices through the present. A recent checkpoint can unlock a current-state preview while lifetime replay runs. Discover closed historical accounts by replay, including those absent from the current-state census. Record a per-deployment, per-metric availability map with first/last verified cut, intervals, missing components, evidence of irretrievability and recovery path. “All history” queries use this map. Expose original granularity and genuine gaps in old marks or funding.

For historical cuts, the expected population contains the deployments and markets that existed then. A chain that launched later is “pre-launch” at that cut. A retired deployment has a documented terminal state and contributes its earlier activity to lifetime views. If a retired chain's terminal positions cannot be verified, disclose them separately from present tradable exposure. Qualify Botanix archives first because GMX has retired its API and indexer coverage there. [Archived deployment status](https://docs.gmx.io/docs/api/contracts/addresses/)

**Release policy.** Internal previews may have partial venue coverage. The full launch requires the inventory and all retrievable history to be processed and every live deployment's position population certified at a common cut. A full-history rank or an “all traders” cohort requires complete inputs for its advertised universe/window. If a historical input proves irrecoverable, show the affected metric's actual range and gap, keep unsupported full-history totals/ranks unavailable, and present the specific release tradeoff to the owner. A shorter public launch or a deployment exclusion needs an explicit scope decision. Verify how far the owner's nodes can replay before committing to the backfill schedule.

## 3. Measurement contract

- **Exposure.** Apply the contract multiplier once to express each native position in signed underlying units, then multiply by its USD mark at the cutoff as specified in [METRICS.md](METRICS.md). Sum positive and absolute negative position legs independently before grouping wallets. Gross = long + short, net = long − short, long share = long/gross. Store native OI and original sizes separately. Aggregate by summing dollar numerators and denominators. Averaging venue percentages would give a small venue the same influence as a large one.
- **Wallet identity.** Always store the native trading account. Aggregate into one wallet when an address or venue-confirmed owner link supports it. Namespace Lighter indices by deployment, retain Hyperliquid subaccounts, keep vault positions attached to the vault, and keep Solana keys distinct. Separate verified wallets and unlinked native accounts in counts. The individual account is reachable even when ownership is unknown.
- **Comparable profit.** Rank on net realized perpetual trading profit in USD before gas. Include realized execution P&L, signed fees/rebates, funding and borrowing once. Exclude deposits, collateral changes, spot, incentives and LP yield. Show unrealized P&L separately. The default directory window is 30d with 7d, 90d and all-history alternatives.
- **Smart money.** The proposed v1 rule ranks entities **within each platform** by trailing 30d net realized profit at the start of each UTC day. Require ten risk-reducing executions and five active days. Select the top decile of eligible traders with positive profit, withhold a cohort below ten eligible traders, and freeze membership for the day. Exclude known pooled/protocol operators from this cohort while retaining them in the full population. Cross-exchange cohort exposure includes a wallet's legs only where it qualifies. Store rule and data revisions for reproducibility.
- **Comparable changes.** Show 4h and 8h deltas against the same verified universe. Give moves in long share in percentage points. Separate actual size changes at the prior price from mark/FX moves. Across a cohort rebalance, freeze comparison members at the earlier cutoff. For a rollup with unavailable prices or incomplete history, return a reason, affected coverage and a verified subtotal where appropriate.

**Reproducible example.** At $2,000/ETH, native long/short quantities of 60/60, 40/40 and 30/10 on the respective venues produce **$260k long, $220k short and +$40k net**. A qualifying subset with 36/9 ETH is **80% long**, versus 54.17% overall. Clicking that cohort must resolve to exactly $72k long and $18k short. Use these synthetic values in acceptance tests. [Metric fixtures](METRICS.md)

## 4. Monorepo and runtime

Use a private pnpm root, `apps/*` and `packages/*`, strict shared TypeScript config, workspace dependencies, root scripts and separate deployable processes. Both local reference projects, `~/node/pulse` and `~/moontography/dynamic-liquidity`, use this structure. Pulse supplies the API/workers separation. Dynamic Liquidity supplies the React/Vite, Fastify, Kysely/pg and viem precedents. Pin supported Node LTS and pnpm versions at bootstrap, commit the lockfile and use frozen-lockfile installs in CI.

```text
apps/
  web/          React + Vite, router, query cache, accessible charts and tables
  api/          Fastify read API, request schemas, snapshot-aware pagination
  workers/      Source readers, archive replay, projection, scheduling, ops CLI
packages/
  core/         Shared types, decimal and time conventions, API schemas, config
  db/           Kysely + pg, SQL migrations, projection queries, job leases
  adapters/     HyperCore, Lighter, GMX V1/V2 EVM and GMX Solana readers
  analytics/    Pure valuation, P&L, identity rollup and cohort calculations
docs/           Plan, evidence and product specifications
docker-compose.yml    Local PostgreSQL and Redis, optional local object store
pnpm-workspace.yaml   apps/* and packages/*
```

Use Node/TypeScript end to end. Each adapter can use a native codec, a venue binary or a batched Parquet reader as a subprocess when source formats warrant it. A Go service would need a measured throughput bottleneck to justify the extra operational boundary. Keep the browser on public read DTOs. Server-only packages own RPC, SQL and credentials.

**Data flow**

```text
Owned/provider nodes · protocol archives · market/FX feeds
             ↓
Archive objects + checksummed manifests and source cursors
             ↓
Bounded decoders → ordered account events, marks and identities
             ↓
PostgreSQL ledgers, position changes, checkpoints and reconciliation
             ↓
Hourly deployment cuts → certified snapshot → indexed read models
             ↓
Fastify + Redis cache → overview / wallet directory / wallet detail
```

Use S3-compatible storage for compressed input that must be retained for replay. Existing immutable archives can be referenced by digest when future access and retention are sufficient. PostgreSQL owns identities, ledgers, projections, job checkpoints and publication. Redis is disposable read caching. Start with PostgreSQL job leases and `FOR UPDATE SKIP LOCKED` to support idempotent retries and bounded concurrency. Keep ingestion, bulk backfill and publication in separate worker pools so a genesis replay cannot starve the hourly tail.

Provide root commands for local and operational workflows, including `pnpm dev`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm db:migrate`, `pnpm sources:probe`, `pnpm ingest:tail`, `pnpm ingest:backfill`, `pnpm reconcile` and `pnpm snapshot:publish`. Backfill and reconciliation take deployment and inclusive/exclusive cursor bounds. A dry run prints expected partitions and bytes. Compose plus deterministic offline fixtures must support the entire click-through locally without access to production nodes.

## 5. From source event to published hour

1. **Register and anchor.** Discover the complete deployment and instrument inventory, source retention and earliest known history. Store a genesis replay origin or authoritative checkpoint per scope. Seed current state at cursor `B` from a coherent full census. Apply only events after `B` on that branch. Independently backfill the pre-`B` interval to populate closed accounts and lifetime basis. Validate both paths at their overlap.
2. **Capture and normalize.** Track source cursor, canonical hash or partition digest, native event order, event and ingest time, schema version and raw reference. A match can produce two participant legs. A single GMX execution can emit multiple logs. Preserve native identity at each grain and map component signs explicitly. Write raw manifest → staging → validated rows and advance the checkpoint in the same database transaction as durable application. Unknown enum or shape goes to quarantine and blocks affected projections.
3. **Maintain state.** Project from ordered events into native position state changes, entry basis, ledger components and ownership evidence. Store mark/FX observations separately so an unchanged position is revalued each hour. Registries and venue-specific configs have effective intervals. Compare state to independent official/node censuses and OI by deployment/market. Keep a per-partition digest and a per-projection algorithm version.
4. **Choose the cut.** Schedule UTC hours. For cutoff `T`, require each deployment's finalized stream watermark past all events before `T`, plus a usable mark at that cutoff. Use a per-chain finality policy backed by the provider, including block hash ancestry, Lighter's committed/finalized evidence and Solana finalized slots. Persist an immutable mapping of `T` to each native cursor and mark source. Retain event order when several events share a timestamp. A latest-state HTTP response taken minutes later cannot reconstruct a historical cut.
5. **Reconcile and publish.** Stage all aggregates, cohort membership references, directory rows and quality results for a snapshot revision. Check the quality gates below. In one PostgreSQL transaction publish the immutable revision and replace the latest-certified pointer. Cache keys include snapshot ID, methodology and normalized filters. The web client polls a small manifest and adopts the newest certified revision on the overview. Set a proposed target of publishing within 15 minutes of the UTC hour, with a visible delay if source finality takes longer.
6. **Recover.** Retry 429s/timeouts with bounded exponential backoff, jitter and source-specific budgets. Resume archive jobs by manifest/cursor. A late file, source correction, upgraded decoder or reorg invalidates the earliest affected checkpoint. Roll back to a verified ancestor, replay forward and recompute dependent position/P&L/cohort/comparison windows. Lifetime metrics may need recomputation through the present. Publish a new revision and retain the superseded revision for pinned links and as-published views. Redis can be cleared without losing a cursor, state or snapshot.

## 6. Persistence and serving model

The following are logical tables. Start with native PostgreSQL range partitions on high-volume facts and explicit SQL indexes. Use integer base units or arbitrary-precision `numeric`, preserve raw scales and encode large integers/decimal USD as strings through JSON. UTC timestamps plus native cursors determine ordering. Avoid IEEE-754 arithmetic in ledger paths.

| Relation / grain | Required fields and constraints |
| --- | --- |
| `deployment`, `market_version`, `asset_mapping` | Unique venue/network/version/DEX or program, native market ID, valid range, kind, underlying, multiplier, quote, collateral, precision and status. Retain mapping revisions. |
| `trading_account`, `wallet`, `account_wallet_link` | Unique deployment/native ID, address namespace/bytes, role, link evidence and effective range. One primary rollup entity per account per cutoff. |
| `source_partition`, `source_event`, `job_checkpoint` | Source URI/digest, native range, branch/finality, event key, schema version, raw pointer, lease and applied cursor. An idempotency key must survive partitioning, source failover and archive/live overlap. |
| `execution_leg`, `pnl_entry` | Deployment/native execution + leg or component ID, account, market, signed quantities, event/cursor, currency/FX, fee inclusion, completeness. Unique canonical component identity. Index account/time and market/time. |
| `position_change`, `position_checkpoint`, `position_current` | Native account/position key and lifecycle, signed quantities, basis, native size, source cursor and effective interval. Preserve zero/close tombstones. Index account, market and cursor. |
| `market_observation` | Deployment/market, observation time/cursor, mark/oracle/FX, native OI side/unit, source and quality. Index market/time descending. |
| `snapshot`, `snapshot_source`, `coverage_interval`, `reconciliation` | UTC cutoff, revision, methodology, source cutoffs, latest pointer, metric-specific coverage/quality, deltas and control source. Unique published identity per cutoff/revision. |
| `cohort_membership`, `wallet_pnl_day` | Day, platform/entity, effective input cutoff, score/eligibility, method/revision. Prefix or daily component sums plus intraday ledger tails support exact rolling profit. |
| `exposure_hour`, `wallet_rank`, `wallet_exposure` | Precompute overview by common scope, member/all, venue and asset. Rank rows include snapshot, entity, period, profit, single-largest position, gross/net and sort tie ID. Keep sufficient per-account/market detail to reproduce every aggregation and contributor list. |

**Controlling growth.** Retain all available event history and hourly aggregate observations. Avoid materializing every inactive wallet × every hour × every filter. Keep native position change intervals and periodic checkpoints. Eagerly build latest and recent hourly rank/contributor indexes, checkpoint historical wallet earnings daily and compact superseded hot read indexes once equivalent historical reads are verified. Reconstruct cold cuts from checkpoints, mark partitions and immutable event/aggregation versions. Cache or materialize popular historical queries. Compaction must preserve full-range wallet charts, historical ranks, drilldowns and original published revisions. Provide a bounded background query job for costly historical rankings pinned to the same snapshot. Return job status and completed pages through the read API.

**Query patterns.** Index `(snapshot_id, window, sort_value, entity_id)` for frequent rank sorts with matching predicates and directions. Store supported scope keys explicitly. Use position/ledger facts or selected-scope projections for composite filters. Check query plans on representative volumes. Historical partial rollups report known subtotal and excluded/unvalued counts. Locks/leases expire safely, workers heartbeat during long jobs, and durable job uniqueness prevents duplicate publish. Enforce global event identity via an unpartitioned key registry or deterministic partition key compatible with PostgreSQL unique constraints.

## 7. Public API and UI contract

Version the read API under `/v1`. Requests accept a pinned snapshot or resolve the latest certified one. Responses include `snapshotId`, `asOf`, `publishedAt`, `methodologyVersion`, `coverage`, `appliedFilters`, data and pagination when applicable. Coverage includes per-metric status, participating/expected deployments, source cursors/timestamps, missing intervals and reasons. Distinguish `complete`, `partial`, `unavailable` and freshness separately. Preserve historical certification as the snapshot ages.

| Route | Contract |
| --- | --- |
| `GET /v1/snapshots/latest`, `/v1/coverage` | Latest certified ID, newest candidate, cadence, methodology and historical availability by source/metric |
| `GET /v1/overview`, `/v1/exposure/series` | Totals, cohort comparison, breadth and concentration. Series accepts from/to, interval, cohort and scope. Return actual bin resolution and gaps. |
| `GET /v1/markets`, `/v1/markets/:id`, `/v1/movers` | Native/normalized markets, venue/asset splits, price-versus-size changes and contribution URLs |
| `GET /v1/wallets` | Exact-ID search, venue/deployment, asset, role, cohort, open-only, P&L window and sortable ranks. Return matched/rankable/incomplete counts. |
| `GET /v1/contributors` | Selected metric and row grain, native legs or grouped wallets. Carries cohort, filter scope and both snapshots for change attribution. |
| `GET /v1/wallets/:id` and suffixes `/positions`, `/activity`, `/series`, plus `GET /v1/accounts/:id` | Linked venue accounts and source evidence, current/historical holdings, P&L components, source refs, status and full history. Direct native lookup also serves unlinked accounts. |
| `GET /v1/cohorts/:id`, `/v1/methodology`, `/v1/queries/:id` | Input rule, rank cutoff, eligible/member counts, measurement definitions, and pinned async read status/results |

For a historical losers screen, request `GET /v1/wallets?snapshot=S&venue=gmx&asset=ETH&sort=netRealizedPnlUsd&direction=asc&pnlWindow=30d&limit=50`. It returns the largest GMX ETH losses in the selected period and includes closed traders unless `openOnly=true`. Selecting an asset for a profit query filters the asset's P&L entries. Membership-only and position-only filters must declare their semantics. Support namespaced native identities by exact match and resolve ambiguous short IDs with choices.

Use validated allowlists for sorts and filters, keyset cursors tied to filter hash, sort tuple, revision and stable entity ID. Reject incompatible cursors and invalid time windows explicitly, return 404 for unknown IDs, and return an empty collection for a valid filter with no matches. Bound synchronous page size and chart point count, downsample explicitly and use a 202 query handle for expensive valid requests. An immutable snapshot can be served from Redis/CDN using ETags. Use short TTLs for the latest pointer, longer caches for pinned snapshots and coalesced cold requests. If Redis is unavailable use bounded PostgreSQL reads and backpressure. API, CLI and web share the same schema and metric implementation.

The overview's default is all venues/all traders, with the profitable-cohort panel beside it. All chart and table navigation keeps the same snapshot. The directory supports winners, losers, largest open leg, wallet gross and changes. Detail groups positions and executions by platform with native IDs, marks, P&L and provenance. Build to the fixture, visual layout and accessibility checks in [DASHBOARD.md](DASHBOARD.md).

## 8. Operating targets, cost and quality gates

**Capacity planning.** The two Lighter trade archives measured **122.89 GB compressed** through December 1, 2026. This excludes Hyperliquid, GMX, source nodes, expanded rows, indexes, replicas, backups and replay scratch space. Before choosing production sizes, benchmark an early day, an upgrade and a busy recent day per deployment. Estimate `backfill time = total native units / measured sustained units per second` at the assigned quota. Estimate disk from event count × measured row-plus-index bytes, plus checkpoints, read projections, retained revisions and WAL/backup overhead. Forecast monthly node/provider allocation, archive transfer/requests, storage, PostgreSQL, Redis, compute and CDN at measured traffic. Record P50/P95 rates and a headroom allowance. Keep enough independent throughput for live ingestion and catch-up. All-history availability and provider quotas drive schedule and spend. [Measured inputs](DATA-SOURCES.md)

**Production shape.** Serve static web assets via CDN. Run a stateless API, live readers and separately scalable backfill/projector workers. Keep PostgreSQL, Redis and credentials private. Use a read-only SQL role on the public serving path, validated queries and request/range/rate budgets. Cache only entitled public fields. Future premium reads get separate authorization and cache scope. Configure staging/prod endpoints, archive buckets, quotas, chain finality, mark age and cohort version per deployment. Log source IDs and watermarks, with credentials removed.

**Observability and recovery.** Track source tip versus finalized/applied tip, missing ranges, API quota/429s, archive arrival, native parse errors, tracked accounts, unpriced notional where estimable, stale marks, P&L eligibility, OI residuals, snapshot age and duration, API P95 and cache hit ratio. Page the operator on a missed hourly target or a census/reconciliation failure. Put the deployment and affected metric on the public coverage surface. Back up PostgreSQL with point-in-time recovery, version object manifests, and run a restore/replay exercise from a stored checkpoint. Roll out schema changes additively, shadow-run a new decoder or methodology against prior outputs, then atomically switch revisions.

| Gate | Acceptance |
| --- | --- |
| Event population | Continuous canonical native ranges or positive evidence of empty ranges, plus a census/verified origin. Every open position accounted for at checkpoint, including dormant and system accounts. No unexplained key mismatch. A good aggregate OI match alone cannot prove population coverage. |
| Valuation | All in-scope positions mapped and priced for a complete USD cell. Compare each book side in native size to aligned one-sided OI, and GMX sides to corresponding native controls. Compare native-size counts exactly where inputs permit. For rounded controls derive tolerances from declared precision and sample counts. Record absolute and relative residual and basis. Block unexplained residuals. |
| Attribution | Position legs sum exactly at stored precision from wallet detail → filtered list → aggregate. Verify hedge, mixed wallet, same index on two Lighter deployments, reused GMX position key and a vault depositor. Unknown links change counts and grouping only. |
| Profit and history | For each schema era reconcile opens, partial closes, flips, fees, funding/borrowing, rebates, liquidation/ADL and transfers to independent venue records where applicable. Include historical winners/losers now flat. Verify earliest known trades, history gaps and snapshot reconstruction at random past cuts. |
| Cohort | No lookahead. Cross-venue legs qualify independently, ties deterministic, missing inputs never become zero. Test midnight rebalance, late corrections and known all-history gaps. |
| Resilience | Replay duplicate/reordered events, a stale mark, missing archive day, reorg, provider timeout, worker crash midway and Redis loss. Repeating the same input yields the same snapshot checksum. An older certified cut stays readable while a newer one fails. |
| Serving | Proposed launch rehearsal targets are cached overview P95 ≤500 ms, indexed directory and wallet detail P95 ≤1 s at 50 concurrent readers, and hourly output within 15 minutes of cutoff in normal operation. Report cold historical query time separately. Load-test with production-scale representative data and mobile/desktop browser traces. |

## 9. Delivery sequence

Each milestone has an independently reviewable output. Work estimates should follow the first measured replay. A frontend agent can use deterministic fixtures while adapters qualify. The critical path is source completeness, replay and reconciliation.

| Milestone | Build output | Exit criterion |
| --- | --- | --- |
| 0 · Access and feasibility | Inventory supplied nodes, official archives, rights/terms, deployed versions, genesis dates, retention, mark/FX and funding sources. Produce a capability matrix, exception register, sample native fixtures and benchmark-based cost/runtime. | Document census, historical discovery, public presentation rights, P&L basis, finality and recovery path for every deployment. Identify the exact gap for any unresolved item. No implicit scope reductions. |
| 1 · Foundation and first vertical slice | Bootstrap pnpm workspaces, Compose, database migrations/leases, source manifests, API schemas and web routes. Implement one GMX V2 EVM market from raw logs through the overview and a wallet detail. | A clean checkout builds, replays offline fixtures and reproduces the same pinned numbers after a restart. The slice also reconciles a real market at a fixed archival block. |
| 2 · Population and current state | Implement HyperCore native/HIP-3, both Lighter networks, remaining GMX EVM chains, V1 and Solana adapters. Bootstrap independent full-state references, live tails and market controls. | Two consecutive hourly cuts per active deployment pass native census and valuation checks. One linked wallet and one unlinked native account are navigable. |
| 3 · Inception backfill and accounting | Inventory then replay all available historical partitions/blocks/slots, including closed accounts and old schemas. Build price/FX history, profit components, daily prefixes and versioned cohorts. | Match backfill to live at overlap, rebuild random historical cuts across eras and qualify earliest history and lifetime ranks per platform. Process all available history and itemize irretrievable gaps. |
| 4 · Product integration | Implement overview trends, cohort divergence, movers, venue/asset drilldowns, sortable wallet directory, historical lookups and native activity pages. Add revision-aware caches and URL state. | Every headline and sort can be reproduced from contributor rows. All design checks, mobile/keyboard paths and pinned deep links pass. |
| 5 · Public launch | Run shadow publication for seven days with operator review, resolve discrepancies, load-test, simulate feed loss and restore. Verify public data rights and attribution for selected feeds. | Owner can follow a real 4h/8h move to source records. Full coverage/history policy and quality gates pass. Publish the methodology and coverage page alongside the overview. |
| Later · Paid product | Prioritize saved wallet lists, cohort alerts or licensed exports based on public usage. Add identity, entitlements, metering and billing for the chosen feature. | A premium feature has its own access controls, data rights and measured cost to serve. |

**First implementation ticket.** Build `sources:probe` and a versioned deployment manifest. For each available node/provider, record the oldest usable range, a current finalized checkpoint, one historical closed account, one dormant open position, and one verifiable funding or fee record. Attach byte/rate measurements and source rights to the manifest. Pair that evidence with the small ETH fixture before building the production leaderboards.
