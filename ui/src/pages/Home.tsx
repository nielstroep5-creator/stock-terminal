import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowRight, ArrowUp, Bell, CalendarDays, ChartLine, Check, Download, GripVertical, LayoutDashboard, Layers, Plus, RotateCcw, Search, SlidersHorizontal, Star, Wallet, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertRow } from '@/components/app/AlertMenu'
import { Card, Title } from '@/components/app/Page'
import { alertLink, useLatestAlerts, useMarkRead } from '@/lib/alerts'
import { useWatchlists } from '@/components/app/WatchStar'
import { EChart, useChartColors } from '@/components/chart/EChart'
import { ChangePill } from '@/components/ui/pill'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { big, day, fmt, niceName, pctSigned, tone } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { useSettings } from '@/lib/settings'
import { useRecent } from '@/lib/recent'
import { cn, MOD, rowFocus, rowKeys } from '@/lib/utils'
import { GoogleMark } from '@/components/app/SignInCard'
import type { CompanyRow } from '@/lib/api'
import { Logo } from '@/components/app/Logo'
import { TickerHover } from '@/components/app/TickerHover'
import { Bone, TableBones } from '@/components/app/Skeleton'
import { DataSetupBody, useDataSetup } from '@/components/app/DataSetup'
import { EXT_ICON, EXT_LABEL, EXT_TINT, ExtendedPrice, nySession } from '@/components/app/ExtendedPrice'
import type { Ext } from '@/components/app/ExtendedPrice'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { useToast } from '@/lib/toast'
import { AddBlock } from './dashboard/AddBlock'
import { EarningsWeek, MiniHeatmap, SectorsBlock } from './dashboard/markets'
import { Ago } from '@/components/app/Ago'
import { ChartBlock, EditHint, GoneBlock, HomeEditing, HomeQuotes, MoreLink, Section, TickerBlock } from './dashboard/blocks'
import type { Quote } from './dashboard/blocks'
import { SIZES, SIZE_CLS, TITLE, useHomeLayout } from './dashboard/layout'
import type { Block } from './dashboard/layout'

type IndexQuote = {
  market_state?: string
  stored?: boolean
  regular?: { price: number; change: number; change_pct: number; previous_close?: number; date?: string } | null
  extended?: Ext | null
}
type MarketIndex = { symbol: string; name: string; quote?: IndexQuote | null; chart?: { t: (number | string)[]; close: number[]; daily?: boolean } | null }
type WlRow = { ticker: string; name: string; etf?: boolean; loaded?: boolean; spark?: number[]; price?: number | null; change?: number | null; position: number; r_1m?: number | null; pe?: number | null; earnings_date?: string | null }
type ComingEvent = { ticker: string; name: string; type: 'earnings' | 'ex_dividend' | 'dividend'; date: string; confirmed?: boolean; amount?: number | null; held?: boolean }
type PortfolioBrief = { connected: boolean; source?: string | null; account_currency?: string; totals?: { total_value?: number | null; unrealized_pl?: number | null; unrealized_pct?: number | null; today_pl?: number | null; today_pct?: number | null } }
type IndexJob = { name: string; running: boolean; total: number; done: number; failed: number }

// Yahoo's market state -> the session shown in the tag next to the date (same words and icons as the price lines)
const MKT_SESSION: Record<string, 'open' | 'pre' | 'post' | 'overnight' | 'closed'> = { REGULAR: 'open', PRE: 'pre', PREPRE: 'overnight', POST: 'post', POSTPOST: 'overnight', OVERNIGHT: 'overnight', CLOSED: 'closed' }
const num2 = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))

export function Spark({ values }: { values?: number[] }) {
  if (!values || values.length < 2) return <span className="text-muted-foreground">–</span>
  const w = 72
  const h = 22
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  const pts = values.map((y, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - ((y - lo) / span) * (h - 4)).toFixed(1)}`).join(' ')
  return (
    <svg aria-hidden width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={cn('inline-block fill-none stroke-[1.5]', values[values.length - 1] >= values[0] ? 'stroke-up' : 'stroke-down')}>
      <polyline points={pts} />
    </svg>
  )
}

/** Today's session of one index: green when above yesterday's close (the dotted line), red when below. */
function IndexCard({ x, at }: { x: MarketIndex; at: number }) {
  const nav = useNavigate()
  const c = useChartColors()
  const { settings } = useSettings()
  const r = x.quote?.regular
  const ext = settings.show_extended ? x.quote?.extended : null
  const option = useMemo(() => {
    const d = x.chart
    if (!d?.close.length) return null
    const base = d.daily ? d.close[0] : (r?.previous_close ?? d.close[0])
    const lo = Math.min(...d.close, base)
    const hi = Math.max(...d.close, base)
    const pad = (hi - lo) * 0.06 || 1
    const col = d.close[d.close.length - 1] >= base ? c.up : c.down
    const tip = { trigger: 'axis', backgroundColor: c.card, borderColor: c.border, textStyle: { color: c.text, fontSize: 12 } }
    const line = { type: 'line', showSymbol: false, lineStyle: { width: 1.6, color: col }, itemStyle: { color: col }, areaStyle: { origin: base, color: col + '24' } }
    if (d.daily)
      // no connection: the last closes from the database, one point a day
      return {
        animation: false,
        grid: { left: 0, right: 0, top: 4, bottom: 4 },
        tooltip: { ...tip, formatter: (p: { name: string; value: number }[]) => `${day(p[0].name)} close<br><b>${num2(p[0].value)}</b>` },
        xAxis: { type: 'category', show: false, data: d.t, boundaryGap: false },
        yAxis: { type: 'value', show: false, min: lo - pad, max: hi + pad },
        series: [{ ...line, data: d.close }],
      }
    const t0 = (d.t[0] as number) * 1000
    return {
      animation: false,
      grid: { left: 0, right: 0, top: 4, bottom: 4 },
      tooltip: {
        ...tip,
        formatter: (p: { value: number[] }[]) => `${new Date(p[0].value[0]).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET<br><b>${num2(p[0].value[1])}</b>`,
      },
      xAxis: { type: 'time', show: false, min: t0, max: t0 + 6.5 * 3600e3 },
      yAxis: { type: 'value', show: false, min: lo - pad, max: hi + pad },
      series: [{
        ...line, data: d.t.map((t, i) => [(t as number) * 1000, d.close[i]]),
        markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { type: 'dotted', color: c.muted, width: 1.5 }, data: [{ yAxis: base }] },
      }],
    }
  }, [x, r, c])
  return (
    // the whole card opens the fund (the chart half did nothing although the pointer said it would)
    <Card className="relative flex min-w-0 shrink-0 cursor-pointer snap-start items-stretch gap-3 p-3.5 max-md:w-[84%] transition-colors focus-within:ring-2 focus-within:ring-ring hover:bg-panel xl:gap-4 xl:p-4">
      <button type="button" className="min-w-[105px] text-left outline-none after:absolute after:inset-0 after:content-[''] xl:min-w-[120px]" onClick={() => nav(`/etf/${x.symbol}`)}>
        <div className="text-[13px] font-semibold">{x.symbol}</div>
        <div className="truncate text-xs text-muted-foreground">{x.name}</div>
        <div className="num mt-1.5 text-xl font-bold tracking-tight">{r ? num2(r.price) : '–'}</div>
        {/* change_pct is a fraction (0.0036), like everywhere in the app; it was shown as a percent: -0.00% */}
        {r && <ChangePill value={r.change_pct}>{pctSigned(r.change_pct)}</ChangePill>}
        {x.quote?.stored ? <div className="mt-1 text-xs text-muted-foreground">Close {day(r?.date ?? null, false)}{x.chart?.daily ? ' · last 5 days' : ''}</div> : r ? <Ago at={at} live className="mt-1 block" /> : null}
        {ext && <ExtendedPrice ext={ext} compact plain />}
      </button>
      <div className="min-w-[64px] flex-1">{option ? <EChart option={option} className="h-[96px]" /> : <div className="flex h-[96px] items-center justify-center text-xs text-muted-foreground">No chart without a connection</div>}</div>
    </Card>
  )
}

function MoverList({ title, rows }: { title: string; rows: CompanyRow[] }) {
  const nav = useNavigate()
  return (
    <Card className="min-w-0 py-1">
      <div className="px-4 pt-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{title}</div>
      {rows.map((r) => (
        <button key={r.ticker} type="button" onClick={() => nav(`/stock/${r.ticker}`)} className="flex w-full items-center gap-3 px-4 py-2 text-left outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <Logo t={r.ticker} size={18} keep />
          <TickerHover t={r.ticker}><span className="w-14 shrink-0 text-[13px] font-semibold">{r.ticker}</span></TickerHover>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{niceName(r.name)}</span>
          <span className="num">{fmt(r.close, 'usdps')}</span>
          <span className="flex w-20 justify-end"><ChangePill value={r.change} arrow={false}>{pctSigned(r.change)}</ChangePill></span>
        </button>
      ))}
    </Card>
  )
}

/** A new install has no companies yet: the starter pack (a few minutes) first, the same choices as the pop-up after the
    welcome screen; loading from the SEC company by company stays as the slow way (the same job as "Load S&P 500.bat"). */
function GetStarted() {
  const [name, setName] = useState<string | null>(null)
  const setup = useDataSetup()
  const job = useQuery({
    queryKey: ['load-index', name],
    queryFn: () => api.get<IndexJob>(`/api/load-index/${name}`),
    enabled: !!name,
    refetchInterval: (q) => (q.state.data && !q.state.data.running ? false : 4000),
  })
  const start = async (n: string) => {
    await api.post(`/api/load-index/${n}`, {})
    setName(n)
  }
  const j = job.data
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"><Download className="size-[18px]" /></span>
        <div>
          <h2 className="text-[15px] font-semibold">Get started</h2>
          <p className="text-muted-foreground">The app has no companies yet. The quickest way: the S&amp;P 500 in one download.</p>
        </div>
      </div>
      {j ? (
        <div className="flex flex-col gap-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${j.total ? (100 * j.done) / j.total : 0}%` }} />
          </div>
          <span className="text-muted-foreground">
            {j.running ? `Loading: ${j.done} of ${j.total} companies done` : `Finished: ${j.done} of ${j.total} companies loaded`}
            {j.failed ? ` · ${j.failed} could not be loaded` : ''}. {j.running && 'Companies show up here as soon as they are in.'}
          </span>
        </div>
      ) : (
        <>
          {setup.data && <div className="max-w-2xl"><DataSetupBody info={setup.data} /></div>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
            <span>Other ways, straight from the SEC (slower, works without the download page):</span>
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void start('popular')}>30 popular companies (a few minutes)</Button>
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void start('sp500')}>the S&amp;P 500 one by one (several hours)</Button>
          </div>
        </>
      )}
    </Card>
  )
}

const EV_LABEL = { earnings: 'Earnings', ex_dividend: 'Ex-dividend', dividend: 'Dividend paid' } as const

/** Earnings and dividend dates of everything you watch or hold, the coming 30 days. */
function ComingUp({ inWeek = false }: { inWeek?: boolean }) {
  const { canUsePersonal } = useAuth()
  const nav = useNavigate()
  const stored = useQuery({ queryKey: ['coming-up'], queryFn: () => api.get<{ events: ComingEvent[] }>('/api/coming-up'), enabled: canUsePersonal })
  const fresh = useQuery({
    queryKey: ['coming-up', 'fresh'],
    queryFn: () => api.get<{ events: ComingEvent[] }>('/api/coming-up?refresh=1'),
    enabled: canUsePersonal && (!!stored.data || stored.isError),
    retry: false,
    staleTime: 3600e3,
  })
  if (!canUsePersonal) return inWeek ? null : <EditHint title="Coming up">Sign in to see earnings and dividend dates for your holdings and watchlists.</EditHint>
  const ev = (fresh.data ?? stored.data)?.events ?? []
  const card = (
    <Card className={cn('min-w-0', inWeek ? 'py-1' : 'py-2')}>
      {inWeek && (
        <div className="flex items-center gap-2 px-4 pt-3 pb-1">
          <CalendarDays className="size-4 text-muted-foreground" />
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Coming up · 30 days</span>
        </div>
      )}
      {ev.length === 0 ? (
        <p className="px-4 py-3 text-muted-foreground">{stored.isLoading || fresh.isLoading ? 'Looking for dates…' : 'No earnings or dividend dates for your companies in the coming 30 days.'}</p>
      ) : (
        ev.slice(0, 10).map((e) => (
          <button key={`${e.ticker}-${e.type}-${e.date}`} type="button" onClick={() => nav(`/stock/${e.ticker}`)} className="flex w-full items-center gap-3 px-4 py-1.5 text-left outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <span className="num w-14 shrink-0 text-muted-foreground">{day(e.date, false)}</span>
            <Logo t={e.ticker} size={16} keep />
            <TickerHover t={e.ticker}><span className="w-14 shrink-0 text-[13px] font-semibold">{e.ticker}</span></TickerHover>
            <span className="min-w-0 flex-1 truncate">
              {EV_LABEL[e.type]}
              {e.type === 'earnings' && e.confirmed === false ? <span className="text-muted-foreground"> (expected)</span> : null}
              {e.amount && e.type !== 'earnings' ? <span className="text-muted-foreground"> · ${e.amount.toFixed(2)}</span> : null}
            </span>
            {e.held && <span className="rounded bg-secondary px-1.5 text-[11px] text-muted-foreground">held</span>}
          </button>
        ))
      )}
    </Card>
  )
  return inWeek ? card : <Section title="Coming up" side={<span className="truncate text-muted-foreground">Earnings and dividends, the next 30 days</span>}>{card}</Section>
}

/** The latest alerts (prices, results, dividends, analysts) with the unread count; hidden until there is one. */
function AlertsCard({ inWeek = false }: { inWeek?: boolean }) {
  const { canUsePersonal } = useAuth()
  const nav = useNavigate()
  const markRead = useMarkRead()
  // Share Topbar's AlertMenu query cache (limit=8) instead of issuing a second /api/alerts request on boot.
  const q = useLatestAlerts(8)
  const d = q.data
  if (!canUsePersonal) return inWeek ? null : <EditHint title="Alerts">Sign in to view your latest alerts.</EditHint>
  if (!d || !d.items.length) return inWeek ? null : <EditHint title="Alerts">Your latest alerts show here as soon as there is one. Set them up on the Alerts page or with the bell on a stock.</EditHint>
  const card = (
    <Card className={cn('min-w-0', inWeek ? 'py-1' : 'py-2')}>
      {inWeek && (
        <div className="flex items-center gap-2 px-4 pt-3 pb-1">
          <Bell className="size-4 text-muted-foreground" />
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Alerts{d.unread ? ` · ${d.unread} unread` : ''}</span>
          <div className="grow" />
          <Link to="/alerts/list" className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">All <ArrowRight className="size-3.5" /></Link>
        </div>
      )}
      <div className="px-2 pb-1">
        {d.items.slice(0, 5).map((i) => (
          <AlertRow key={i.id} i={i} compact onOpen={(x) => { if (!x.read) void markRead({ ids: [x.id] }); nav(alertLink(x) ?? '/alerts/list') }} />
        ))}
      </div>
    </Card>
  )
  return inWeek ? card : (
    <Section title="Alerts" side={<>{d.unread ? <span className="text-muted-foreground">{d.unread} unread</span> : null}<span className="grow" /><MoreLink to="/alerts/list">All</MoreLink></>}>{card}</Section>
  )
}

/** Your portfolio in one card (Trading 212 connected, or your own trades): stored immediately, then live daily moves. */
function PortfolioBriefCard({ inWeek = false }: { inWeek?: boolean }) {
  const { canUsePersonal } = useAuth()
  const stored = useQuery({ queryKey: ['portfolio', 'stored'], queryFn: () => api.get<PortfolioBrief>('/api/portfolio'), enabled: canUsePersonal, retry: false })
  const live = useQuery({
    queryKey: ['portfolio', 'brief-quotes'],
    queryFn: () => api.get<PortfolioBrief>('/api/portfolio?quotes=1'),
    enabled: canUsePersonal && (!!stored.data?.connected || stored.data?.source === 'own'),
    refetchInterval: 60_000,
    retry: false,
  })
  if (!canUsePersonal) return inWeek ? null : <EditHint title="Portfolio">Sign in to see your portfolio summary here.</EditHint>
  const p = live.data ?? stored.data
  // a grey card while it loads: a block that appears late makes the blocks around it jump (with Fill gaps even swap)
  if (!p && stored.isLoading) return inWeek ? null : <Section title="Portfolio"><Bone className="h-[78px] w-full rounded-xl" /></Section>
  if (!(p?.connected || p?.source === 'own') || !p.totals)
    return inWeek ? null : <EditHint title="Portfolio">Your portfolio's value shows here once you connect Trading 212 or add your own trades on the Portfolio page.</EditHint>
  const t = p.totals
  const cur = p.account_currency === 'USD' ? '$' : p.account_currency === 'EUR' ? '€' : p.account_currency === 'GBP' ? '£' : ''
  const card = (
    <Link to="/portfolio" className="flex items-center gap-4 rounded-xl border bg-card p-4 outline-none transition-colors hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring/50">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"><Wallet className="size-[18px]" /></span>
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{inWeek ? 'Portfolio' : 'Total value'}</div>
        <div className="num text-lg font-bold">{t.total_value != null ? `${cur}${big(t.total_value)}` : '–'}</div>
      </div>
      <div className="num text-right text-[13px]">
        <div className={tone(t.today_pct)}>{t.today_pct != null ? `${pctSigned(t.today_pct)} today` : 'Today –'}</div>
        <div className={cn('text-muted-foreground', tone(t.unrealized_pct))}>{t.unrealized_pct != null ? `${pctSigned(t.unrealized_pct)} total` : ''}</div>
      </div>
      <ArrowRight className="size-4 text-muted-foreground" />
    </Link>
  )
  return inWeek ? card : <Section title="Portfolio">{card}</Section>
}

function SessionTag({ session }: { session: 'open' | 'pre' | 'post' | 'overnight' | 'closed' }) {
  if (session === 'open')
    return (
      <span className="inline-flex items-center gap-1.5 self-center rounded-md bg-up-bg px-1.5 py-0.5 text-xs font-semibold text-up">
        <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-up" />
        Market open
      </span>
    )
  if (session === 'closed') return <span className="self-center rounded-md bg-secondary px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">Market closed</span>
  const Icon = EXT_ICON[session]
  return (
    <span className="inline-flex items-center gap-1 self-center rounded-md bg-secondary px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
      <Icon aria-hidden className={cn('size-3.5', EXT_TINT[session])} />
      {EXT_LABEL[session]}
    </span>
  )
}

/** The companies and ETFs you opened last: back in one click (N1). */
function RecentRow({ changes }: { changes?: CompanyRow[] }) {
  const recent = useRecent().slice(0, 8)
  const ch = new Map((changes ?? []).map((r) => [r.ticker, r.change]))
  // ETFs (and anything else outside the company list) get today's change from a live quote
  const rest = recent.filter((r) => !ch.has(r.t)).map((r) => r.t)
  const quotes = useQuery({
    queryKey: ['quotes', rest.join(',')],
    queryFn: () => api.get<Record<string, IndexQuote | null>>(`/api/quotes?tickers=${encodeURIComponent(rest.join(','))}`),
    enabled: recent.length >= 2 && rest.length > 0,
    refetchInterval: 60_000,
    retry: false,
  })
  for (const t of rest) ch.set(t, quotes.data?.[t]?.regular?.change_pct ?? null)
  if (recent.length < 2) return <EditHint>The stocks and ETFs you open last show here, once you have opened two.</EditHint>
  return (
    <nav aria-label="Recently viewed" className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-[13px] text-muted-foreground">Recently viewed</span>
      {recent.map((r) => {
        const c = ch.get(r.t)
        return (
          <Link key={r.t} to={`/${r.kind}/${r.t}`} title={r.name} className="inline-flex items-center gap-1.5 rounded-full border bg-card py-1 pr-2.5 pl-1.5 text-[13px] outline-none transition-colors hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring">
            <Logo t={r.t} size={18} keep />
            <span className="font-semibold">{r.t}</span>
            {c !== null && c !== undefined && <span className={cn('num text-xs', tone(c))}>{pctSigned(c)}</span>}
          </Link>
        )
      })}
    </nav>
  )
}

/** Guests: one line where the watchlist would be (no banner, no card). */
function GuestWatchLine() {
  const { oauthEnabled, signIn, openSignInPrompt } = useAuth()
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[13px] text-muted-foreground">
      <Star className="size-4" /> Your watchlist movers show here.
      <button type="button" onClick={() => (oauthEnabled ? signIn() : openSignInPrompt('Sign in with Google to keep watchlists and see their movers on Home.'))} className="font-semibold text-primary hover:underline">Sign in</button>
    </p>
  )
}

/** One watchlist as a short table: the list you picked for this block, else the one last open on the Watchlist page. */
function WatchlistBlock({ listId, editing }: { listId?: number; editing: boolean }) {
  const { canUsePersonal } = useAuth()
  const nav = useNavigate()
  const { pref } = useSettings()
  const { data: lists } = useWatchlists()
  const list = listId !== undefined ? lists?.find((l) => l.id === listId) : (lists?.find((l) => l.id === pref('ui2', 'wl_id', 0)) ?? lists?.[0])
  const wlStored = useQuery({
    queryKey: ['watchlist-rows', list?.id, 'stored'],
    queryFn: () => api.get<{ rows: WlRow[] }>(`/api/watchlists/${list?.id}/rows?live=0`),
    enabled: canUsePersonal && !!list?.tickers.length,
    retry: false,
  })
  const wlLive = useQuery({
    queryKey: ['watchlist-rows', list?.id, 'live'],
    queryFn: () => api.get<{ rows: WlRow[] }>(`/api/watchlists/${list?.id}/rows?live=1`),
    enabled: canUsePersonal && !!list?.tickers.length && (!!wlStored.data || wlStored.isError),
    refetchInterval: 60_000,
    retry: false,
  })
  const wlData = wlLive.data && wlLive.dataUpdatedAt >= wlStored.dataUpdatedAt ? wlLive.data : (wlStored.data ?? wlLive.data)
  if (!canUsePersonal) return editing ? <EditHint title="Watchlist">Sign in to see your watchlists on Home.</EditHint> : <GuestWatchLine />
  if (lists && listId !== undefined && !list) return editing ? <GoneBlock text="This watchlist no longer exists. Remove the block, or add another list." /> : null
  // rows on their way: grey rows of about the right height instead of "This list is empty"
  if (!lists || (list?.tickers.length && !wlData && (wlStored.isLoading || wlLive.isLoading)))
    return (
      <Section title={list?.name ?? 'Watchlist'}>
        <Bone className="w-full rounded-xl" style={{ height: 52 + 36 * Math.min(list?.tickers.length ?? 3, 10) }} />
      </Section>
    )
  if (!(list && wlData && wlData.rows.length > 0))
    return (
      <Section title={list?.name ?? 'Watchlist'}>
        <Card className="p-card text-muted-foreground">
          {list ? 'This list is empty. ' : ''}Star a company (☆ next to its name) to follow it here. <Link to="/watchlist" className="font-medium text-primary hover:underline">Open the Watchlist</Link>
        </Card>
      </Section>
    )
  return (
    <Section title={list.name} side={<MoreLink to={`/watchlist/${list.id}`}>All {list.tickers.length}</MoreLink>}>
      <Card className="min-w-0 overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>Company</th>
              <th className="@max-xl:hidden">3 months</th>
              <th>Price</th>
              <th>Today</th>
              <th className="@max-4xl:hidden">1 month</th>
              <th className="@max-2xl:hidden">P/E</th>
              <th className="@max-2xl:hidden">Next earnings</th>
            </tr>
          </thead>
          <tbody onFocus={rowFocus} onKeyDown={(e) => rowKeys(e)}>
            {[...wlData.rows].sort((a, b) => a.position - b.position).slice(0, 8).map((r, i) => (
              <tr key={r.ticker} tabIndex={i === 0 ? 0 : -1} aria-label={`${r.ticker}, open`} className="cursor-pointer" onClick={() => nav(r.etf ? `/etf/${r.ticker}` : r.loaded ? `/stock/${r.ticker}` : `/load/${r.ticker}`)}>
                <td>
                  <div className="flex max-w-[300px] items-center gap-2">
                    <Logo t={r.ticker} size={18} keep />
                    <TickerHover t={r.ticker}><span className="w-14 shrink-0 font-semibold">{r.ticker}</span></TickerHover>
                    <span className="min-w-0 truncate text-muted-foreground @max-md:hidden" title={niceName(r.name)}>{r.name !== r.ticker ? niceName(r.name) : ''}</span>
                  </div>
                </td>
                <td className="@max-xl:hidden"><Spark values={r.spark} /></td>
                <td>{fmt(r.price, 'usdps')}</td>
                <td><ChangePill value={r.change} arrow={false}>{pctSigned(r.change)}</ChangePill></td>
                <td className={cn('@max-4xl:hidden', tone(r.r_1m))}>{pctSigned(r.r_1m)}</td>
                <td className="@max-2xl:hidden">{fmt(r.pe, 'x')}</td>
                <td className="text-muted-foreground @max-2xl:hidden">{r.earnings_date ? day(r.earnings_date, false) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </Section>
  )
}

/** The frame around a block while you customize Home: drag handle, size, move, remove. */
function EditFrame({ b, i, n, layout, children, drag, onMove, onRemove }: { b: Block; i: number; n: number; layout: ReturnType<typeof useHomeLayout>; children: ReactNode; drag: { from: number | null; over: number | null; start: (i: number) => void; enter: (i: number) => void; drop: (i: number) => void; end: () => void }; onMove: (from: number, to: number, what: string) => void; onRemove: (b: Block, what: string) => void }) {
  const { data: lists } = useWatchlists()
  const what = b.kind === 'ticker' ? b.t : b.kind === 'chart' ? b.name : b.kind === 'watchlist' ? (b.list !== undefined ? (lists?.find((l) => l.id === b.list)?.name ?? 'Watchlist') : 'Watchlist (the one open last)') : TITLE[b.kind]
  const btn = 'rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 disabled:pointer-events-none'
  return (
    <div
      className={cn('flex flex-col gap-2 rounded-xl p-2 outline-2 outline-offset-2 outline-border outline-dashed', drag.over === i && drag.from !== i && 'outline-primary bg-accent/40', drag.from === i && 'opacity-50')}
      onDragOver={(e) => { if (drag.from !== null) { e.preventDefault(); drag.enter(i) } }}
      onDrop={(e) => { e.preventDefault(); drag.drop(i) }}
    >
      <div draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.id); drag.start(i) }} onDragEnd={drag.end} className="flex cursor-grab items-center gap-1.5 rounded-lg border bg-card px-2 py-1 shadow-xs active:cursor-grabbing">
        {/* the handle also moves the block with the keyboard: arrow up / down (or Alt+arrow), like a watchlist row */}
        <Hint label="Drag, or focus and use the arrow keys, to move">
          <span
            role="button"
            tabIndex={0}
            aria-label={`Move ${what}: block ${i + 1} of ${n}. Arrow up or down to move it.`}
            className="rounded p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              const to = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? i - 1 : i + 1
              if (to >= 0 && to < n) onMove(i, to, what)
            }}
          >
            <GripVertical aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </span>
        </Hint>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={what}>{what}</span>
        <Segmented label={`Size of ${what} (on a wide window)`} className="scale-90 max-lg:hidden" value={b.size} onChange={(v) => layout.patch(b.id, { size: v })} options={SIZES} />
        <Hint label="Move earlier"><button type="button" aria-label={`Move ${what} earlier`} className={btn} disabled={i === 0} onClick={() => onMove(i, i - 1, what)}><ArrowUp className="size-4" /></button></Hint>
        <Hint label="Move later"><button type="button" aria-label={`Move ${what} later`} className={btn} disabled={i === n - 1} onClick={() => onMove(i, i + 1, what)}><ArrowDown className="size-4" /></button></Hint>
        <Hint label="Remove from Home"><button type="button" aria-label={`Remove ${what} from Home`} className={cn(btn, 'hover:text-down')} onClick={() => onRemove(b, what)}><X className="size-4" /></button></Hint>
      </div>
      <div className="min-h-10">{children}</div>
    </div>
  )
}

const FEATURED_ORDER = ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA', 'LLY', 'JPM', 'V', 'WMT']

/** Public web hero & flagship companies strip shown to logged-out visitors in cloud mode. */
function GuestHero({ companies, loading, onSearch }: { companies?: CompanyRow[]; loading?: boolean; onSearch?: () => void }) {
  const { oauthEnabled, aiEnabled, etfCount: authEtfCount, signIn, openSignInPrompt } = useAuth()
  const hasScreenerFlag = companies?.some((r) => r.in_screener !== undefined)
  const total = hasScreenerFlag
    ? (companies?.filter((r) => r.in_screener).length ?? 0)
    : (companies?.length ?? 0)
  const etfCount = authEtfCount ?? 0
  const featured = useMemo(() => {
    const rows = companies ?? []
    if (!rows.length) return []
    const withCap = rows.filter((r) => typeof r.market_cap === 'number' && r.market_cap > 0)
    if (withCap.length >= 4) {
      return [...withCap].sort((a, b) => (b.market_cap ?? 0) - (a.market_cap ?? 0)).slice(0, 8)
    }
    const byT = new Map(rows.map((r) => [r.ticker, r]))
    const picked: CompanyRow[] = []
    for (const t of FEATURED_ORDER) {
      const r = byT.get(t)
      if (r) picked.push(r)
    }
    for (const r of rows) {
      if (picked.length >= 8) break
      if (!picked.some((x) => x.ticker === r.ticker)) picked.push(r)
    }
    return picked.slice(0, 8)
  }, [companies])

  const eyebrowParts = [
    total > 0 ? `${total.toLocaleString('en-US')} US companies` : 'US stocks',
    ...(etfCount > 0 ? [`${etfCount.toLocaleString('en-US')} ETFs`] : []),
    'SEC filings',
    ...(aiEnabled ? ['AI overviews'] : []),
  ]

  return (
    <div className="flex flex-col gap-5">
      <Card className="p-5 sm:p-6">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="text-[11px] font-semibold tracking-wider text-primary uppercase">
              {eyebrowParts.join(' · ')}
            </div>
            <h2 className="text-xl font-bold tracking-tight sm:text-[26px] sm:leading-8">
              Financial research built on primary filings
            </h2>
            <p className="max-w-2xl text-[13.5px] leading-relaxed text-muted-foreground">
              {aiEnabled
                ? 'Explore standardized financial statements, valuation ratios, revenue segments, earnings history, and AI overviews — free to browse with no account required.'
                : 'Explore standardized financial statements, valuation ratios, revenue segments, and earnings history — free to browse with no account required.'}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            {onSearch && (
              <button
                type="button"
                onClick={onSearch}
                className="flex h-10 w-full items-center gap-2.5 rounded-lg border bg-panel px-3.5 md:hidden text-left text-[13.5px] text-muted-foreground transition-colors outline-none hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring sm:max-w-md"
              >
                <Search className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">Search any company or ETF (NVDA, AAPL, SPY…)</span>
                <kbd className="rounded border bg-card px-1.5 py-px font-sans text-[11px] whitespace-nowrap max-sm:hidden">{MOD} K</kbd>
              </button>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="default">
                <Link to="/screener"><SlidersHorizontal /> Screener</Link>
              </Button>
              <Button asChild>
                <Link to="/compare"><ChartLine /> Compare</Link>
              </Button>
              <Button asChild>
                <Link to="/earnings"><CalendarDays /> Earnings</Link>
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t pt-3 text-xs text-muted-foreground">
            <span>Want personal watchlists, portfolio tracking, price alerts, and synced settings?</span>
            <button
              type="button"
              onClick={() => (oauthEnabled ? signIn() : openSignInPrompt('Sign in with Google to save personal watchlists, portfolio holdings, and alerts.'))}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2.5 font-semibold text-primary outline-none hover:bg-secondary hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-0 md:px-0 md:hover:bg-transparent"
            >
              <GoogleMark className="size-3.5" />
              Continue with Google
            </button>
          </div>
        </div>
      </Card>

      {(featured.length > 0 || loading) && (
        <Section title="Popular companies" side={<MoreLink to="/screener">Open Screener</MoreLink>}>
          {featured.length > 0 ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {featured.map((r) => (
                <TickerHover key={r.ticker} t={r.ticker}>
                <Link
                  to={`/stock/${r.ticker}`}
                  className="group flex flex-col gap-2 rounded-xl border bg-card p-3.5 outline-none transition-colors hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex items-center gap-2">
                    <Logo t={r.ticker} size={22} keep />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-semibold group-hover:text-primary">{r.ticker}</div>
                      <div className="truncate text-xs text-muted-foreground">{niceName(r.name)}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-1.5 pt-0.5">
                    <span className="num text-[14px] font-semibold">{fmt(r.close, 'usdps')}</span>
                    {r.change !== null && r.change !== undefined ? (
                      <ChangePill value={r.change} arrow={false}>{pctSigned(r.change)}</ChangePill>
                    ) : r.market_cap ? (
                      <span className="num text-xs text-muted-foreground">{big(r.market_cap)}</span>
                    ) : null}
                  </div>
                </Link>
                </TickerHover>
              ))}
            </div>
          ) : (
            <div role="status" aria-busy="true" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <span className="sr-only">Loading popular companies…</span>
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="flex flex-col gap-2 rounded-xl border bg-card p-3.5">
                  <div className="flex items-center gap-2">
                    <Bone className="size-[22px] shrink-0 rounded-[22%]" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <Bone className="h-3.5 w-14" />
                      <Bone className="h-3 w-24 max-w-full" />
                    </div>
                  </div>
                  <div className="flex items-baseline justify-between gap-1.5 pt-0.5">
                    <Bone className="h-4 w-16" />
                    <Bone className="h-5 w-14 rounded-full" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}
    </div>
  )
}

export function HomePage({ onSearch }: { onSearch?: () => void }) {
  const { isCloud, user, canUsePersonal } = useAuth()
  const isGuestCloud = isCloud && !user
  const { settings, pref, setPref } = useSettings()
  // a small block moves up into a gap the row above left (a half-width block next to a full-width one)
  const dense = pref('ui2', 'home_dense', true)
  const layout = useHomeLayout()
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const addingClosedAt = useRef(0)
  const [from, setFrom] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const drag = { from, over, start: (i: number) => setFrom(i), enter: (i: number) => setOver(i), drop: (i: number) => { if (from !== null) layout.move(from, i); setFrom(null); setOver(null) }, end: () => { setFrom(null); setOver(null) } }
  // what a screen reader hears after a block moved or went (the arrows and the keyboard handle)
  const [said, setSaid] = useState('')
  const undo = useRef<Block[] | null>(null)
  const onMove = (a: number, b: number, what: string) => {
    layout.move(a, b)
    setSaid(`${what} moved to place ${b + 1} of ${layout.blocks.length}`)
    // keep the keyboard on the moved block's handle (React keeps the element, the page may scroll)
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-block="${layout.blocks[a].id}"] [role="button"][tabindex="0"]`)?.focus(), 0)
  }
  const onRemove = (b: Block, what: string) => {
    undo.current = layout.blocks
    layout.remove(b.id)
    setSaid(`${what} removed from Home`)
    toast(<span className="inline-flex items-center gap-3">{what} removed <button type="button" className="font-semibold underline" onClick={() => { if (undo.current) layout.save(undo.current); undo.current = null }}>Undo</button></span>)
  }
  // Esc leaves Customize (when no pop-up is open: there Esc closes the pop-up only)
  useEffect(() => {
    if (!editing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !adding && Date.now() - addingClosedAt.current > 150 && !document.querySelector('[role="dialog"]')) {
        setEditing(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, adding])
  // one live-quote request for every stock / ETF block (each block used to ask on its own, every minute)
  const tickerList = layout.blocks.filter((b) => b.kind === 'ticker').map((b) => (b as { t: string }).t).sort().join(',')
  const blockQuotes = useQuery({ queryKey: ['quotes', 'home', tickerList], queryFn: () => api.get<Record<string, Quote | null>>(`/api/quotes?tickers=${encodeURIComponent(tickerList)}`), enabled: !!tickerList, refetchInterval: 60_000, retry: false })
  const sharedQuotes = useMemo(() => ({ data: blockQuotes.data, loading: blockQuotes.isLoading }), [blockQuotes.data, blockQuotes.isLoading])
  // Stored/cached market & company data render immediately; live Yahoo quotes upgrade only after stored data lands.
  const marketStored = useQuery({ queryKey: ['market', 'stored'], queryFn: () => api.get<{ indexes: MarketIndex[] }>('/api/market?live=0'), retry: false })
  const marketLive = useQuery({
    queryKey: ['market', 'live'],
    queryFn: () => api.get<{ indexes: MarketIndex[] }>('/api/market?live=1'),
    enabled: !!marketStored.data || marketStored.isError,
    refetchInterval: 60_000,
    retry: false,
  })
  const market = {
    data: marketLive.data ?? marketStored.data,
    dataUpdatedAt: marketLive.data ? marketLive.dataUpdatedAt : marketStored.dataUpdatedAt,
    isError: marketLive.isError && marketStored.isError,
  }
  const companiesStored = useQuery({ queryKey: ['companies'], queryFn: () => api.get<CompanyRow[]>('/api/companies'), staleTime: 5 * 60_000, retry: false })
  const companiesLive = useQuery({
    queryKey: ['companies', 'live'],
    queryFn: () => api.get<CompanyRow[]>('/api/companies?live=1'),
    enabled: !!companiesStored.data || companiesStored.isError,
    refetchInterval: 60_000,
    retry: false,
  })
  const companies = {
    data: companiesLive.data ?? companiesStored.data,
    isLoading: !companiesLive.data && !companiesStored.data && (companiesStored.isLoading || companiesLive.isLoading),
  }
  const toast = useToast()

  // movers: large and mid caps (>= $2B) unless you removed that chip; tiny companies otherwise fill the list
  const moversAll = pref('ui2', 'home_movers_all', false)
  const movers = useMemo(() => {
    const ch = (companies.data ?? []).filter((r) => r.change !== null && r.change !== undefined && (moversAll || (r.market_cap ?? 0) >= 2e9)).sort((a, b) => (b.change as number) - (a.change as number))
    const n = Math.min(6, Math.floor(ch.length / 2) || 1)
    return ch.length ? { up: ch.slice(0, n), down: ch.slice(-n).reverse() } : null
  }, [companies.data, moversAll])
  // which session the moves are from: "today, live" or the date of the last close in the database
  const moveDay = useMemo(() => {
    const rows = companies.data ?? []
    if (rows.some((r) => r.live)) return 'today, live'
    const d = rows.map((r) => r.date).filter(Boolean).sort().pop()
    return d ? `session of ${day(d, false)}` : 'latest session'
  }, [companies.data])
  // the trading session now: the session of the extended price Yahoo is quoting live, else its market state.
  // On the weekend (Friday 8 PM to Sunday 8 PM New York time) nothing trades, whatever the last price was
  const q0 = market.data?.indexes.find((x) => x.quote && !x.quote.stored)?.quote
  const session = nySession() === 'closed' ? 'closed' : ((q0?.extended?.live ? q0.extended.session : undefined) ?? (q0?.market_state ? MKT_SESSION[q0.market_state] : undefined))
  const empty = companies.data && companies.data.length === 0
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  const screenerCount = companies.data?.filter((r) => r.in_screener).length ?? 0
  const links: [string, string, string, ReactNode][] = [
    [
      '/screener',
      'Screener',
      screenerCount
        ? `All ${screenerCount} companies: filter, sort and compare`
        : isCloud
          ? 'Filter and sort US companies by valuation, growth and quality'
          : 'Filter and sort every company in your database',
      <SlidersHorizontal key="i" />,
    ],
    ['/etfs', 'ETFs', 'Index funds: costs, returns, holdings and dividends', <Layers key="i" />],
    isGuestCloud
      ? ['/earnings', 'Earnings', 'Upcoming dates, analyst estimates and quarterly surprises', <CalendarDays key="i" />]
      : ['/watchlist', 'Watchlist', 'Your own lists: live prices, returns, valuation and coming results', <Star key="i" />],
    ['/compare', 'Compare', 'Chart revenue, margins, growth and more side by side', <ChartLine key="i" />],
  ]

  const render = (b: Block): ReactNode => {
    switch (b.kind) {
      case 'recent':
        return <RecentRow changes={companies.data} />
      case 'markets':
        return (
          <Section title="Markets">
            {market.data ? (
              // phones: one row you swipe sideways (each card most of the width, the next one peeking in)
              <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-2 md:gap-4 2xl:grid-cols-4 md:overflow-visible md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden">
                {market.data.indexes.map((x) => <IndexCard key={x.symbol} x={x} at={market.dataUpdatedAt} />)}
              </div>
            ) : (
              market.isError ? (
                <Card className="p-card text-muted-foreground">Market data is not available right now (no internet connection?).</Card>
              ) : (
                // the size of the three index cards, so nothing below jumps when they arrive
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-4" aria-busy>
                  {[0, 1, 2, 3].map((i) => <Bone key={i} className="h-[130px] w-full rounded-xl" />)}
                </div>
              )
            )}
          </Section>
        )
      case 'watchlist':
        return <WatchlistBlock listId={b.list} editing={editing} />
      case 'heatmap':
        return <MiniHeatmap />
      case 'sectors':
        return <SectorsBlock />
      case 'earnings':
        return <EarningsWeek companies={companies.data} />
      case 'week':
        if (!canUsePersonal && !editing) return null
        return (
          <Section title="Your week">
            <div className="flex flex-col gap-4">
              <PortfolioBriefCard inWeek />
              <ComingUp inWeek />
              <AlertsCard inWeek />
            </div>
          </Section>
        )
      case 'portfolio':
        return <PortfolioBriefCard />
      case 'coming':
        return <ComingUp />
      case 'alerts':
        return <AlertsCard />
      case 'movers':
        return (
          <Section
            title="Biggest moves"
            side={
              <>
                {moversAll ? (
                  <button type="button" onClick={() => setPref('ui2', 'home_movers_all', false)} className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-dashed px-2 text-xs text-muted-foreground hover:text-foreground"><Plus className="size-3" /> Large &amp; mid caps only</button>
                ) : (
                  <Hint label="Companies worth $2 billion or more. Remove to include every size.">
                    <button type="button" aria-label="Remove the filter Large and mid caps (market cap $2B or more)" onClick={() => setPref('ui2', 'home_movers_all', true)} className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border bg-card px-2 text-xs font-medium">Large &amp; mid caps <X className="size-3" /></button>
                  </Hint>
                )}
                <span className="min-w-0 truncate text-muted-foreground max-sm:hidden">{moveDay}</span>
                <span className="grow" />
                <MoreLink to={`/screener?${moversAll ? '' : 'f=market_cap-gt-2000000000&'}v=performance&s=change-desc`}>View all</MoreLink>
              </>
            }
          >
            {movers ? (
              <div className="grid grid-cols-1 gap-4 @2xl:grid-cols-2">
                <MoverList title="Top gainers" rows={movers.up} />
                <MoverList title="Top losers" rows={movers.down} />
              </div>
            ) : companies.isLoading ? (
              <div role="status" aria-busy="true" className="grid grid-cols-1 gap-4 @2xl:grid-cols-2">
                <span className="sr-only">Loading biggest moves…</span>
                <TableBones rows={6} />
                <TableBones rows={6} />
              </div>
            ) : (
              <Card className="p-card text-muted-foreground">{empty ? 'No companies yet.' : 'Prices are not available right now.'}</Card>
            )}
          </Section>
        )
      case 'links':
        return (
          <Section title="Shortcuts">
          <div className="grid grid-cols-1 gap-4 @xl:grid-cols-2 @5xl:grid-cols-4">
            {links.map(([to, title, text, icon]) => (
              <Link key={to} to={to} className="group flex items-start gap-3 rounded-xl border bg-card p-4 outline-none transition-colors hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring/50">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground [&_svg]:size-[18px]">{icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{title}</span>
                  <span className="block text-[13px] text-muted-foreground">{text}</span>
                </span>
                <ArrowRight className="mt-1 size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </Link>
            ))}
          </div>
          </Section>
        )
      case 'ticker':
        return <TickerBlock t={b.t} name={b.name} etf={b.etf} range={b.r ?? '1D'} onRange={(r) => layout.patch(b.id, { r })} />
      case 'chart':
        return <ChartBlock name={b.name} q={b.q} />
    }
  }

  return (
    <main className={cn('flex flex-col gap-6 p-4 sm:gap-7 sm:p-6', settings.page_width === 'centered' && 'mx-auto w-full max-w-[1180px]')}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Title text="Home" />
        <h1 className="text-[22px] font-bold tracking-tight">Home</h1>
        <span className="text-muted-foreground">{today}</span>
        {session ? <SessionTag session={session} /> : null}
        <div className="grow" />
        {!isGuestCloud && (
          <div className="flex flex-wrap items-center gap-2 self-center">
            {editing ? (
              <>
                {layout.custom && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const before = layout.blocks
                      layout.reset()
                      toast(<span className="inline-flex items-center gap-3">Home is back to the standard layout <button type="button" className="font-semibold underline" onClick={() => layout.save(before)}>Undo</button></span>)
                    }}
                  >
                    <RotateCcw /> Standard layout
                  </Button>
                )}
                <Hint label="On: a smaller block moves up into the gap a row left open, so Home has no holes. Off: blocks stay strictly in your order.">
                  <label className="mr-1 flex items-center gap-2 text-[13px]">
                    <Switch checked={dense} onCheckedChange={(v) => setPref('ui2', 'home_dense', v)} aria-label="Fill gaps" />
                    Fill gaps
                  </label>
                </Hint>
                <Button onClick={() => setAdding(true)}><Plus /> Add</Button>
                <Button variant="default" onClick={() => setEditing(false)}><Check /> Done</Button>
              </>
            ) : (
              <Hint label="Choose what Home shows: any watchlist, stock, ETF or Compare chart, in your order and size">
                <Button onClick={() => setEditing(true)}><LayoutDashboard /> Customize</Button>
              </Hint>
            )}
          </div>
        )}
      </header>

      {isGuestCloud && !editing && <GuestHero companies={companies.data} loading={companies.isLoading} onSearch={onSearch} />}

      {empty && !isCloud && <GetStarted />}

      {editing && (
        <p className="-mt-3 text-[13px] text-muted-foreground">
          Drag a block by its bar (or focus the handle and use the arrow keys)<span className="max-lg:hidden">, pick its size,</span> or remove it. Esc or Done when you are finished.
        </p>
      )}
      <div aria-live="polite" className="sr-only">{said}</div>

      <HomeEditing.Provider value={editing}>
      <HomeQuotes.Provider value={tickerList ? sharedQuotes : null}>
      <div className={cn('grid grid-cols-1 items-start gap-x-4 gap-y-7 lg:grid-cols-12', dense && 'lg:grid-flow-row-dense')}>
        {layout.blocks.map((b, i) => (
          <div key={b.id} data-block={b.id} className={cn('@container min-w-0', SIZE_CLS[!canUsePersonal && !layout.custom && b.id === 'movers' ? 'xl' : b.size], !editing && 'empty:hidden')}>
            {editing ? <EditFrame b={b} i={i} n={layout.blocks.length} layout={layout} drag={drag} onMove={onMove} onRemove={onRemove}>{render(b)}</EditFrame> : render(b)}
          </div>
        ))}
        {editing && (
          <button type="button" onClick={() => setAdding(true)} className="flex min-h-28 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed text-muted-foreground outline-none transition-colors hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring lg:col-span-6 xl:col-span-4">
            <Plus className="size-5" />
            <span className="font-medium">Add a watchlist, stock, ETF or chart</span>
          </button>
        )}
        {!layout.blocks.length && !editing && (
          <Card className="p-card text-center text-muted-foreground lg:col-span-12">
            Home is empty. <button type="button" className="font-medium text-primary hover:underline" onClick={() => setEditing(true)}>Customize</button> to add what you want to see.
          </Card>
        )}
      </div>
      </HomeQuotes.Provider>
      </HomeEditing.Provider>
      <AddBlock open={adding} onClose={() => { addingClosedAt.current = Date.now(); setAdding(false) }} blocks={layout.blocks} onAdd={(b) => { layout.add(b); setSaid(`Added to Home: ${b.kind === 'ticker' ? b.t : b.kind === 'chart' ? b.name : TITLE[b.kind]}`) }} />
    </main>
  )
}
