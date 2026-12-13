import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, Download, Plus, Search, X } from 'lucide-react'
import { useMemo } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Ago } from '@/components/app/Ago'
import { TickerHover } from '@/components/app/TickerHover'
import { Logo } from '@/components/app/Logo'
import { Card, Page } from '@/components/app/Page'
import { RiskChip } from '@/components/app/RiskChip'
import { TableBones } from '@/components/app/Skeleton'
import { VirtualTable } from '@/components/app/VirtualTable'
import type { VCol } from '@/components/app/VirtualTable'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { numCell, pctCell, useCsvExport } from '@/lib/csv'
import { etfRisk } from '@/lib/etfrisk'
import { big, day, fmt, pctSigned, tone } from '@/lib/format'
import { usePhone } from '@/lib/phone'
import { useSettings } from '@/lib/settings'
import { fromList } from '@/lib/stocklist'
import { cn } from '@/lib/utils'

type N = number | null | undefined
export type EtfRow = { ticker: string; name: string; family?: string; category?: string; expense_ratio: N; total_assets: N; yield: N; close: N; change?: N; live?: boolean; date?: string | null; r_1y?: N; r_3y?: N; r_5y?: N }
type LiveQuote = { market_state?: string; regular?: { price?: number; change_pct?: number; time?: number } | null }

const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const dash = <span className="text-muted-foreground">–</span>
const pctCellUi = (v: N) => (has(v) ? <span className={tone(v)}>{pctSigned(v, 1)}</span> : dash)

/** The numbers of the list. Text columns sort A to Z first, numbers high to low first. */
const METRICS: { key: keyof EtfRow; label: string; short: string; width: number; tip?: string; csv: string; pct?: boolean; render: (r: EtfRow) => React.ReactNode }[] = [
  { key: 'close', label: 'Price', short: 'Price', width: 92, csv: 'Price', render: (r) => (has(r.close) ? <>{fmt(r.close, 'usdps')}{r.live && <span title="Live price" className="ml-1 inline-block size-1.5 rounded-full bg-up align-middle" />}</> : dash) },
  { key: 'change', label: 'Today', short: 'Today', width: 96, csv: 'Today (%)', pct: true, render: (r) => (has(r.change) ? <span className={tone(r.change)}>{pctSigned(r.change)}</span> : dash) },
  { key: 'r_1y', label: '1 year', short: '1Y', width: 84, tip: 'Total return over the past year: price plus dividends, reinvested.', csv: '1 year total return (%)', pct: true, render: (r) => pctCellUi(r.r_1y) },
  { key: 'r_3y', label: '3 years', short: '3Y/yr', width: 88, tip: 'Total return per year over the past 3 years, dividends reinvested.', csv: '3 years per year (%)', pct: true, render: (r) => pctCellUi(r.r_3y) },
  { key: 'r_5y', label: '5 years', short: '5Y/yr', width: 88, tip: 'Total return per year over the past 5 years, dividends reinvested.', csv: '5 years per year (%)', pct: true, render: (r) => pctCellUi(r.r_5y) },
  { key: 'total_assets', label: 'Assets', short: 'Assets', width: 92, tip: 'Total money invested in the fund.', csv: 'Assets ($)', render: (r) => (r.total_assets ? '$' + big(r.total_assets) : dash) },
  { key: 'expense_ratio', label: 'Expense', short: 'Cost', width: 92, tip: 'Expense ratio: yearly cost of the fund, taken from its value. 0.10% = $1 per $1,000.', csv: 'Expense ratio (%)', pct: true, render: (r) => (has(r.expense_ratio) ? fmt(r.expense_ratio, 'pct2') : dash) },
  { key: 'yield', label: 'Yield', short: 'Yield', width: 76, tip: 'Dividends of the last 12 months divided by the price, as on the fund\'s own page.', csv: 'Yield (%)', pct: true, render: (r) => (has(r.yield) ? fmt(r.yield, 'pct2') : dash) },
]
const TEXT = new Set(['ticker', 'name', 'category'])
const RISKY = 'leveraged-inverse' // ?cat= for the leveraged and inverse funds (no Yahoo category is called that)

/** The ETFs page: every fund in the database in one long list (window scrolling, sticky header and fund column).
 *  Search, category and sort live in the address (?q=&cat=&s=key-dir), so a link shows this exact list. */
export function EtfsPage() {
  const nav = useNavigate()
  const phone = usePhone()
  const { isCloud, isAdmin } = useAuth()
  const { pref, setPref } = useSettings()
  const [params, setParams] = useSearchParams()
  const save = useCsvExport()
  const stored = useQuery({ queryKey: ['etfs'], queryFn: () => api.get<EtfRow[]>('/api/etfs'), staleTime: 60_000 })
  const tickers = useMemo(() => (stored.data ?? []).slice(0, 100).map((r) => r.ticker).join(','), [stored.data])
  const quotes = useQuery({
    queryKey: ['quotes', 'etfs', tickers],
    queryFn: () => api.get<Record<string, LiveQuote | null>>(`/api/quotes?tickers=${encodeURIComponent(tickers)}`),
    enabled: tickers.length > 0,
    refetchInterval: 60_000,
    retry: false,
  })
  const popular = useQuery({ queryKey: ['etfs', 'popular'], queryFn: () => api.get<{ ticker: string; name: string }[]>('/api/etfs/popular'), enabled: !isCloud || isAdmin, retry: false })

  // the address first, then the sort you used last (the old "total_assets:desc" form too)
  const rawSort = params.get('s') || pref<string>('ui2', 'etfs_sort', 'total_assets:desc').replace(':', '-')
  const [sk0, sd0] = rawSort.split('-')
  const sk = (sk0 === 'ticker' || sk0 === 'name' || sk0 === 'category' || METRICS.some((m) => m.key === sk0) ? sk0 : 'total_assets') as keyof EtfRow
  const sd: 'asc' | 'desc' = sd0 === 'asc' ? 'asc' : 'desc'
  const q = params.get('q') ?? ''
  const cat = params.get('cat') ?? ''
  // phones show one number next to Today; it follows the sort, or what you picked
  const phoneMetric = (METRICS.some((m) => m.key === sk) && sk !== 'change' ? sk : pref<string>('ui2', 'etfs_phone_col', 'total_assets')) as keyof EtfRow

  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const sortBy = (k: string) => {
    const v = k === sk ? `${k}-${sd === 'asc' ? 'desc' : 'asc'}` : `${k}-${TEXT.has(k) ? 'asc' : 'desc'}`
    setPref('ui2', 'etfs_sort', v.replace('-', ':'))
    set({ s: v === 'total_assets-desc' ? null : v })
  }

  const all = useMemo(() => {
    const qd = quotes.data
    return (stored.data ?? []).map((row) => {
      const reg = qd?.[row.ticker]?.regular
      if (!reg?.price || !reg.time) return row
      return { ...row, close: reg.price, live: qd?.[row.ticker]?.market_state === 'REGULAR', change: reg.change_pct ?? row.change }
    })
  }, [quotes.data, stored.data])
  const cats = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of all) if (r.category) m.set(r.category, (m.get(r.category) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [all])
  const riskyCount = useMemo(() => all.filter((r) => etfRisk(r.name)).length, [all])
  const rows = useMemo(() => {
    const f = q.trim().toLowerCase()
    const out = all.filter((r) =>
      (!f || r.ticker.toLowerCase().includes(f) || (r.name || '').toLowerCase().includes(f) || (r.family || '').toLowerCase().includes(f))
      && (!cat || (cat === RISKY ? !!etfRisk(r.name) : r.category === cat)))
    const s = sd === 'asc' ? 1 : -1
    return out.sort((a, b) => {
      const x = a[sk], y = b[sk]
      if (x === null || x === undefined || x === '') return y === null || y === undefined || y === '' ? 0 : 1      // empty last either way
      if (y === null || y === undefined || y === '') return -1
      return typeof x === 'string' ? s * x.localeCompare(String(y)) : s * ((x as number) - (y as number))
    })
  }, [all, q, cat, sk, sd])
  const lastDay = !all.some((r) => r.live)
  const asOf = all.reduce<string | null>((m, r) => (r.date && (!m || r.date > m) ? r.date : m), null)

  const fund: VCol<EtfRow> = {
    key: 'name',
    label: 'Fund',
    width: phone ? 150 : 210,
    render: (r) => (
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <Logo t={r.ticker} size={phone ? 16 : 18} keep />
        {phone ? (
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5"><TickerHover t={r.ticker}><Link to={`/etf/${r.ticker}`} tabIndex={-1} className="font-semibold hover:underline">{r.ticker}</Link></TickerHover><RiskChip name={r.name} className="px-1 text-[10px]" /></span>
            <span className="block truncate text-[11px] leading-tight text-muted-foreground" title={r.name}>{r.name}</span>
          </span>
        ) : (
          <>
            <TickerHover t={r.ticker}><Link to={`/etf/${r.ticker}`} tabIndex={-1} className="w-12 shrink-0 font-semibold hover:underline">{r.ticker}</Link></TickerHover>
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" title={r.name}>{r.name}</span>
            <RiskChip name={r.name} className="mr-1" />
          </>
        )}
      </span>
    ),
  }
  const todayLabel = lastDay ? 'Last day' : 'Today'
  const todayTip = lastDay ? `No live prices: the change of the last stored day${asOf ? ` (${day(asOf)})` : ''}.` : 'Change today, live during market hours.'
  const metricCol = (m: (typeof METRICS)[number], short = false): VCol<EtfRow> => ({
    key: m.key, label: m.key === 'change' ? todayLabel : short ? m.short : m.label, width: short ? (m.key === 'change' ? 92 : 84) : m.width, tip: m.key === 'change' ? todayTip : m.tip, render: m.render,
  })
  const cols: VCol<EtfRow>[] = phone
    ? [fund, metricCol(METRICS[1], true), metricCol(METRICS.find((m) => m.key === phoneMetric) ?? METRICS[5], true)]
    : [fund, { key: 'category', label: 'Category', width: 150, align: 'left', render: (r) => <span className="truncate text-muted-foreground" title={r.family || undefined}>{r.category || '–'}</span> }, ...METRICS.map((m) => metricCol(m))]

  const exportCsv = () => save(
    `ETFs${cat ? ' ' + (cat === RISKY ? 'leveraged and inverse' : cat) : ''}${q ? ` matching ${q}` : ''}`,
    ['Ticker', 'Fund', 'Category', 'Family', 'Risk', ...METRICS.map((m) => m.csv)],
    rows.map((r) => [r.ticker, r.name, r.category ?? '', r.family ?? '', etfRisk(r.name) ?? '', ...METRICS.map((m) => (m.pct ? pctCell(r[m.key]) : m.key === 'total_assets' ? numCell(r[m.key], 0) : numCell(r[m.key], 2)))]),
  )
  const open = (r: EtfRow, e: React.MouseEvent | React.KeyboardEvent) => {
    if ('ctrlKey' in e && (e.ctrlKey || e.metaKey)) { window.open(`/etf/${r.ticker}`, '_blank'); return }
    fromList(rows.map((x) => ({ t: x.ticker, kind: 'etf' as const })), 'ETFs', 'Back to ETFs')
    nav(`/etf/${r.ticker}`)
  }
  const catLabel = cat === RISKY ? 'Leveraged & inverse' : cat
  const item = (on: boolean) => cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary', on && 'font-semibold')

  return (
    <Page title="ETFs" actions={<Ago at={quotes.dataUpdatedAt} live={!lastDay} asOf={asOf} />}>
      <div className="-mt-2 flex flex-wrap items-center gap-2">
        <label className="relative max-sm:w-full">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => set({ q: e.target.value })} placeholder="Find a fund, ticker or issuer" spellCheck={false} aria-label="Find an ETF" className="h-8 pl-8 sm:w-64" />
        </label>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] font-medium outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring">
              <span className="text-muted-foreground">Category:</span> {catLabel || 'All'} <ChevronDown className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-80 w-64 overflow-y-auto p-1">
            <button type="button" className={item(!cat)} onClick={() => set({ cat: null })}><Check className={cn('size-3.5', cat && 'invisible')} /> All categories <span className="ml-auto text-xs text-muted-foreground">{all.length}</span></button>
            {riskyCount > 0 && <button type="button" className={item(cat === RISKY)} onClick={() => set({ cat: RISKY })}><Check className={cn('size-3.5', cat !== RISKY && 'invisible')} /> Leveraged &amp; inverse <span className="ml-auto text-xs text-muted-foreground">{riskyCount}</span></button>}
            <div className="my-1 border-t" />
            {cats.map(([c, n]) => (
              <button key={c} type="button" className={item(cat === c)} onClick={() => set({ cat: c })}><Check className={cn('size-3.5 shrink-0', cat !== c && 'invisible')} /> <span className="truncate">{c}</span> <span className="ml-auto text-xs text-muted-foreground">{n}</span></button>
            ))}
          </PopoverContent>
        </Popover>
        {cat && (
          <button type="button" aria-label={`Remove the filter ${catLabel}`} onClick={() => set({ cat: null })} className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium">{catLabel} <X className="size-3" /></button>
        )}
        <span className="text-[13px] text-muted-foreground">{q || cat ? `${rows.length} of ${all.length} ETFs` : `${all.length} ETFs`}</span>
        <div className="grow" />
        {phone && (
          <Segmented
            label="Number shown next to Today"
            value={phoneMetric}
            onChange={(v) => { setPref('ui2', 'etfs_phone_col', v); if (METRICS.some((m) => m.key === sk) && sk !== 'change') sortBy(v) }}
            options={[{ value: 'total_assets', label: 'Assets' }, { value: 'r_1y', label: '1Y' }, { value: 'expense_ratio', label: 'Cost' }, { value: 'yield', label: 'Yield' }]}
          />
        )}
        <Hint label="Save this list as a CSV file (Excel)"><Button disabled={!rows.length} onClick={() => void exportCsv()}><Download /> <span className="max-sm:sr-only">Export</span></Button></Hint>
      </div>
      {stored.isLoading && !all.length ? (
        <TableBones rows={10} />
      ) : (
        <Card className="min-w-0">
          <VirtualTable
            label="ETFs"
            rows={rows}
            cols={cols}
            rowKey={(r) => r.ticker}
            sortKey={sk}
            sortDir={sd}
            onSort={sortBy}
            onOpen={open}
            stickTop={56}
            extra={phone ? 10 : 2}
            fill
            empty={all.length ? <>No ETFs match. <button type="button" className="font-medium text-primary hover:underline" onClick={() => set({ q: null, cat: null })}>Clear the search</button></> : 'No ETFs yet. Add one with the search.'}
          />
        </Card>
      )}
      <p className="text-xs text-muted-foreground">Returns are total returns (dividends reinvested); 3 and 5 years per year. Leveraged and inverse funds are marked from their names. Fund details from Yahoo Finance, updated weekly.</p>
      {(!isCloud || isAdmin) && !!popular.data?.length && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="text-[15px] font-semibold">Popular ETFs</h2>
            <span className="text-[13px] text-muted-foreground">Not loaded yet. Click one to load it (about 20 seconds).</span>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {popular.data.map((p) => (
              <Link key={p.ticker} to={`/load/${p.ticker}`} title={p.name} className="group flex items-start gap-2 rounded-xl border bg-card p-3 transition-colors hover:bg-panel">
                <Logo t={p.ticker} size={20} keep className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold">{p.ticker}</span>
                  <span className="block truncate text-xs text-muted-foreground">{p.name}</span>
                </span>
                <Plus className="size-4 text-muted-foreground group-hover:text-primary" />
              </Link>
            ))}
          </div>
        </section>
      )}
    </Page>
  )
}
