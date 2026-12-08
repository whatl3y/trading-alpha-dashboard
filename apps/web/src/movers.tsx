import { type Contributors as ContributorPage, type AssetMove } from '@exposure/core'
import {
  Icon,
  Link,
  RequestState,
  Select,
  Title,
  money,
  projectQuery,
  push,
  scopeKeys,
  shortAddress,
  urlFor,
  useData,
  utc,
} from './ui'

export function MarketMovers({
  rows,
  hours,
  query,
}: {
  rows: AssetMove[]
  hours: number
  query: URLSearchParams
}) {
  return (
    <section className="panel leaders">
      <div className="section-head">
        <div className="panel-title">
          <span className="panel-symbol">
            <Icon name="pulse" />
          </span>
          <h2>Position changes by asset</h2>
        </div>
        <span className="count">{hours}h comparison</span>
      </div>
      {rows.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th className="align-r">Size-driven change</th>
                <th className="align-r">Price effect</th>
                <th className="align-r">Gross change</th>
                <th>Contributors</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.asset}>
                  <td>
                    <b>{v.asset}</b>
                  </td>
                  <td className="num align-r">{money(v.sizeChangeUsd, false, true)}</td>
                  <td className="num align-r">{money(v.priceChangeUsd, false, true)}</td>
                  <td className="num align-r">{money(v.grossChangeUsd, false, true)}</td>
                  <td>
                    <Link
                      className="text-link"
                      href={urlFor('/contributors', projectQuery(query, [...scopeKeys, 'compare']), {
                        asset: v.asset,
                      })}
                    >
                      View wallets<span className="sr-only"> for {v.asset}</span>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="panel-copy">A comparable baseline is unavailable at this cutoff.</p>
      )}
    </section>
  )
}
export function Contributors({ location }: { location: URL }) {
  const params = projectQuery(location.searchParams, [...scopeKeys, 'compare', 'cursor', 'order'])
  const result = useData<ContributorPage>(urlFor('/v1/contributors', params, { limit: '25' }))
  const data = result.data
  if (data) params.set('snapshot', data.snapshot.id)
  return (
    <>
      <Link className="back" href={urlFor('/', projectQuery(params, [...scopeKeys, 'compare']))}>
        <Icon name="back" size={16} />
        Market overview
      </Link>
      <Title
        title={(params.get('asset') || 'Market') + ' change contributors'}
        text="Compare changes in native position size with the effect of market prices."
      />
      {!data ? (
        <RequestState error={result.error} retry={result.retry} />
      ) : (
        <section className="panel">
          <div className="section-head">
            <div className="panel-title">
              <Icon name="pulse" />
              <h2>Wallet contributions</h2>
            </div>
            <Select
              label="Sort contributors"
              value={params.get('order') || 'largest'}
              options={[
                { value: 'largest', label: 'Largest size changes' },
                { value: 'increases', label: 'Biggest increases' },
                { value: 'decreases', label: 'Biggest decreases' },
              ]}
              icon="filter"
              onChange={(v) => push(urlFor('/contributors', params, { order: v, cursor: null }))}
            />
          </div>
          {data.comparisonStart && (
            <p className="panel-copy time-range">
              {data.hours}h comparison · {utc(data.comparisonStart.asOf, true)} to{' '}
              {utc(data.snapshot.asOf, true)}
            </p>
          )}
          {data.rows.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Wallet</th>
                    <th className="align-r">Long size change</th>
                    <th className="align-r">Short size change</th>
                    <th className="align-r">Size-driven change</th>
                    <th className="align-r">Price effect</th>
                    <th className="align-r">Gross change</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <Link
                          className="wallet-link"
                          href={urlFor(
                            '/wallets/' + encodeURIComponent(x.id),
                            projectQuery(params, scopeKeys),
                          )}
                        >
                          <span>
                            <b>{x.label || shortAddress(x.address)}</b>
                            {x.label && <small className="mono">{shortAddress(x.address)}</small>}
                          </span>
                        </Link>
                      </td>
                      <td className="num align-r">{money(x.longSizeChangeUsd, false, true)}</td>
                      <td className="num align-r">{money(x.shortSizeChangeUsd, false, true)}</td>
                      <td className="num align-r">{money(x.sizeChangeUsd, false, true)}</td>
                      <td className="num align-r">{money(x.priceChangeUsd, false, true)}</td>
                      <td className="num align-r">{money(x.grossChangeUsd, false, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">
              <Icon name="pulse" />
              <h3>No comparable changes</h3>
              <p>This scope has no contributing changes in the selected window.</p>
            </div>
          )}
          <div className="table-foot">
            <span>{data.total.toLocaleString()} contributors</span>
            <div>
              {params.has('cursor') && (
                <Link className="text-link" href={urlFor('/contributors', params, { cursor: null })}>
                  First page
                </Link>
              )}
              {data.nextCursor && (
                <Link
                  className="control small"
                  href={urlFor('/contributors', params, { cursor: data.nextCursor })}
                >
                  Next page
                </Link>
              )}
            </div>
          </div>
        </section>
      )}
    </>
  )
}
