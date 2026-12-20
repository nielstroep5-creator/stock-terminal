import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ExternalLink } from 'lucide-react'
import { createContext, useContext, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Card } from '@/components/app/Page'
import { Logo } from '@/components/app/Logo'
import { Bone } from '@/components/app/Skeleton'
import { EChart, useChartColors } from '@/components/chart/EChart'
import { ChangePill } from '@/components/ui/pill'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import type { CompanyRow } from '@/lib/api'
import { big, day, fmt, niceName, pctSigned } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { FinChart } from '@/pages/compare/FinChart'
import type { Exporter } from '@/pages/compare/FinChart'
import { PriceChart } from '@/pages/compare/PriceChart'
import { ExtendedPrice } from '@/components/app/ExtendedPrice'
import type { Ext } from '@/components/app/ExtendedPrice'
import { IntradayChart, intradayChange, isIntraday, useIntraday } from '@/components/app/Intraday'
import { EXTRA_COLORS, colorMap, readChart, resolveFields, sinceDate, tickerColor } from '@/pages/compare/state'
import type { Field, FieldGroup } from '@/pages/compare/state'

type Prices = { dates: string[]; close: number[] }
export type Quote = { regular?: { price: number; change_pct: number } | null; extended?: Ext | null }
const RANGES = ['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y'] as const
export type TickerRange = (typeof RANGES)[number]

/** True while Home is being customized: the frame's bar names the block, so the block's own title steps back, and
 *  blocks that hide themselves when they have nothing to show say what they will show instead. */
export const HomeEditing = createContext(false)
/** Live quotes of every stock / ETF block on Home, asked for in one request (instead of one per block). */
export const HomeQuotes = createContext<{ data?: Record<string, Quote | null>; loading: boolean } | null>(null)

/** Every Home block: a title (15px, the same height whatever sits on the right) above its card(s). */
export function Section({ title, side, children }: { title: ReactNode; side?: ReactNode; children: ReactNode }) {
  const editing = useContext(HomeEditing)
  return (
    <section className="flex min-w-0 flex-col gap-3">
      {editing ? (
        <>
          <h2 className="sr-only">{title}</h2>
          {side && <div className="flex min-h-7 min-w-0 items-center gap-3 truncate px-1">{side}</div>}
        </>
      ) : (
        <div className="flex min-h-7 min-w-0 items-center gap-3">
          <h2 className="min-w-0 shrink-0 truncate text-[15px] font-semibold">{title}</h2>
          {side && <div className="flex min-w-0 flex-1 items-center gap-3 truncate">{side}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

/** What a block that is empty for now will show, only while customizing (outside it the block stays out of sight). */
export function EditHint({ title, children }: { title?: string; children: ReactNode }) {
  if (!useContext(HomeEditing)) return null
  const hint = <Card className="p-card text-[13px] text-muted-foreground">{children}</Card>
  return title ? <Section title={title}>{hint}</Section> : hint
}

/** One stock or ETF: price, today, a small price chart over the range you pick, and for a company its size and P/E. */
export function TickerBlock({ t, name, etf, range, onRange }: { t: string; name?: string; etf?: boolean; range: TickerRange; onRange: (r: TickerRange) => void }) {
  const nav = useNavigate()
  const c = useChartColors()
  // only the years the range needs (a full history is 40 years of prices for an old company)
  const years = range === '5Y' ? 5 : 1
  const since = useMemo(() => new Date(Date.now() - (years * 366 + 14) * 864e5).toISOString().slice(0, 10), [years])
  const px = useQuery({ queryKey: ['company', t, 'prices', 'since', years], queryFn: () => api.get<Prices>(`/api/prices/${t}?since=${since}`), staleTime: 60_000 })
  const shared = useContext(HomeQuotes)
  const own = useQuery({ queryKey: ['quotes', t], queryFn: () => api.get<Record<string, Quote | null>>(`/api/quotes?tickers=${encodeURIComponent(t)}`), refetchInterval: 60_000, retry: false, enabled: !shared })
  const live = shared ?? { data: own.data, loading: own.isLoading }
  // Stored list first (shares Home's cache), upgrade to live quotes once stored resolves
  const companiesStored = useQuery({ queryKey: ['companies'], queryFn: () => api.get<CompanyRow[]>('/api/companies'), enabled: !etf, staleTime: 5 * 60_000, retry: false })
  const companiesLive = useQuery({ queryKey: ['companies', 'live'], queryFn: () => api.get<CompanyRow[]>('/api/companies?live=1'), enabled: !etf && (!!companiesStored.data || companiesStored.isError), refetchInterval: 60_000, retry: false })
  const companies = {
    data: companiesLive.data ?? companiesStored.data,
    isLoading: !companiesLive.data && !companiesStored.data && (companiesStored.isLoading || companiesLive.isLoading),
  }
  const row = companies.data?.find((r) => r.ticker === t)
  const p = px.data
  const n = p?.close.length ?? 0
  // the live quote when there is a connection, else the last two closes in the database
  const q = live.data?.[t]?.regular
  const price = q?.price ?? (n ? p!.close[n - 1] : null)
  // pre-market, after hours or overnight price under the close, like the Markets cards and the stock page
  const { settings } = useSettings()
  const ext = settings.show_extended ? live.data?.[t]?.extended : null
  const today = q ? q.change_pct : n > 1 ? p!.close[n - 1] / p!.close[n - 2] - 1 : null
  const view = useMemo(() => {
    if (!p || n < 2) return null
    const from = sinceDate(range, p.dates[n - 1])
    const i = Math.max(0, p.dates.findIndex((d) => d >= from))
    const dates = p.dates.slice(i)
    const close = p.close.slice(i)
    if (q?.price && dates.length) close[close.length - 1] = q.price
    return { dates, close, change: close[close.length - 1] / close[0] - 1 }
  }, [p, n, range, q?.price])
  const option = useMemo(() => {
    if (!view) return null
    const col = view.change >= 0 ? c.up : c.down
    const lo = Math.min(...view.close)
    const hi = Math.max(...view.close)
    const pad = (hi - lo) * 0.06 || 1
    return {
      animation: false,
      grid: { left: 0, right: 0, top: 4, bottom: 4 },
      tooltip: { trigger: 'axis', backgroundColor: c.card, borderColor: c.border, textStyle: { color: c.text, fontSize: 12 }, formatter: (ps: { name: string; value: number }[]) => `${day(ps[0].name)}<br><b>${fmt(ps[0].value, 'usdps')}</b>` },
      xAxis: { type: 'category', show: false, data: view.dates, boundaryGap: false },
      yAxis: { type: 'value', show: false, min: lo - pad, max: hi + pad },
      series: [{ type: 'line', showSymbol: false, data: view.close, lineStyle: { width: 1.6, color: col }, itemStyle: { color: col }, areaStyle: { color: col + '24' } }],
    }
  }, [view, c])
  // 1D (the standard) / 5D: minute prices live from Yahoo, asked again every minute
  const intra = isIntraday(range)
  const iq = useIntraday(t, range)
  const rangeCh = intra ? intradayChange(iq.data) : view?.change ?? null
  const to = etf ? `/etf/${t}` : `/stock/${t}`
  const title = etf ? name || '' : niceName(row?.name || name || '')
  return (
    <Section title={title && title !== t ? title : t}>
    <Card className="flex min-w-0 flex-col gap-2 p-card">
      <div className="flex items-start gap-2.5">
        <Logo t={t} size={28} />
        <button type="button" onClick={() => nav(to)} className="min-w-0 flex-1 rounded text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <div className="font-semibold">{t}</div>
          <div className="truncate text-xs text-muted-foreground">{etf ? 'ETF' : row?.sector || 'Stock'}</div>
        </button>
        {/* price and today on one line, the extended-hours price under it: as tall as the ticker and sector on the left */}
        <div className="flex flex-col items-end">
          <div className="flex items-center gap-2">
            <span className="num text-lg leading-tight font-bold">{fmt(price, 'usdps')}</span>
            {today !== null && <ChangePill value={today} arrow={false}>{pctSigned(today)}</ChangePill>}
          </div>
          {ext && <div className="[&>div]:mt-0.5"><ExtendedPrice ext={ext} compact /></div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Segmented label={`Range of the ${t} chart`} className="scale-90 origin-left" value={range} onChange={onRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
        <span className="grow" />
        {rangeCh !== null && <span className="num text-xs text-muted-foreground">{range}: <span className={rangeCh >= 0 ? 'text-up' : 'text-down'}>{pctSigned(rangeCh)}</span></span>}
      </div>
      {intra ? (
        <IntradayChart symbol={t} range={range} compact className="h-[110px]" />
      ) : option ? (
        <EChart option={option} className="h-[110px]" />
      ) : (
        <div className="flex h-[110px] items-center justify-center px-2 text-center text-xs text-muted-foreground">
          {px.isLoading ? <Bone className="h-full w-full" /> : !etf && companies.data && !row ? `${t} is not in the app any more. Remove this block, or load ${t} again with the search.` : 'No prices yet: they come with the next update.'}
        </div>
      )}
      {!etf && (row || companies.isLoading) && (
        <div className="num flex gap-4 border-t pt-2 text-xs text-muted-foreground">
          <span>Market cap <b className="text-foreground">{row?.market_cap ? big(row.market_cap) : '–'}</b></span>
          <span>P/E <b className="text-foreground">{fmt(row?.pe_ttm, 'x')}</b></span>
        </div>
      )}
    </Card>
    </Section>
  )
}

/** A saved Compare chart, drawn live with today's data (the small version of the Compare chart). */
export function ChartBlock({ name, q }: { name: string; q: string }) {
  const c = useChartColors()
  const { settings, pref } = useSettings()
  const exporter = useRef<Exporter | null>(null)
  // the saved chart as it is now (changed and saved again under the same name), else the one pinned
  const saved = settings.prefs.charts && typeof settings.prefs.charts === 'object' ? (settings.prefs.charts as Record<string, string>)[name] : undefined
  const query = typeof saved === 'string' ? saved : q
  const chart = useMemo(() => readChart(new URLSearchParams(query)), [query])
  const tk = chart.t.join(',')
  const { data: groups } = useQuery({ queryKey: ['compare-fields', tk], queryFn: () => api.get<FieldGroup[]>(`/api/fields?tickers=${tk}`), enabled: chart.t.length > 0 })
  const view = chart.v || (chart.t.length && groups && !groups.length ? 'price' : 'fin')
  const all = useMemo(() => (groups ?? []).flatMap((g) => g.fields), [groups])
  const fields = useMemo<Field[]>(() => resolveFields(chart.f, all, false), [chart.f, all])
  const cmap = colorMap(pref<string>('state', 'cmpColors', ''))
  const palette = [...c.series, ...EXTRA_COLORS]
  const shown = useMemo(() => chart.t.filter((t) => !chart.h.includes(t)), [chart.t, chart.h])
  const colorKey = shown.map((t) => tickerColor(t, chart.t, cmap, palette)).join()
  const colors = useMemo(() => colorKey.split(',').filter(Boolean), [colorKey])
  const what = view === 'price'
    ? `${chart.pm === 'total' ? 'Total return' : 'Price change'} · ${chart.r}`
    : `${{ FY: 'Annual', Q: 'Quarterly', TTM: 'Trailing 12 months' }[chart.p]}${chart.m === 'growth' ? ' · growth %' : chart.m === 'index' ? ' · indexed' : ''}`
  return (
    <Section
      title={name}
      side={
        <>
          <span className="min-w-0 truncate text-muted-foreground">{what}{typeof saved !== 'string' ? ' · no longer in your saved charts' : ''}</span>
          <span className="grow" />
          <Hint label="Open in Compare">
            <Link to={`/compare?${query}`} aria-label={`Open ${name} in Compare`} className="rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <ExternalLink className="size-4" />
            </Link>
          </Hint>
        </>
      }
    >
    <Card className="min-w-0 p-card">
      {!shown.length ? (
        <div className="flex h-[200px] items-center justify-center text-muted-foreground">This chart has no companies.</div>
      ) : view === 'price' ? (
        <PriceChart compact chart={chart} tickers={shown} colors={colors} full={false} exporter={exporter} />
      ) : groups ? (
        <FinChart compact chart={chart} tickers={shown} colors={colors} fields={fields} full={false} exporter={exporter} onChange={() => {}} legend={shown.length > 1 ? shown.map((t, i) => ({ t, color: colors[i], hidden: false })) : undefined} />
      ) : (
        <Bone className="h-[260px] w-full" />
      )}
    </Card>
    </Section>
  )
}

/** Shown when a block points at something that is gone (a deleted watchlist). Only while customizing. */
export function GoneBlock({ text }: { text: string }) {
  return <Card className="p-card text-[13px] text-muted-foreground">{text}</Card>
}

export function MoreLink({ to, children }: { to: string; children: React.ReactNode }) {
  return <Link to={to} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">{children} <ArrowRight className="size-3.5" /></Link>
}
