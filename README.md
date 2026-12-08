# Exposure Atlas

Exposure Atlas is an internal preview of the perpetual futures dashboard for Hyperliquid, Lighter and GMX. Start on the overview, select an exposure or a market move, then follow a contributor to its native trading account and positions. The three-venue fixture and the historical exchange data have separate entry points and never share an aggregate. The [build plan](docs/PLAN.md) defines the public product and its release criteria.

## Run the dashboard

Use the Node version in `.node-version` and pnpm 10.34.9. Run these commands from this directory.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the local dashboard](http://127.0.0.1:5173/). The web server proxies `/v1` to the Fastify API on port 4100. The default fixture runs offline after installation and has 169 hourly snapshots and 311 synthetic identities. Select ETH to see $2,000,000 long and $2,004,000 short. The example profitable cohort holds $240,000 long and $720,000 short. These numbers are deterministic fixtures.

For durable snapshots, start Docker and run the following commands.

```sh
cp -n .env.example .env
pnpm infra:up
pnpm db:migrate
pnpm db:seed
DASHBOARD_DATA_MODE=postgres pnpm dev
```

Stop an existing `pnpm dev` process before switching its configuration. PostgreSQL listens on `127.0.0.1:5449` and Redis on `127.0.0.1:6391`. Each publication is atomic. Re-running a seed or replay preserves existing identical revisions. Redis caches reads by source, revision and filters. The source of truth is PostgreSQL. `docker compose stop` stops the services and preserves the data.

## Explore actual exchange accounts

With local PostgreSQL running, the following commands download public Parquet archives, reconcile their native sizes and publish passing historical cuts. Omit `--publish` for a dry run. The Hyperliquid interval is UTC with an exclusive end. The short Lighter examples replay one genesis-day market. The [historical Lighter worker](packages/adapters/LIGHTER.md) also supports both networks, dated settlement listings and resumable multi-day runs.

```sh
pnpm replay:hyperliquid --market ETH --hour 2025-09-27T10:00:00Z --to 2025-09-27T19:00:00Z --publish
pnpm replay:lighter --network core --publish
pnpm replay:lighter --network robinhood --publish
DASHBOARD_DATA_MODE=postgres DASHBOARD_DATA_SOURCE=exchange pnpm dev
```

Open [source coverage and available snapshots](http://127.0.0.1:5173/coverage?view=latest). Select a market's UTC cutoff to open its overview. The hourly chart table links to earlier revisions and each wallet link preserves the selected snapshot. [Latest available](http://127.0.0.1:5173/?view=latest) opens the newest partial observation. The default overview requires a complete three-venue snapshot. To run both modes simultaneously, set `API_PORT=4110` on the second `pnpm dev` process and use the Vite URL it prints.

The [build and release status](docs/BUILD-STATUS.md) lists measured coverage, exact snapshot IDs, operating procedures and remaining launch criteria. A real three-venue BTC observation is available for June 26, 2026 at 23:00 UTC. On the local exchange server open the [historical cut](http://127.0.0.1:5174/?snapshot=combined-f084cb107b5dd877ad9df5c2dae91fe633c60b748905f41fa2353534f3709eef) or its [four-hour successor](http://127.0.0.1:5174/?snapshot=combined-b04e734c8c8451fd369efe46b3acdc0199eecd3c7f844bc3245a71c1b5591bf4). Pinned URLs require those revisions in the local database.

The exchange landing page also links to available historical research while full live coverage is pending. The 30-day BTC and ETH Hyperliquid ledger covers 121,226 native accounts through October 27, 2025. It supports both gain and loss sorting, including accounts that closed their positions. Wallet pages link the totals to 69,384,566 archived executions and funding entries. [Explore the observed USDC rankings](http://127.0.0.1:5174/wallets?snapshot=hl-activity-c790398d02e5be0f2f06e257af4b8935b62e9110068ce10a2b870c15173f7334&sort=observedGain)

### Reproduce a three-venue cut on a fresh database

Configure the local database URLs and server-side Alchemy key in the ignored root `.env`. These commands use the public archives and an Arbitrum archive node. `--publish` writes to local PostgreSQL.

```sh
pnpm replay:hyperliquid --market BTC --hour 2026-06-26T23:00:00Z --publish
pnpm replay:lighter:history --network robinhood --market BTC --from 2026-06-26 --through 2026-06-26 --publish
pnpm sources:gmx arbitrum --asset synthetic-btc --hour 2026-06-26T23:00:00Z --publish
pnpm snapshot:publish --hour 2026-06-26T23:00:00Z \
  --scope hyperliquid/core/BTC/perp --scope lighter/robinhood/BTC/perp \
  --scope gmx/v2/arbitrum/BTC/synthetic-btc-index --publish
```

The emitted combined snapshot ID binds the exact input revisions. A different historical Reader, transcript or correction can produce a different ID. Keep the ID printed by your run. The directory, contributors and wallet details preserve it as you navigate.

### Serve the built app

```sh
pnpm build
pnpm start
```

The built server defaults to PostgreSQL exchange data. Explicit environment settings take precedence. Open the API host and port printed at startup, normally `http://127.0.0.1:4100`. The landing page offers dated observations while the complete hourly publication is pending. Use `/?view=latest` to open the most recent partial observation. `API_PORT` and `API_HOST` control the listening address.

| Capability | Entry points |
| --- | --- |
| Data acquisition | `sources:alchemy`, `sources:inventory`, `sources:gmx`, `sources:gmx:interest`, `sources:gmx:ledger`, `sources:gmx:solana-marks`, `sources:lighter:owners`, `sources:lighter:markets`, `replay:hyperliquid`, `replay:lighter:history` |
| P&L and cohorts | `replay:hl-profit`, `replay:hl-warmup`, `validate:hl-cohort` and `activity:index`. [Profit and holdout guide](packages/adapters/HL-PROFIT.md) |
| Publication and operations | `ingest:tail`, `ingest:backfill`, `ingest:status`, `snapshot:publish`, `snapshot:verify`, `db:project`, `db:restore-check` and `release:shadow` |
| Archive recovery | `pnpm lake:restore --sha256 <digest> --ext parquet --root <destination>`. `LAKE_S3_BUCKET` enables replication. The optional local S3 service is bound to loopback port 9049. |

## API

The Fastify API serves overview and history, markets and movers, wallet rankings, per-wallet positions, hourly history and paginated trade/funding events, native account lookup, per-venue cohorts, the Hyperliquid track record, source coverage and methodology. Start at `GET /v1/overview`, `/v1/wallets`, `/v1/markets` or `/v1/coverage`. Filtering supports venue, deployment, asset, asset class, side and cohort where relevant. Rankings accept gross exposure, net exposure, largest position, profit and loss, including flat wallets when P&L is available. The UI offers 7d, 30d, 90d and all-history profit windows. The API returns null when evidence is unavailable. Decimal position amounts are strings. An unpinned overview checks for updates every minute.

## Verification

```sh
pnpm lint
pnpm test
pnpm build
pnpm test:storage
docker compose --profile lake up -d object-store
pnpm test:replica
pnpm test:browser
```

The storage suite uses isolated PostgreSQL schemas and Redis cache keys. The fixture browser check uses Chrome. With the documented historical scopes in PostgreSQL, `pnpm test:exchange --url http://127.0.0.1:5174` also verifies live HTTP reads, observed gain and loss rankings, exact account cash flows, hourly comparisons and real market drilldowns on desktop and mobile. Use `CHROME_PATH`, `SMOKE_URL` or `SCREENSHOT_DIR` to override defaults. `pnpm bench` and `pnpm snapshot:verify` target a running exchange API. [Source-use decisions](docs/SOURCE-RIGHTS.md) · [Measured release status](docs/BUILD-STATUS.md) · [Product plan](docs/PLAN.md)
