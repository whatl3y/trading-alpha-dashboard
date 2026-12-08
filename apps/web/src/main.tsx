import { Markets, TrackRecord } from './research'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { venueNames, venues, type SnapshotMeta } from '@exposure/core'
import { Contributors } from './movers'
import { Coverage, MarketOverview, Methodology } from './overview'
import { WalletDirectory, WalletPage } from './wallets'
import {
  Icon,
  Link,
  SnapshotStamp,
  Title,
  VenueMark,
  commonKeys,
  projectQuery,
  push,
  urlFor,
  utc,
  useData,
  useLocation,
  type IconName,
} from './ui'
import './style.css'

const nav: { path: string; label: string; icon: IconName }[] = [
  { path: '/', label: 'Overview', icon: 'grid' },
  { path: '/wallets', label: 'Wallet explorer', icon: 'wallet' },
  { path: '/markets', label: 'Markets', icon: 'chart' },
  { path: '/track-record', label: 'Cohort track record', icon: 'pulse' },
  { path: '/coverage', label: 'Source coverage', icon: 'layers' },
  { path: '/methodology', label: 'Methodology', icon: 'book' },
]
function App() {
  const route = useLocation()
  const search = useRef<HTMLInputElement>(null)
  const [sidebar, setSidebar] = useState(false)
  const walletId = route.pathname.match(/^\/wallets\/([^/]+)\/?$/)?.[1]
  const page =
    route.pathname === '/contributors'
      ? { path: '/', label: 'Change contributors', icon: 'pulse' }
      : walletId
        ? nav[1]
        : nav.find((n) => n.path === route.pathname)
  const pinned = route.searchParams.get('snapshot')
  const latest = useData<SnapshotMeta>(
    pinned ? null : urlFor('/v1/snapshots/latest', projectQuery(route.searchParams, ['view'])),
    60000,
  )
  const pinnedStatus = useData<{ snapshot: SnapshotMeta }>(
    pinned ? urlFor('/v1/coverage', undefined, { snapshot: pinned }) : null,
  )
  const snap = pinned ? (pinnedStatus.data?.snapshot ?? null) : latest.data
  const preserved = projectQuery(route.searchParams, commonKeys)
  if (snap) preserved.set('snapshot', snap.id)
  const isFixture = snap?.source === 'fixture'
  useEffect(() => {
    document.title = (walletId ? 'Wallet detail' : page?.label || 'Page not found') + ' · Exposure Atlas'
    setSidebar(false)
  }, [route.href, page?.label, walletId])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebar(false)
        return
      }
      if (
        e.key !== '/' ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return
      e.preventDefault()
      search.current?.focus()
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [])
  const navHref = (path: string) =>
    urlFor(path, path === '/wallets' || path === '/' ? preserved : projectQuery(preserved, ['snapshot']))
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      {sidebar && (
        <button className="nav-backdrop" aria-label="Close navigation" onClick={() => setSidebar(false)} />
      )}
      <aside className={'sidebar ' + (sidebar ? 'opened' : '')} id="sidebar">
        <Link href={navHref('/')} className="brand">
          <img src="/mark.svg" alt="" width="41" height="41" />
          <span>
            Exposure <b>Atlas</b>
          </span>
        </Link>
        <nav aria-label="Main navigation">
          <div className="nav-label">Workspace</div>
          {nav.slice(0, 2).map((n) => (
            <Link
              className={'nav-item ' + (page?.path === n.path ? 'active' : '')}
              aria-current={page?.path === n.path ? 'page' : undefined}
              key={n.path}
              href={navHref(n.path)}
            >
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
          <div className="nav-label">Research</div>
          {nav.slice(2).map((n) => (
            <Link
              className={'nav-item ' + (page?.path === n.path ? 'active' : '')}
              aria-current={page?.path === n.path ? 'page' : undefined}
              key={n.path}
              href={navHref(n.path)}
            >
              <Icon name={n.icon} />
              {n.label}
            </Link>
          ))}
          <div className="nav-divider" />
          <div className="nav-label">Venues</div>
          {venues.map((v) => (
            <Link
              key={v}
              className={'venue-nav ' + (route.searchParams.get('venue') === v ? 'chosen' : '')}
              href={urlFor('/', projectQuery(preserved, ['snapshot', 'asset', 'compare', 'range']), {
                venue: v,
              })}
            >
              <VenueMark venue={v} />
              {venueNames[v]}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <Icon name="clock" size={18} />
          <div>
            <b>Snapshot cadence</b>
            <span>Hourly · UTC</span>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-btn mobile-toggle"
              aria-label="Open navigation"
              aria-expanded={sidebar}
              aria-controls="sidebar"
              onClick={() => setSidebar(!sidebar)}
            >
              <Icon name="menu" />
            </button>
            <Icon name="layers" size={17} />
            <span>Workspace</span>
            <em>/</em>
            <b>{walletId ? 'Wallet detail' : page?.label || 'Unknown page'}</b>
          </div>
          <form
            className="search-box header-search"
            onSubmit={(e) => {
              e.preventDefault()
              const q = search.current?.value.trim()
              push(urlFor('/wallets', projectQuery(preserved, ['snapshot']), { q: q || null }))
              if (search.current) search.current.value = ''
            }}
          >
            <Icon name="search" size={16} />
            <input ref={search} aria-label="Search wallets" name="q" placeholder="Find a wallet…" />
            <kbd>/</kbd>
          </form>
          {snap && <SnapshotStamp snapshot={snap} />}
        </header>
        <main id="main">
          {snap?.coverage === 'partial' && (
            <div className="scope-notice" role="status">
              <span>
                Partial coverage · {snap.venues.map((v) => venueNames[v]).join(', ')} · {utc(snap.asOf)}
              </span>
              <Link className="text-link" href={navHref('/coverage')}>
                View coverage
              </Link>
            </div>
          )}
          {route.pathname === '/' ? (
            <MarketOverview location={route} />
          ) : route.pathname === '/wallets' ? (
            <WalletDirectory location={route} snapshot={snap} />
          ) : walletId ? (
            <WalletPage key={walletId} id={decodeURIComponent(walletId)} location={route} />
          ) : route.pathname === '/contributors' ? (
            <Contributors location={route} />
          ) : route.pathname === '/coverage' ? (
            <Coverage location={route} />
          ) : route.pathname === '/markets' ? (
            <Markets location={route} />
          ) : route.pathname === '/track-record' ? (
            <TrackRecord />
          ) : route.pathname === '/methodology' ? (
            <Methodology />
          ) : (
            <>
              <Title title="Page not found" text="This page does not exist." />
              <Link className="control" href="/">
                Return to overview
              </Link>
            </>
          )}
          <footer>
            <span>Exposure Atlas</span>
            <span>{isFixture ? 'Synthetic market data · Local preview' : 'Perpetual futures analytics'}</span>
          </footer>
        </main>
      </div>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
