import { useAuth } from '@/lib/auth'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Activity, ArrowRight, CalendarDays, Replace, ChartLine, CircleAlert, Ellipsis, Flag, ImageDown, Info, Target, TrendingUp } from 'lucide-react'
import { Suspense, lazy, useMemo, useState } from 'react'
import type React from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { useChartColors } from '@/components/chart/EChart'
import type { ChartColors } from '@/components/chart/EChart'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { ChangePill } from '@/components/ui/pill'
import { Segmented } from '@/components/ui/segmented'
import { IconToggle } from '@/components/ui/toggle'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import type { SearchHit } from '@/lib/api'
import { Input } from '@/components/ui/input'
import { compareHref } from '@/pages/compare/state'
import { big, day, fmt, money, niceName, pctSigned, signed, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import type { AccuracyItem, ChartEvents, CompanyInfo, McapCheck, Peer, Peers, Prices, Range52, Row, Statements } from '@/pages/stock/types'
import { Logo } from '@/components/app/Logo'
import { ChartSkeleton } from '@/components/app/Skeleton'
import { Term } from '@/components/app/Term'
import { AiOverview } from '@/components/app/AiOverview'
import { NewsCard } from '@/components/app/News'
import { IndustryRankCard, sectorPath } from '@/components/app/IndustryRank'
import type { HistoryData } from '@/pages/stock/EarningsHistory'
import { intradayChange, isIntraday, useIntraday } from '@/components/app/Intraday'
import type { IntradayData } from '@/components/app/Intraday'
import { latestPrice } from '@/lib/latest'
import type { Latest } from '@/lib/latest'

type Range = Settings['price_range']
const RANGES: [Range, number, string][] = [
  ['1D', 1, 'today'],
  ['5D', 7, 'past 5 days'],
  ['1M', 31, 'past month'],
  ['3M', 92, 'past 3 months'],
  ['6M', 183, 'past 6 months'],
  ['YTD', 0, 'this year'],
  ['1Y', 365, 'past year'],
  ['3Y', 1096, 'past 3 years'],
  ['5Y', 1826, 'past 5 years'],
  ['10Y', 3652, 'past 10 years'],
  ['Max', 1e6, 'all time'],
]

function sinceDate(range: Range, lastDate: string) {
  const last = new Date(lastDate)
  if (range === 'YTD') return `${last.getFullYear()}-01-01`
  const days = RANGES.find(([k]) => k === range)?.[1] ?? 1e6
  return new Date(last.getTime() - days * 864e5).toISOString().slice(0, 10)
}

/** Change over a range: the latest price (after hours / pre-market when there is one, else the live one) against
    the last close on or before the start of the range, counted back from the last close. */
function rangeChange(px: Prices, range: Range, live?: number | null): number | null {
  const n = px.close.length
  if (n < 2 || !px.close[n - 1]) return null
  const since = sinceDate(range, px.dates[n - 1])
  if (range !== 'Max' && px.dates[0] > since) return null
  let i = 0
  while (i + 1 < n && px.dates[i + 1] <= since) i++
  return px.close[i] && i < n - 1 ? (live || px.close[n - 1]) / px.close[i] - 1 : null
}

function H2({ children }: { children: ReactNode }) {
  return <h2 className="text-[15px] font-semibold">{children}</h2>
}

/* ------------------------------------------------------------------ price chart */
const LwPriceChart = lazy(() => import('@/components/chart/LwPriceChart'))
type LwProps = import('@/components/chart/LwPriceChart').LwProps

/** Daily data for the Lightweight chart: the range cut, the newest price on the end, volume, E / D / S markers. */
/** RSI (14), Wilder's smoothing, on the daily closes: null until 14 changes are known. */
export function rsi(close: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = close.map(() => null)
  let g = 0
  let l = 0
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1]
    const up = Math.max(d, 0)
    const dn = Math.max(-d, 0)
    if (i <= n) { g += up; l += dn; if (i < n) continue; g /= n; l /= n }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n }
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l)
  }
  return out
}

function dailyChart(c: ChartColors, t: string, all: Prices, range: Range, opts: { candles: boolean; latest?: Latest | null; other?: Prices; vs: string; ev?: ChartEvents; showEv: boolean; rsi?: boolean }): LwProps | null {
  if (!all.dates.length) return null
  const since = sinceDate(range, all.dates[all.dates.length - 1])
  const i0 = Math.max(0, all.dates.findIndex((d) => d >= since))
  const dates = all.dates.slice(i0)
  const close = all.close.slice(i0)
  const other = opts.other
  if (other?.dates.length) {
    // both lines from 0% on the first day of the range, so you see which did better
    const at = new Map(other.dates.map((d, i) => [d, other.close[i]]))
    let base: number | undefined
    const theirs = dates.flatMap((d) => {
      const v = at.get(d)
      if (v === undefined) return []
      base ??= v
      return [{ time: d, value: v / base - 1 }]
    })
    return {
      percent: true,
      lines: [
        { name: t, color: c.primary, main: true, data: dates.map((d, i) => ({ time: d, value: close[i] / close[0] - 1 })) },
        { name: opts.vs, color: c.muted, data: theirs },
      ],
    }
  }
  // the newest price (live, after hours, pre-market) on the end of the line: today's close replaced, or a day added
  let last: { time: string; value: number } | null = null
  let lastLabel: string | undefined
  if (opts.latest && !opts.candles) {
    const d = opts.latest.date.slice(0, 10)
    if (d >= dates[dates.length - 1]) {
      last = { time: d, value: opts.latest.price }
      lastLabel = opts.latest.label
    }
  }
  const pts = dates.map((d, i) => ({ time: d, value: close[i] }))
  if (last) {
    if (pts[pts.length - 1].time === last.time) pts[pts.length - 1] = last
    else pts.push(last)
  }
  const col = pts[pts.length - 1].value >= pts[0].value ? c.up : c.down
  const vol = all.volume?.slice(i0)
  const volume = vol?.some((v) => v) ? dates.flatMap((d, i) => (vol![i] ? [{ time: d, value: vol![i] as number, up: i === 0 || close[i] >= close[i - 1] }] : [])) : undefined
  const ohlc = opts.candles && all.open && all.high && all.low
  const candles = ohlc
    ? dates.map((d, k) => {
        const j = i0 + k
        const cl = close[k]
        const op = all.open![j] ?? cl
        return { time: d, open: op, close: cl, low: all.low![j] ?? Math.min(op, cl), high: all.high![j] ?? Math.max(op, cl) }
      })
    : undefined
  // E on the day results were filed, D on each ex-dividend date, S on a split; one marker a day (the chart needs a bar)
  const markers: LwProps['markers'] = []
  if (opts.showEv && opts.ev && dates.length <= 1300) {
    const have = new Set(dates)
    const onBar = (d: string) => dates.find((x) => x >= d)
    const add = (d: string, m: Omit<NonNullable<LwProps['markers']>[number], 'time'>) => {
      const bar = have.has(d) ? d : onBar(d)
      if (bar && d >= dates[0]) markers.push({ time: bar, ...m })
    }
    for (const e of opts.ev.earnings) add(e.date, { letter: 'E', title: `Results filed (${e.form})`, text: `${day(e.date)} · period ending ${e.period ? day(e.period) : '–'}${e.eps != null ? ` · EPS ${fmt(e.eps, 'usdps')}` : ''}` })
    for (const x of opts.ev.dividends) add(x.date, { letter: 'D', title: 'Dividend', text: `Ex-date ${day(x.date)} · ${money(x.amount)} per share` })
    for (const s of opts.ev.splits ?? []) add(s.date, { letter: 'S', title: 'Stock split', text: `${day(s.date)} · ${s.ratio && s.ratio >= 1 ? `${+s.ratio.toFixed(2)}-for-1` : s.ratio ? `1-for-${+(1 / s.ratio).toFixed(2)} (reverse)` : 'ratio unknown'}` })
    markers.sort((a, b) => String(a.time).localeCompare(String(b.time)))
    // two events on one bar: keep one marker, both texts in the legend
    for (let i = markers.length - 1; i > 0; i--) {
      if (markers[i].time === markers[i - 1].time) {
        markers[i - 1] = { ...markers[i - 1], text: `${markers[i - 1].text}; ${markers[i].title}: ${markers[i].text}` }
        markers.splice(i, 1)
      }
    }
  }
  // studies in their own named pane under the price (blueprint §4.3: "RSI (14)", never a generic "Plots")
  const studies: LwProps['studies'] = []
  if (opts.rsi) {
    const r = rsi(all.close)
    studies.push({ name: 'RSI (14)', color: c.primary, levels: [30, 70], data: dates.flatMap((d, k) => (r[i0 + k] === null ? [] : [{ time: d, value: r[i0 + k] as number }])) })
  }
  return { lines: candles ? [] : [{ name: t, color: col, main: true, data: pts }], candles, volume, markers, lastLabel, studies }
}

/** 1D / 5D for the Lightweight chart: exchange-clock times, the hours outside the session shaded, previous close. */
function intradayChart(c: ChartColors, t: string, d: IntradayData, vs?: { name: string; data?: IntradayData }): LwProps | null {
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
    intraday: true, sessions,
    lines: [{ name: t, color: col, main: true, data: d.t.map((s, i) => ({ time: time(s), value: d.close[i] })) }],
    priceLines: d.range === '1D' && d.prev_close ? [{ price: d.prev_close, title: 'Prev close' }] : undefined,
  }
}

/** The small attribution the Lightweight Charts licence asks for (Apache-2.0 NOTICE), under the chart. */
function TradingViewCredit() {
  return (
    <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="hover:text-foreground hover:underline">
      Price chart by TradingView Lightweight Charts™
    </a>
  )
}

function PriceCard({ t, latest }: { t: string; latest?: Latest | null }) {
  const { settings, pref, setPref } = useSettings()
  const c = useChartColors()
  const candles = settings.chart_style === 'candles'
  const px = useQuery({ queryKey: ['company', t, 'prices', candles ? 'ohlc' : 'close'], queryFn: () => api.get<Prices>(`/api/prices/${t}${candles ? '?ohlc=1' : ''}`) })
  const ev = useQuery({ queryKey: ['company', t, 'chart-events'], queryFn: () => api.get<ChartEvents>(`/api/chart-events/${t}`), retry: false })
  const range = pref('ui2', 'price_range', settings.price_range) as Range
  const showEv = pref('ui2', 'price_events', true)
  const showRsi = pref('ui2', 'price_rsi', false)
  // "Compare with": the S&P 500 or the Nasdaq 100 on the same chart, both as % change from the start
  const vs = pref('ui2', 'price_vs', 'none') as 'none' | 'SPY' | 'QQQ'
  const vsOn = vs !== 'none' && vs !== t
  const vsPx = useQuery({ queryKey: ['company', vs, 'prices'], queryFn: () => api.get<Prices>(`/api/prices/${vs}`), enabled: vsOn, retry: false })
  const [hover, setHover] = useState(false)

  // 1D / 5D: minute prices live from Yahoo (the same request as the header, so asked once)
  const intra = isIntraday(range)
  const iq = useIntraday(t, range)
  const vq = useIntraday(vs, range, { enabled: intra && vsOn })
  const change = intra ? intradayChange(iq.data) : px.data ? rangeChange(px.data, range, latest?.price) : null
  const hasEvents = !!ev.data && (ev.data.earnings.length > 0 || ev.data.dividends.length > 0 || (ev.data.splits?.length ?? 0) > 0)

  const props = useMemo(() => {
    if (intra) return iq.data ? intradayChart(c, t, iq.data, vsOn ? { name: vs, data: vq.data } : undefined) : null
    return px.data ? dailyChart(c, t, px.data, range, { candles, latest, other: vsOn ? vsPx.data : undefined, vs, ev: ev.data, showEv, rsi: showRsi }) : null
  }, [intra, iq.data, vq.data, px.data, vsPx.data, ev.data, c, t, vs, vsOn, range, candles, latest, showEv, showRsi])

  const [exp, setExp] = useState<ExportSpec | null>(null)
  const openExport = () => {
    if (!props) return
    const word = RANGES.find(([k]) => k === range)?.[2]
    const when = (x: string | number) => (typeof x === 'number' ? new Date(x * 1000).toISOString().slice(0, 16).replace('T', ' ') : x)
    setExp({
      title: `${t} · ${vsOn ? `vs ${vs === 'SPY' ? 'S&P 500' : 'Nasdaq 100'}` : 'Share price'} · ${range}`,
      subtitle: change != null ? `${pctSigned(change)} ${word ?? ''}`.trim() : '',
      name: `${t} price ${range}`,
      legend: vsOn ? props.lines?.map((l) => ({ name: l.name, color: l.color })) : undefined,
      // drawn again in the colours of the chosen theme
      lw: (cc) => (intra ? (iq.data ? intradayChart(cc, t, iq.data, vsOn ? { name: vs, data: vq.data } : undefined) : null) : px.data ? dailyChart(cc, t, px.data, range, { candles, latest, other: vsOn ? vsPx.data : undefined, vs, ev: ev.data, showEv, rsi: showRsi }) : null),
      csv: () => props.candles?.length
        ? ['Date,Open,High,Low,Close', ...props.candles.map((k) => [when(k.time), k.open, k.high, k.low, k.close].join(','))].join('\r\n')
        : [['Date', ...(props.lines ?? []).map((l) => l.name)].join(','), ...(props.lines?.[0]?.data ?? []).map((pt, i) => [when(pt.time), ...(props.lines ?? []).map((l) => l.data[i]?.value ?? '')].join(','))].join('\r\n'),
      source: 'Prices: Yahoo Finance',
    })
  }

  const options = (
    <>
      <Segmented
        label="Compare with"
        value={vs}
        onChange={(v) => setPref('ui2', 'price_vs', v)}
        options={[
          { value: 'none', label: 'Price', hint: 'The share price' },
          { value: 'SPY', label: 'vs S&P 500', hint: 'Both as % change from the start of the range: this company and the S&P 500 (SPY)' },
          { value: 'QQQ', label: 'vs Nasdaq', hint: 'Both as % change from the start of the range: this company and the Nasdaq 100 (QQQ)' },
        ]}
      />
      {hasEvents && vs === 'none' && !intra && (
        <IconToggle on={showEv} onChange={(v) => setPref('ui2', 'price_events', v)} label="Earnings (E), dividends (D) and splits (S) on the chart" text="Events">
          <Flag />
        </IconToggle>
      )}
      {vs === 'none' && !intra && (
        <IconToggle on={showRsi} onChange={(v) => setPref('ui2', 'price_rsi', v)} label="RSI (14): the relative strength index in its own pane under the price (above 70 often called overbought, under 30 oversold)" text="RSI">
          <Activity />
        </IconToggle>
      )}
      <Hint label="Export the chart as a picture (preview, title, theme, size)">
        <Button size="icon" aria-label="Export chart" disabled={!props} onClick={openExport}>
          <ImageDown />
        </Button>
      </Hint>
      <ChangeSymbol t={t} />
      <Hint label="Compare the price with another company">
        <Button asChild size="icon" aria-label="Compare the price with another company">
          <Link to={compareHref([t], { v: 'price', r: range })}>
            <ChartLine />
          </Link>
        </Button>
      </Hint>
    </>
  )

  const loading = intra ? iq.isLoading : px.isLoading
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-card">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="flex flex-wrap items-center gap-2 max-sm:flex-nowrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <Segmented label="Range of the price chart" value={range} onChange={(v) => setPref('ui2', 'price_range', v)} options={RANGES.map(([k]) => ({ value: k, label: k }))} itemClassName="h-11 min-w-[40px] px-3 md:h-7 md:min-w-[30px] md:px-2.5" className="max-sm:min-w-0 max-sm:flex-1 max-sm:overflow-x-auto" />
        {(settings.range_change === 'always' || hover) && (
          <ChangePill value={change} arrow={false} className="max-sm:hidden">
            {pctSigned(change)} {RANGES.find(([k]) => k === range)?.[2]}
          </ChangePill>
        )}
        <div className="grow max-sm:hidden" />
        <div className="hidden flex-wrap items-center gap-2 sm:flex">{options}</div>
        {/* phones: the chart's settings behind one button, so the key numbers come right after the chart */}
        <Popover>
          <PopoverTrigger asChild>
            <Button size="icon" className="size-11 shrink-0 sm:hidden" aria-label="Chart options">
              <Ellipsis />
            </Button>
          </PopoverTrigger>
          {/* focus stays on the menu itself, not its first control: that focus popped the first control's tooltip
              ("The share price") over the menu on phones. Tab still walks into the controls. */}
          <PopoverContent tabIndex={-1} className="flex w-auto flex-col items-start gap-2 p-3 outline-none" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus() }}>{options}</PopoverContent>
        </Popover>
      </div>
      {props ? (
        <Suspense fallback={<ChartSkeleton label="Loading the chart…" className="h-[320px] flex-1" />}>
          <LwPriceChart {...props} className={cn('h-[230px] min-h-0 sm:h-auto sm:min-h-[320px] sm:flex-1', props.studies?.length && 'h-[320px] sm:min-h-[410px]')} />
        </Suspense>
      ) : loading ? (
        <ChartSkeleton label="Loading prices…" className="h-[320px] flex-1" />
      ) : (
        <div className="flex h-[320px] items-center justify-center px-4 text-center text-muted-foreground">
          {intra ? 'Live prices are not available right now. The longer ranges show the stored history.' : 'No prices for this company.'}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="max-sm:hidden">
          {intra && iq.data ? `Times in ${iq.data.tz}.${iq.data.extended ? ' Shaded: pre-market, after hours and overnight.' : ''}${range === '1D' ? ' Dotted line: previous close. Updates every minute.' : ''}` : !intra && hasEvents && showEv && vs === 'none' ? 'E results filed · D ex-dividend · S stock split' : ''}
        </span>
        <TradingViewCredit />
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ key numbers */
type Stat = [label: ReactNode, value: ReactNode]

function mcapWarnText(mc: McapCheck) {
  if (!mc) return ''
  const parts: string[] = []
  if (mc.text) parts.push(mc.text)
  const j = mc.jumps ?? []
  if (j.length) {
    const days = j.reduce((a, x) => a + x.days, 0)
    parts.push(`${days} day${days > 1 ? 's' : ''} with an impossible market cap (${j.slice(0, 3).map((x) => x.from + (x.to !== x.from ? ' to ' + x.to : '')).join(', ')}${j.length > 3 ? ', …' : ''}).`)
  }
  return parts.join(' ')
}
const mcapIsInfo = (mc: McapCheck) => !!mc && mc.reason === 'yahoo' && !(mc.jumps ?? []).length

function KeyNumbers({ info }: { info: CompanyInfo }) {
  const c = info.company
  const v = info.valuation ?? {}
  const ttm = info.ttm ?? {}
  const m = info.metrics ?? {}
  const b = info.balance ?? {}
  const a = info.analyst
  const T = (k: string, label?: string) => <Term k={k}>{label}</Term>
  const col = (x: number | null | undefined, text: string) => <span className={tone(x)}>{text}</span>
  // more cash than debt: "Net cash" in green; more debt: "Net debt" with the amount (no minus sign to puzzle over)
  const netCash = (x: number | null | undefined): Stat =>
    x === undefined || x === null ? [T('net_cash', 'Net cash'), '–'] : [T('net_cash', x >= 0 ? 'Net cash' : 'Net debt'), <span className={x >= 0 ? 'text-up' : ''}>{big(Math.abs(x))}</span>]
  const warn = mcapWarnText(info.mcap_check ?? null)
  const mcap: Stat = [
    T('market_cap'),
    <span className="inline-flex items-center gap-1" key="m">
      {v.market_cap ? big(v.market_cap) : '–'}
      {info.valuation_stale && (
        <Hint label={`No current share count since ${info.valuation_stale}: market cap and the multiples are not shown rather than years-old numbers.`}>
          <Info className="size-3.5 text-muted-foreground" />
        </Hint>
      )}
      {warn && (
        <Hint label={warn + (info.mcap_check?.yahoo && info.mcap_check.reason !== 'yahoo' ? ` Yahoo: ${big(info.mcap_check.yahoo)}` : '')}>
          {mcapIsInfo(info.mcap_check ?? null) ? <Info className="size-3.5 text-muted-foreground" /> : <CircleAlert className="size-3.5 text-flag" />}
        </Hint>
      )}
    </span>,
  ]
  const divYield: Stat = [
    T('div_yield'),
    v.dividend_yield === 0 || v.dividend_yield == null ? <span className="text-muted-foreground">No dividend</span> : (
      <span title={v.dividend_yield_ttm ? `Last 12 months: ${fmt(v.dividend_yield_ttm, 'pct2')}` : undefined}>{fmt(v.dividend_yield, 'pct2')}</span>
    ),
  ]
  const beta: Stat = [T('beta'), c.beta ? c.beta.toFixed(2) : '–']
  const fwd: Stat[] = a ? [[T('fwd_pe'), fmt(a.forward_pe, 'x')], [T('peg'), fmt(a.peg, 'x', { noX: true })]] : []
  const signedUsd = (x: number | null | undefined) => (typeof x === 'number' && !Number.isNaN(x) ? (x < 0 ? '−' + money(-x) : money(x)) : '–')
  const estGrowth: Stat[] = a ? [[T('eps_growth_est', `EPS growth ${a.next_fy ?? 'next year'} (est.)`), col(a.eps_growth_next, pctSigned(a.eps_growth_next, 1))]] : []
  const revGrowth: Stat = [T('rev_growth'), col(m.revenue_yoy, pctSigned(m.revenue_yoy, 1))]
  const common: Stat[] = [[T('net_income'), ttm.net_income ? big(ttm.net_income) : '–'], [T('eps'), signedUsd(ttm.eps_diluted)]]
  const revenue: Stat = [T('revenue'), ttm.revenue ? big(ttm.revenue) : '–']
  const fcf: Stat = [T('fcf'), ttm.fcf ? big(ttm.fcf) : '–']
  const margins: Stat[] = [[T('gross_margin'), fmt(m.gross_margin, 'pct')], [T('operating_margin'), fmt(m.operating_margin, 'pct')], [T('roic'), fmt(m.roic, 'pct')]]

  const pFfo = v.p_ffo_ttm ?? v.p_ffo ?? m.p_ffo ?? null
  const ffoPerShare = ttm.ffo_per_share ?? m.ffo_per_share ?? (v.close && pFfo && pFfo > 0 ? v.close / pFfo : null)
  const isReit = !info.is_bank && !info.is_insurer && (
    !!info.is_reit ||
    info.kind === 'reit' ||
    /^6798$/.test(String(c.sic ?? '')) ||
    pFfo != null
  )

  let groups: [string, Stat[]][]
  if (info.is_bank) {
    const ptbv = v.close && (m.tangible_book_value_per_share ?? 0) > 0 ? v.close / (m.tangible_book_value_per_share as number) : null
    groups = [
      ['Valuation', [mcap, [T('pe'), fmt(v.pe_ttm, 'x')], ...fwd, [T('pb'), fmt(v.pb, 'x')], [T('ptbv'), fmt(ptbv, 'x')], [T('ps'), fmt(v.ps_ttm, 'x')]]],
      ['Profitability', [revenue, [T('nii'), ttm.net_interest_income ? big(ttm.net_interest_income) : '–'], ...common, [T('roe_rotce'), `${fmt(m.roe, 'pct')} / ${fmt(m.rotce, 'pct')}`], [T('efficiency'), fmt(m.efficiency_ratio, 'pct')]]],
      ['Growth', [revGrowth, ...estGrowth]],
      ['Balance and dividend', [[T('deposits'), b.deposits ? big(b.deposits) : '–'], [T('loans_deposits'), fmt(m.loans_to_deposits, 'pct')], divYield, beta]],
    ]
  } else if (info.is_insurer) {
    groups = [
      ['Valuation', [mcap, [T('pe'), fmt(v.pe_ttm, 'x')], ...fwd, [T('pb'), fmt(v.pb, 'x')], [T('ps'), fmt(v.ps_ttm, 'x')], [T('bvps'), fmt(m.book_value_per_share, 'usdps')]]],
      ['Profitability', [revenue, [T('premiums'), ttm.premiums_earned ? big(ttm.premiums_earned) : '–'], [T('invest_income'), ttm.net_investment_income ? big(ttm.net_investment_income) : '–'], ...common, [T('roe'), fmt(m.roe, 'pct')],
        // the loss ratio only means something for property & casualty insurers (SEC industry 633x / 635x)
        ...(/^63[35]/.test(String(c.sic ?? '')) ? [[T('loss_ratio'), fmt(m.loss_ratio, 'pct')] as Stat] : [])]],
      ['Growth', [revGrowth, [T('premium_growth'), col(m.premiums_earned_yoy, pctSigned(m.premiums_earned_yoy, 1))], ...estGrowth]],
      ['Balance and dividend', [divYield, beta]],
    ]
  } else if (isReit) {
    groups = [
      ['Valuation', [
        mcap,
        [T('enterprise_value'), v.enterprise_value ? big(v.enterprise_value) : '–'],
        [T('p_ffo'), fmt(pFfo, 'x')],
        ...(ffoPerShare != null ? [[T('ffo_ps'), signedUsd(ffoPerShare)] as Stat] : []),
        [T('ps'), fmt(v.ps_ttm, 'x')],
        [T('pocf'), fmt(v.pocf_ttm, 'x')],
        [T('ev_ebitda'), fmt(v.ev_ebitda_ttm, 'x')],
        [T('pb'), fmt(v.pb, 'x')],
        ...(pFfo == null ? [[T('pe'), fmt(v.pe_ttm, 'x')] as Stat] : []),
      ]],
      ['Profitability', [revenue, ...common, fcf, ...margins]],
      ['Growth', [revGrowth, [T('eps_growth'), col(m.eps_diluted_yoy, pctSigned(m.eps_diluted_yoy, 1))], ...estGrowth]],
      ['Balance and dividend', [netCash(m.net_cash), divYield, beta]],
    ]
  } else {
    groups = [
      ['Valuation', [mcap, [T('enterprise_value'), v.enterprise_value ? big(v.enterprise_value) : '–'], [T('pe'), fmt(v.pe_ttm, 'x')], ...fwd, [T('ps'), fmt(v.ps_ttm, 'x')], [T('pfcf'), fmt(v.pfcf_ttm, 'x')], [T('pocf'), fmt(v.pocf_ttm, 'x')], [T('ev_ebitda'), fmt(v.ev_ebitda_ttm, 'x')], [T('pb'), fmt(v.pb, 'x')]]],
      ['Profitability', [revenue, ...common, fcf, ...margins]],
      ['Growth', [revGrowth, [T('eps_growth'), col(m.eps_diluted_yoy, pctSigned(m.eps_diluted_yoy, 1))], ...estGrowth]],
      ['Balance and dividend', [netCash(m.net_cash), divYield, beta]],
    ]
  }
  // P/E right after market cap on phones too, so both sit above the fold (blueprint §6.2)
  if (groups[0][1][1] && groups[0][1].findIndex((s) => isPe(s[0])) > 1) {
    const i = groups[0][1].findIndex((s) => isPe(s[0]))
    const [pe] = groups[0][1].splice(i, 1)
    groups[0][1].splice(1, 0, pe)
  }

  return (
    <Card className="grid grid-cols-1 content-start gap-x-8 gap-y-5 p-card sm:grid-cols-2">
      {groups.map(([title, items]) => (
        <div key={title}>
          <div className="mb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{title}</div>
          {/* phones: two columns, label over value; wider: one label-value line per number */}
          <div className="grid grid-cols-2 gap-x-4 sm:block">
            {items.map(([k, val], i) => (
              <div key={i} className="flex flex-col border-b border-dashed py-[5px] sm:flex-row sm:items-baseline sm:justify-between sm:gap-3 sm:last:border-0">
                <span className="text-[12px] text-muted-foreground sm:text-[length:inherit]">{k}</span>
                <span className="num font-medium whitespace-nowrap">{val}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {info.range_52w && info.price ? <Range52Bar r={info.range_52w} price={info.price} /> : null}
    </Card>
  )
}
const isPe = (label: ReactNode) => typeof label === 'object' && label !== null && 'props' in label && ['pe', 'p_ffo'].includes((label as { props: { k?: string } }).props.k ?? '')

/* ------------------------------------------------------------------ 52-week range */
function Range52Bar({ r, price }: { r: Range52; price: number }) {
  const span = r.high - r.low
  const pos = span > 0 ? Math.min(100, Math.max(0, ((price - r.low) / span) * 100)) : 50
  const when = (d: string) => day(d)
  return (
    <div className="sm:col-span-2">
      <div className="mb-1">
        <Term k="range52" className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          52-week range{r.since ? ' (since ' + day(r.since) + ')' : ''}
        </Term>
      </div>
      <div className="relative my-2.5 h-2 rounded-full bg-muted">
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary/25" style={{ width: `${pos}%` }} />
        <Hint label={`Now ${money(price)}`}>
          <span className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary shadow" style={{ left: `${pos}%` }} />
        </Hint>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="num font-medium">{money(r.low)} <span className="text-[12px] font-normal text-muted-foreground">low, {when(r.low_date)}</span></div>
          <div className="num text-[13px]">
            <span className={tone(r.from_low)}>{pctSigned(r.from_low, 1)}</span> <span className="text-muted-foreground">from the low</span>
          </div>
        </div>
        <div className="text-right">
          <div className="num font-medium"><span className="text-[12px] font-normal text-muted-foreground">high, {when(r.high_date)}</span> {money(r.high)}</div>
          <div className="num text-[13px]">
            <span className={tone(r.from_high)}>{pctSigned(r.from_high, 1)}</span> <span className="text-muted-foreground">from the high</span>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ tiles and highlights (fiscal years) */
function MiniBars({ values, className }: { values: (number | null)[]; className?: string }) {
  const max = Math.max(...values.map((x) => Math.abs(x ?? 0)), 1e-9)
  return (
    <span aria-hidden className={cn('inline-flex h-7 items-end gap-[3px]', className)}>
      {values.map((x, i) => (
        <span
          key={i}
          className={cn('w-[7px] rounded-[2px]', x !== null && x < 0 ? 'bg-down/70' : i === values.length - 1 ? 'bg-primary' : 'bg-primary/35')}
          style={{ height: `${Math.max(8, (Math.abs(x ?? 0) / max) * 100)}%` }}
        />
      ))}
    </span>
  )
}

const TILE_ROWS = ['revenue', 'net_income', 'fcf', 'eps_diluted']
const HIGHLIGHT_ROWS = ['revenue', 'gross_profit', 'operating_income', 'net_income', 'eps_diluted', 'fcf', 'net_interest_income', 'premiums_earned']

function series(st: Statements, row: Row, n: number) {
  const ps = st.periods.slice(-n)
  return { periods: ps, values: ps.map((p) => row.values[p.key]?.v ?? null) }
}

function Tiles({ st }: { st: Statements }) {
  const rows = TILE_ROWS.map((k) => st.rows.find((r) => r.key === k)).filter((r): r is Row => !!r && series(st, r, 1).values[0] !== null)
  if (!rows.length) return null
  return (
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-[repeat(var(--n),minmax(0,1fr))]" style={{ '--n': rows.length } as React.CSSProperties}>
      {rows.map((r) => {
        const { periods, values } = series(st, r, 8)
        const last = values[values.length - 1]
        const prev = values[values.length - 2]
        const g = last !== null && prev !== null && prev !== undefined && prev > 0 ? last / prev - 1 : null
        return (
          <Card key={r.key} className="flex flex-col gap-0.5 p-4">
            {/* the label gets the full width (phones had only room for the year, so the label vanished) */}
            <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs text-muted-foreground" title={`${r.label} · ${periods[periods.length - 1].label}`}>
              <span className="truncate font-medium">{r.label}</span>
              <span className="shrink-0 text-[11px]">{periods[periods.length - 1].label}</span>
            </div>
            <div className="flex items-end justify-between gap-3 max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5">
              <div className="min-w-0">
                <div className="num text-xl font-bold tracking-tight">{r.fmt === 'usdps' ? money(last) : '$' + big(last)}</div>
                <div className={cn('num truncate text-xs font-medium', tone(g))}>{g === null ? ' ' : `${pctSigned(g, 1)} vs. ${periods[periods.length - 2]?.label ?? 'a year earlier'}`}</div>
              </div>
              <Hint label={`${r.label}, last ${values.length} fiscal years`}>
                <span className="shrink-0">
                  <MiniBars values={values} className="h-10 max-sm:h-8" />
                </span>
              </Hint>
            </div>
          </Card>
        )
      })}
    </div>
  )
}

function Highlights({ t, st }: { t: string; st: Statements }) {
  const rows = HIGHLIGHT_ROWS.map((k) => st.rows.find((r) => r.key === k)).filter((r): r is Row => !!r && Object.values(r.values).some((c) => c && c.v !== null))
  const periods = st.periods.slice(-5)
  if (!rows.length || !periods.length) return null
  const billions = rows.some((r) => r.fmt === 'usd' && Math.abs(r.values[periods[periods.length - 1].key]?.v ?? 0) >= 1e10)
  return (
    <Card className="min-w-0">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <H2>Financial highlights</H2>
        <div className="grow" />
        <Link to={`/stock/${t}/financials`} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
          All financials <ArrowRight className="size-3.5" />
        </Link>
      </div>
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>In {st.currency && st.currency !== 'USD' ? st.currency : '$'} {billions ? 'billions' : 'millions'}, except per share</th>
              {periods.map((p) => (
                <th key={p.key}>{p.label}</th>
              ))}
              <th>{periods.length}-year trend</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className={cn(r.bold && 'font-semibold')}>{r.label}</td>
                {periods.map((p) => (
                  <td key={p.key}>{fmt(r.values[p.key]?.v, r.fmt, { unit: billions ? 'B' : 'M' })}</td>
                ))}
                <td>
                  <MiniBars values={periods.map((p) => r.values[p.key]?.v ?? null)} className="h-5" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ analysts */
function ratingText(mean: number) {
  return mean < 1.5 ? 'Strong buy' : mean < 2.5 ? 'Buy' : mean < 3.5 ? 'Hold' : mean < 4.5 ? 'Sell' : 'Strong sell'
}

function AnalystCard({ t, info }: { t: string; info: CompanyInfo }) {
  const a = info.analyst
  if (!a) return null
  const line = (icon: ReactNode, label: string, value: ReactNode) => (
    <div className="flex items-center gap-2 border-t py-2.5 first:border-0">
      <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="text-muted-foreground">{label}</span>
      <span className="grow" />
      <span className="num font-medium">{value}</span>
    </div>
  )
  return (
    <Card className="flex flex-col">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <H2>Analysts</H2>
        <div className="grow" />
        <Link to={`/stock/${t}/estimates`} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
          Estimates <ArrowRight className="size-3.5" />
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-4 px-4 pt-4">
        <div>
          <div className="text-xs text-muted-foreground">Consensus</div>
          <div className={cn('text-lg font-bold', a.rating_mean ? (a.rating_mean < 2.5 ? 'text-up' : a.rating_mean < 3.5 ? '' : 'text-down') : '')}>{a.rating_mean ? ratingText(a.rating_mean) : '–'}</div>
          <div className="text-xs text-muted-foreground">{a.analysts ? `${a.analysts} analysts` : ''}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Price target</div>
          <div className="num text-lg font-bold">{a.target_mean ? money(a.target_mean) : '–'}</div>
          <div className={cn('num text-xs font-medium', tone(a.target_upside))}>{a.target_mean ? `${pctSigned(a.target_upside, 1)} from today` : ''}</div>
        </div>
      </div>
      <div className="px-4 pt-2 pb-1">
        {line(<CalendarDays />, 'Next earnings', a.earnings_upcoming ? day(a.earnings_date) : <span className="text-muted-foreground">Not announced</span>)}
        {line(<Target />, 'Forward P/E', fmt(a.forward_pe, 'x'))}
        {line(<TrendingUp />, `EPS growth ${a.next_fy ?? 'next year'} (est.)`, <span className={tone(a.eps_growth_next)}>{pctSigned(a.eps_growth_next, 1)}</span>)}
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ about, profile, peers, data quality */
function About({ info }: { info: CompanyInfo }) {
  const { pref, setPref } = useSettings()
  const open = pref('ui2', 'about_open', false)
  const c = info.company
  const text = c.description || 'No description available.'
  const b = info.balance ?? {}
  const fye = c.fiscal_year_end ? new Date(2000, +c.fiscal_year_end.slice(0, 2) - 1, +c.fiscal_year_end.slice(2)).toLocaleString('en-US', { month: 'long', day: 'numeric' }) : '–'
  const facts: [string, ReactNode][] = [
    ['Sector', c.sector ? <Link key="s" to={sectorPath(c.sector)} className="text-primary hover:underline">{c.sector}</Link> : '–'],
    ['Industry', c.industry && c.sector ? <Link key="i" to={sectorPath(c.sector, c.industry)} className="text-primary hover:underline">{c.industry}</Link> : c.industry || '–'],
    ['Employees', c.employees ? c.employees.toLocaleString('en-US') : '–'],
    ['Fiscal year ends', fye],
    ['Shares outstanding', b.shares_outstanding ? big(b.shares_outstanding) : '–'],
    ['Financial data', info.fy_range?.a ? `FY${info.fy_range.a} – FY${info.fy_range.b}` : '–'],
    ['Website', c.website ? <a key="w" href={c.website} target="_blank" rel="noreferrer" className="text-primary hover:underline">{c.website.replace(/^https?:\/\//, '')}</a> : '–'],
    ['SEC CIK', c.cik || '–'],
  ]
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card className="p-card">
        <H2>About {niceName(c.name) || c.ticker}</H2>
        <p className={cn('mt-2 leading-relaxed text-muted-foreground', !open && 'line-clamp-4')}>{text}</p>
        {text.length > 420 && (
          <button type="button" className="mt-2 text-[13px] font-medium text-primary hover:underline" onClick={() => setPref('ui2', 'about_open', !open)}>
            {open ? 'Show less' : 'Show more'}
          </button>
        )}
      </Card>
      <Card className="p-card">
        <H2>Profile</H2>
        <div className="mt-2">
          {facts.map(([k, val]) => (
            <div key={k} className="flex items-baseline justify-between gap-3 border-b border-dashed py-[5px] last:border-0">
              <span className="text-muted-foreground">{k}</span>
              <span className="num text-right font-medium">{val}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}

function PeersCard({ t }: { t: string }) {
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['company', t, 'peers'], queryFn: () => api.get<Peers>(`/api/peers/${t}?live=1`), retry: false })
  const d = q.data
  if (!d?.peers.length) return null
  const all = [d.me, ...d.peers]
  // Banks and insurers have no operating margin: return on equity and price/book say more about them.
  const fin = d.me.kind === 'bank' || d.me.kind === 'insurer'
  type Col = { key: keyof Peer; label: string; kind: 'pct' | 'x'; better: 'high' | 'low'; color?: boolean }
  const cols: Col[] = [
    { key: 'pe', label: 'P/E (TTM)', kind: 'x', better: 'low' },
    ...(fin ? [{ key: 'pb', label: 'P/B', kind: 'x', better: 'low' } as Col] : []),
    { key: 'revenue_yoy', label: 'Revenue growth', kind: 'pct', better: 'high', color: true },
    fin ? { key: 'roe', label: 'ROE', kind: 'pct', better: 'high' } : { key: 'operating_margin', label: 'Operating margin', kind: 'pct', better: 'high' },
    { key: 'r_1y', label: 'Return 1Y', kind: 'pct', better: 'high', color: true },
  ]
  // Where the company ranks among these peers ("#2 of 6"), for the idea "peer ranks".
  const rank = (c: Col) => {
    const ok = all.map((r) => r[c.key] as number | null | undefined).filter((x): x is number => typeof x === 'number' && (c.better === 'high' || x > 0))
    const mine = d.me[c.key] as number | null | undefined
    if (typeof mine !== 'number' || ok.length < 3 || (c.better === 'low' && mine <= 0)) return null
    return 1 + ok.filter((x) => (c.better === 'high' ? x > mine : x < mine)).length
  }
  const ranks = cols.map(rank)
  const best = cols.map((c, i) => (ranks[i] === 1 ? c.label.replace(' (TTM)', '').toLowerCase() : null)).filter(Boolean)
  return (
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3">
        <H2>Similar companies</H2>
        <span className="text-muted-foreground">
          {d.by === 'industry' ? 'Same industry' : 'Same sector'}: {d.group}, closest in size
        </span>
        <div className="grow" />
        <Button asChild size="sm">
          <Link to={compareHref(all.map((r) => r.ticker))}>
            <ChartLine />
            Compare all
          </Link>
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            <tr>
              <th>Company</th>
              <th>Market cap</th>
              {cols.map((c) => (
                <th key={c.key}>{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {all.map((r, i) => (
              <tr key={r.ticker} className={cn(i === 0 ? 'font-semibold' : 'cursor-pointer')} onClick={i === 0 ? undefined : () => nav(`/stock/${r.ticker}/overview`)}>
                <td>
                  <span className="inline-flex items-center gap-2 align-middle"><Logo t={r.ticker} size={18} keep /><span className="font-semibold">{r.ticker}</span></span> <span className="font-normal text-muted-foreground">{niceName(r.name)}</span>
                </td>
                <td>{r.market_cap ? big(r.market_cap) : '–'}</td>
                {cols.map((c, k) => (
                  <td key={c.key} className={c.color ? tone(r[c.key] as number | null) : undefined}>
                    {(c.color ? signed : fmt)(r[c.key] as number | null, c.kind)}
                    {i === 0 && ranks[k] && (
                      <span className="ml-1.5 text-[11px] font-normal text-muted-foreground" title={`Rank among these ${all.length} companies (${c.better === 'high' ? 'higher' : 'lower'} is better)`}>
                        #{ranks[k]}
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {best.length > 0 && (
        <p className="border-t px-4 py-2 text-[13px] text-muted-foreground">
          Best of these {all.length} on {best.join(', ')}.
        </p>
      )}
    </Card>
  )
}

type ValuationData = { dates: string[]; series: Record<string, (number | null)[]> }

/** Where today's multiple sits in its own 5-year range (the odd spike left out); null under two years of data. */
function band(d: ValuationData, key: string) {
  const s = d.series[key]
  const n = d.dates.length
  if (!s || !n) return null
  const now = s[n - 1]
  if (now == null || now <= 0) return null
  const since = new Date(+new Date(d.dates[n - 1]) - 5 * 365.25 * 864e5).toISOString().slice(0, 10)
  const xs = s.filter((v, i): v is number => v != null && v > 0 && d.dates[i] >= since).sort((a, b) => a - b)
  // under two years of usable days (e.g. recent losses) is too little to call a range
  if (xs.length < 500) return null
  const lo = xs[Math.floor(xs.length * 0.02)], hi = xs[Math.ceil(xs.length * 0.98) - 1]
  const med = xs[Math.floor(xs.length / 2)]
  const below = xs.filter((v) => v < now).length / xs.length
  return { now, lo, hi, med, below }
}

const BAND_TERM: Record<string, string> = { pe_ttm: 'pe', p_ffo_ttm: 'p_ffo', ps_ttm: 'ps', pfcf_ttm: 'pfcf', pocf_ttm: 'pocf', ev_ebitda_ttm: 'ev_ebitda', pb: 'pb' }
const BAND_FIELDS: [string, string][] = [['pe_ttm', 'P/E'], ['p_ffo_ttm', 'P/FFO'], ['ps_ttm', 'P/S'], ['pfcf_ttm', 'P/FCF'], ['pocf_ttm', 'P/OCF'], ['ev_ebitda_ttm', 'EV/EBITDA'], ['pb', 'P/B']]

function ValuationBand({ t, info }: { t: string; info: CompanyInfo }) {
  const q = useQuery({ queryKey: ['company', t, 'valuation'], queryFn: () => api.get<ValuationData>(`/api/valuation/${t}?live=1`), enabled: info.has_prices, retry: false })
  const rows = useMemo(() => {
    if (!q.data) return []
    const isReit = !info.is_bank && !info.is_insurer && (!!info.is_reit || info.kind === 'reit' || /^6798$/.test(String(info.company.sic ?? '')) || info.valuation?.p_ffo_ttm != null || info.valuation?.p_ffo != null)
    const order = info.is_bank ? ['pe_ttm', 'pb', 'ps_ttm'] : isReit ? ['p_ffo_ttm', 'ps_ttm', 'ev_ebitda_ttm', 'pb', 'pe_ttm'] : BAND_FIELDS.map(([k]) => k)
    return order.map((k) => [k, BAND_FIELDS.find(([f]) => f === k)![1], band(q.data!, k)] as const).filter((r) => r[2]).slice(0, 3)
  }, [q.data, info.is_bank, info.is_insurer, info.is_reit, info.kind, info.company.sic, info.valuation?.p_ffo_ttm, info.valuation?.p_ffo])
  if (!rows.length) return null
  const x = (v: number) => (v.toFixed(v >= 100 ? 0 : 1) + 'x')
  return (
    <Card className="p-card">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <H2>Cheap or expensive against its own past?</H2>
        <Link to={`/stock/${t}/valuation`} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
          Valuation <ArrowRight className="size-3.5" />
        </Link>
      </div>
      <div className="grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-3">
        {rows.map(([k, label, b]) => {
          const { now, lo, hi, med, below } = b!
          const pos = (v: number) => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo || 1)) * 100))}%`
          const pctl = Math.round(below * 100)
          const word = pctl >= 80 ? 'expensive' : pctl <= 20 ? 'cheap' : null
          return (
            <div key={k}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">{BAND_TERM[k] ? <Term k={BAND_TERM[k]}>{label}</Term> : label}</span>
                <span className="num font-semibold">{x(now)}</span>
              </div>
              <div className="relative my-2 h-2 rounded-full bg-gradient-to-r from-up/30 via-muted to-down/30">
                <Hint label={`5-year median ${x(med)}`}>
                  <span className="absolute top-[-2px] h-3 w-px bg-muted-foreground/60" style={{ left: pos(med) }} />
                </Hint>
                <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-foreground shadow" style={{ left: pos(now) }} />
              </div>
              <div className="flex justify-between text-[12px] text-muted-foreground num">
                <span>{x(lo)}</span>
                <span>5-year range</span>
                <span>{x(hi)}</span>
              </div>
              <div className="mt-1 text-[13px]">
                {now > hi ? 'Above its 5-year range' : now < lo ? 'Below its 5-year range' : `Higher than ${pctl}% of days in 5 years`}
                {word && now >= lo && now <= hi && <span className="text-muted-foreground">, on the {word} side</span>}
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

const pct1 = (d: number | null) => (d == null ? '' : `${d > 0 ? '+' : ''}${d.toFixed(1)}%`)

// One line per number that differs from Yahoo Finance (accuracy.py). Yahoo adjusts and defines some lines its own
// way, so this is something to look at, not an error.
function yahooText(o: AccuracyItem) {
  if (o.missing === o.periods.length) return `${o.label}: Yahoo has a number, this app has none`
  return `${o.label} differs from Yahoo Finance (up to ${pct1(o.worst)})`
}

function QualityCard({ info }: { info: CompanyInfo }) {
  const { isCloud, isAdmin } = useAuth()
  const { pref, setPref } = useSettings()
  const showAll = pref('ui2', 'quality_open', false)
  const qd = info.quality
  if (!qd) return null
  const d = qd.details ?? {}
  const issues = d.issues ?? []
  const notes = d.notes ?? []
  const h = d.history ?? {}
  const open = issues.reduce((a, i) => a + (i.count ?? 1), 0)
  const warn = mcapWarnText(info.mcap_check ?? null)
  const acc = info.accuracy ?? null
  const item = (key: string, kind: 'fail' | 'info', text: ReactNode, i?: { count?: number; where?: string[] }) => (
    <li key={key} className="flex gap-2 py-1">
      <span className={cn('mt-[7px] size-1.5 shrink-0 rounded-full', kind === 'fail' ? 'bg-flag' : 'bg-muted-foreground/50')} />
      <span>
        {text}
        {i?.count && i.count > 1 ? <span className="text-muted-foreground"> ({i.count}×)</span> : null}
        {i?.where?.length ? <span className="block text-xs text-muted-foreground">{i.where.join(' · ')}{(i.count ?? 0) > i.where.length ? ' · …' : ''}</span> : null}
      </span>
    </li>
  )
  const list = [
    ...issues.map((i, n) => item('i' + n, 'fail', i.text, i)),
    ...(h.predecessors ?? []).map((p) => item('p' + p.cik, 'info', <>Financial history before {p.until} comes from the earlier SEC registration <b>{niceName(p.name)}</b> (CIK {p.cik}).</>)),
    ...(warn ? [item('m', mcapIsInfo(info.mcap_check ?? null) ? 'info' : 'fail', `Market cap: ${warn}`)] : []),
    ...(acc?.off ?? []).map((o) => item('y' + o.item, 'info', yahooText(o), { count: o.periods.length, where: o.periods.map((p) => `FY ending ${p.end.slice(0, 7)}: ${p.ours == null ? 'none here' : pct1(p.diff)}`) })),
    ...notes.map((i, n) => item('n' + n, i.level === 'warn' ? 'fail' : 'info', i.text, i)),
  ]
  // One line for an investor; the technical details fold out (and that choice is remembered).
  return (
    <Card className="p-card">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <H2>Data quality</H2>
        <span className={cn('num rounded-md px-1.5 py-0.5 text-xs font-semibold', qd.score >= 99 ? 'bg-up-bg text-up' : qd.score >= 95 ? 'bg-secondary' : 'bg-down-bg text-down')}>{qd.score.toFixed(1)}%</span>
        <span className="text-muted-foreground">
          Data checked: {qd.checks - qd.failed} of {qd.checks} checks passed{open ? ` · ${open} to look at` : ''}
          {acc && acc.compared > 0 ? ` · ${acc.match} of ${acc.compared} main numbers match Yahoo` : ''}
        </span>
        <div className="grow" />
        {list.length > 0 && (
          <button type="button" className="text-[13px] font-medium text-primary hover:underline" onClick={() => setPref('ui2', 'quality_open', !showAll)}>
            {showAll ? 'Hide details' : `Details (${list.length})`}
          </button>
        )}
      </div>
      {showAll && (
        <>
          <ul className="mt-2">{list}</ul>
          <p className="mt-2 text-xs text-muted-foreground">
            History FY{h.first_fy}–FY{h.last_fy} · checked {day(String(qd.checked_at))}. Checks: the balance sheet balances, quarters add up to the year, gross profit and net income are consistent, no missing periods. The main annual numbers are also compared with Yahoo Finance (within 1%); Yahoo adjusts some lines its own way, so a difference is a lead, not proof. Numbers that failed a check carry an orange dot in the tables.{' '}
            {(!isCloud || isAdmin) && <Link to="/data-health" className="font-medium text-primary hover:underline">All companies with an odd number</Link>}
          </p>
        </>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------------ next results */
function EarningsCard({ t, info }: { t: string; info: CompanyInfo }) {
  const q = useQuery({ queryKey: ['company', t, 'earnings-history'], queryFn: () => api.get<HistoryData>(`/api/earnings-history/${t}`), retry: false, enabled: info.has_financials })
  const nxt = q.data?.next ?? (info.analyst?.earnings_upcoming && info.analyst.earnings_date ? { date: info.analyst.earnings_date, time: null, label: null, eps_est: null, revenue_est: null } : null)
  const last = q.data?.results.find((r) => r.eps_act != null)
  if (!nxt && !last) return null
  const days = nxt ? Math.round((+new Date(nxt.date + 'T00:00:00') - +new Date(new Date().toDateString())) / 864e5) : null
  const when = nxt?.time === 'before' ? 'before the open' : nxt?.time === 'after' ? 'after the close' : nxt?.time === 'during' ? 'during the session' : null
  return (
    <Card className="p-card">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <H2>Earnings</H2>
        <Link to={`/stock/${t}/earnings`} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
          History <ArrowRight className="size-3.5" />
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <div className="text-[12px] text-muted-foreground">Next results{nxt?.label ? ` (${nxt.label})` : ''}</div>
          {nxt ? (
            <>
              <div className="num text-xl font-semibold">{days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days !== null && days > 1 ? `In ${days} days` : day(nxt.date)}</div>
              <div className="text-[13px] text-muted-foreground">
                {day(nxt.date)}
                {when ? `, ${when}` : ''}
              </div>
              {nxt.eps_est != null && <div className="mt-1 text-[13px] num">EPS estimate {money(nxt.eps_est)}</div>}
            </>
          ) : (
            <div className="text-muted-foreground">Not announced yet</div>
          )}
        </div>
        {last && (
          <div>
            <div className="text-[12px] text-muted-foreground">Last results ({last.label})</div>
            <div className="num text-xl font-semibold">EPS {money(last.eps_act as number)}</div>
            {last.eps_pct != null && (
              <div className="text-[13px] num">
                <span className={tone(last.eps_pct)}>{pctSigned(last.eps_pct, 1)}</span> <span className="text-muted-foreground">vs estimate ({last.eps_word === 'beat' ? 'beat' : last.eps_word === 'miss' ? 'miss' : 'in line'})</span>
              </div>
            )}
            {last.move != null && (
              <div className="text-[13px] num text-muted-foreground">
                Price next day <span className={tone(last.move)}>{pctSigned(last.move, 1)}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ peers and held-by chips */
type HeldBy = { etfs: { ticker: string; name: string | null; weight: number }[] }
function ChipsCard({ t }: { t: string }) {
  const peers = useQuery({ queryKey: ['company', t, 'peers'], queryFn: () => api.get<Peers>(`/api/peers/${t}?live=1`), retry: false })
  const held = useQuery({ queryKey: ['company', t, 'held-by'], queryFn: () => api.get<HeldBy>(`/api/held-by/${t}`), retry: false, staleTime: 30 * 60_000 })
  const ps = peers.data?.peers ?? []
  const es = held.data?.etfs ?? []
  if (!ps.length && !es.length) return null
  const chip = 'inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-2.5 text-[13px] font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:px-3'
  return (
    <Card className="space-y-3 p-card">
      {ps.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-baseline justify-between gap-3">
            <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Peers</span>
            <Link to={compareHref([t, ...ps.map((p) => p.ticker)])} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
              Compare all <ArrowRight className="size-3.5" />
            </Link>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {ps.map((p) => (
              <Link key={p.ticker} to={`/stock/${p.ticker}/overview`} className={chip} title={niceName(p.name)}>
                <Logo t={p.ticker} size={16} keep />
                {p.ticker}
              </Link>
            ))}
          </div>
        </div>
      )}
      {es.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Held by</div>
          <div className="flex flex-wrap gap-1.5">
            {es.map((e) => (
              <Link key={e.ticker} to={`/etf/${e.ticker}`} className={chip} title={e.name ?? e.ticker}>
                {e.ticker}
                <span className="num font-normal text-muted-foreground">{(e.weight * 100).toFixed(e.weight >= 0.1 ? 1 : 2)}%</span>
              </Link>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">Weight of this stock in each fund, from the funds’ latest holdings lists.</p>
        </div>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------------ the tab */
export function Overview({ t, info }: { t: string; info: CompanyInfo }) {
  const st = useQuery({
    queryKey: ['company', t, 'statements', 'FY'],
    queryFn: () => api.get<Statements>(`/api/statements/${t}?period=FY`),
    enabled: info.has_financials,
  })
  const { settings } = useSettings()
  const ext = settings.show_extended ? info.quote?.extended : null
  const latest = useMemo(() => latestPrice(info.price, info.price_live, ext), [info.price, info.price_live, ext])
  return (
    <>
      {/* Layer 1: the chart and the key numbers (phones: price, chart, then the numbers) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {info.has_prices ? <PriceCard t={t} latest={latest} /> : <Card className="flex items-center justify-center p-10 text-muted-foreground">No prices for this company.</Card>}
        <KeyNumbers info={info} />
      </div>
      {st.data && <Tiles st={st.data} />}
      <AiOverview ticker={t} />
      {/* Layer 2: valuation snapshot, financial performance, earnings, analysts, peers */}
      {info.has_financials && <ValuationBand t={t} info={info} />}
      {(st.data || info.analyst) && (
        <div className={cn('grid grid-cols-1 gap-4', st.data && info.analyst && 'xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}>
          {st.data && <Highlights t={t} st={st.data} />}
          <AnalystCard t={t} info={info} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <EarningsCard t={t} info={info} />
        <ChipsCard t={t} />
      </div>
      <NewsCard ticker={t} />
      {/* Layer 3: everything else */}
      <About info={info} />
      <PeersCard t={t} />
      <IndustryRankCard t={t} />
      <QualityCard info={info} />
    </>
  )
}

/** "Change symbol…" (blueprint §6.4): another company's chart in place. Range, style, studies and the compare
 *  line are view choices of the chart, not of the company, so the new chart opens exactly as this one was. */
function ChangeSymbol({ t }: { t: string }) {
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const { data: hits = [] } = useQuery({ queryKey: ['find', q], queryFn: () => api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(q)}&limit=8`), enabled: q.trim().length > 0, placeholderData: keepPreviousData })
  const shown = q.trim() ? hits.filter((h) => h.ticker !== t) : []
  const pick = (h: SearchHit) => { setOpen(false); setQ(''); nav(h.etf ? `/etf/${h.ticker}` : `/stock/${h.ticker}`, { preventScrollReset: true }) }
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setQ(''); setAt(0) }}>
      <Hint label="Change symbol: the same chart for another company">
        <PopoverTrigger asChild><Button aria-label="Change symbol"><Replace /> <span className="max-2xl:sr-only">Change symbol…</span></Button></PopoverTrigger>
      </Hint>
      <PopoverContent align="end" className="w-72 p-1">
        <Input autoFocus value={q} placeholder="Ticker or company name" aria-label="Change symbol: ticker or company name" spellCheck={false} autoComplete="off" className="h-8"
          onChange={(e) => { setQ(e.target.value); setAt(0) }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, shown.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
            else if (e.key === 'Enter' && shown[at]) pick(shown[at])
          }} />
        <div className="mt-1 max-h-72 overflow-y-auto">
          {shown.map((h, i) => (
            <button key={h.ticker} type="button" onClick={() => pick(h)} onMouseEnter={() => setAt(i)} className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none', i === at && 'bg-secondary')}>
              <Logo t={h.ticker} size={16} keep />
              <span className="w-14 shrink-0 font-semibold">{h.ticker}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{niceName(h.name)}</span>
            </button>
          ))}
          {!q.trim() && <p className="px-2 py-2 text-xs text-muted-foreground">Opens the same chart (range, style, studies) for another company.</p>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
