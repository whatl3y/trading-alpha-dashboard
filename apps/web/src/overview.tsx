import { assetClasses, venueNames } from '@exposure/core'
import {
  type Directory,
  type Exposure,
  type Overview as OverviewData,
  type SnapshotScope,
  type Venue,
} from '@exposure/core'
import { MarketMovers } from './movers'
import { HistoryChart } from './chart'
import {
  Icon,
  Link,
  RequestState,
  Select,
  Title,
  utc,
  VenueName,
  commonKeys,
  money,
  percent,
  projectQuery,
  push,
  scopeKeys,
  urlFor,
  useData,
  type IconName,
} from './ui'
import { WalletTable, venueOptions } from './wallets'

const cards: {
  label: string
  field: keyof Pick<Exposure, 'grossUsd' | 'longUsd' | 'shortUsd' | 'netUsd'>
  icon: IconName
  tone: string
  side: string | null
}[] = [
  { label: 'Gross exposure', field: 'grossUsd', icon: 'layers', tone: 'neutral', side: null },
  { label: 'Long exposure', field: 'longUsd', icon: 'up', tone: 'long', side: 'long' },
  { label: 'Short exposure', field: 'shortUsd', icon: 'down', tone: 'short', side: 'short' },
  { label: 'Net exposure', field: 'netUsd', icon: 'net', tone: 'violet', side: null },
]
function VenuePanel({ data, query }: { data: OverviewData; query: URLSearchParams }) {
  const basis = Number(data.totals.grossUsd)
  const venues = data.venues
  const share = (v: (typeof venues)[number]) => (basis ? Number(v.grossUsd) / basis : 0)
  return (
    <section className="panel venue-panel">
      <div className="section-head">
        <div className="panel-title">
          <span className="panel-symbol">
            <Icon name="globe" />
          </span>
          <h2>Venue breakdown</h2>
        </div>
      </div>
      <div className="venue-panel-body">
        <div className="allocation-legend">
          <span>Share of gross exposure</span>
          <strong>
            {data.venues.length} venue{data.venues.length === 1 ? '' : 's'}
          </strong>
        </div>
        <div className="venue-allocation" aria-label="Venue shares of gross exposure">
          {venues.map((v) => (
            <i key={v.venue} className={v.venue} style={{ width: share(v) * 100 + '%' }} />
          ))}
        </div>
        <div className="venues-list">
          {venues.map((v) => (
            <Link
              className="venue-item"
              key={v.venue}
              href={urlFor('/wallets', projectQuery(query, scopeKeys), { venue: v.venue, sort: 'gross' })}
            >
              <VenueName venue={v.venue} />
              <div>
                <b className="num">{money(v.grossUsd, true)}</b>
                <small>
                  {percent(share(v))} of gross · {percent(v.longShare)} long
                </small>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  )
}
function CohortBar({
  label,
  share,
  value,
  link,
  other = false,
}: {
  label: string
  share: number | null
  value: string
  link: string
  other?: boolean
}) {
  return (
    <Link className="cohort-bar" href={link}>
      <div>
        <span className="bar-label">{label}</span>
        <b>{percent(share)} long</b>
      </div>
      <div className={'split-bar ' + (share === null ? 'unvalued' : other ? 'other' : '')}>
        <i style={{ width: (share ?? 0) * 100 + '%' }} />
      </div>
      <small>{money(value, true, true)} net</small>
    </Link>
  )
}

function HistoricalPreview() {
  const catalog = useData<{ scopes: SnapshotScope[] }>('/v1/snapshots/scopes', 60000)
  const recent = (catalog.data?.scopes ?? [])
    .map((s) => s.latest)
    .filter((s) => s.source === 'exchange')
    .sort((a, b) => b.asOf.localeCompare(a.asOf) || b.publishedAt.localeCompare(a.publishedAt))
  const combined = recent.find((s) => s.sourceCuts && s.venues.length === 3)
  const ledger = recent.find((s) => s.observedCashflows)
  const newest = recent[0]
  const scopeNames: Record<string, string> = {
    'gmx/v2/arbitrum/BTC/synthetic-btc-index': 'GMX · Arbitrum BTC index',
    'hyperliquid/core/BTC/perp': 'Hyperliquid · HyperCore BTC perpetual',
    'lighter/robinhood/BTC/perp': 'Lighter · Robinhood Chain BTC perpetual',
  }
  const book = useData<OverviewData>(
    combined ? urlFor('/v1/overview', undefined, { snapshot: combined.id }) : null,
  )
  return (
    <>
      <div className="scope-notice" role="status">
        A complete hourly snapshot across all three exchanges is pending.
      </div>
      {!catalog.data ? (
        <RequestState error={catalog.error} retry={catalog.retry} />
      ) : (
        <div className="historical-previews">
          {combined && (
            <section className="panel">
              <div className="section-head">
                <h2>Historical three-venue exposure</h2>
              </div>
              <div className="preview-content">
                <p>{utc(combined.asOf)} · Partial coverage</p>
                <ul>
                  {combined.sourceCuts?.map((c) => (
                    <li key={c.scope} title={c.scope}>
                      {scopeNames[c.scope] ?? c.scope}
                    </li>
                  ))}
                </ul>
                {book.data && (
                  <div className="preview-amounts">
                    <span>
                      Long <b>{money(book.data.totals.longUsd)}</b>
                    </span>
                    <span>
                      Short <b>{money(book.data.totals.shortUsd)}</b>
                    </span>
                  </div>
                )}
                <Link className="control" href={urlFor('/', undefined, { snapshot: combined.id })}>
                  Explore historical exposure
                </Link>
              </div>
            </section>
          )}
          {ledger?.observedCashflows && (
            <section className="panel">
              <div className="section-head">
                <h2>Historical wallet rankings</h2>
              </div>
              <div className="preview-content">
                <p>
                  Hyperliquid · {ledger.observedCashflows.assets.join(' and ')} ·{' '}
                  {ledger.observedCashflows.currency}
                </p>
                <p>
                  {ledger.observedCashflows.from.slice(0, 10)} through{' '}
                  {new Date(Date.parse(ledger.observedCashflows.until) - 1).toISOString().slice(0, 10)} UTC
                </p>
                <p>
                  Rank accounts by archived trade P&amp;L after fees and funding. Accounts with unresolved
                  cash flows are excluded.
                </p>
                <Link
                  className="control"
                  href={urlFor('/wallets', undefined, { snapshot: ledger.id, sort: 'observedGain' })}
                >
                  Explore wallet rankings
                </Link>
              </div>
            </section>
          )}
          {newest && newest.id !== combined?.id && newest.id !== ledger?.id && (
            <Link className="text-link" href={urlFor('/', undefined, { snapshot: newest.id })}>
              Latest venue observation · {newest.venues.map((v) => venueNames[v]).join(', ')} ·{' '}
              {utc(newest.asOf)}
            </Link>
          )}
          <Link className="text-link" href="/coverage?view=latest">
            Browse source coverage and available hours
          </Link>
        </div>
      )}
    </>
  )
}

export function MarketOverview({ location }: { location: URL }) {
  const q = projectQuery(location.searchParams, commonKeys)
  const result = useData<OverviewData>(urlFor('/v1/overview', q), q.has('snapshot') ? 0 : 60000)
  const data = result.data
  const pinned = new URLSearchParams(q)
  if (data) pinned.set('snapshot', data.snapshot.id)
  const walletParams = projectQuery(pinned, scopeKeys)
  const walletResult = useData<Directory>(
    data ? urlFor('/v1/wallets', walletParams, { sort: 'gross', limit: '5' }) : null,
  )
  const compare = q.get('compare') || '4h',
    range = q.get('range') || '24h'
  const set = (key: string, value: string | null) => push(urlFor('/', q, { [key]: value }))
  return (
    <>
      <Title
        title="Market overview"
        text="Perpetual futures positioning across venues."
        controls={
          <div className="title-controls">
            <Select
              label="Venue filter"
              value={q.get('venue') || ''}
              options={venueOptions}
              icon="globe"
              onChange={(v) => set('venue', v || null)}
            />
            <Select
              label="Asset class"
              value={q.get('assetClass') || ''}
              options={[
                { value: '', label: 'All classes' },
                ...assetClasses.map((c) => ({ value: c, label: c })),
              ]}
              onChange={(v) => set('assetClass', v || null)}
            />
            <Select
              label="Asset filter"
              value={q.get('asset') || ''}
              options={[
                { value: '', label: 'All assets' },
                ...Array.from(
                  new Set([...(data?.assets ?? []), ...(q.get('asset') ? [q.get('asset')!] : [])]),
                ).map((s) => ({ value: s, label: s })),
              ]}
              icon="layers"
              onChange={(v) => set('asset', v || null)}
            />
          </div>
        }
      />
      {['side', 'cohort'].some((key) => q.has(key)) && (
        <div className="scope-badges">
          {['side', 'cohort']
            .filter((key) => q.has(key))
            .map((key) => (
              <Link className="filter-chip" key={key} href={urlFor('/', pinned, { [key]: null })}>
                {key === 'side' ? 'Side' : 'Cohort'} · {q.get(key)} <Icon name="close" size={13} />
              </Link>
            ))}
        </div>
      )}
      {!data ? (
        <>
          {result.error?.startsWith('No complete snapshot') && !q.has('snapshot') ? (
            <HistoricalPreview />
          ) : (
            <RequestState error={result.error} retry={result.retry} />
          )}
          {result.error &&
            !result.error.startsWith('No complete snapshot') &&
            !q.has('snapshot') &&
            q.get('view') !== 'latest' && (
              <div className="view-fallback">
                <Link className="control" href={urlFor('/', q, { view: 'latest' })}>
                  Open latest available snapshot
                </Link>
              </div>
            )}
        </>
      ) : (
        <>
          {data.snapshot.gmxExecutionWindow?.exampleWallet && (
            <div className="scope-notice">
              <span>
                GMX recorded {data.snapshot.gmxExecutionWindow.events} position changes across{' '}
                {data.snapshot.gmxExecutionWindow.traderCount} accounts in the priced markets this hour.
              </span>
              <Link
                className="text-link"
                href={urlFor('/wallets/' + data.snapshot.gmxExecutionWindow.exampleWallet, undefined, {
                  snapshot: data.snapshot.id,
                })}
              >
                Inspect wallet executions
              </Link>
            </div>
          )}
          <div className="metrics-toolbar">
            <div className="panel-title">
              <span className="section-dot" />
              <h2>Exposure snapshot</h2>
            </div>
            <div className="compare">
              <span>Compare</span>
              <div className="segment">
                {['1h', '4h', '8h', '24h', '7d'].map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={compare === v}
                    onClick={() => set('compare', v)}
                  >
                    {v.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="metrics">
            {cards.map((c) => (
              <Link
                key={c.field}
                className={'metric panel ' + c.tone}
                href={urlFor('/wallets', walletParams, {
                  side: c.side,
                  sort: c.field === 'netUsd' ? 'net' : 'gross',
                })}
              >
                <div className="metric-name">
                  <span>{c.label}</span>
                  <span className="metric-symbol">
                    <Icon name={c.icon} size={17} />
                  </span>
                </div>
                <div
                  className="metric-value"
                  title={money(data.totals[c.field], false, c.field === 'netUsd')}
                >
                  {money(data.totals[c.field], true, c.field === 'netUsd')}
                </div>
                <div className="metric-foot">
                  {data.change ? (
                    <>
                      <span className="delta">{money(data.change[c.field], true, true)}</span> vs{' '}
                      {data.change.hours}h ago
                    </>
                  ) : (
                    <span>Comparison unavailable</span>
                  )}
                </div>
              </Link>
            ))}
          </div>
          <div className="main-grid">
            <HistoryChart
              series={data.series}
              range={range}
              onRange={(v) => set('range', v)}
              hrefForSnapshot={(id) => urlFor('/', q, { snapshot: id })}
            />
            <VenuePanel data={data} query={pinned} />
          </div>
          <MarketMovers
            rows={data.movers}
            hours={data.change?.hours ?? (compare === '7d' ? 168 : parseInt(compare))}
            query={pinned}
          />
          <div className="two-col analytics-panels">
            <section className="panel cohort-panel">
              <div className="section-head">
                <div className="panel-title">
                  <span className="panel-symbol">
                    <Icon name="users" />
                  </span>
                  <h2>Profitable trader positioning</h2>
                </div>
                {data.cohort && (
                  <Link
                    className="text-link"
                    href={urlFor('/wallets', walletParams, { cohort: 'members', sort: 'profit' })}
                  >
                    View traders
                  </Link>
                )}
              </div>
              {data.cohort === null ? (
                <p className="panel-copy">
                  Cohort data is unavailable for this source. Realized profit history is required to qualify
                  traders.
                </p>
              ) : (
                <>
                  <div className="cohort-body">
                    <CohortBar
                      label="Top profitable traders"
                      share={data.cohort.members.longShare}
                      value={data.cohort.members.netUsd}
                      link={urlFor('/wallets', walletParams, { cohort: 'members' })}
                    />
                    <CohortBar
                      other
                      label="Everyone else"
                      share={data.cohort.others.longShare}
                      value={data.cohort.others.netUsd}
                      link={urlFor('/wallets', walletParams, { cohort: 'others' })}
                    />
                  </div>
                  <div className="card-note">
                    <i className="swatch long" />
                    Long <i className="swatch short" />
                    Short{' '}
                    <span>
                      {data.cohort.openMemberCount} of {data.cohort.memberCount} members hold positions
                    </span>
                  </div>
                </>
              )}
            </section>
            <section className="panel breadth-panel">
              <div className="section-head">
                <div className="panel-title">
                  <span className="panel-symbol">
                    <Icon name="chart" />
                  </span>
                  <h2>Wallet breadth</h2>
                </div>
              </div>
              <div className="breadth-body">
                {[
                  ['Net long', data.breadth.long, 'long'],
                  ['Net short', data.breadth.short, 'short'],
                  ['Flat / hedged', data.breadth.flat, 'flat'],
                ].map(([label, count, tone]) => (
                  <div key={label} className={'breadth-stat ' + tone}>
                    <span>
                      <i />
                      {label}
                    </span>
                    <b className="num">{count.toLocaleString()}</b>
                  </div>
                ))}
              </div>
              <div className="card-note top-ten">
                <span>Top 10 wallets’ share of gross</span>
                <strong>{percent(data.breadth.topTenShare)}</strong>
              </div>
            </section>
          </div>
          <section className="panel leaders">
            <div className="section-head">
              <div className="panel-title">
                <span className="panel-symbol">
                  <Icon name="wallet" />
                </span>
                <h2>Largest wallets</h2>
              </div>
              <Link className="text-link" href={urlFor('/wallets', walletParams, { sort: 'gross' })}>
                View all wallets
              </Link>
            </div>
            {walletResult.data ? (
              <WalletTable query={pinned} rows={walletResult.data.wallets} />
            ) : (
              <RequestState error={walletResult.error} retry={walletResult.retry} />
            )}
          </section>
        </>
      )}
    </>
  )
}

export function Coverage({ location }: { location: URL }) {
  const q = projectQuery(location.searchParams, ['snapshot', 'view'])
  const result = useData<{
    snapshot: OverviewData['snapshot']
    sources: { venue: Venue; status: 'included' | 'missing' }[]
  }>(urlFor('/v1/coverage', q))
  const archive = useData<{ scopes: SnapshotScope[] }>('/v1/snapshots/scopes')
  const data = result.data
  return (
    <>
      <Title
        title="Source coverage"
        text="Deployment availability for the selected snapshot."
        controls={
          <div className="title-controls">
            <Link className="control" href="/?view=complete">
              Latest complete
            </Link>
            <Link className="control" href="/?view=latest">
              Latest available
            </Link>
          </div>
        }
      />
      {!data ? (
        <RequestState error={result.error} retry={result.retry} />
      ) : (
        <section className="panel coverage">
          <div className="section-head">
            <div className="panel-title">
              <Icon name="shield" />
              <h2>Snapshot coverage</h2>
            </div>
            <span className="count">{data.snapshot.coverage}</span>
          </div>
          <div className="coverage-meta">
            <dl>
              <dt>Snapshot</dt>
              <dd className="mono">{data.snapshot.id}</dd>
              <dt>Source</dt>
              <dd>{data.snapshot.source === 'fixture' ? 'Deterministic fixture' : 'Exchange data'}</dd>
              <dt>State</dt>
              <dd>{data.snapshot.state}</dd>
              <dt>Published</dt>
              <dd>{data.snapshot.publishedAt}</dd>
              <dt>Data cutoff</dt>
              <dd>{data.snapshot.asOf}</dd>
            </dl>
          </div>
          <table>
            <thead>
              <tr>
                <th>Venue</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.sources.map((s) => (
                <tr key={s.venue}>
                  <td>
                    <VenueName venue={s.venue} />
                  </td>
                  <td>{s.status === 'included' ? 'Included' : 'Missing'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.snapshot.sourceCuts && (
            <div className="provenance">
              <h3>Contributing source snapshots</h3>
              <ul>
                {data.snapshot.sourceCuts.map((c) => (
                  <li key={c.snapshotId}>
                    <Link className="text-link" href={urlFor('/', undefined, { snapshot: c.snapshotId })}>
                      {c.scope}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.snapshot.limitations?.map((v) => (
            <p className="panel-copy" key={v}>
              {v}
            </p>
          ))}
          {Boolean(data.snapshot.inputs?.length) && (
            <details className="provenance">
              <summary>Source archives and SHA-256 checksums</summary>
              <dl>
                {data.snapshot.inputs?.map((input) => (
                  <div key={input.uri}>
                    <dt>{input.uri}</dt>
                    <dd>{input.sha256}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {data.snapshot.source === 'fixture' && (
            <p className="panel-copy">
              These records are synthetic. Coverage reports which venues contribute to this local snapshot.
            </p>
          )}
        </section>
      )}
      {archive.data && archive.data.scopes.length > 0 && (
        <section className="panel available-snapshots">
          <div className="section-head">
            <h2>Available snapshots</h2>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Market coverage</th>
                  <th>Hourly snapshots</th>
                  <th>Latest cutoff (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {archive.data.scopes.map((scope) => (
                  <tr key={scope.key}>
                    <td>
                      {scope.latest.sourceCuts
                        ? scope.latest.sourceCuts.map((c) => c.scope).join(' + ')
                        : scope.key === 'all'
                          ? 'All venues'
                          : scope.key.split('/').join(' / ')}
                    </td>
                    <td>{scope.hours}</td>
                    <td>
                      <Link
                        className="text-link"
                        href={urlFor('/', undefined, { snapshot: scope.latest.id })}
                      >
                        {utc(scope.latest.asOf)}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  )
}
export function Methodology() {
  const rows = [
    [
      'Long and short exposure',
      'Each open perpetual position is valued at the market mark. Positive position sizes contribute to long exposure. Negative sizes contribute their absolute value to short exposure.',
    ],
    [
      'Gross and net exposure',
      'Gross adds the long and short amounts. Net subtracts short from long. The gross figure counts both counterparties on a matched order book.',
    ],
    [
      'Top profitable traders',
      'The target cohort ranks wallets by their preceding 30 complete UTC days of net realized trading profit on each venue. Membership qualifies a wallet’s positions only on that venue. The fixture supplies example memberships for inspecting the workflow.',
    ],
    [
      'Wallet breadth',
      'Each wallet appears once in the selected scope and is classified by its net exposure. Concentration is the top ten wallets’ combined share of gross.',
    ],
    [
      'Wallet profit',
      'Realized profit is a separate measure from the unrealized result on open positions. A missing profit value is shown as an em dash. The directory includes wallets that have closed their positions.',
    ],
    [
      'Historical comparisons',
      'Each change compares two hourly cuts from the same scope. The chart uses the actual timestamp of each observation and leaves gaps between missing hours.',
    ],
  ]
  return (
    <>
      <Title title="Methodology" text="Definitions used throughout Exposure Atlas." />
      <section className="panel definitions">
        {rows.map(([t, d]) => (
          <article key={t}>
            <h2>{t}</h2>
            <p>{d}</p>
          </article>
        ))}
      </section>
    </>
  )
}
