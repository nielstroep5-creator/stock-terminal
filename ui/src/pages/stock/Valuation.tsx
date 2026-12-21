import { useQuery } from '@tanstack/react-query'
import { ImageDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { Term } from '@/components/app/Term'
import { EChart, baseOption, useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { dateAxis, fmt } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import type { CompanyInfo } from '@/pages/stock/types'
import { Dcf } from '@/pages/stock/Dcf'

/** Yields read in hundredths (0.32%), like everywhere else in the app; other percentages one decimal. */
const ff = (f: { key: string; fmt: string }) => (f.fmt === 'pct' && f.key.endsWith('yield') ? 'pct2' : f.fmt)

type Field = { key: string; label: string; fmt: string }
/** valuation keys that have a glossary card (definition + formula only, no industry numbers) */
const TERM: Record<string, string> = { pe_ttm: 'pe', ps_ttm: 'ps', pfcf_ttm: 'pfcf', pocf_ttm: 'pocf', ev_ebitda_ttm: 'ev_ebitda', ev_sales_ttm: 'ev_sales', pb: 'pb', dividend_yield: 'div_yield', p_ffo_ttm: 'p_ffo' }
export type ValuationData = { dates: string[]; series: Record<string, (number | null)[]>; fields: Field[] }
type Range = '1Y' | '3Y' | '5Y' | '10Y' | 'Max'
const YEARS: Record<Range, number> = { '1Y': 1, '3Y': 3, '5Y': 5, '10Y': 10, Max: 100 }
const WHY: Record<string, string> = { pe_ttm: 'loss-making', pfcf_ttm: 'negative free cash flow', pocf_ttm: 'negative operating cash flow', ev_ebitda_ttm: 'negative EBITDA', pb: 'negative equity' }

export function stats(d: ValuationData, key: string, years: number) {
  const last = d.dates[d.dates.length - 1]
  const since = new Date(+new Date(last) - years * 365.25 * 864e5).toISOString().slice(0, 10)
  const isPct = d.fields.find((f) => f.key === key)?.fmt === 'pct'
  const xs = (d.series[key] ?? []).filter((v, i): v is number => v !== null && (v > 0 || isPct) && d.dates[i] >= since)
  if (!xs.length) return null
  const avg = xs.reduce((a, b) => a + b, 0) / xs.length
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - avg) ** 2, 0) / xs.length)
  return { avg, sd, min: Math.min(...xs), max: Math.max(...xs) }
}

/** The Valuation tab: multiples against their own history, or a DCF (remembered). */
export function Valuation({ t, info }: { t: string; info: CompanyInfo }) {
  const { pref, setPref } = useSettings()
  const view = pref<string>('ui2', 'val_view', 'multiples') === 'dcf' ? 'dcf' : 'multiples'
  const switcher = (
    <Segmented
      label="Valuation view"
      value={view}
      onChange={(v) => setPref('ui2', 'val_view', v)}
      options={[
        { value: 'multiples', label: 'Multiples' },
        { value: 'dcf', label: 'DCF' },
      ]}
    />
  )
  return view === 'dcf' ? <Dcf key={t} t={t} switcher={switcher} /> : <Multiples t={t} info={info} switcher={switcher} />
}

/** Multiples over time against their own history. */
function Multiples({ t, info, switcher }: { t: string; info: CompanyInfo; switcher: ReactNode }) {
  const { pref, setPref } = useSettings()
  const c = useChartColors()
  const q = useQuery({ queryKey: ['company', t, 'valuation'], queryFn: () => api.get<ValuationData>(`/api/valuation/${t}?live=1`) })
  const data = q.data
  const range = pref('ui2', 'val_range', '5Y') as Range
  const wanted = pref<string>('ui2', 'val_field', 'pe_ttm')
  const fwd = info.analyst?.forward_pe ?? null
  const [exp, setExp] = useState<ExportSpec | null>(null)

  const multiples = useMemo(() => (data ? data.fields.filter((f) => !['market_cap', 'enterprise_value'].includes(f.key) && (data.series[f.key] ?? []).some((x) => x !== null)) : []), [data])
  const field = multiples.find((f) => f.key === wanted) ?? multiples[0]

  const option = useMemo(() => {
    if (!data || !field) return null
    const last = data.dates[data.dates.length - 1]
    const since = new Date(+new Date(last) - YEARS[range] * 365.25 * 864e5).toISOString().slice(0, 10)
    const i0 = Math.max(0, data.dates.findIndex((d) => d >= since))
    const dates = data.dates.slice(i0)
    const vals = data.series[field.key].slice(i0).map((v) => ((v !== null && v > 0) || field.fmt === 'pct' ? v : null))
    const st = stats(data, field.key, YEARS[range])
    // stretches without a value (a multiple means nothing while earnings or cash flow are negative): shade them and say why
    const gaps: object[] = []
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] !== null) continue
      let j = i
      while (j + 1 < vals.length && vals[j + 1] === null) j++
      if (j - i >= 5)
        gaps.push([
          { xAxis: dates[i], itemStyle: { color: c.muted + '1c' }, label: { show: j - i > vals.length / 12, formatter: WHY[field.key] ?? 'not meaningful', position: 'inside', color: c.muted, fontSize: 11 } },
          { xAxis: dates[j] },
        ])
      i = j
    }
    const band = st ? [[{ yAxis: st.avg - st.sd }, { yAxis: st.avg + st.sd }]] : []
    const o = baseOption(c)
    return {
      ...o,
      grid: { left: 4, right: 12, top: 18, bottom: 0, containLabel: true },
      xAxis: { ...o.xAxis, type: 'category', data: dates, boundaryGap: false, axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true, ...dateAxis(dates) } },
      yAxis: { ...o.yAxis, axisLabel: { ...o.yAxis.axisLabel, formatter: (x: number) => fmt(x, ff(field)) } },
      tooltip: { ...o.tooltip, valueFormatter: (x: number) => fmt(x, ff(field)) },
      series: [
        {
          name: field.label, type: 'line', data: vals, showSymbol: false, connectNulls: false, lineStyle: { width: 1.7, color: c.primary }, itemStyle: { color: c.primary },
          markLine: st
            ? {
                symbol: 'none', silent: true, lineStyle: { type: 'dashed', color: c.muted }, z: 5, precision: 6, data: [{ yAxis: st.avg }],
                label: { formatter: `avg ${fmt(st.avg, ff(field))}`, position: 'insideEndTop', color: c.muted, fontSize: 11.5, backgroundColor: c.card, borderColor: c.border, borderWidth: 1, borderRadius: 4, padding: [2, 6] },
              }
            : undefined,
          markArea: band.length || gaps.length ? { silent: true, itemStyle: { color: c.primary + '14' }, data: [...band, ...gaps] } : undefined,
        },
      ],
    }
  }, [data, field, range, c])

  if (!data) return <>{switcher}<div className="text-muted-foreground">{q.isError ? 'Could not load the valuation history.' : 'Loading…'}</div></>
  if (!data.dates.length || !field) return <>{switcher}<Card className="p-10 text-center text-muted-foreground">No valuation history.</Card></>

  const cur = (key: string) => {
    const s = data.series[key]
    return s[s.length - 1]
  }
  const span = YEARS[range] >= 100 ? 'all history' : range
  const st0 = stats(data, field.key, YEARS[range])
  const csv = () => {
    const last = data.dates[data.dates.length - 1]
    const since = new Date(+new Date(last) - YEARS[range] * 365.25 * 864e5).toISOString().slice(0, 10)
    return [['Date', field.label], ...data.dates.map((d, i) => [d, data.series[field.key][i]] as const).filter(([d]) => d >= since).map(([d, v]) => [d, v ?? ''])].map((r) => r.join(',')).join('\r\n')
  }
  return (
    <>
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="flex flex-wrap items-center gap-2">
        {switcher}
        <div className="grow" />
        {fwd && field.key === 'pe_ttm' && (
          <span className="num text-[13px] text-muted-foreground">
            Trailing <b className="text-foreground">{fmt(cur('pe_ttm'), 'x')}</b> · forward <b className="text-foreground">{fmt(fwd, 'x')}</b>
          </span>
        )}
        <Segmented label="Range" value={range} onChange={(v) => setPref('ui2', 'val_range', v)} options={(Object.keys(YEARS) as Range[]).map((k) => ({ value: k, label: k }))} />
      </div>
      {/* one calm card per multiple: today against its own range over the chosen period (no industry numbers, no
          good / bad colours: a high or low multiple is not a gain or a loss) */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="radiogroup" aria-label="Multiple to chart">
        {multiples.map((f) => {
          const st = stats(data, f.key, YEARS[range])
          const now = cur(f.key)
          const pos = st && now !== null && st.max > st.min ? Math.min(1, Math.max(0, (now - st.min) / (st.max - st.min))) : null
          const avgPos = st && st.max > st.min ? (st.avg - st.min) / (st.max - st.min) : null
          const on = f.key === field.key
          return (
            <button key={f.key} type="button" role="radio" aria-checked={on} onClick={() => setPref('ui2', 'val_field', f.key)}
              className={cn('flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 text-left outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring', on && 'border-primary ring-1 ring-primary')}>
              <span className="truncate text-xs text-muted-foreground">{f.label}</span>
              <span className="num text-lg leading-tight font-semibold">{fmt(now, ff(f))}</span>
              <span className="relative mt-1 h-1.5 rounded-full bg-secondary" aria-hidden>
                {avgPos !== null && <span className="absolute top-[-3px] h-3 w-px bg-muted-foreground/70" style={{ left: `${avgPos * 100}%` }} />}
                {pos !== null && <span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary" style={{ left: `${pos * 100}%` }} />}
              </span>
              <span className="num flex justify-between text-[11px] text-muted-foreground">
                <span>{fmt(st?.min, ff(f))}</span>
                <span>{fmt(st?.max, ff(f))}</span>
              </span>
              <span className="sr-only">{`Range over ${span}: low ${fmt(st?.min, ff(f))}, average ${fmt(st?.avg, ff(f))}, high ${fmt(st?.max, ff(f))}`}</span>
            </button>
          )
        })}
      </div>
      <div className="-mt-1 text-xs text-muted-foreground">Dot: today. Tick: average. Ends: lowest and highest over {span}, from {t}'s own history only.</div>
      <Card className="min-w-0">
        <div className="flex items-center gap-2 px-4 pt-3">
          <h2 className="text-[15px] font-semibold">{field.label}{TERM[field.key] && <span className="sr-only"> chart</span>}</h2>
          <span className="text-xs text-muted-foreground">{span}{st0 ? ` · avg ${fmt(st0.avg, ff(field))}` : ''}</span>
          <div className="grow" />
          <Hint label="Export the chart as a picture (preview, title, theme, size)">
            <Button size="icon" variant="ghost" aria-label="Export chart" disabled={!option} onClick={() => setExp({ title: `${t} · ${field.label} · ${span}`, subtitle: 'Daily, from filings public on each day · dashed: average · band: ±1 standard deviation', name: `${t} ${field.label} ${range}`, legend: [{ name: field.label, color: c.primary }], echarts: () => option, csv, source: 'Data: SEC filings, Yahoo Finance prices' })}>
              <ImageDown />
            </Button>
          </Hint>
        </div>
        <div className="px-4 pt-1 pb-3">{option && <EChart option={option} label={`${field.label} over ${span}`} className="h-[260px] sm:h-[320px]" />}</div>
        <div className="relative overflow-x-auto border-t">
          <table className="tbl sticky-first">
            <thead>
              <tr>
                <th>Multiple</th>
                <th>Current</th>
                <th>1Y avg</th>
                <th>5Y avg</th>
                <th>10Y avg</th>
                <th>10Y low</th>
                <th>10Y high</th>
              </tr>
            </thead>
            <tbody>
              {multiples.map((f) => {
                const s1 = stats(data, f.key, 1)
                const s5 = stats(data, f.key, 5)
                const s10 = stats(data, f.key, 10)
                return [
                  <tr key={f.key} className={cn('cursor-pointer', f.key === field.key && '[&>td]:bg-accent/60')} onClick={() => setPref('ui2', 'val_field', f.key)}>
                    <td className={cn(f.key === field.key && 'font-semibold text-accent-foreground')}>{TERM[f.key] ? <Term k={TERM[f.key]}>{f.label}</Term> : f.label}</td>
                    <td className="font-semibold">{fmt(cur(f.key), ff(f))}</td>
                    <td>{fmt(s1?.avg, ff(f))}</td>
                    <td>{fmt(s5?.avg, ff(f))}</td>
                    <td>{fmt(s10?.avg, ff(f))}</td>
                    <td>{fmt(s10?.min, ff(f))}</td>
                    <td>{fmt(s10?.max, ff(f))}</td>
                  </tr>,
                  f.key === 'pe_ttm' && fwd ? (
                    <tr key="_fwd" className="text-muted-foreground italic">
                      <td className="pl-7! text-xs">
                        <Hint label="Price divided by the analysts' expected EPS for the next 12 months. Only today's value: a history builds up with the daily analyst data.">
                          <span tabIndex={0} className="cursor-help rounded-sm underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">Forward P/E (analysts)</span>
                        </Hint>
                      </td>
                      <td className="font-semibold text-foreground not-italic">{fmt(fwd, 'x')}</td>
                      <td>–</td>
                      <td>–</td>
                      <td>–</td>
                      <td>–</td>
                      <td>–</td>
                    </tr>
                  ) : null,
                ]
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">
        Daily values using only the financial data that was public on each day. Dashed line: average over the selected range. Band: one standard deviation above and below. Grey stretches: no meaningful value, because earnings or cash flow were negative. Click a card or a row to chart it.
      </p>
    </>
  )
}
