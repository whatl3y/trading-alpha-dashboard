import { useEffect, useState } from 'react'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { venueNames, type SnapshotMeta, type Venue } from '@exposure/core'

export type IconName =
  | 'grid'
  | 'wallet'
  | 'layers'
  | 'book'
  | 'pulse'
  | 'search'
  | 'chevron'
  | 'chevronRight'
  | 'globe'
  | 'up'
  | 'down'
  | 'net'
  | 'chart'
  | 'clock'
  | 'filter'
  | 'copy'
  | 'menu'
  | 'close'
  | 'braces'
  | 'coins'
  | 'users'
  | 'history'
  | 'check'
  | 'shield'
  | 'back'
const paths: Record<IconName, ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  wallet: (
    <>
      <path d="M4 6.5 17 3v4M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M21 12h-5a2 2 0 0 0 0 4h5" />
    </>
  ),
  layers: (
    <>
      <path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5" />
    </>
  ),
  book: (
    <>
      <path d="M4 4h12a3 3 0 0 1 3 3v14H7a3 3 0 0 1-3-3zM4 17h15M8 8h7M8 11h5" />
    </>
  ),
  pulse: <path d="M2 12h5l3-8 4 16 3-8h5" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  chevron: <path d="m7 10 5 5 5-5" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18" />
    </>
  ),
  up: <path d="M3 16.5 9 10l4 4 8-9M15 5h6v6" />,
  down: <path d="m3 7 6 6 4-4 8 9M15 18h6v-6" />,
  net: (
    <>
      <path d="M3 8h16l-4-4M21 16H5l4 4" />
    </>
  ),
  chart: (
    <>
      <path d="M3 3v18h18M7 16v-4m5 4V8m5 8v-6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  filter: (
    <>
      <path d="M3 6h18M6 12h12M9 18h6" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
    </>
  ),
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  braces: <path d="M8 3H6v6l-3 3 3 3v6h2m8-18h2v6l3 3-3 3v6h-2" />,
  coins: (
    <>
      <ellipse cx="10" cy="6" rx="7" ry="3" />
      <path d="M3 6v5c0 3 12 4 14 0V6M3 11v5c0 3 12 4 14 0v-5M19 11l2 1v6c0 2-2 3-5 3" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5" />
    </>
  ),
  history: (
    <>
      <path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  shield: (
    <>
      <path d="m12 2 8 3v6c0 5-4 8-8 11-4-3-8-6-8-11V5z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  back: <path d="m10 5-7 7 7 7M4 12h17" />,
}
export function Icon({
  name,
  size = 18,
  className = '',
}: {
  name: IconName
  size?: number
  className?: string
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {paths[name]}
    </svg>
  )
}

export function VenueMark({ venue }: { venue: Venue }) {
  return (
    <span aria-hidden="true" className={`venue-mark ${venue}`}>
      <svg viewBox="0 0 28 28" fill="none">
        {venue === 'hyperliquid' ? (
          <path
            d="M2 15c2-7 6-8 9-2 2 5 3 4 5-2 3-8 7-6 9 1-2 8-6 8-9 2-1-3-3-2-4 2-3 7-7 7-10-1Z"
            fill="currentColor"
          />
        ) : venue === 'lighter' ? (
          <path d="M5 19 14 6h4l-9 13H5Zm7 0 6-8h4l-6 8h-4Zm6 0 4-5h3l-3 5h-4Z" fill="currentColor" />
        ) : (
          <>
            <path d="M2 21 11 7l4 6 3-5 8 13h-5l-3-5-3 5-4-7-5 7z" fill="currentColor" />
          </>
        )}
      </svg>
    </span>
  )
}

export const money = (value: string | number | null, compact = false, signed = false) => {
  if (value === null || !Number.isFinite(Number(value))) return '—'
  const n = Number(value)
  let unit = '',
    divisor = 1
  if (compact) {
    for (const [threshold, suffix] of [
      [1e9, 'B'],
      [1e6, 'M'],
      [1e3, 'K'],
    ] as const) {
      if (Math.abs(n) >= threshold) {
        unit = suffix
        divisor = threshold
        break
      }
    }
  }
  const digits = unit === 'M' || unit === 'B' ? 3 : unit === 'K' ? 1 : n !== 0 && Math.abs(n) < 1 ? 2 : 0
  const number = (Math.abs(n) / divisor).toLocaleString('en-US', { maximumFractionDigits: digits })
  return (n < 0 ? '−' : signed && n > 0 ? '+' : '') + '$' + number + unit
}
export function price(value: string | null) {
  if (value === null) return '—'
  const amount = Number(value)
  const precision =
    amount >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 6 } : { maximumSignificantDigits: 8 }
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', ...precision })
}
export const percent = (n: number | null, digits = 1) => (n === null ? '—' : (n * 100).toFixed(digits) + '%')
export const shortAddress = (s: string) => (s.length <= 18 ? s : s.slice(0, 7) + '…' + s.slice(-5))
export const utc = (iso: string, brief = false) => {
  const d = new Date(iso)
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      ...(brief ? {} : { year: 'numeric' as const }),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(d) + ' UTC'
  )
}

export function push(url: string) {
  const from = location.pathname
  if (url === location.pathname + location.search) return
  history.pushState({ atlas: true }, '', url)
  dispatchEvent(new PopStateEvent('popstate'))
  if (location.pathname !== from) window.scrollTo({ top: 0, behavior: 'instant' })
}
export function Link({ href = '/', children, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        onClick?.(e)
        if (
          !e.defaultPrevented &&
          e.button === 0 &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.shiftKey &&
          !e.altKey &&
          href.startsWith('/')
        ) {
          e.preventDefault()
          push(href)
        }
      }}
    >
      {children}
    </a>
  )
}
export function urlFor(
  path: string,
  current?: URLSearchParams,
  changes: Record<string, string | null | undefined> = {},
) {
  const params = new URLSearchParams(current)
  for (const [k, v] of Object.entries(changes))
    if (v) params.set(k, v)
    else params.delete(k)
  return path + (params.size ? '?' + params.toString() : '')
}
export function projectQuery(input: URLSearchParams, keys: string[]) {
  const query = new URLSearchParams()
  for (const key of keys) {
    const val = input.get(key)
    if (val) query.set(key, val)
  }
  return query
}
export const scopeKeys = [
  'snapshot',
  'view',
  'venue',
  'asset',
  'assetClass',
  'deployment',
  'marketId',
  'side',
  'cohort',
]
export const commonKeys = [...scopeKeys, 'compare', 'range']
export function useLocation() {
  const [href, setHref] = useState(location.href)
  useEffect(() => {
    const update = () => setHref(location.href)
    addEventListener('popstate', update)
    return () => removeEventListener('popstate', update)
  }, [])
  return new URL(href)
}

type Load<T> = { url: string; data: T | null; error: string | null }
export function useData<T>(url: string | null, refresh = 0) {
  const [state, setState] = useState<Load<T>>({ url: '', data: null, error: null })
  const [revision, retry] = useState(0)
  useEffect(() => {
    if (!url) return
    const c = new AbortController()
    async function read() {
      try {
        const response = await fetch(url!, { signal: c.signal, headers: { Accept: 'application/json' } })
        if (!response.ok) {
          const msg =
            response.status === 404
              ? 'This snapshot or wallet could not be found.'
              : response.status >= 500
                ? 'The data service is currently unavailable.'
                : 'Check the selected filters and try again.'
          const payload = await response.json().catch(() => null)
          throw new Error(typeof payload?.error === 'string' ? payload.error : msg)
        }
        const data = (await response.json()) as T
        if (!c.signal.aborted) setState({ url: url!, data, error: null })
      } catch (e) {
        if (!c.signal.aborted)
          setState({ url: url!, data: null, error: e instanceof Error ? e.message : 'The request failed.' })
      }
    }
    void read()
    const timer = refresh ? window.setInterval(() => void read(), refresh) : undefined
    return () => {
      c.abort()
      if (timer) clearInterval(timer)
    }
  }, [url, revision, refresh])
  return {
    data: state.url === url ? state.data : null,
    error: state.url === url ? state.error : null,
    retry: () => retry((v) => v + 1),
  }
}

export function RequestState({ error, retry }: { error?: string | null; retry: () => void }) {
  if (error)
    return (
      <div className="request-state" role="alert">
        <Icon name="pulse" size={26} />
        <h2>Data unavailable</h2>
        <p>{error}</p>
        <button className="control" onClick={retry}>
          Try again
        </button>
      </div>
    )
  return (
    <div className="loading" role="status">
      <span className="spinner" /> Loading snapshot…
    </div>
  )
}
export function Title({
  tag,
  title,
  text,
  controls,
}: {
  tag?: string
  title: string
  text?: string
  controls?: ReactNode
}) {
  return (
    <div className="page-title">
      <div>
        {tag && <div className="eyebrow">{tag}</div>}
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {controls}
    </div>
  )
}

export function Select({
  label,
  value,
  options,
  onChange,
  icon,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  icon?: IconName
}) {
  return (
    <label className="select">
      {icon && <Icon name={icon} size={16} />}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevron" size={14} />
    </label>
  )
}
export function SnapshotStamp({ snapshot }: { snapshot: SnapshotMeta }) {
  return (
    <Link
      className="snapshot-stamp"
      href={urlFor('/coverage', undefined, { snapshot: snapshot.id })}
      title={'Snapshot cutoff ' + utc(snapshot.asOf) + ' · View coverage'}
    >
      <span className="data-badge">
        <i />
        {snapshot.source === 'fixture' ? 'Fixture data' : snapshot.state}
      </span>
      <time className="stamp-time" dateTime={snapshot.asOf}>
        {utc(snapshot.asOf, snapshot.source === 'fixture')}
      </time>
    </Link>
  )
}
export function VenueName({ venue }: { venue: Venue }) {
  return (
    <span className="venue-name">
      <VenueMark venue={venue} />
      {venueNames[venue]}
    </span>
  )
}
