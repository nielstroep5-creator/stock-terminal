import { compareHref } from '@/pages/compare/state'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, ArrowRight, ChartLine, Download, Ellipsis, ImageDown, Info, Plus, RefreshCw, Search } from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { TrackRecent } from '@/lib/recent'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card, Title } from '@/components/app/Page'
import { Bars, H2, Kv } from '@/components/app/bits'
import { AlertBell } from '@/components/app/AlertBell'
import { WatchStar } from '@/components/app/WatchStar'
import { HomePin } from '@/components/app/HomePin'
import { intradayChange, isIntraday, useIntraday } from '@/components/app/Intraday'
import type { IntradayData } from '@/components/app/Intraday'
import { BAR_TIP, EChart, FOCUS_SELF, baseOption, useChartColors } from '@/components/chart/EChart'
import type { ChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ChangePill } from '@/components/ui/pill'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { TabLinks } from '@/components/ui/tabs'
import { IconToggle } from '@/components/ui/toggle'
import { ListNav } from '@/components/app/ListNav'
import { useScrolledPast } from '@/lib/stuck'
import { ETF_RISK_TIP, etfRisk } from '@/lib/etfrisk'
import { VirtualTable } from '@/components/app/VirtualTable'
import type { VCol } from '@/components/app/VirtualTable'
import { numCell, pctCell, useCsvExport } from '@/lib/csv'
import { usePhone } from '@/lib/phone'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { big, day, fmt, money, niceName, pctSigned, tone } from '@/lib/format'
import { latestPrice } from '@/lib/latest'
import type { Latest } from '@/lib/latest'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { Logo } from '@/components/app/Logo'
import { TickerHover } from '@/components/app/TickerHover'
import { ExtendedPrice, etDay, etTime, outsideRegularHours } from '@/components/app/ExtendedPrice'
import type { Ext } from '@/components/app/ExtendedPrice'
import { ChartSkeleton, StockSkeleton, TableBones } from '@/components/app/Skeleton'
import { rsi, sma } from '@/pages/stock/Overview'

type N = number | null | undefined
type Profile = {
  name: string; family?: string; category?: string; exchange?: string; description?: string; inception?: string
  expense_ratio: N; total_assets: N; pe: N; beta_3y: N; nav: N; turnover: N; avg_volume: N; yield: N
  holdings?: { symbol: string; name: string; weight: number; loaded?: boolean }[]; holdings_count?: number
  sectors?: Record<string, number>; assets?: Record<string, number>
  bond_info?: { duration?: N; maturity?: N; sec_yield?: N; ratings?: Record<string, number> } | null
  updated_at?: string | null
  top_source?: 'report' | 'yahoo'; sectors_source?: 'own'; holdings_as_of?: string | null; holdings_source?: string | null
}
type OverlapRes = {
  a: string; b: string; count_a: number; count_b: number; shared_count: number
  overlap_weight: number; weight_in_a: number; weight_in_b: number
  source_a: string; source_b: string
  shared: { ticker: string; name: string; weight_a: number; weight_b: number; overlap: number; loaded?: boolean }[]
}
type EtfInfo = {
  ticker: string; profile: Profile | null; has_prices: boolean; price: N; price_date?: string; change: N; high_52w: N; low_52w: N; first_date?: string
  price_live?: boolean; quote?: { regular?: { time?: number } | null; extended?: Ext | null }
  returns: { period: string; since: string; price: N; total: N; annualized: boolean; total_ann: N }[]
  years: { year: number; total: number; partial: boolean }[]
  risk: { vol_1y: N; vol_5y: N; max_dd: { value: number; peak: string; bottom: string } | null; max_dd_5y: { value: number; peak: string; bottom: string } | null; from_high: N } | null
  dividends: { ttm: N; ttm_yield: N; frequency?: string; per_year: { year: number; amount: number; partial: boolean }[]; recent: { date: string; amount: number }[] } | null
}
type Holding = { rank: number; ticker?: string | null; name: string; shares: N; weight: N; price?: N; change?: N; loaded?: boolean }
type Holdings = { count: number; top10: N; category?: string; total_assets: N; pe: N; as_of?: string; source?: string; reweighted?: boolean; sectors?: Record<string, number>; sectors_source?: string; countries?: Record<string, number>; assets?: Record<string, number>; holdings: Holding[] }
type Prices = { dates: string[]; close: number[]; adj: (number | null)[]; open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; volume?: (number | null)[] }
type Range = Settings['price_range']

const RANGES: [Range, number][] = [['1D', 1], ['5D', 7], ['1M', 31], ['3M', 92], ['6M', 183], ['YTD', 0], ['1Y', 365], ['3Y', 1096], ['5Y', 1826], ['10Y', 3652], ['Max', 1e6]]
const since = (range: Range, last: string) => (range === 'YTD' ? `${last.slice(0, 4)}-01-01` : new Date(new Date(last).getTime() - (RANGES.find(([k]) => k === range)?.[1] ?? 1e6) * 864e5).toISOString().slice(0, 10))
const RANGE_WORDS: Record<string, string> = { '1D': 'today', '5D': 'past 5 days', '1M': 'past month', '3M': 'past 3 months', '6M': 'past 6 months', YTD: 'this year', '1Y': 'past year', '3Y': 'past 3 years', '5Y': 'past 5 years', '10Y': 'past 10 years', Max: 'all time' }
const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const dash = <span className="text-muted-foreground">–</span>
const monthYear = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
const ASSET_WORD: Record<string, string> = { Stocks: 'an equity', Bonds: 'a bond', 'Cash & money market': 'a money market' }

export { EtfsPage } from './etf/Directory'

/* ------------------------------------------------------------------ one ETF */
const autoChecked: Record<string, number> = {}
const TABS = [['overview', 'Overview'], ['holdings', 'Holdings'], ['exposure', 'Exposure'], ['performance', 'Performance'], ['dividends', 'Dividends']] as const
type TabKey = (typeof TABS)[number][0]

export function EtfPage() {
  const params = useParams()
  const t = (params.ticker ?? '').toUpperCase()
  const tab = (TABS.some(([k]) => k === params.tab) ? params.tab : 'overview') as TabKey
  const { isCloud, isAdmin } = useAuth()
  const { settings } = useSettings()
  const qc = useQueryClient()
  const { ref: priceRef, stuck } = useScrolledPast()
  const stored = useQuery({ queryKey: ['company', t, 'etf'], queryFn: () => api.get<EtfInfo>(`/api/etf/${t}`) })
  const live = useQuery({ queryKey: ['company', t, 'etf', 'live'], queryFn: () => api.get<EtfInfo>(`/api/etf/${t}?live=1`), enabled: !!stored.data?.has_prices, refetchInterval: 60_000, retry: false })
  const info = live.data ?? stored.data
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const current = useRef(t)
  current.current = t

  const refresh = useCallback(async (ticker: string, force: boolean) => {
    setBusy(true)
    try {
      const r = await api.post<{ steps?: Record<string, { ok: boolean; changed?: boolean }> }>(`/api/update/${ticker}?force=${force ? 1 : 0}`)
      if (current.current !== ticker) return
      const p = r.steps?.prices
      setNote(p && !p.ok ? 'Could not update prices (Yahoo did not answer). Showing the stored data.' : '')
      await qc.invalidateQueries({ queryKey: p?.changed || force ? ['company', ticker] : ['company', ticker, 'etf', 'live'] })
    } catch (e) {
      if (force) setNote('Refresh failed: ' + (e instanceof Error ? e.message : 'unknown error'))
    } finally {
      setBusy(false)
    }
  }, [qc])
  const hasPrices = !!stored.data?.has_prices
  useEffect(() => {
    setNote('')
    if (isCloud && !isAdmin) return
    if (hasPrices && (!autoChecked[t] || Date.now() - autoChecked[t] > 5 * 60_000)) {
      autoChecked[t] = Date.now()
      void refresh(t, false)
    }
  }, [t, hasPrices, refresh, isCloud, isAdmin])
  const [, tick] = useState(0)
  useEffect(() => { const i = window.setInterval(() => tick((n) => n + 1), 15_000); return () => window.clearInterval(i) }, [])

  if (stored.isError || (stored.data && !stored.data.profile && !stored.data.has_prices))
    return (
      <main className="p-4 sm:p-6">
        <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
          <h2 className="text-base font-semibold">{t} is not in the database</h2>
          <p className="max-w-md text-muted-foreground">
            {isCloud && !isAdmin ? 'This ETF has not been loaded on the server yet.' : 'Load it first: it takes about 20 seconds.'}
          </p>
          {(!isCloud || isAdmin) && (
            <Button asChild variant="default"><Link to={`/load/${t}`}><Plus /> Add {t}</Link></Button>
          )}
        </Card>
      </main>
    )
  if (!info) return <StockSkeleton label={`Loading ${t}…`} />
  const p = info.profile
  // a bare /etf/SPY (search, lists, links) opens on the Overview tab, so the tab is underlined; a tab without data goes there too
  const shown = TABS.filter(([k]) => (k === 'holdings' ? !!p?.holdings_count : k === 'exposure' ? !!p : true))
  if (params.tab !== tab || !shown.some(([k]) => k === tab)) return <Navigate to={`/etf/${t}/overview`} replace />
  const mins = live.dataUpdatedAt && live.data?.quote ? Math.floor((Date.now() - live.dataUpdatedAt) / 60000) : null
  const abs = info.price && has(info.change) ? info.price - info.price / (1 + info.change) : null
  const reg = info.quote?.regular
  const ext = settings.show_extended ? info.quote?.extended : null
  const when = reg?.time ? (info.price_live ? `Live · ${etTime(reg.time)}` : `At close ${etDay(reg.time)}, 4:00 PM ET`) : info.price_date ? `At close ${day(info.price_date)}` : ''
  const risk = etfRisk(p?.name)
  const pill = (big: boolean) => (
    <ChangePill value={info.change} className={big ? 'h-7 text-[13px]' : undefined}>{abs !== null ? `${abs >= 0 ? '+' : '−'}${Math.abs(abs).toFixed(2)} (${pctSigned(info.change)})` : pctSigned(info.change)}</ChangePill>
  )

  return (
    <main className={cn('flex flex-col gap-4 p-4 sm:gap-5 sm:p-6', settings.page_width === 'centered' && 'mx-auto w-full max-w-[1180px]')}>
      <ListNav t={t} />
      <header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        <Logo
          t={t}
          size={44}
          fallback={<span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent text-[13px] font-bold text-accent-foreground">{t.slice(0, 4)}</span>}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <Title text={t} />
            <TrackRecent t={t} kind="etf" name={p?.name} />
            <h1 className="text-[22px] leading-7 font-bold tracking-tight">{p?.name ?? t}</h1>
            <span className="self-center rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">ETF</span>
            {risk && (
              <Hint label={ETF_RISK_TIP[risk]}>
                <span className="self-center rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400">{risk}</span>
              </Hint>
            )}
            <span className="text-muted-foreground">{[t, p?.family, p?.category].filter(Boolean).join(' · ')}</span>
          </div>
          {info.price ? (
            <div className="mt-2.5 flex flex-wrap items-stretch gap-x-5 gap-y-3">
              <div ref={priceRef} className="flex flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="num text-[32px] leading-9 font-bold tracking-tight">{money(info.price)}</span>
                  {pill(true)}
                </span>
                <span className="text-xs text-muted-foreground">{when}{when ? ' · ' : ''}USD</span>
              </div>
              {ext ? (
                <div className="sm:border-l sm:pl-5">
                  <ExtendedPrice ext={ext} block />
                </div>
              ) : settings.show_extended && !live.data && outsideRegularHours() ? (
                <div aria-hidden className="h-14 w-40" />
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-1.5 max-sm:col-span-2 max-sm:items-start">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('text-xs text-muted-foreground', mins === null && 'invisible max-sm:hidden')}>{mins === null || mins < 1 ? 'Updated just now' : mins < 60 ? `Updated ${mins}m ago` : `Updated ${Math.floor(mins / 60)}h ago`}</span>
            {(!isCloud || isAdmin) && (
              <Hint label="Refresh: live price and prices"><Button size="icon" aria-label="Refresh" disabled={busy} onClick={() => void refresh(t, true)}><RefreshCw className={cn(busy && 'animate-spin')} /></Button></Hint>
            )}
            <WatchStar t={t} withLabel />
            <AlertBell sid={t} etf />
            <HomePin t={t} name={p?.name} etf />
            <Button asChild><Link to={compareHref([t], { v: 'price' })}><ChartLine /> Compare</Link></Button>
          </div>
          {note && <span className="max-w-xs text-right text-xs text-muted-foreground max-sm:text-left">{note}</span>}
        </div>
      </header>
      <div className="sticky top-14 z-20 -mx-4 flex min-w-0 items-center gap-3 bg-background/95 px-4 backdrop-blur sm:-mx-6 sm:px-6">
        {stuck && info.price ? (
          <div className="flex shrink-0 items-center gap-1.5 border-b py-1.5 text-[13px] sm:gap-2" aria-label="Price">
            <Logo t={t} size={20} keep className="max-sm:hidden" />
            <span className="font-semibold">{t}</span>
            <span className="num font-bold sm:text-[15px]">{money(info.price)}</span>
            {/* phones: only the % change, so the tabs keep their room */}
            <span className="max-sm:hidden">{pill(false)}</span>
            <ChangePill value={info.change} className="sm:hidden">{pctSigned(info.change)}</ChangePill>
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <TabLinks label="Sections of this ETF" tabs={shown.map(([k, label]) => ({ to: `/etf/${t}/${k}`, label }))} />
        </div>
      </div>
      {tab === 'overview' ? <EtfOverview t={t} info={info} />
        : tab === 'holdings' ? <EtfHoldings t={t} />
        : tab === 'exposure' ? <EtfExposure t={t} info={info} />
        : tab === 'performance' ? <EtfPerformance t={t} info={info} />
        : <EtfDividends info={info} />}
    </main>
  )
}

const LwPriceChart = lazy(() => import('@/components/chart/LwPriceChart'))
type LwProps = import('@/components/chart/LwPriceChart').LwProps

function etfDailyChart(c: ChartColors, t: string, all: Prices, range: Range, opts: { total: boolean; tech: boolean; latest?: Latest | null; other?: Prices; vs: string }): LwProps | null {
  if (!all.dates.length) return null
  const s = since(range, all.dates[all.dates.length - 1])
  let i0 = 0
  while (i0 + 1 < all.dates.length && all.dates[i0 + 1] <= s) i0++
  if (range === 'Max') i0 = 0
  const dates0 = all.dates.slice(i0)
  const srcAll = opts.total ? all.adj.map((v, i) => v ?? all.close[i]) : all.close
  const vals0 = srcAll.slice(i0)
  const other = opts.other
  if (other?.dates.length) {
    const osrc = opts.total ? other.adj.map((v, i) => v ?? other.close[i]) : other.close
    const at = new Map(other.dates.map((d, i) => [d, osrc[i]]))
    let base: number | undefined
    const theirs = dates0.flatMap((d) => {
      const v = at.get(d)
      if (v === undefined || v === null) return []
      base ??= v
      return [{ time: d, value: v / base - 1 }]
    })
    return {
      percent: true,
      lines: [
        { name: t, color: c.primary, main: true, data: dates0.map((d, i) => ({ time: d, value: vals0[i] / vals0[0] - 1 })) },
        { name: opts.vs, color: c.muted, data: theirs },
      ],
    }
  }
  const n = all.dates.length
  const scale = opts.total && all.close[n - 1] ? (srcAll[n - 1] ?? all.close[n - 1]) / all.close[n - 1] : 1
  const dates = [...dates0]
  const vals = [...vals0]
  let lastLabel: string | undefined
  if (opts.latest && !opts.tech) {
    const d = opts.latest.date.slice(0, 10)
    if (d >= dates[dates.length - 1]) {
      const v = opts.latest.price * scale
      if (dates[dates.length - 1] === d) vals[vals.length - 1] = v
      else { dates.push(d); vals.push(v) }
      lastLabel = opts.latest.label
    }
  }
  const col = vals[vals.length - 1] >= vals[0] ? c.up : c.down
  const vol = opts.tech ? all.volume?.slice(i0) : undefined
  const volume = vol?.some((v) => v) ? dates0.flatMap((d, i) => (vol![i] ? [{ time: d, value: vol![i] as number, up: i === 0 || all.close[i0 + i] >= all.close[i0 + i - 1] }] : [])) : undefined
  const ohlc = opts.tech && all.open && all.high && all.low
  const candles = ohlc
    ? dates0.map((d, k) => {
        const j = i0 + k
        const cl = all.close[j]
        const op = all.open![j] ?? cl
        return { time: d, open: op, close: cl, low: all.low![j] ?? Math.min(op, cl), high: all.high![j] ?? Math.max(op, cl) }
      })
    : undefined
  const pts = opts.total ? dates.map((d, i) => ({ time: d, value: vals[i] / vals[0] - 1 })) : dates.map((d, i) => ({ time: d, value: vals[i] }))
  const lines: LwProps['lines'] = candles ? [] : [{ name: t, color: col, main: true, data: pts }]
  const studies: LwProps['studies'] = []
  if (opts.tech) {
    const ma50 = sma(all.close, 50)
    const ma200 = sma(all.close, 200)
    const d50 = dates0.flatMap((d, k) => (ma50[i0 + k] === null ? [] : [{ time: d, value: ma50[i0 + k] as number }]))
    const d200 = dates0.flatMap((d, k) => (ma200[i0 + k] === null ? [] : [{ time: d, value: ma200[i0 + k] as number }]))
    if (d50.length) lines.push({ name: 'SMA 50', color: c.series[2], data: d50 })
    if (d200.length) lines.push({ name: 'SMA 200', color: c.series[0], data: d200 })
    const r = rsi(all.close)
    studies.push({ name: 'RSI (14)', color: c.primary, levels: [30, 70], data: dates0.flatMap((d, k) => (r[i0 + k] === null ? [] : [{ time: d, value: r[i0 + k] as number }])) })
  }
  return { percent: opts.total && !candles, lines, candles, volume, lastLabel, studies }
}

function etfIntradayChart(c: ChartColors, t: string, d: IntradayData, vs?: { name: string; data?: IntradayData }): LwProps | null {
  if (!d.close.length) return null
  const time = (s: number) => s + d.utc_offset
  const sessions = d.extended ? d.t.map((s, i) => ({ time: time(s), s: d.session[i] })) : undefined
  if (vs?.data?.close.length) {
    const o = vs.data
    const b0 = d.prev_close ?? d.close[0]
    const b1 = o.prev_close ?? o.close[0]
    return {
      intraday: true, percent: true, sessions,
      lines: [
        { name: t, color: c.primary, main: true, data: d.t.map((s, i) => ({ time: time(s), value: d.close[i] / b0 - 1 })) },
        { name: vs.name, color: c.muted, data: o.t.map((s, i) => ({ time: s + o.utc_offset, value: o.close[i] / b1 - 1 })) },
      ],
    }
  }
  const base = d.prev_close ?? d.close[0]
  const col = d.close[d.close.length - 1] >= base ? c.up : c.down
  return {
    intraday: true, sessions, base,
    lines: [{ name: t, color: col, main: true, data: d.t.map((s, i) => ({ time: time(s), value: d.close[i] })) }],
    priceLines: d.range === '1D' && d.prev_close ? [{ price: d.prev_close, title: 'Prev close' }] : undefined,
  }
}

function PriceCard({ t, latest }: { t: string; latest?: Latest | null }) {
  const c = useChartColors()
  const { settings } = useSettings()
  // Always open on the user's default timeframe with Price, Alone, and Technical analysis OFF.
  const [range, setRange] = useState<Range>(settings.price_range)
  useEffect(() => setRange(settings.price_range), [settings.price_range])
  const [mode, setMode] = useState<'price' | 'total'>('price')
  const [vs, setVs] = useState<'none' | 'SPY' | 'QQQ'>('none')
  const [tech, setTech] = useState(false)
  const [hover, setHover] = useState(false)

  const total = mode === 'total'
  const vsOn = vs !== 'none' && vs !== t
  const intra = isIntraday(range)
  const techOn = tech && !intra && !vsOn && !total

  const iq = useIntraday(t, range)
  const vq = useIntraday(vs, range, { enabled: intra && vsOn })
  const px = useQuery({ queryKey: ['company', t, 'prices', tech ? 'ohlc' : 'close'], queryFn: () => api.get<Prices>(`/api/prices/${t}${tech ? '?ohlc=1' : ''}`) })
  const vsPx = useQuery({ queryKey: ['company', vs, 'prices', 'close'], queryFn: () => api.get<Prices>(`/api/prices/${vs}`), enabled: vsOn, retry: false })

  const toggleTech = (on: boolean) => {
    setTech(on)
    if (on) {
      if (intra) setRange('1Y')
      if (vs !== 'none') setVs('none')
      if (mode !== 'price') setMode('price')
    }
  }

  const change = useMemo(() => {
    if (intra) return intradayChange(iq.data)
    const d = px.data
    if (!d?.dates.length) return null
    const s = since(range, d.dates[d.dates.length - 1])
    let i0 = 0
    while (i0 + 1 < d.dates.length && d.dates[i0 + 1] <= s) i0++
    if (range === 'Max') i0 = 0
    const src = total ? d.adj.map((v, i) => v ?? d.close[i]) : d.close
    const n = d.dates.length
    const scale = total && d.close[n - 1] ? (src[n - 1] ?? d.close[n - 1]) / d.close[n - 1] : 1
    const lastVal = latest ? latest.price * scale : src[n - 1]
    return src[i0] ? lastVal / src[i0] - 1 : null
  }, [intra, iq.data, px.data, range, total, latest])

  const props = useMemo(() => {
    if (intra) return iq.data ? etfIntradayChart(c, t, iq.data, vsOn ? { name: vs, data: vq.data } : undefined) : null
    return px.data ? etfDailyChart(c, t, px.data, range, { total, tech: techOn, latest, other: vsOn ? vsPx.data : undefined, vs }) : null
  }, [intra, iq.data, vq.data, px.data, vsPx.data, c, t, vs, vsOn, range, total, techOn, latest])

  const [exp, setExp] = useState<ExportSpec | null>(null)
  const openExport = () => {
    if (!props) return
    const word = RANGE_WORDS[range]
    const when = (x: string | number) => (typeof x === 'number' ? new Date(x * 1000).toISOString().slice(0, 16).replace('T', ' ') : x)
    setExp({
      title: `${t} · ${vsOn ? `vs ${vs === 'SPY' ? 'S&P 500' : 'Nasdaq 100'}` : techOn ? 'Technical analysis' : total ? 'Total return' : 'Share price'} · ${range}`,
      subtitle: change != null ? `${pctSigned(change)} ${word ?? ''}${total && !intra ? ' with dividends' : ''}`.trim() : '',
      name: `${t} price ${range}`,
      legend: vsOn || techOn ? props.lines?.map((l) => ({ name: l.name, color: l.color })) : undefined,
      lw: (cc) => (intra ? (iq.data ? etfIntradayChart(cc, t, iq.data, vsOn ? { name: vs, data: vq.data } : undefined) : null) : px.data ? etfDailyChart(cc, t, px.data, range, { total, tech: techOn, latest, other: vsOn ? vsPx.data : undefined, vs }) : null),
      csv: () => props.candles?.length
        ? ['Date,Open,High,Low,Close', ...props.candles.map((k) => [when(k.time), k.open, k.high, k.low, k.close].join(','))].join('\r\n')
        : [['Date', ...(props.lines ?? []).map((l) => l.name)].join(','), ...(props.lines?.[0]?.data ?? []).map((pt, i) => [when(pt.time), ...(props.lines ?? []).map((l) => l.data[i]?.value ?? '')].join(','))].join('\r\n'),
      source: 'Prices: Yahoo Finance',
    })
  }

  const topRightActions = (
    <>
      <IconToggle
        on={techOn}
        onChange={toggleTech}
        label="Technical analysis: candlesticks, 50 & 200-day moving averages, volume, and RSI (14)"
        text="Technical analysis"
      >
        <Activity />
      </IconToggle>
      <Hint label="Compare the price with another company or fund">
        <Button asChild size="icon" aria-label="Compare the price with another company or fund">
          <Link to={compareHref([t], { v: 'price', r: range })}>
            <ChartLine />
          </Link>
        </Button>
      </Hint>
      <Hint label="Export the chart as a picture (preview, title, theme, size)">
        <Button size="icon" aria-label="Export chart" disabled={!props} onClick={openExport}>
          <ImageDown />
        </Button>
      </Hint>
    </>
  )

  const secondaryOptions = (
    <>
      {!intra && (
        <Segmented
          label="Price or total return"
          value={mode}
          onChange={(v) => { setMode(v as 'price' | 'total'); if (v === 'total') setTech(false) }}
          options={[{ value: 'price', label: 'Price' }, { value: 'total', label: 'Total return' }]}
        />
      )}
      <Segmented
        label="Compare with"
        value={vs}
        onChange={(v) => setVs(v as 'none' | 'SPY' | 'QQQ')}
        options={[
          { value: 'none', label: 'Alone', hint: 'Only this fund' },
          ...(t !== 'SPY' ? [{ value: 'SPY', label: 'vs S&P 500', hint: 'Both as % change from the start of the range: this fund and the S&P 500 (SPY)' }] : []),
          ...(t !== 'QQQ' ? [{ value: 'QQQ', label: 'vs Nasdaq', hint: 'Both as % change from the start of the range: this fund and the Nasdaq 100 (QQQ)' }] : []),
        ]}
      />
    </>
  )

  const loading = intra ? iq.isLoading : px.isLoading
  return (
    <Card className="flex min-w-0 flex-col gap-2.5 p-card">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="flex flex-wrap items-center gap-2 max-sm:flex-nowrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <Segmented label="Range of the price chart" value={range} onChange={(v) => setRange(v as Range)} options={RANGES.map(([k]) => ({ value: k, label: k }))} itemClassName="h-11 min-w-[40px] px-3 md:h-7 md:min-w-[30px] md:px-2.5" className="max-sm:min-w-0 max-sm:flex-1 max-sm:overflow-x-auto" />
        {(settings.range_change === 'always' || hover) && change != null && (
          <ChangePill value={change} arrow={false} className="max-sm:hidden">
            {pctSigned(change)} {RANGE_WORDS[range]}{total && !intra ? ' with dividends' : ''}
          </ChangePill>
        )}
        <div className="grow max-sm:hidden" />
        <div className="hidden items-center gap-1.5 sm:flex">{topRightActions}</div>
        <Popover>
          <PopoverTrigger asChild>
            <Button size="icon" className="size-11 shrink-0 sm:hidden" aria-label="Chart options">
              <Ellipsis />
            </Button>
          </PopoverTrigger>
          <PopoverContent tabIndex={-1} className="flex w-auto flex-col items-start gap-2 p-3 outline-none" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus() }}>
            <div className="flex items-center gap-1.5">{topRightActions}</div>
            {secondaryOptions}
          </PopoverContent>
        </Popover>
      </div>
      <div className="hidden flex-wrap items-center gap-2 sm:flex">
        {secondaryOptions}
        {techOn && (
          <div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full" style={{ background: c.series[2] }} /> SMA 50</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full" style={{ background: c.series[0] }} /> SMA 200</span>
            <span>Volume · RSI (14)</span>
          </div>
        )}
      </div>
      {props ? (
        <Suspense fallback={<ChartSkeleton label="Loading the chart…" className="h-[320px] flex-1" />}>
          <LwPriceChart {...props} className={cn('h-[230px] min-h-0 sm:h-auto sm:min-h-[320px] sm:flex-1', props.studies?.length && 'h-[320px] sm:min-h-[410px]')} />
        </Suspense>
      ) : loading ? (
        <ChartSkeleton label="Loading prices…" className="h-[320px] flex-1" />
      ) : (
        <div className="flex h-[320px] items-center justify-center px-4 text-center text-muted-foreground">
          {intra ? 'Live prices are not available right now. The longer ranges show the stored history.' : 'No prices for this fund.'}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{intra ? 'Times in ET. Shaded: pre-market, after hours and overnight. Dotted line: previous close. Updates every minute.' : ''}</span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="hover:text-foreground hover:underline">
          Price chart by TradingView Lightweight Charts™
        </a>
      </div>
    </Card>
  )
}

function YearChart({ info }: { info: EtfInfo }) {
  const c = useChartColors()
  const ys = info.years.slice(-15)
  const option = useMemo(() => {
    const o = baseOption(c)
    return {
      ...o,
      grid: { left: 8, right: 8, top: 22, bottom: 4, containLabel: true },
      xAxis: { ...o.xAxis, type: 'category', data: ys.map((y) => (y.partial ? `${y.year} YTD` : String(y.year))) },
      yAxis: { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: (v: number) => `${v}%` } },
      tooltip: { ...o.tooltip, ...BAR_TIP, valueFormatter: (x: number) => `${x > 0 ? '+' : ''}${x.toFixed(1)}%` },
      series: [{ type: 'bar', name: 'Total return', barMaxWidth: 36, ...FOCUS_SELF, data: ys.map((y) => ({ value: +(y.total * 100).toFixed(2), itemStyle: { color: y.total >= 0 ? c.up : c.down, opacity: y.partial ? 0.5 : 1, borderRadius: [2, 2, 0, 0] } })), label: { show: ys.length <= 12, position: 'top', fontSize: 10, color: c.muted, formatter: (p: { value: number }) => `${p.value > 0 ? '+' : ''}${p.value.toFixed(0)}%` } }],
    }
  }, [ys, c])
  if (!ys.length) return <p className="text-muted-foreground">No price history.</p>
  return <EChart focusPeriod option={option} className="h-[240px]" />
}

function DivChart({ info }: { info: EtfInfo }) {
  const c = useChartColors()
  const ys = (info.dividends?.per_year ?? []).slice(-15)
  const option = useMemo(() => {
    const o = baseOption(c)
    return {
      ...o,
      grid: { left: 8, right: 8, top: 16, bottom: 4, containLabel: true },
      xAxis: { ...o.xAxis, type: 'category', data: ys.map((y) => (y.partial ? `${y.year} so far` : String(y.year))) },
      yAxis: { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: (v: number) => `$${v}` } },
      tooltip: { ...o.tooltip, ...BAR_TIP, valueFormatter: (x: number) => `$${x.toFixed(2)}` },
      series: [{ type: 'bar', name: 'Dividends per share', barMaxWidth: 36, ...FOCUS_SELF, data: ys.map((y) => ({ value: +y.amount.toFixed(4), itemStyle: { color: c.primary, opacity: y.partial ? 0.5 : 1, borderRadius: [2, 2, 0, 0] } })) }],
    }
  }, [ys, c])
  if (!ys.length) return <p className="text-muted-foreground">This fund pays no dividends.</p>
  return <EChart focusPeriod option={option} className="h-[200px]" />
}

function EtfOverview({ t, info }: { t: string; info: EtfInfo }) {
  const c = useChartColors()
  const nav = useNavigate()
  const { settings } = useSettings()
  const ext = settings.show_extended ? info.quote?.extended : null
  const latest = useMemo(() => latestPrice(info.price, info.price_live, ext), [info.price, info.price_live, ext])
  const p = info.profile
  const d = info.dividends
  const yrs = p?.inception || info.first_date ? Math.floor((Date.now() - new Date((p?.inception || info.first_date) as string).getTime()) / 3.156e10) : null
  const sectors = Object.entries(p?.sectors ?? {}).filter(([, v]) => v > 0.0005).sort((a, b) => b[1] - a[1])
  const hs = p?.holdings ?? []
  const top10 = hs.reduce((a, h) => a + (h.weight || 0), 0)
  const ret = (k: string) => info.returns.find((r) => r.period === k)
  const glance: [string, N, string][] = [['1 year', ret('1Y')?.total, 'Total return, dividends reinvested'], ['3Y per year', ret('3Y')?.total_ann, 'Total return per year'], ['5Y per year', ret('5Y')?.total_ann, 'Total return per year'], ['Volatility (1Y)', info.risk?.vol_1y, 'How much the price swings per year']]
  const more = (to: string, label: string) => <Link to={to} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">{label} <ArrowRight className="size-3.5" /></Link>
  return (
    <div className="flex flex-col gap-5">
      {!p && <Card className="p-3 text-[13px] text-muted-foreground">No fund details from Yahoo for {t}: only prices are shown.</Card>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <PriceCard key={t} t={t} latest={latest} />
        <Card className="p-card">
          <H2>Key facts</H2>
          <Kv label="Expense ratio" tip="Yearly cost of the fund, taken from its assets. 0.10% = $1 per $1,000 invested.">{fmt(p?.expense_ratio, 'pct2')}</Kv>
          <Kv label="Assets" tip="Total money invested in the fund.">{p?.total_assets ? '$' + big(p.total_assets) : '–'}</Kv>
          <Kv label="Dividend yield" tip="Dividends paid over the last 12 months divided by the price.">{fmt(d?.ttm_yield ?? p?.yield, 'pct2')}</Kv>
          <Kv label="Dividends (12M)">{d?.ttm ? money(d.ttm) : '–'}</Kv>
          <Kv label="P/E" tip="Average price / earnings of the stocks the fund holds (Yahoo).">{fmt(p?.pe, 'x')}</Kv>
          <Kv label="Beta (3Y)" tip="How much the fund moves with the market. 1 = the same as the S&P 500.">{has(p?.beta_3y) ? p.beta_3y.toFixed(2) : '–'}</Kv>
          <Kv label="52-week range">{info.low_52w ? `${money(info.low_52w)} – ${money(info.high_52w)}` : '–'}</Kv>
          <Kv label="NAV" tip="Net asset value: what the fund's holdings are worth per share. Refreshed weekly with the fund profile, so compare cautiously against a live market price.">
            {p?.nav ? (
              <span className="inline-flex flex-col items-end leading-tight">
                <span>{money(p.nav)}</span>
                {p.updated_at && <span className="text-[11px] font-normal text-muted-foreground">as of {day(p.updated_at.slice(0, 10))}</span>}
              </span>
            ) : '–'}
          </Kv>
          <Kv label="Avg. volume">{p?.avg_volume ? big(p.avg_volume) : '–'}</Kv>
          <Kv label="Holdings turnover" tip="Share of the portfolio replaced per year. Low = cheap and tax efficient.">{fmt(p?.turnover, 'pct')}</Kv>
          <Kv label="Inception">{p?.inception ? `${day(p.inception)}${yrs ? ` (${yrs}y)` : ''}` : info.first_date ? day(info.first_date) : '–'}</Kv>
        </Card>
      </div>
      {info.returns.length > 0 && (
        <Card className="p-card">
          <H2 side={more(`/etf/${t}/performance`, 'Performance')}>At a glance</H2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {glance.map(([label, v, tip]) => (
              <div key={label} className="flex flex-col gap-0.5">
                <Hint label={tip}><span className="w-fit cursor-help text-xs text-muted-foreground">{label}</span></Hint>
                <span className={cn('num text-[17px] font-semibold', label.startsWith('Vol') ? '' : tone(v))}>{has(v) ? (label.startsWith('Vol') ? fmt(v, 'pct') : pctSigned(v, 1)) : '–'}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
      {p && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="p-card">
            <H2 side={p.holdings_count ? more(`/etf/${t}/holdings`, `All ${p.holdings_count.toLocaleString('en-US')} holdings`) : null}>Top 10 holdings</H2>
            {hs.length ? (
              <>
                <div className="flex flex-col">
                  {hs.map((h) => (
                    <button key={h.symbol + h.name} type="button" disabled={!h.loaded} onClick={() => nav(`/stock/${h.symbol}`)} className="grid grid-cols-[4.75rem_minmax(0,1fr)_4rem_3.5rem] items-center gap-3 rounded-md px-1 py-1.5 text-left text-[13px] enabled:hover:bg-panel sm:grid-cols-[4.75rem_minmax(0,1fr)_6rem_3.5rem]">
                      <TickerHover t={h.loaded ? h.symbol : null}><span className="flex items-center gap-2 font-semibold"><Logo t={h.symbol} size={16} keep />{h.symbol}</span></TickerHover>
                      <span className="truncate text-muted-foreground">{niceName(h.name)}</span>
                      <span className="h-1.5 rounded-full bg-secondary"><span className="block h-1.5 rounded-full bg-primary" style={{ width: `${(h.weight / Math.max(...hs.map((x) => x.weight || 0))) * 100}%` }} /></span>
                      <span className="num text-right">{fmt(h.weight, 'pct')}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  The top 10 are {fmt(top10, 'pct')} of the fund. {p.top_source === 'report' ? `From the fund's holdings report${p.holdings_as_of ? ` of ${day(p.holdings_as_of)}` : ''}.` : 'From Yahoo Finance.'}
                </p>
              </>
            ) : <p className="text-muted-foreground">No holdings published.</p>}
          </Card>
          <Card className="p-card">
            <H2 side={more(`/etf/${t}/exposure`, 'Exposure')}>Sectors</H2>
            {sectors.length ? <Bars items={sectors.slice(0, 8)} color={c.primary} /> : <p className="text-muted-foreground">No sector data.</p>}
            {p.description && (
              <>
                <h2 className="mt-5 mb-2 text-[15px] font-semibold">About</h2>
                <p className="text-[13px] leading-relaxed text-muted-foreground">{p.description}</p>
              </>
            )}
          </Card>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Fund details (costs, top 10, sectors) come from Yahoo Finance, updated weekly. Returns, risk and dividends are calculated from the daily prices.</p>
    </div>
  )
}

function EtfPerformance({ t, info }: { t: string; info: EtfInfo }) {
  const k = info.risk
  const dd = (x: { value: number; peak: string; bottom: string } | null | undefined) => (x?.value ? <><span className="text-down">{fmt(x.value, 'pct')}</span> <span className="text-xs font-normal text-muted-foreground">({monthYear(x.peak)} – {monthYear(x.bottom)})</span></> : dash)
  const vs = (o: string) => <Button asChild><Link to={compareHref(t === o ? [t] : [t, o], { v: 'price', r: '5Y' })}><ChartLine /> vs {o}</Link></Button>
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-card">
          <H2 side={<span className="flex gap-2">{t !== 'SPY' && vs('SPY')}{t !== 'QQQ' && vs('QQQ')}</span>}>Returns</H2>
          {info.returns.length ? (
            <table className="tbl">
              <thead><tr><th>Period</th><th title="Price change only">Price</th><th title="Price change plus dividends, reinvested">Total return</th><th title="Total return per year (3 years and longer)">Per year</th></tr></thead>
              <tbody>
                {info.returns.map((r) => (
                  <tr key={r.period}>
                    <td>{r.period === 'Max' ? <>Max <span className="text-muted-foreground">(since {r.since.slice(0, 4)})</span></> : r.period}</td>
                    <td className={tone(r.price)}>{has(r.price) ? pctSigned(r.price) : '–'}</td>
                    <td className={cn('font-semibold', tone(r.total))}>{has(r.total) ? pctSigned(r.total) : '–'}</td>
                    <td className={tone(r.total_ann)}>{r.annualized && has(r.total_ann) ? pctSigned(r.total_ann) : dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-muted-foreground">No price history.</p>}
        </Card>
        <Card className="p-card">
          <H2 side={<span className="text-xs text-muted-foreground">Total return, dividends reinvested</span>}>Returns per year</H2>
          <YearChart info={info} />
        </Card>
      </div>
      <Card className="p-card lg:max-w-[calc(50%-10px)]">
        <H2>Risk</H2>
        {k ? (
          <>
            <Kv label="Volatility (1Y)" tip="How much the price swings, per year. The S&P 500 is usually around 15 to 20%.">{fmt(k.vol_1y, 'pct')}</Kv>
            <Kv label="Volatility (5Y)">{fmt(k.vol_5y, 'pct')}</Kv>
            <Kv label="Biggest drop (5Y)" tip="Largest fall from a high to a low, dividends included.">{dd(k.max_dd_5y)}</Kv>
            <Kv label="Biggest drop (ever)">{dd(k.max_dd)}</Kv>
            <Kv label="Below all-time high">{has(k.from_high) && k.from_high < -0.0005 ? <span className="text-down">{fmt(k.from_high, 'pct')}</span> : 'At the high'}</Kv>
          </>
        ) : <p className="text-muted-foreground">No price history.</p>}
      </Card>
      <p className="text-xs text-muted-foreground">Calculated from the daily prices; total return reinvests every dividend on its pay date.</p>
    </div>
  )
}

function EtfDividends({ info }: { info: EtfInfo }) {
  const d = info.dividends
  const per = [...(d?.per_year ?? [])].reverse().slice(0, 12)
  const stat = (label: string, value: ReactNode, tip?: string) => (
    <div className="flex flex-col gap-0.5">
      {tip ? <Hint label={tip}><span className="w-fit cursor-help text-xs text-muted-foreground">{label}</span></Hint> : <span className="text-xs text-muted-foreground">{label}</span>}
      <span className="num text-[17px] font-semibold">{value}</span>
    </div>
  )
  if (!d?.per_year.length) return <Card className="p-card text-muted-foreground">This fund pays no dividends.</Card>
  return (
    <div className="flex flex-col gap-5">
      <Card className="grid grid-cols-2 gap-4 p-card md:grid-cols-4">
        {stat('Dividend yield', fmt(d.ttm_yield, 'pct2'), 'Dividends of the last 12 months divided by the price.')}
        {stat('Paid in 12 months', d.ttm ? money(d.ttm) : '–')}
        {stat('Frequency', d.frequency ?? '–')}
        {stat('Last payment', d.recent[0] ? `$${d.recent[0].amount.toFixed(4)}` : '–')}
      </Card>
      <Card className="p-card">
        <H2 side={d.frequency ? <span className="text-xs text-muted-foreground">{d.frequency} payouts</span> : null}>Dividends per year</H2>
        <DivChart info={info} />
      </Card>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-card">
          <H2>Payments</H2>
          <table className="tbl">
            <thead><tr><th className="text-left!">Ex-date</th><th>Per share</th></tr></thead>
            <tbody>{d.recent.map((x) => <tr key={x.date}><td className="text-left!">{day(x.date)}</td><td>${x.amount.toFixed(4)}</td></tr>)}</tbody>
          </table>
        </Card>
        <Card className="p-card">
          <H2>Per year</H2>
          <table className="tbl">
            <thead><tr><th className="text-left!">Year</th><th>Per share</th><th>Change</th></tr></thead>
            <tbody>
              {per.map((y, i) => {
                const prev = per[i + 1]
                const ch = prev && !y.partial && prev.amount ? y.amount / prev.amount - 1 : null
                return <tr key={y.year}><td className="text-left!">{y.year}{y.partial && <span className="ml-1 text-muted-foreground">so far</span>}</td><td>${y.amount.toFixed(2)}</td><td className={tone(ch)}>{has(ch) ? pctSigned(ch, 1) : dash}</td></tr>
              })}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  )
}

function useHoldings(t: string, enabled = true) {
  const stored = useQuery({ queryKey: ['company', t, 'holdings'], queryFn: () => api.get<Holdings>(`/api/etf/${t}/holdings`), enabled })
  const live = useQuery({ queryKey: ['company', t, 'holdings', 'live'], queryFn: () => api.get<Holdings>(`/api/etf/${t}/holdings?live=1`), retry: false, staleTime: 60_000, enabled })
  return { d: live.data ?? stored.data, error: stored.isError, at: live.dataUpdatedAt, live: !!live.data }
}

function EtfExposure({ t, info }: { t: string; info: EtfInfo }) {
  const c = useChartColors()
  const p = info.profile
  const { d } = useHoldings(t, !!p?.holdings_count)
  const list = (o?: Record<string, number>) => Object.entries(o ?? {}).filter(([, v]) => v > 0.0005).sort((a, b) => b[1] - a[1]).slice(0, 14)
  const sectors = list(d?.sectors ?? p?.sectors)
  const assets = list(d?.assets ?? p?.assets)
  const countries = list(d?.countries)
  const card = (title: string, items: [string, number][], note: string) => (
    <Card className="p-card">
      <H2>{title}</H2>
      {items.length ? <Bars items={items} color={c.primary} unit={(v) => fmt(v, 'pct')} /> : <p className="text-muted-foreground">No data.</p>}
      {items.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{note}</p>}
    </Card>
  )
  const sectorNote = (d?.sectors_source ?? p?.sectors_source) === 'own' ? 'Sectors of the holdings, from the company data in the database.' : 'Sector weights from Yahoo Finance.'
  const assetMap = d?.assets ?? p?.assets ?? {}
  const isBond = (assetMap.Bonds ?? 0) >= 0.5 || /bond|treasury|fixed income|credit|municipal|aggregate|govt|government/i.test(p?.category ?? '')
  const bi = p?.bond_info
  const ratingOrder = ['aaa', 'aa', 'a', 'bbb', 'bb', 'b', 'below_b', 'us_government', 'other']
  const ratingLabel = (k: string) => (k === 'us_government' ? 'US Gov' : k === 'below_b' ? 'Below B' : k === 'other' ? 'Other / NR' : k.toUpperCase())
  const ratings = Object.entries(bi?.ratings ?? {})
    .filter(([, v]) => has(v) && v > 0.0005)
    .sort((a, b) => {
      const ia = ratingOrder.indexOf(a[0].toLowerCase())
      const ib = ratingOrder.indexOf(b[0].toLowerCase())
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
  const bondCard = (
    <Card className="p-card">
      <H2>Bond profile &amp; credit exposure</H2>
      <div className="grid grid-cols-2 gap-x-6 gap-y-1">
        <Kv label="Avg. duration" tip="Interest-rate sensitivity in years: a 1% rate rise roughly reduces price by this %.">{has(bi?.duration) ? `${bi!.duration!.toFixed(2)} yrs` : '–'}</Kv>
        <Kv label="Avg. maturity" tip="Weighted average years until the bonds mature.">{has(bi?.maturity) ? `${bi!.maturity!.toFixed(2)} yrs` : '–'}</Kv>
        <Kv label="Yield (SEC / dist.)" tip="Distribution or 30-day SEC yield.">{fmt(bi?.sec_yield ?? info.dividends?.ttm_yield ?? p?.yield, 'pct2')}</Kv>
        <Kv label="Expense ratio">{fmt(p?.expense_ratio, 'pct2')}</Kv>
        <Kv label="Volatility (1Y)">{fmt(info.risk?.vol_1y, 'pct')}</Kv>
        <Kv label="Max drawdown (5Y)">{info.risk?.max_dd_5y?.value ? <span className="text-down">{fmt(info.risk.max_dd_5y.value, 'pct')}</span> : '–'}</Kv>
        <Kv label="Distributions">{info.dividends?.frequency ?? '–'}</Kv>
        <Kv label="Category">{p?.category ?? '–'}</Kv>
      </div>
      {ratings.length > 0 ? (
        <div className="mt-4">
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Credit quality</div>
          <Bars items={ratings.map(([k, v]) => [ratingLabel(k), v])} color={c.primary} unit={(v) => fmt(v, 'pct')} />
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">Yahoo Finance did not publish detailed duration or credit-rating weights for {t}; yield, volatility, drawdown and distribution frequency are calculated from stored data.</p>
      )}
    </Card>
  )
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 lg:grid-cols-2">
        {isBond && sectors.length === 0 ? bondCard : card('Sectors', sectors, sectorNote)}
        <div className="flex flex-col gap-5">
          {card('Asset class', assets, "From the fund's latest holdings report.")}
          {countries.length > 0 && card('Countries', countries, "Where the holdings are based, from the fund's latest holdings report.")}
        </div>
      </div>
    </div>
  )
}

function EtfOverlapCard({ t }: { t: string }) {
  const nav = useNavigate()
  const { pref, setPref } = useSettings()
  const listQ = useQuery({ queryKey: ['etfs', 'stored'], queryFn: () => api.get<{ ticker: string; name: string }[]>('/api/etfs'), staleTime: 5 * 60_000 })
  const others = useMemo(() => (listQ.data ?? []).filter((e) => e.ticker !== t), [listQ.data, t])
  const savedVs = pref<string>('ui2', 'etf_overlap_vs', '')
  const other = others.some((e) => e.ticker === savedVs)
    ? savedVs
    : t === 'SPY' && others.some((e) => e.ticker === 'QQQ')
      ? 'QQQ'
      : others.some((e) => e.ticker === 'SPY')
        ? 'SPY'
        : others[0]?.ticker ?? ''
  const ovQ = useQuery({
    queryKey: ['etf-overlap', t, other],
    queryFn: () => api.get<OverlapRes>(`/api/etf-overlap?a=${encodeURIComponent(t)}&b=${encodeURIComponent(other)}`),
    enabled: !!other,
  })
  if (!others.length) return null
  const ov = ovQ.data
  const stat = (label: string, val: ReactNode, sub?: string) => (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="num text-[17px] font-semibold">{val}</span>
      {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
    </div>
  )
  return (
    <Card className="p-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold">Holdings overlap</h2>
          <p className="text-xs text-muted-foreground">How much of {t} holds the same positions at the same weights as another loaded ETF.</p>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
          Compare with
          <select
            aria-label="ETF to compare overlap with"
            value={other}
            onChange={(e) => setPref('ui2', 'etf_overlap_vs', e.target.value)}
            className="h-8 rounded-md border bg-card px-2.5 text-[13px] font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {others.map((e) => (
              <option key={e.ticker} value={e.ticker}>{e.ticker} — {niceName(e.name).slice(0, 32)}</option>
            ))}
          </select>
        </label>
      </div>
      {!ov ? (
        <p className="mt-4 text-[13px] text-muted-foreground">{ovQ.isError ? 'Could not calculate overlap.' : 'Calculating overlap…'}</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-4 rounded-xl border bg-panel/50 p-4 md:grid-cols-4">
            {stat('Overlap by weight', fmt(ov.overlap_weight, 'pct'), 'sum of min(weight A, weight B)')}
            {stat('Shared holdings', ov.shared_count.toLocaleString('en-US'), `of ${ov.count_a} in ${t} · ${ov.count_b} in ${ov.b}`)}
            {stat(`In ${t} (shared)`, fmt(ov.weight_in_a, 'pct'))}
            {stat(`In ${ov.b} (shared)`, fmt(ov.weight_in_b, 'pct'))}
          </div>
          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.min(100, ov.overlap_weight * 100)}%` }} />
          </div>
          {ov.shared.length > 0 ? (
            <div className="mt-4 overflow-x-auto">
              <table className="tbl tight">
                <thead>
                  <tr>
                    <th className="text-left!">Holding</th>
                    <th>{t}</th>
                    <th>{ov.b}</th>
                    <th>Overlap</th>
                  </tr>
                </thead>
                <tbody>
                  {ov.shared.map((s) => (
                    <tr
                      key={s.ticker || s.name}
                      className={cn(s.loaded && 'cursor-pointer')}
                      onClick={() => { if (s.loaded && s.ticker) nav(`/stock/${s.ticker}`) }}
                    >
                      <td className="text-left!">
                        <span className="inline-flex items-center gap-2">
                          <Logo t={s.ticker} size={16} keep />
                          <span className="w-12 shrink-0 font-semibold">{s.ticker || '–'}</span>
                          <span className="max-w-60 truncate text-muted-foreground">{niceName(s.name)}</span>
                        </span>
                      </td>
                      <td>{fmt(s.weight_a, 'pct2')}</td>
                      <td>{fmt(s.weight_b, 'pct2')}</td>
                      <td className="font-semibold">{fmt(s.overlap, 'pct2')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-3 text-[13px] text-muted-foreground">No overlapping holdings between {t} and {ov.b}.</p>
          )}
          {(ov.source_a === 'yahoo_top10' || ov.source_b === 'yahoo_top10') && (
            <p className="mt-2 text-xs text-muted-foreground">Note: one or both funds only have Yahoo&apos;s top-10 holdings stored, so actual overlap across all holdings may be higher.</p>
          )}
        </>
      )}
    </Card>
  )
}

function EtfHoldings({ t }: { t: string }) {
  const nav = useNavigate()
  const phone = usePhone()
  const save = useCsvExport()
  const { pref, setPref } = useSettings()
  const [params, setParams] = useSearchParams()
  const { d, error } = useHoldings(t)
  const raw = params.get('s') || pref<string>('ui2', 'hold_sort', 'weight:desc').replace(':', '-')
  const [sortK0, dir0] = raw.split('-')
  const sortK = ['rank', 'ticker', 'name', 'weight', 'shares', 'price', 'change'].includes(sortK0) ? sortK0 : 'weight'
  const dir: 'asc' | 'desc' = dir0 === 'asc' ? 'asc' : 'desc'
  const find = params.get('q') ?? ''
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const rows = useMemo(() => {
    if (!d) return []
    const f = find.toLowerCase()
    const r = f ? d.holdings.filter((h) => (h.ticker || '').toLowerCase().includes(f) || (h.name || '').toLowerCase().includes(f)) : [...d.holdings]
    const key = sortK as keyof Holding
    return r.sort((a, b) => {
      const x = a[key]
      const y = b[key]
      if (x === y) return 0
      if (x === null || x === undefined) return 1
      if (y === null || y === undefined) return -1
      const cmp = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number)
      return dir === 'desc' ? -cmp : cmp
    })
  }, [d, find, sortK, dir])
  if (!d) return error ? <Card className="p-card text-muted-foreground">Could not load the holdings.</Card> : <TableBones rows={12} />
  const assetTop = Object.entries(d.assets ?? {}).sort((a, b) => b[1] - a[1])[0]
  const top5 = d.holdings.filter((h) => h.ticker).slice(0, 5).map((h) => `${niceName(h.name)} at ${fmt(h.weight, 'pct')}`)
  const asOf = d.as_of ? day(d.as_of) : ''
  const src = d.source === 'ssga' ? `Daily holdings file from State Street, as of ${asOf}.` : `SEC holdings report (N-PORT) of ${asOf}. Funds report to the SEC with a delay of a few months.` + (d.reweighted ? " Weights are updated with today's prices (shares × price), so they stay close to the fund's current weights." : '')
  const sortBy = (k: string) => {
    const v = k === sortK ? `${k}-${dir === 'desc' ? 'asc' : 'desc'}` : `${k}-${['rank', 'ticker', 'name'].includes(k) ? 'asc' : 'desc'}`
    setPref('ui2', 'hold_sort', v.replace('-', ':'))
    set({ s: v === 'weight-desc' ? null : v })
  }
  const maxW = Math.max(...d.holdings.map((h) => h.weight || 0), 0.0001)
  const stat = (label: string, value: ReactNode) => <div className="flex flex-col gap-0.5"><span className="text-xs text-muted-foreground">{label}</span><span className="num text-[17px] font-semibold">{value}</span></div>
  const holding: VCol<Holding> = {
    key: 'ticker', label: 'Holding', width: phone ? 160 : 320,
    render: (h) => (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {!phone && <span className="num w-8 shrink-0 text-right text-xs text-muted-foreground">{h.rank}</span>}
        <Logo t={h.ticker} size={phone ? 16 : 18} keep />
        <TickerHover t={h.loaded ? h.ticker : null}>
        <span className={cn('min-w-0 flex-1', !phone && 'flex items-center gap-2')}>
          <span className={cn('block shrink-0 font-semibold', !phone && 'w-14', h.ticker && !h.loaded && 'text-muted-foreground')}>{h.ticker || '–'}</span>
          <span className={cn('block truncate text-muted-foreground', phone ? 'text-[11px] leading-tight' : 'text-[13px]')} title={niceName(h.name)}>{niceName(h.name)}</span>
        </span>
        </TickerHover>
      </span>
    ),
  }
  const weight: VCol<Holding> = {
    key: 'weight', label: 'Weight', width: phone ? 84 : 150, tip: 'Share of the fund.',
    render: (h) => (
      <span className="flex items-center gap-2">
        {!phone && <span className="h-1.5 w-14 rounded-full bg-secondary"><span className="block h-1.5 rounded-full bg-primary" style={{ width: `${((h.weight || 0) / maxW) * 100}%` }} /></span>}
        <span>{has(h.weight) ? fmt(h.weight, 'pct2') : '–'}</span>
      </span>
    ),
  }
  const today: VCol<Holding> = { key: 'change', label: 'Today', width: phone ? 76 : 88, render: (h) => (has(h.change) ? <span className={tone(h.change)}>{pctSigned(h.change)}</span> : dash) }
  const cols: VCol<Holding>[] = phone
    ? [holding, weight, today]
    : [holding, weight, { key: 'shares', label: 'Shares', width: 120, render: (h) => (h.shares ? Math.round(h.shares).toLocaleString('en-US') : dash) }, { key: 'price', label: 'Price', width: 96, render: (h) => (h.price ? money(h.price) : dash) }, today]
  const exportCsv = () => save(`${t} holdings`, ['No.', 'Ticker', 'Name', 'Weight (%)', 'Shares', 'Price', 'Today (%)'], rows.map((h) => [h.rank, h.ticker ?? '', niceName(h.name), pctCell(h.weight), h.shares ? Math.round(h.shares) : '', numCell(h.price, 2), pctCell(h.change)]))
  return (
    <div className="flex flex-col gap-5">
      <Card className="flex gap-3 p-card text-[13px]">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" />
        <p>{t} is {ASSET_WORD[assetTop?.[0] ?? ''] || 'an'} ETF with {d.count.toLocaleString('en-US')} holdings.{top5.length ? ` The largest are ${top5.slice(0, -1).join(', ')}${top5.length > 1 ? ' and ' : ''}${top5[top5.length - 1]}.` : ''}</p>
      </Card>
      <Card className="grid grid-cols-2 gap-4 p-card md:grid-cols-3 xl:grid-cols-6">
        {stat('Holdings', d.count.toLocaleString('en-US'))}
        {stat('Top 10', fmt(d.top10, 'pct'))}
        {stat('Asset class', assetTop ? (assetTop[0] === 'Stocks' ? 'Equity' : assetTop[0]) : '–')}
        {stat('Category', d.category || '–')}
        {stat('Assets', d.total_assets ? '$' + big(d.total_assets) : '–')}
        {stat('P/E', has(d.pe) ? fmt(d.pe, 'x') : '–')}
      </Card>
      <Card className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-1">
          <h2 className="text-[15px] font-semibold">All holdings</h2>
          <span className="text-[13px] text-muted-foreground">{find ? `${rows.length} of ${d.holdings.length} lines` : `${d.count.toLocaleString('en-US')}${d.holdings.length > d.count ? ` + ${d.holdings.length - d.count} cash or other ${d.holdings.length - d.count === 1 ? 'line' : 'lines'}` : ''}`}</span>
          <div className="grow" />
          <label className="relative max-sm:w-full max-sm:order-last">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={find} onChange={(e) => set({ q: e.target.value })} placeholder="Find a holding" spellCheck={false} aria-label="Find a holding" className="h-8 pl-8 sm:w-56" />
          </label>
          <Hint label="Save the holdings as a CSV file (Excel)"><Button disabled={!rows.length} onClick={() => void exportCsv()}><Download /> <span className="max-sm:sr-only">Export</span></Button></Hint>
        </div>
        <p className="px-4 pb-2 text-xs text-muted-foreground">{src}</p>
        <VirtualTable
          label={`Holdings of ${t}`}
          rows={rows}
          cols={cols}
          rowKey={(h) => String(h.rank) + (h.ticker ?? h.name)}
          sortKey={sortK}
          sortDir={dir}
          onSort={sortBy}
          onOpen={(h) => { if (h.ticker) nav(h.loaded ? `/stock/${h.ticker}` : `/load/${h.ticker}`) }}
          stickTop={93} // under the top bar (56) and the sticky tab row (37)
          extra={phone ? 10 : 2}
          fill
          empty={<>No holding matches “{find}”.</>}
        />
      </Card>
      <EtfOverlapCard t={t} />
    </div>
  )
}
