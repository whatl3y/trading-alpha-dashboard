import { useState } from 'react'
import type { SnapshotMeta } from '@exposure/core'
import { Icon, Link, money, projectQuery, RequestState, Title, urlFor, utc, useData } from './ui'
interface Market {
  id: string
  asset: string
  market: string
  venue: string
  deployment: string
  assetClass: string
  positions: number
  longUsd: string
  shortUsd: string
}
export function Markets({ location }: { location: URL }) {
  const p = location.searchParams
  const data = useData<{ snapshot: SnapshotMeta; markets: Market[] }>(
    urlFor(
      '/v1/markets',
      projectQuery(p, ['snapshot', 'view', 'venue', 'asset', 'assetClass', 'deployment']),
    ),
  )
  return (
    <>
      <Title title="Markets" text="Open perpetual positions by native market and deployment." />
      {data.data ? (
        <section className="panel">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Market',
                    'Venue / deployment',
                    'Class',
                    'Open positions',
                    'Long exposure',
                    'Short exposure',
                  ].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.data.markets.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link
                        className="text-link"
                        href={urlFor('/wallets', undefined, {
                          snapshot: data.data!.snapshot.id,
                          asset: m.asset,
                          marketId: m.market,
                          venue: m.venue,
                          deployment: m.deployment,
                        })}
                      >
                        {m.market}
                      </Link>
                    </td>
                    <td>
                      {m.venue} · {m.deployment}
                    </td>
                    <td>{m.assetClass}</td>
                    <td>{m.positions.toLocaleString()}</td>
                    <td>{money(m.longUsd)}</td>
                    <td>{money(m.shortUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <RequestState error={data.error} retry={data.retry} />
      )}
    </>
  )
}
interface Horizon {
  hours: number
  assetSelection: { days: number; mean: number | null; t: number | null }
  marketDirection: { mean: number | null; lower99: number | null; upper99: number | null }
}
interface Track {
  status: string
  reason?: string
  report: null | {
    from: string
    until: string
    basis: string
    variants: { id: string; horizons: Horizon[] }[]
  }
}
export function TrackRecord() {
  const r = useData<Track>('/v1/cohorts/hyperliquid-profit/track-record')
  return (
    <>
      <Title
        title="Cohort track record"
        text="Observed forward returns after a profitable-trader positioning reading."
      />
      {!r.data ? (
        <RequestState error={r.error} retry={r.retry} />
      ) : !r.data.report ? (
        <section className="panel">
          <div className="section-head">
            <Icon name="clock" />
            <h2>Validation pending</h2>
          </div>
          <p className="panel-copy">{r.data.reason} Cohort positioning is shown as descriptive context.</p>
        </section>
      ) : (
        <section className="panel">
          <div className="section-head">
            <h2>Hyperliquid holdout</h2>
            <span>
              {r.data.report.from} – {r.data.report.until}
            </span>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    'Rule',
                    'Horizon',
                    'Days',
                    'Mean rank correlation',
                    't statistic',
                    'Directional excess return',
                    '99% interval',
                  ].map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.data.report.variants.flatMap((v) =>
                  v.horizons.map((h) => (
                    <tr key={v.id + h.hours}>
                      <td>{v.id}</td>
                      <td>{h.hours}h</td>
                      <td>{h.assetSelection.days}</td>
                      <td>{h.assetSelection.mean?.toFixed(4) ?? '—'}</td>
                      <td>{h.assetSelection.t?.toFixed(2) ?? '—'}</td>
                      <td>{h.marketDirection.mean?.toFixed(5) ?? '—'}</td>
                      <td>
                        {h.marketDirection.lower99?.toFixed(5) ?? '—'} …{' '}
                        {h.marketDirection.upper99?.toFixed(5) ?? '—'}
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  )
}
export function WalletHistory({ id, query }: { id: string; query: URLSearchParams }) {
  const data = useData<{
    series: {
      asOf: string
      snapshotId: string
      grossUsd: string | null
      netUsd: string | null
      netRealizedUsd: string | null
    }[]
  }>(urlFor('/v1/wallets/' + encodeURIComponent(id) + '/series', query))
  return (
    <section className="panel">
      <div className="section-head">
        <h2>Hourly wallet history</h2>
      </div>
      {data.data ? (
        <details className="provenance">
          <summary>View {data.data.series.length} observations</summary>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Observation</th>
                  <th>Gross</th>
                  <th>Net</th>
                  <th>Realized profit</th>
                </tr>
              </thead>
              <tbody>
                {data.data.series
                  .slice()
                  .reverse()
                  .map((v) => (
                    <tr key={v.snapshotId}>
                      <td>
                        <Link
                          className="text-link"
                          href={urlFor('/wallets/' + encodeURIComponent(id), query, {
                            snapshot: v.snapshotId,
                          })}
                        >
                          {utc(v.asOf)}
                        </Link>
                      </td>
                      <td>{money(v.grossUsd)}</td>
                      <td>{money(v.netUsd)}</td>
                      <td>{money(v.netRealizedUsd)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : (
        <RequestState error={data.error} retry={data.retry} />
      )}
    </section>
  )
}

interface WalletEvent {
  timestamp_ms: number
  native_id: string
  block: string
  asset: string
  kind: string
  quantity: string | null
  price: string | null
  realized: string | null
  fee: string | null
  currency: string | null
  funding: string | null
}
export function WalletActivity({ id, query }: { id: string; query: URLSearchParams }) {
  const [cursor, setCursor] = useState<string | null>(null)
  const params = projectQuery(query, ['snapshot', 'view', 'venue', 'asset'])
  const data = useData<{
    partitions: { from: string; until: string; assets: string[] }[]
    rows: WalletEvent[]
    nextCursor: string | null
  }>(urlFor('/v1/wallets/' + encodeURIComponent(id) + '/activity', params, { cursor }))
  return (
    <section className="panel">
      <div className="section-head">
        <h2>Trade and funding history</h2>
      </div>
      {!data.data ? (
        <RequestState error={data.error} retry={data.retry} />
      ) : !data.data.partitions.length ? (
        <p className="panel-copy">Event history is unavailable for this snapshot and scope.</p>
      ) : (
        <>
          <details className="provenance">
            <summary>Archived intervals ({data.data.partitions.length})</summary>
            {data.data.partitions.map((p) => (
              <p key={p.from + p.assets.join()}>
                {p.assets.join(', ')} · {utc(p.from)} to {utc(p.until)} UTC
              </p>
            ))}
          </details>
          {!data.data.rows.length ? (
            <p className="panel-copy">No events for this wallet in the archived intervals.</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      'Time (UTC)',
                      'Event',
                      'Asset',
                      'Size',
                      'Price',
                      'Closed P&L',
                      'Fee',
                      'Funding',
                      'Block',
                    ].map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.data.rows.map((r) => (
                    <tr key={r.native_id}>
                      <td>{utc(new Date(r.timestamp_ms).toISOString())}</td>
                      <td>{r.kind}</td>
                      <td>{r.asset}</td>
                      <td>{r.quantity ?? '—'}</td>
                      <td>{r.price ?? '—'}</td>
                      <td>{r.realized ?? '—'}</td>
                      <td>{r.fee === null ? '—' : r.fee + ' ' + r.currency}</td>
                      <td>{r.funding ?? '—'}</td>
                      <td title={r.native_id}>{r.block}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="pagination">
            {cursor && (
              <button className="control" onClick={() => setCursor(null)}>
                Newest events
              </button>
            )}
            {data.data.nextCursor && (
              <button className="control" onClick={() => setCursor(data.data!.nextCursor)}>
                Older events
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )
}
