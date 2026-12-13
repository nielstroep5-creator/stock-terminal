import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '@/components/app/Page'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, fmt, pctSigned } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { Logo } from '@/components/app/Logo'

/* The comparison table (blueprint §6.4): a row per company, a column per number, view tabs on top, the period under
 * every column name, and Median and Average rows at the bottom. The numbers are the Screener's (one row per company,
 * the same definitions everywhere), at live prices; an ETF gets its price and returns only. */
type N = number | null | undefined
type Row = Record<string, unknown> & { ticker: string }
type Col = { k: string; label: string; period: string; f: 'pct' | 'pct2' | 'x' | 'usd' | 'usdps' | 'int' | 'num'; better?: 1 | -1; signed?: boolean }

const c = (k: string, label: string, period: string, f: Col['f'], better?: 1 | -1, signed?: boolean): Col => ({ k, label, period, f, better, signed })
export const TABLE_VIEWS: [string, string, Col[]][] = [
  ['overview', 'Overview', [
    c('price', 'Price', 'Now', 'usdps'), c('change', 'Today', '1 day', 'pct', 1, true), c('market_cap', 'Market cap', 'Now', 'usd'),
    c('pe', 'P/E', 'TTM', 'x', -1), c('revenue', 'Revenue', 'TTM', 'usd'), c('revenue_yoy', 'Revenue growth', 'TTM vs year before', 'pct', 1, true),
    c('operating_margin', 'Operating margin', 'TTM', 'pct', 1), c('div_yield', 'Dividend yield', 'Forward', 'pct2', 1), c('r_1y', 'Return', '1 year', 'pct', 1, true),
  ]],
  ['valuation', 'Valuation', [
    c('market_cap', 'Market cap', 'Now', 'usd'), c('enterprise_value', 'Enterprise value', 'Now', 'usd'), c('pe', 'P/E', 'TTM', 'x', -1),
    c('fwd_pe', 'Forward P/E', 'Next FY (est.)', 'x', -1), c('ps', 'P/S', 'TTM', 'x', -1), c('pfcf', 'P/FCF', 'TTM', 'x', -1),
    c('pb', 'P/B', 'Latest quarter', 'x', -1), c('ev_ebitda', 'EV/EBITDA', 'TTM', 'x', -1), c('peg', 'PEG', 'Forward', 'num', -1), c('fcf_yield', 'FCF yield', 'TTM', 'pct', 1),
  ]],
  ['growth', 'Growth', [
    c('revenue_yoy', 'Revenue growth', 'TTM vs year before', 'pct', 1, true), c('eps_diluted_yoy', 'EPS growth', 'TTM vs year before', 'pct', 1, true),
    c('fcf_yoy', 'FCF growth', 'TTM vs year before', 'pct', 1, true), c('revenue_cagr_3y', 'Revenue CAGR', '3 fiscal years', 'pct', 1, true),
    c('revenue_cagr_5y', 'Revenue CAGR', '5 fiscal years', 'pct', 1, true), c('eps_diluted_cagr_5y', 'EPS CAGR', '5 fiscal years', 'pct', 1, true),
    c('rev_growth_next', 'Est. revenue growth', 'Next FY (est.)', 'pct', 1, true), c('eps_growth_next', 'Est. EPS growth', 'Next FY (est.)', 'pct', 1, true),
    c('shares_diluted_yoy', 'Share count change', 'Last 12 months', 'pct', -1, true),
  ]],
  ['margins', 'Margins', [
    c('gross_margin', 'Gross margin', 'TTM', 'pct', 1), c('operating_margin', 'Operating margin', 'TTM', 'pct', 1), c('ebitda_margin', 'EBITDA margin', 'TTM', 'pct', 1),
    c('net_margin', 'Net margin', 'TTM', 'pct', 1), c('fcf_margin', 'FCF margin', 'TTM', 'pct', 1), c('roe', 'ROE', 'TTM', 'pct', 1), c('roic', 'ROIC', 'TTM', 'pct', 1),
  ]],
  ['dividends', 'Dividends', [
    c('div_yield', 'Dividend yield', 'Forward', 'pct2', 1), c('div_yield_ttm', 'Dividend yield', 'TTM', 'pct2', 1), c('payout_ratio', 'Payout ratio', 'TTM', 'pct', -1),
    c('div_cagr_5y', 'Dividend growth', '5 years, per year', 'pct', 1, true), c('div_years_growth', 'Years of growth', 'In a row', 'int', 1), c('div_years_paid', 'Years paid', 'In a row', 'int', 1),
  ]],
  ['technical', 'Technical', [
    c('change', 'Today', '1 day', 'pct', 1, true), c('r_1m', 'Return', '1 month', 'pct', 1, true), c('r_3m', 'Return', '3 months', 'pct', 1, true),
    c('r_ytd', 'Return', 'Year to date', 'pct', 1, true), c('r_1y', 'Return', '1 year', 'pct', 1, true), c('r_3y', 'Return', '3 years', 'pct', 1, true),
    c('from_high', 'From high', '52 weeks', 'pct', 1, true), c('from_low', 'From low', '52 weeks', 'pct', 1, true), c('beta', 'Beta', '5 years, monthly', 'num'),
  ]],
]
const has = (v: N): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (r: Row | undefined, k: string): N => (r ? (r[k] as N) : null)

function show(col: Col, v: N): ReactNode {
  if (!has(v)) return <span className="text-muted-foreground">–</span>
  if (col.k.startsWith('div_yield') && v === 0) return <span className="text-muted-foreground">None</span>
  if (col.signed) return <span className={v > 0 ? 'text-up' : v < 0 ? 'text-down' : ''}>{pctSigned(v, col.k === 'change' ? 2 : 1)}</span>
  const neg = v < 0
  const body = col.f === 'usd' ? big(v) : col.f === 'int' ? Math.round(v).toLocaleString('en-US') : col.f === 'num' ? v.toFixed(col.k === 'peg' ? 1 : 2) : col.f === 'usdps' ? '$' + v.toFixed(2) : fmt(v, col.f)
  return <span className={cn(neg && 'text-down')}>{body}</span>
}
const median = (a: number[]) => (a.length < 2 ? null : a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2)

/** The comparison table under the Compare chart. View tab and sort are remembered (prefs ui2 cmp_table_view and
 *  state cmpSort, the key the old screen used). */
export function SideBySide({ tickers, colors }: { tickers: string[]; colors: string[] }) {
  const { pref, setPref, settings } = useSettings()
  const live = useQuery({ queryKey: ['screener', 'live'], queryFn: () => api.get<{ rows: Row[] }>('/api/screener?live=1'), enabled: tickers.length > 0, staleTime: 60_000, retry: false })
  const stored = useQuery({ queryKey: ['screener', 'stored'], queryFn: () => api.get<{ rows: Row[] }>('/api/screener'), enabled: tickers.length > 0 && live.isError })
  // ETFs are not in the Screener: their price and returns come from the compare table endpoint
  const etf = useQuery({ queryKey: ['compare-table', tickers.join(',')], queryFn: () => api.get<Record<string, { is_etf?: boolean; price?: N } | null>>(`/api/compare_table?tickers=${tickers.join(',')}&live=1`), enabled: tickers.length > 0, staleTime: 60_000 })
  const rows = (live.data ?? stored.data)?.rows
  const by = new Map((rows ?? []).map((r) => [r.ticker, r]))
  const view = pref<string>('ui2', 'cmp_table_view', 'overview')
  const cols = (TABLE_VIEWS.find(([k]) => k === view) ?? TABLE_VIEWS[0])[2]
  const [sortK, sortDir] = pref<string>('state', 'cmpSort', '').split('|')
  if (!tickers.length) return null

  const list = tickers.map((t, i) => ({ t, color: colors[i], r: by.get(t) ?? (etf.data?.[t] ? ({ ticker: t, price: etf.data[t]?.price } as Row) : undefined), isEtf: !!etf.data?.[t]?.is_etf }))
  const sc = cols.find((x) => x.k === sortK)
  if (sc) list.sort((a, b) => { const x = num(a.r, sc.k), y = num(b.r, sc.k); if (x === y) return 0; if (!has(x)) return 1; if (!has(y)) return -1; return sortDir === 'asc' ? x - y : y - x })
  const sortBy = (col: Col) => {
    const first = col.better === -1 ? 'asc' : 'desc'
    setPref('state', 'cmpSort', sortK === col.k ? (sortDir === first ? `${col.k}|${first === 'asc' ? 'desc' : 'asc'}` : '') : `${col.k}|${first}`)
  }
  const vals = (col: Col) => list.map((x) => num(x.r, col.k))
  const okFor = (col: Col, v: N) => has(v) && (col.f !== 'x' || v > 0)
  const best = (col: Col) => {
    if (!col.better) return -1
    const vs = vals(col)
    let b = -1
    vs.forEach((v, i) => { if (okFor(col, v) && (b < 0 || (col.better! > 0 ? (v as number) > (vs[b] as number) : (v as number) < (vs[b] as number)))) b = i })
    return vs.filter((v) => okFor(col, v)).length > 1 ? b : -1
  }
  const summary = (kind: 'Median' | 'Average') => cols.map((col) => {
    const a = vals(col).filter((v): v is number => okFor(col, v)).sort((x, y) => x - y)
    return kind === 'Median' ? median(a) : a.length < 2 ? null : a.reduce((s, v) => s + v, 0) / a.length
  })
  const loading = !rows && !live.isError && !stored.isError

  return (
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2">
        <h2 className="text-[15px] font-semibold">Side by side</h2>
        <div role="tablist" aria-label="Numbers to compare" className="flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none] max-sm:order-last max-sm:w-full [&::-webkit-scrollbar]:hidden">
          {TABLE_VIEWS.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setPref('ui2', 'cmp_table_view', k)} className={cn('h-8 shrink-0 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', view === k && 'bg-secondary text-foreground')}>{l}</button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground sm:ml-auto">Best value in each column in {settings.palette === 'colorblind' ? 'blue' : 'green'}. Click a column name to sort.</span>
      </div>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Side by side (scrolls sideways)">
        <table className="tbl sticky-first">
          <thead>
            <tr>
              <th className="align-bottom"><span className="sr-only">Company</span></th>
              {cols.map((col) => (
                <th key={col.k} aria-sort={sc?.k === col.k ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined} className="align-bottom">
                  <button type="button" onClick={() => sortBy(col)} className="ml-auto inline-flex flex-col items-end rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap', sc?.k === col.k && 'font-semibold text-foreground')}>
                      {sc?.k === col.k && (sortDir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                      {col.label}
                    </span>
                    <span className="text-[11px] font-normal whitespace-nowrap text-muted-foreground">{col.period}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.t}>
                <td>
                  <Link to={x.isEtf ? `/etf/${x.t}` : `/stock/${x.t}`} className="inline-flex items-center gap-1.5 font-semibold text-foreground hover:underline">
                    <span className="size-2.5 rounded-sm" style={{ background: x.color }} /><Logo t={x.t} size={16} />{x.t}
                  </Link>
                  {x.isEtf && <span className="ml-1.5 text-[11px] text-muted-foreground">ETF</span>}
                </td>
                {cols.map((col) => {
                  const b = best(col)
                  return <td key={col.k} className={cn(b >= 0 && list[b].t === x.t && 'font-semibold [&>span]:text-up')}>{loading ? '' : show(col, num(x.r, col.k))}</td>
                })}
              </tr>
            ))}
            {list.length > 1 && (['Median', 'Average'] as const).map((kind, i) => (
              <tr key={kind} className={cn('bg-panel/60', i === 0 && 'border-t-2')}>
                <td>
                  <Hint label={kind === 'Median' ? 'The middle value of the companies above (half higher, half lower)' : 'The plain average of the companies above'}>
                    <span className="font-semibold text-muted-foreground">{kind}</span>
                  </Hint>
                </td>
                {summary(kind).map((v, j) => <td key={cols[j].k} className="text-muted-foreground">{loading ? '' : show({ ...cols[j], better: undefined }, v)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.some((x) => x.isEtf) && <p className="px-4 py-2 text-xs text-muted-foreground">ETFs have no financial statements: their rows show the price only, and they are left out of the Median and Average.</p>}
    </Card>
  )
}
