import { useId, useState } from 'react'
import type { Overview } from '@exposure/core'
import { Icon, Link, money, utc } from './ui'

type Series = Overview['series']
type Field = 'grossUsd' | 'longUsd' | 'shortUsd' | 'netUsd'
const labels: Record<Field, string> = {
  grossUsd: 'Gross exposure',
  longUsd: 'Long exposure',
  shortUsd: 'Short exposure',
  netUsd: 'Net exposure',
}

export function HistoryChart({
  series,
  range,
  onRange,
  hrefForSnapshot,
}: {
  series: Series
  range: string
  onRange: (v: string) => void
  hrefForSnapshot: (id: string) => string
}) {
  const [field, setField] = useState<Field>('grossUsd')
  const [hover, setHover] = useState<number | null>(null)
  const id = useId().replaceAll(':', '-')
  if (!series.length)
    return (
      <section className="panel history-panel">
        <h2>Exposure history</h2>
        <p>No observations at this cutoff.</p>
      </section>
    )
  const points = series.map((item) => Number(item[field]))
  const min = Math.min(...points),
    max = Math.max(...points)
  const spread = max - min || Math.max(Math.abs(min) * 0.02, 1)
  const low = Math.max(field === 'netUsd' ? -Infinity : 0, min - spread * 0.18),
    high = max + spread * 0.18
  const start = Date.parse(series[0].asOf),
    end = Date.parse(series[series.length - 1].asOf)
  const x = (i: number) => (end === start ? 0 : ((Date.parse(series[i].asOf) - start) / (end - start)) * 1000)
  const y = (i: number) => 120 - ((points[i] - low) / (high - low)) * 120
  const segments: number[][] = []
  for (let i = 0; i < series.length; i++) {
    if (i === 0 || Date.parse(series[i].asOf) - Date.parse(series[i - 1].asOf) > 3600000) segments.push([])
    segments[segments.length - 1].push(i)
  }
  const picked = hover === null ? series.length - 1 : Math.min(hover, series.length - 1)
  const stroke = field === 'shortUsd' ? '#f5a1aa' : '#c3ee71'
  const drawPath = (indices: number[]) =>
    indices.map((i, n) => `${n ? 'L' : 'M'}${x(i).toFixed(2)},${y(i).toFixed(2)}`).join(' ')
  const ticks = Array.from(new Set([0, 1, 2, 3, 4].map((t) => Math.round((t * (series.length - 1)) / 4))))
  const stamp = (date: string) =>
    new Intl.DateTimeFormat(
      'en-US',
      range === '7d'
        ? { timeZone: 'UTC', month: 'short', day: 'numeric' }
        : { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    ).format(new Date(date))
  return (
    <section className="history-panel panel">
      <div className="section-head">
        <div className="panel-title">
          <span className="chart-icon">
            <Icon name="pulse" size={18} />
          </span>
          <h2>Exposure history</h2>
        </div>
        <div className="dark-segment" aria-label="Chart range">
          {['24h', '7d'].map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={range === v}
              onClick={() => {
                setHover(null)
                onRange(v)
              }}
            >
              {v.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div className="chart-summary">
        <div>
          <div className="chart-value">{money(series[picked][field], true, field === 'netUsd')}</div>
          <label className="chart-select">
            <i style={{ background: stroke }} />
            <select
              aria-label="Chart metric"
              value={field}
              onChange={(e) => {
                setField(e.target.value as Field)
                setHover(null)
              }}
            >
              {Object.entries(labels).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={13} />
          </label>
        </div>
        <span className="chart-asof">{utc(series[picked].asOf, true)}</span>
      </div>
      <div className="graph" onPointerLeave={() => setHover(null)}>
        <div
          className="plot"
          onPointerMove={(e) => {
            const bounds = e.currentTarget.getBoundingClientRect()
            const time =
              start + Math.min(1, Math.max(0, (e.clientX - bounds.left) / bounds.width)) * (end - start)
            let nearest = 0
            for (let i = 1; i < series.length; i++)
              if (
                Math.abs(Date.parse(series[i].asOf) - time) <
                Math.abs(Date.parse(series[nearest].asOf) - time)
              )
                nearest = i
            setHover(nearest)
          }}
        >
          <div className="plot-grid">
            <i />
            <i />
            <i />
          </div>
          <svg aria-hidden="true" viewBox="0 0 1000 120" preserveAspectRatio="none">
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={stroke} stopOpacity=".31" />
                <stop offset="1" stopColor={stroke} stopOpacity=".015" />
              </linearGradient>
            </defs>
            {segments.map((v) => (
              <g key={v[0]}>
                <path d={`${drawPath(v)} L${x(v.at(-1)!)},120 L${x(v[0])},120 Z`} fill={`url(#${id})`} />
                <path
                  d={drawPath(v)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth="2.6"
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </g>
            ))}
          </svg>
          <div
            className={hover === null ? 'point end' : 'point'}
            style={{ left: x(picked) / 10 + '%', top: y(picked) / 1.2 + '%', background: stroke }}
          />
          {hover !== null && <div className="crosshair" style={{ left: x(picked) / 10 + '%' }} />}
          <input
            aria-label="Inspect hourly chart observation"
            aria-valuetext={utc(series[picked].asOf, true) + ' ' + money(series[picked][field])}
            type="range"
            min="0"
            max={series.length - 1}
            value={picked}
            onChange={(e) => setHover(Number(e.target.value))}
            onBlur={() => setHover(null)}
            className="chart-scrub"
          />
        </div>
        <div className="y-axis">
          {[high, (high + low) / 2, low].map((v, i) => (
            <span key={i}>{money(v, true)}</span>
          ))}
        </div>
      </div>
      <div className="x-axis">
        {ticks.map((i) => (
          <span key={i}>{stamp(series[i].asOf)}</span>
        ))}
      </div>
      <details className="chart-data">
        <summary>Hourly data table</summary>
        <div className="chart-table">
          <table>
            <thead>
              <tr>
                <th>Observation (UTC)</th>
                <th>{labels[field]}</th>
              </tr>
            </thead>
            <tbody>
              {series.map((v) => (
                <tr key={v.asOf}>
                  <td>
                    <Link href={hrefForSnapshot(v.snapshotId)}>{utc(v.asOf)}</Link>
                  </td>
                  <td>{money(v[field])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  )
}
