import { WalletActivity, WalletHistory } from './research'
import { useState } from 'react'
import {
  venues,
  venueNames,
  type Directory,
  type SnapshotMeta,
  type WalletDetail,
  type WalletRow,
  type WalletSort,
} from '@exposure/core'
import {
  Icon,
  Link,
  RequestState,
  Select,
  Title,
  VenueMark,
  VenueName,
  commonKeys,
  money,
  percent,
  price,
  projectQuery,
  push,
  scopeKeys,
  shortAddress,
  urlFor,
  useData,
} from './ui'

export const venueOptions = [
  { value: '', label: 'All venues' },
  ...venues.map((v) => ({ value: v, label: venueNames[v] })),
]
const sortOptions: { value: WalletSort; label: string }[] = [
  { value: 'gross', label: 'Gross exposure' },
  { value: 'profit', label: 'Biggest profits' },
  { value: 'loss', label: 'Biggest losses' },
  { value: 'largest', label: 'Largest position' },
  { value: 'net', label: 'Net exposure' },
]
function usdc(value: string | null | undefined) {
  return value == null ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })
}
function observedSort(sort: string | null) {
  return sort === 'observedGain' || sort === 'observedLoss'
}
function Seed({ address }: { address: string }) {
  const hex = address.replace(/^0x/, '')
  let hash = 0
  for (const character of hex) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  const hue = hash % 360
  return (
    <span
      aria-hidden="true"
      className="seed"
      style={{ background: `hsl(${hue} 26% 91%)`, color: `hsl(${hue} 25% 35%)` }}
    >
      <svg viewBox="0 0 15 15">
        {Array.from({ length: 15 }, (_, i) =>
          (hash >> ((i + 1) % 27)) & 1 || i === 1 ? (
            <g key={i}>
              <rect x={Math.floor(i / 5) * 3} y={(i % 5) * 3} width="3" height="3" />
              <rect x={12 - Math.floor(i / 5) * 3} y={(i % 5) * 3} width="3" height="3" />
            </g>
          ) : null,
        )}
      </svg>
    </span>
  )
}

export function WalletTable({
  rows,
  query,
  detailed = false,
  empty = 'No wallets match these filters.',
}: {
  rows: WalletRow[]
  query: URLSearchParams
  detailed?: boolean
  empty?: string
}) {
  const observed = observedSort(query.get('sort'))
  function earnings(row: WalletRow) {
    return observed
      ? (row.reportedNetUsdc ?? null)
      : row.netRealizedUsd === undefined
        ? row.netRealized30dUsd
        : row.netRealizedUsd
  }
  if (!rows.length)
    return (
      <div className="empty">
        <Icon name="search" size={23} />
        <h3>No matching wallets</h3>
        <p>{empty}</p>
      </div>
    )
  return (
    <div className="table-scroll">
      <table className="wallet-table">
        <thead>
          <tr>
            <th>Wallet</th>
            <th>Venue</th>
            <th className="align-r">Gross exposure</th>
            {detailed && (
              <>
                <th className="align-r">Long</th>
                <th className="align-r">Short</th>
                <th className="align-r">Net</th>
              </>
            )}
            <th className="align-r">
              {observed ? '30d net flow (USDC)' : (query.get('pnlWindow') ?? '30d') + ' realized P&L'}
            </th>
            <th className="align-r">Largest position</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link
                  className="wallet-link"
                  href={urlFor(
                    '/wallets/' + encodeURIComponent(row.id),
                    projectQuery(query, [...commonKeys, 'pnlWindow']),
                  )}
                >
                  <Seed address={row.address} />
                  <span>
                    <b>{row.label || shortAddress(row.address)}</b>
                    {row.label && <small className="mono">{shortAddress(row.address)}</small>}
                  </span>
                </Link>
              </td>
              <td>
                <span className="inline-venues">
                  {row.venues.length === 0
                    ? '—'
                    : row.venues.map((v) => (
                        <Link
                          key={v}
                          title={venueNames[v]}
                          aria-label={'View ' + venueNames[v] + ' account for ' + (row.label || row.address)}
                          href={urlFor(
                            '/wallets/' + encodeURIComponent(row.id),
                            projectQuery(query, [...commonKeys, 'pnlWindow']),
                            { venue: v },
                          )}
                        >
                          <VenueMark venue={v} />
                        </Link>
                      ))}
                </span>
              </td>
              <td className="num align-r">{money(row.grossUsd)}</td>
              {detailed && (
                <>
                  <td className="num align-r">{money(row.longUsd)}</td>
                  <td className="num align-r">{money(row.shortUsd)}</td>
                  <td className="num align-r">{money(row.netUsd, false, true)}</td>
                </>
              )}
              <td
                className={`num align-r ${earnings(row) === null ? 'muted' : Number(earnings(row)) >= 0 ? 'gain' : 'loss'}`}
                title={earnings(row) ?? undefined}
              >
                {observed ? usdc(earnings(row)) : money(earnings(row), false, true)}
              </td>
              <td className="num align-r">{money(row.largestUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
export function WalletDirectory({ location, snapshot }: { location: URL; snapshot: SnapshotMeta | null }) {
  const q = location.searchParams
  const apiParams = projectQuery(q, [...scopeKeys, 'pnlWindow', 'sort', 'cursor', 'q', 'openOnly'])
  apiParams.set('limit', '20')
  const result = useData<Directory>(urlFor('/v1/wallets', apiParams))
  const selected = result.data?.snapshot ?? snapshot
  const pin = new URLSearchParams(q)
  if (selected) pin.set('snapshot', selected.id)
  const scopeLink = (changes: Record<string, string | null>) =>
    urlFor('/wallets', pin, { cursor: null, ...changes })
  const scopeBadges = [
    ['marketId', 'Native market'],
    ['asset', 'Asset'],
    ['side', 'Side'],
    ['cohort', 'Cohort'],
    ['q', 'Search'],
  ].filter(([key]) => q.has(key))
  return (
    <>
      <Title title="Wallet explorer" text="Find the accounts behind the market’s exposure." />
      <section className="panel directory">
        <div className="section-head">
          <div className="panel-title">
            <span className="panel-symbol">
              <Icon name="wallet" />
            </span>
            <h2>Trading wallets</h2>
          </div>
          {result.data && <span className="count">{result.data.total.toLocaleString()} matching</span>}
        </div>
        <div className="directory-tools">
          <form
            className="search-box directory-search"
            key={q.get('q') || ''}
            onSubmit={(e) => {
              e.preventDefault()
              const s = String(new FormData(e.currentTarget).get('q') || '').trim()
              push(scopeLink({ q: s || null }))
            }}
          >
            <Icon name="search" size={17} />
            <input
              aria-label="Search wallet directory"
              name="q"
              defaultValue={q.get('q') || ''}
              placeholder="Search wallet or account"
            />
            <button className="icon-btn" type="submit" aria-label="Apply wallet search">
              <Icon name="chevronRight" size={15} />
            </button>
          </form>
          <Select
            label="Wallet venue"
            value={q.get('venue') || ''}
            options={venueOptions}
            onChange={(v) => push(scopeLink({ venue: v || null }))}
            icon="globe"
          />
          <Select
            label="Sort wallets"
            value={q.get('sort') || 'gross'}
            options={[
              ...sortOptions,
              ...(selected?.observedCashflows
                ? [
                    { value: 'observedGain', label: 'Largest observed USDC gains' },
                    { value: 'observedLoss', label: 'Largest observed USDC losses' },
                  ]
                : []),
              { value: 'changes', label: 'Biggest position changes' },
            ]}
            onChange={(v) =>
              push(
                v === 'changes'
                  ? urlFor('/contributors', projectQuery(pin, [...scopeKeys, 'compare']))
                  : scopeLink({ sort: v, ...(observedSort(v) ? { pnlWindow: '30d' } : {}) }),
              )
            }
            icon="filter"
          />
          <Select
            label="Profit window"
            value={q.get('pnlWindow') || '30d'}
            options={['7d', '30d', '90d', 'all'].map((v) => ({
              value: v,
              label: v === 'all' ? 'All history' : v + ' profit',
            }))}
            onChange={(v) =>
              push(
                scopeLink({
                  pnlWindow: v,
                  ...(observedSort(q.get('sort')) && v !== '30d' ? { sort: 'profit' } : {}),
                }),
              )
            }
          />
          <label className="check-label">
            <input
              type="checkbox"
              checked={q.get('openOnly') === 'true'}
              onChange={(e) => push(scopeLink({ openOnly: e.target.checked ? 'true' : null }))}
            />
            Open positions only
          </label>
        </div>
        {observedSort(q.get('sort')) && selected?.observedCashflows && (
          <p className="panel-copy">
            Observed {selected.observedCashflows.assets.join(' and ')} cash flows in USDC over 30 days ending{' '}
            {selected.asOf.slice(0, 10)}. The ledger sums closed trade P&amp;L and funding less fees. Accounts
            with unresolved legs are excluded from this ranking.
          </p>
        )}
        {scopeBadges.length > 0 && (
          <div className="scope-badges">
            {scopeBadges.map(([key, label]) => (
              <Link className="filter-chip" key={key} href={scopeLink({ [key]: null })}>
                {label} · {q.get(key)} <Icon name="close" size={13} />
              </Link>
            ))}
          </div>
        )}
        {result.data ? (
          <>
            <WalletTable rows={result.data.wallets} query={pin} detailed />
            <div className="table-foot">
              <span>
                {result.data.wallets.length} wallets on this page
                {result.data.matched !== undefined &&
                  ` · ${result.data.rankable} of ${result.data.matched} with ${observedSort(q.get('sort')) ? 'complete observed flows' : 'comparable profit'}`}
              </span>
              <div>
                {q.has('cursor') && (
                  <Link className="text-link" href={scopeLink({ cursor: null })}>
                    First page
                  </Link>
                )}
                {result.data.nextCursor && (
                  <Link
                    className="control small"
                    href={urlFor('/wallets', pin, { cursor: result.data.nextCursor })}
                  >
                    Next page
                  </Link>
                )}
              </div>
            </div>
          </>
        ) : (
          <RequestState error={result.error} retry={result.retry} />
        )}
      </section>
    </>
  )
}

export function WalletPage({ id, location }: { id: string; location: URL }) {
  const params = projectQuery(location.searchParams, [...scopeKeys, 'pnlWindow'])
  const result = useData<WalletDetail>(urlFor('/v1/wallets/' + encodeURIComponent(id), params))
  const [copied, setCopied] = useState(false)
  if (!result.data)
    return (
      <>
        <Link className="back" href={urlFor('/wallets', params)}>
          <Icon name="back" size={16} />
          Wallet explorer
        </Link>
        <RequestState error={result.error} retry={result.retry} />
      </>
    )
  const { wallet: w, positions, profits, snapshot } = result.data
  const executions = result.data.gmxExecutions ?? []
  params.set('snapshot', snapshot.id)
  const filtered = ['venue', 'asset', 'assetClass', 'deployment', 'marketId', 'side', 'cohort'].some((key) =>
    params.has(key),
  )
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(w.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <>
      <Link className="back" href={urlFor('/wallets', params)}>
        <Icon name="back" size={16} />
        Wallet explorer
      </Link>
      <div className="detail-title">
        <Seed address={w.address} />
        <div>
          <h1>{w.label || shortAddress(w.address)}</h1>
          <div className="address-line">
            <code>{w.address}</code>
            <button
              className="icon-btn"
              title="Copy wallet or account ID"
              aria-label="Copy wallet or account ID"
              onClick={() => void copy()}
            >
              <Icon name={copied ? 'check' : 'copy'} size={16} />
            </button>
            {copied && <span role="status">Copied</span>}
          </div>
        </div>
      </div>
      {filtered && (
        <div className="scope-notice">
          <span>
            Filtered account view ·{' '}
            {['venue', 'asset', 'assetClass', 'deployment', 'marketId', 'side', 'cohort']
              .flatMap((k) => (params.has(k) ? [params.get(k)] : []))
              .join(' / ')}
          </span>
          <Link
            className="text-link"
            href={urlFor('/wallets/' + encodeURIComponent(id), projectQuery(params, ['snapshot']))}
          >
            Show full wallet
          </Link>
        </div>
      )}
      <div className="detail-metrics">
        {[
          ['Gross exposure', money(w.grossUsd)],
          ['Net exposure', money(w.netUsd, false, true)],
          [
            (params.get('pnlWindow') ?? '30d') + ' realized P&L',
            money(w.netRealizedUsd === undefined ? w.netRealized30dUsd : w.netRealizedUsd, false, true),
          ],
          ['Largest position', money(w.largestUsd)],
        ].map(([label, val]) => (
          <div className="panel detail-metric" key={label}>
            <span>{label}</span>
            <strong>{val}</strong>
          </div>
        ))}
      </div>
      <section className="panel">
        <div className="section-head">
          <div className="panel-title">
            <Icon name="layers" />
            <h2>Open positions</h2>
          </div>
          <span className="count">{positions.length} positions</span>
        </div>
        {positions.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Venue / native account</th>
                  <th>Side</th>
                  <th className="align-r">Size</th>
                  <th className="align-r">Entry / mark</th>
                  <th className="align-r">Exposure</th>
                  <th className="align-r">Unrealized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <b>{p.asset}</b>
                    </td>
                    <td>
                      <VenueName venue={p.venue} />
                      <small className="native-account" title={p.account}>
                        {p.deployment} · {p.account}
                      </small>
                    </td>
                    <td>
                      <span className={Number(p.signedSize) < 0 ? 'side short' : 'side long'}>
                        {Number(p.signedSize) < 0 ? 'Short' : 'Long'}
                      </span>
                    </td>
                    <td className="num align-r">
                      {Math.abs(Number(p.signedSize)).toLocaleString('en-US', { maximumFractionDigits: 8 })}
                    </td>
                    <td className="num align-r">
                      {price(p.entryUsd)} / {price(p.markUsd)}
                    </td>
                    <td className="num align-r">{money(p.notionalUsd)}</td>
                    <td className="num align-r">{money(p.unrealizedUsd, false, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <Icon name="wallet" />
            <h3>No open positions</h3>
            <p>This wallet is flat in the selected scope.</p>
          </div>
        )}
      </section>
      <div className="two-col detail-lower">
        <section className="panel">
          <div className="section-head">
            <h2>Realized profit by venue</h2>
            <span className="count">30d</span>
          </div>
          {profits.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Venue</th>
                    <th>Asset</th>
                    <th className="align-r">Net realized</th>
                  </tr>
                </thead>
                <tbody>
                  {profits.map((p, i) => (
                    <tr key={p.venue + p.asset + i}>
                      <td>
                        <VenueName venue={p.venue} />
                      </td>
                      <td>{p.asset}</td>
                      <td className="align-r num">{money(p.netRealized30dUsd, false, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="panel-copy">Profit history is unavailable for this scope.</p>
          )}
        </section>
        <section className="panel">
          <div className="section-head">
            <h2>Positioning</h2>
          </div>
          <div className="detail-positioning">
            <div className="split-label">
              <b>Long {percent(w.longShare)}</b>
              <span>Short {percent(w.longShare === null ? null : 1 - w.longShare)}</span>
            </div>
            <div className={'split-bar ' + (w.longShare === null ? 'unvalued' : '')}>
              <i style={{ width: (w.longShare ?? 0) * 100 + '%' }} />
            </div>
            <div className="definition">
              <span>Qualified venues</span>
              <strong>
                {snapshot.cohortAvailable === false
                  ? 'Unavailable'
                  : w.memberVenues.map((v) => venueNames[v]).join(', ') || 'None'}
              </strong>
            </div>
          </div>
        </section>
      </div>
      {snapshot.gmxExecutionWindow && executions.length > 0 && (
        <section className="panel">
          <div className="section-head">
            <h2>GMX position changes</h2>
            <span className="count">{executions.length} events</span>
          </div>
          <p className="panel-copy">
            {snapshot.gmxExecutionWindow.from.slice(0, 16).replace('T', ' ')} to{' '}
            {snapshot.gmxExecutionWindow.until.slice(11, 16)} UTC · Gross base P&amp;L comes from position
            reductions. Reported costs use each event’s minimum collateral price.
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Market',
                    'Position change',
                    'Size change (USD)',
                    'Base P&L (USD)',
                    'Reported cost (USD)',
                    'Block',
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...executions].reverse().map((e) => (
                  <tr key={e.tx + '/' + e.logIndex}>
                    <td title={e.marketId}>{e.asset}</td>
                    <td>
                      {e.action} {e.side}
                    </td>
                    <td className="num" title={e.sizeDeltaUsd}>
                      {money(e.sizeDeltaUsd)}
                    </td>
                    <td className="num" title={e.basePnlUsd}>
                      {money(e.basePnlUsd, false, true)}
                    </td>
                    <td className="num" title={e.reportedCostUsdAtMin ?? undefined}>
                      {money(e.reportedCostUsdAtMin)}
                    </td>
                    <td className="num" title={e.tx}>
                      {e.block}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {snapshot.observedCashflows && (
        <section className="panel">
          <div className="section-head">
            <h2>Observed 30-day cash flows</h2>
            <span className="count">USDC</span>
          </div>
          <p className="panel-copy">
            {snapshot.observedCashflows.from.slice(0, 10)} to {snapshot.observedCashflows.until.slice(0, 10)}{' '}
            UTC · Hyperliquid native archive. Net equals closed trade P&amp;L minus fees plus signed funding.
            A missing net indicates unresolved event accounting.
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {['Market', 'Closed trade P&L', 'Fees', 'Funding', 'Net (USDC)'].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {profits
                  .filter((p) => p.reportedCashflow)
                  .map((p) => (
                    <tr key={p.asset}>
                      <td>{p.asset}</td>
                      {(['realized', 'fee', 'funding', 'net'] as const).map((f) => (
                        <td className="num" key={f} title={p.reportedCashflow![f] ?? undefined}>
                          {usdc(p.reportedCashflow![f])}
                        </td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <WalletHistory id={id} query={params} />
      <WalletActivity key={id + params.toString()} id={id} query={params} />
    </>
  )
}
