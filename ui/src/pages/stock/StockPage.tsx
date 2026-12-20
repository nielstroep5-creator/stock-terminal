import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LiveHealth } from '@/components/app/LiveHealth'
import { CalendarDays, ChartLine, House, Loader2, Plus, RefreshCw, Search, SearchX } from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { TrackRecent } from '@/lib/recent'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Card, Title } from '@/components/app/Page'
import { AlertBell } from '@/components/app/AlertBell'
import { WatchStar } from '@/components/app/WatchStar'
import { HomePin } from '@/components/app/HomePin'
import { StockNote, StockNoteLine } from '@/components/app/StockNote'
import { Button } from '@/components/ui/button'
import { ChangePill } from '@/components/ui/pill'
import { TabLinks } from '@/components/ui/tabs'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { day, money, niceName, pctSigned } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { Overview } from '@/pages/stock/Overview'
import { ResultsBar } from '@/pages/stock/ResultsBar'
import type { CompanyInfo } from '@/pages/stock/types'
import { Logo } from '@/components/app/Logo'
import { ExtendedPrice, etDay, etTime, outsideRegularHours } from '@/components/app/ExtendedPrice'
import { StockSkeleton, TableSkeleton } from '@/components/app/Skeleton'

const Dividends = lazy(() => import('@/pages/stock/Dividends').then((m) => ({ default: m.Dividends })))
const EarningsHistory = lazy(() => import('@/pages/stock/EarningsHistory').then((m) => ({ default: m.EarningsHistory })))
const Estimates = lazy(() => import('@/pages/stock/Estimates').then((m) => ({ default: m.Estimates })))
const Filings = lazy(() => import('@/pages/stock/Filings').then((m) => ({ default: m.Filings })))
const Financials = lazy(() => import('@/pages/stock/Financials').then((m) => ({ default: m.Financials })))
const Ratios = lazy(() => import('@/pages/stock/Financials').then((m) => ({ default: m.Ratios })))
const Ownership = lazy(() => import('@/pages/stock/Ownership').then((m) => ({ default: m.Ownership })))
const Segments = lazy(() => import('@/pages/stock/Segments').then((m) => ({ default: m.Segments })))
const Valuation = lazy(() => import('@/pages/stock/Valuation').then((m) => ({ default: m.Valuation })))
import { ListNav } from '@/components/app/ListNav'
import { useScrolledPast } from '@/lib/stuck'
import { sectorPath } from '@/components/app/IndustryRank'
import { readChart, toUrl } from '@/pages/compare/state'

/** Price-only SEC companies sent to the load page this session (see needs_sec). */
const secTried = new Set<string>()

const TABS = [
  ['overview', 'Overview'],
  ['financials', 'Financials'],
  ['segments', 'Segments'],
  ['ratios', 'Ratios'],
  ['valuation', 'Valuation'],
  ['estimates', 'Estimates'],
  ['earnings', 'Earnings'],
  ['dividends', 'Dividends'],
  ['ownership', 'Ownership'],
  ['filings', 'Filings'],
] as const
type TabKey = (typeof TABS)[number][0]

// opening a company checks once per 5 minutes whether its stored data is stale (prices, analyst data, a new filing)
const autoChecked: Record<string, number> = {}

type UpdateResult = { steps?: Record<string, { ok: boolean; changed?: boolean }>; sec?: { running?: boolean; rules?: boolean }; offline?: boolean }

function hasTab(info: CompanyInfo, k: TabKey) {
  if (k === 'overview') return true
  if (k === 'estimates') return !!info.analyst
  if (k === 'earnings') return !!info.analyst && !info.is_etf
  if (k === 'dividends') return info.has_dividends
  if (k === 'ownership' || k === 'filings') return !!info.company?.cik && !info.is_etf
  return info.has_financials && (k !== 'segments' || info.has_segments)
}

export function StockPage({ onSearch }: { onSearch?: () => void }) {
  const params = useParams()
  const rawTicker = (params.ticker ?? '').trim().toUpperCase()
  const t = /^[A-Z0-9]+\.[A-Z]$/.test(rawTicker) ? rawTicker.replace('.', '-') : rawTicker
  const { isCloud, isAdmin } = useAuth()
  const { settings, pref, setPref } = useSettings()
  const qc = useQueryClient()

  const stored = useQuery({ queryKey: ['company', t], queryFn: () => api.get<CompanyInfo>(`/api/company/${t}`) })
  // the live regular-session price (and every ratio recalculated with it), every 60 seconds
  const live = useQuery({
    queryKey: ['company', t, 'live'],
    queryFn: () => api.get<CompanyInfo>(`/api/company/${t}?live=1`),
    enabled: !!stored.data?.has_prices,
    refetchInterval: 60_000,
    retry: false,
  })
  const info = live.data ?? stored.data

  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; spin?: boolean } | null>(null)
  const current = useRef(t)
  current.current = t

  const watchSec = useCallback(
    (ticker: string, rules = false) => {
      // rules: a newer app version added lines to the statements (the loan book of a lender): they are made again
      setNote({ text: rules ? 'Recalculating the statements with the newest data rules (about a minute)…' : 'Updating financials from the SEC…', spin: true })
      const poll = async () => {
        if (current.current !== ticker) return
        const j = await api.get<{ state: string }>(`/api/job/${ticker}`).catch(() => ({ state: 'error' }))
        if (j.state === 'running') return void window.setTimeout(poll, 3000)
        setNote(j.state === 'done' ? null : { text: 'Could not update the financials from the SEC. Showing the stored data.' })
        if (j.state === 'done') qc.invalidateQueries({ queryKey: ['company', ticker] })
      }
      window.setTimeout(poll, 3000)
    },
    [qc],
  )

  /** force: the refresh button (everything now). Otherwise only what is stale. */
  const refresh = useCallback(
    async (ticker: string, force: boolean) => {
      setBusy(true)
      try {
        const r = await api.post<UpdateResult>(`/api/update/${ticker}?force=${force ? 1 : 0}`)
        if (current.current !== ticker) return
        const steps = r.steps ?? {}
        const failed = Object.entries(steps)
          .filter(([, v]) => !v.ok)
          .map(([k]) => k)
        setNote(
          r.offline
            ? force
              ? { text: 'No internet connection: showing the stored data.' }
              : null // the top bar already says "Offline"; no extra warning on every page
            : failed.length
              ? { text: `Could not update ${failed.join(' and ')} (Yahoo did not answer). Showing the stored data.` }
              : null,
        )
        const changed = force || Object.values(steps).some((v) => v.changed)
        await qc.invalidateQueries({ queryKey: changed ? ['company', ticker] : ['company', ticker, 'live'] })
        if (r.sec?.running) watchSec(ticker, !!r.sec.rules)
      } catch (e) {
        if (force) setNote({ text: 'Refresh failed: ' + (e instanceof Error ? e.message : 'unknown error') })
      } finally {
        setBusy(false)
      }
    },
    [qc, watchSec],
  )

  const hasPrices = !!stored.data?.has_prices
  useEffect(() => {
    setNote(null)
    if (!hasPrices || (isCloud && !isAdmin)) return
    if (!autoChecked[t] || Date.now() - autoChecked[t] > 5 * 60_000) {
      autoChecked[t] = Date.now()
      void refresh(t, false)
    }
  }, [t, hasPrices, refresh, isCloud, isAdmin])

  // "Updated 3m ago"
  const [, tick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 15_000)
    return () => window.clearInterval(id)
  }, [])

  const tab = params.tab as TabKey | undefined

  // the compact price in the sticky tab row shows once the big price has scrolled under the top bar
  const { ref: priceRef, stuck } = useScrolledPast()
  const navigate = useNavigate()
  const finStatement = pref<string>('ui2', 'fin_statement', 'income')
  const finMenu = [
    ...([['income', 'Income statement'], ['balance', 'Balance sheet'], ['cashflow', 'Cash flow']] as const).map(([k, l]) => ({
      label: l,
      current: tab === 'financials' && finStatement === k,
      onSelect: () => {
        setPref('ui2', 'fin_statement', k)
        navigate(`/stock/${t}/financials`)
      },
    })),
    ...(info?.company?.cik && !info.is_etf
      ? [{ label: 'SEC filings', current: tab === 'filings', onSelect: () => navigate(`/stock/${t}/filings`) }]
      : []),
  ]
  useEffect(() => {
    if (tab && TABS.some(([k]) => k === tab)) {
      setPref('ui2', 'stock_tab', tab)
      setPref('ui2', 'stock_tab_ticker', t)
    }
  }, [tab, t, setPref])

  if (rawTicker && rawTicker !== t) {
    return <Navigate to={`/stock/${t}${params.tab ? `/${params.tab}` : ''}`} replace />
  }

  if (stored.isError || (stored.data && !stored.data.is_etf && !stored.data.has_prices && !stored.data.has_financials))
    return (
      <main className={cn('p-4 sm:p-6', settings.page_width === 'centered' && 'mx-auto w-full max-w-[1180px]')}>
        <Title text={`${t || 'Unknown ticker'} · Not found`} />
        <Card className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <span className="flex size-11 items-center justify-center rounded-full bg-secondary text-muted-foreground">
            <SearchX className="size-5" />
          </span>
          <h1 className="text-lg font-semibold">{t} is not in the database</h1>
          <p className="max-w-md text-muted-foreground">
            {isCloud && !isAdmin
              ? 'This ticker has not been loaded on the server yet. Try searching for another company or return home.'
              : 'Add it to download its data from the SEC and Yahoo Finance (about a minute).'}
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {(!isCloud || isAdmin) && (
              <Button asChild variant="default">
                <Link to={`/load/${t}`}>
                  <Plus /> Add {t}
                </Link>
              </Button>
            )}
            {onSearch && (
              <Button type="button" variant={!isCloud || isAdmin ? 'outline' : 'default'} onClick={onSearch}>
                <Search /> Search
              </Button>
            )}
            <Button asChild variant="outline">
              <Link to="/">
                <House /> Go Home
              </Link>
            </Button>
          </div>
        </Card>
      </main>
    )
  if (!info) return <StockSkeleton label={`Loading ${t}…`} />
  if (info.is_etf) return <Navigate to={`/etf/${t}`} replace />
  if (info.needs_sec && !info.has_financials && !secTried.has(t) && (!isCloud || isAdmin)) {
    secTried.add(t)               // once per session: if the SEC still can't be reached, show what is stored
    return <Navigate to={`/load/${t}`} replace />
  }

  const tabs = TABS.filter(([k]) => hasTab(info, k))
  if (!tab || !tabs.some(([k]) => k === tab)) {
    // A company opened from search, a list or a link starts on the Overview; the last tab only comes back
    // for the company it was used on (reopening the same company, or the app starting where you left it).
    const last = (pref('ui2', 'stock_tab_ticker', '') === t ? pref('ui2', 'stock_tab', 'overview') : 'overview') as TabKey
    return <Navigate to={`/stock/${t}/${tabs.some(([k]) => k === last) ? last : 'overview'}`} replace />
  }

  const c = info.company
  const name = niceName(c.name) || t
  const chg = info.change
  const abs = info.price && chg !== null && chg !== undefined ? info.price - info.price / (1 + chg) : null
  const reg = info.quote?.regular
  const ext = settings.show_extended ? info.quote?.extended : null
  const when = reg?.time ? (info.price_live ? `Live · ${etTime(reg.time)}` : `At close ${etDay(reg.time)}, 4:00 PM ET`) : info.price_date ? `At close ${day(info.price_date)}` : ''
  const mins = live.dataUpdatedAt && live.data?.quote ? Math.floor((Date.now() - live.dataUpdatedAt) / 60000) : null
  const a = info.analyst

  const priceLine = (big: boolean) =>
    info.price ? (
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className={cn('num font-bold tracking-tight', big ? 'text-[32px] leading-9' : 'text-[15px]')}>{money(info.price)}</span>
        <ChangePill value={chg} className={big ? 'h-7 text-[13px]' : undefined}>
          {abs !== null ? `${abs >= 0 ? '+' : '−'}${Math.abs(abs).toFixed(2)} (${pctSigned(chg)})` : pctSigned(chg)}
        </ChangePill>
      </span>
    ) : null

  return (
    <main className={cn('flex min-w-0 flex-col gap-4 p-4 sm:gap-5 sm:p-6', settings.page_width === 'centered' && 'mx-auto w-full max-w-[1180px]')}>
      <ListNav t={t} />
      <header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-3 lg:grid-cols-[auto_minmax(0,1fr)_auto]">
        <Logo
          t={t}
          size={44}
          fallback={<span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent text-[13px] font-bold text-accent-foreground">{t.slice(0, 4)}</span>}
        />
        <div className="min-w-0">
          <Title text={`${t} · ${name}`} />
          <TrackRecent t={t} kind="stock" name={name} />
          <h1 className="text-[22px] leading-7 font-bold tracking-tight">{name}</h1>
          {/* ticker · exchange, then sector › industry as links (the sector page, or the industry page) */}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
            <span className="num font-medium text-foreground">{t}</span>
            {c.exchange && <span>· {c.exchange}</span>}
            {c.sector && (
              <span className="inline-flex flex-wrap items-center gap-1">
                <Link to={sectorPath(c.sector)} className="inline-flex h-6 items-center rounded-md border px-1.5 text-xs hover:border-ring/60 hover:text-foreground">
                  {c.sector}
                </Link>
                {c.industry && (
                  <>
                    <span aria-hidden>›</span>
                    <Link to={sectorPath(c.sector, c.industry)} className="inline-flex h-6 items-center rounded-md border px-1.5 text-xs hover:border-ring/60 hover:text-foreground">
                      {c.industry}
                    </Link>
                  </>
                )}
              </span>
            )}
            {a?.earnings_upcoming && a.earnings_date && (
              <span className="inline-flex h-6 items-center gap-1 rounded-md bg-secondary px-1.5 text-xs">
                <CalendarDays className="size-3.5" />
                Earnings {day(a.earnings_date, false)}
              </span>
            )}
          </div>
          {info.price ? (
            <div className="mt-2.5 flex flex-wrap items-stretch gap-x-5 gap-y-3">
              <div ref={priceRef} className="flex flex-col gap-0.5">
                {priceLine(true)}
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>{when}{when ? ' · ' : ''}USD</span>
                  <LiveHealth regTime={reg?.time} extTime={info.quote?.extended?.time} failing={live.isError} />
                </span>
              </div>
              {ext ? (
                <div className="sm:border-l sm:pl-5">
                  <ExtendedPrice ext={ext} block />
                </div>
              ) : settings.show_extended && !live.data && outsideRegularHours() ? (
                <div aria-hidden className="h-14 w-40" /> // room for the before / after hours block, so the page doesn't jump when it comes
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-1.5 max-lg:col-span-2 max-lg:items-start">
          <div className="flex flex-wrap items-center gap-2">
            {/* always there (invisible until the live price came), so the buttons don't move */}
            <span className={cn('text-xs text-muted-foreground max-sm:hidden', mins === null && 'invisible max-lg:hidden')}>{mins === null || mins < 1 ? 'Updated just now' : mins < 60 ? `Updated ${mins}m ago` : `Updated ${Math.floor(mins / 60)}h ago`}</span>
            {(!isCloud || isAdmin) && (
              <Hint label="Refresh: live price, prices, valuation and analyst data">
                <Button size="icon" aria-label="Refresh" className="size-10 md:size-8" disabled={busy} onClick={() => void refresh(t, true)}>
                  <RefreshCw className={cn(busy && 'animate-spin')} />
                </Button>
              </Hint>
            )}
            <WatchStar t={t} withLabel />
            <AlertBell sid={t} />
            <HomePin t={t} name={name} />
            <StockNote t={t} />
            <ComparePeers t={t} />
          </div>
          {note && (
            <span className="flex max-w-xs items-center gap-1.5 text-right text-xs text-muted-foreground">
              {note.spin && <Loader2 className="size-3.5 animate-spin" />}
              {note.text}
            </span>
          )}
        </div>
      </header>
      <StockNoteLine t={t} />

      <ResultsBar t={t} />
      {/* the tab row sticks under the top bar; once the price scrolled away it carries a compact quote (blueprint §2.2) */}
      <div className="sticky top-14 z-20 -mx-4 bg-background/95 px-4 backdrop-blur sm:-mx-6 sm:px-6">
        {stuck && info.price ? (
          <div className="flex items-center gap-2 border-b py-1.5 text-[13px] lg:hidden" aria-label="Price">
            <Logo t={t} size={20} keep />
            <span className="font-semibold">{t}</span>
            {priceLine(false)}
          </div>
        ) : null}
        <div className="flex min-w-0 items-center gap-3">
          {stuck && info.price ? (
            <div className="flex shrink-0 items-center gap-2 border-b py-1.5 max-lg:hidden">
              <Logo t={t} size={20} keep />
              <span className="font-semibold">{t}</span>
              {priceLine(false)}
            </div>
          ) : null}
          <div className="min-w-0 flex-1">
            <TabLinks label="Sections of this company" tabs={tabs.map(([k, l]) => ({ to: `/stock/${t}/${k}`, label: l, menu: k === 'financials' ? finMenu : undefined }))} />
          </div>
        </div>
      </div>

      {tab === 'overview' && <Overview t={t} info={info} />}
      {tab !== 'overview' && (
        <Suspense fallback={<TableSkeleton label="Loading section…" />}>
          {tab === 'financials' && <Financials t={t} name={name} />}
          {tab === 'ratios' && <Ratios t={t} name={name} />}
          {tab === 'segments' && <Segments t={t} />}
          {tab === 'valuation' && <Valuation t={t} info={info} />}
          {tab === 'estimates' && <Estimates t={t} />}
          {tab === 'earnings' && <EarningsHistory t={t} />}
          {tab === 'dividends' && <Dividends t={t} />}
          {tab === 'ownership' && <Ownership t={t} />}
          {tab === 'filings' && <Filings t={t} name={name} />}
        </Suspense>
      )}
    </main>
  )
}

/** "Compare with peers" (blueprint §6.4): opens Compare with this company and its closest peers (same industry,
 *  nearest in size; the list the Overview shows), on the readable /compare/aapl,msft,... address. */
function ComparePeers({ t }: { t: string }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const got = await qc.fetchQuery({ queryKey: ['company', t, 'peers'], queryFn: () => api.get<{ peers: { ticker: string }[] }>(`/api/peers/${t}?live=1`), staleTime: 600_000 }).catch(() => null)
    setBusy(false)
    nav(toUrl({ ...readChart(new URLSearchParams()), t: [t, ...(got?.peers ?? []).slice(0, 4).map((p) => p.ticker).filter((x) => x !== t)] }))
  }
  return (
    <Hint label="Open Compare with this company and its closest peers">
      <Button className="h-10 px-3.5 md:h-8 md:px-3" disabled={busy} onClick={() => void go()}>
        {busy ? <Loader2 className="animate-spin" /> : <ChartLine />}
        <span className="max-sm:sr-only">Compare with peers</span>
      </Button>
    </Hint>
  )
}
