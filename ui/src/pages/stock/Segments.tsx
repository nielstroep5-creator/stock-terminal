import { fiscalYearEnd, scrollToNewest, shortDay } from '@/pages/stock/Financials'
import { useQuery } from '@tanstack/react-query'
import { ImageDown, SlidersHorizontal } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { BAR_FIT, BAR_TIP, EChart, FOCUS, axisTip, baseOption, useChartColors } from '@/components/chart/EChart'
import { Segmented } from '@/components/ui/segmented'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger, focusPanel } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, fmt } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { cn, rowFocus, rowKeys } from '@/lib/utils'
import type { Period } from '@/pages/stock/types'

type SegCell = { v: number; part?: number; m: string; src: string } | undefined
type Member = { key: string; label: string; values: Record<string, SegCell> }
type SegData = {
  breakdowns: { key: string; label: string }[]
  breakdown: string
  items: string[]
  periods: (Period & { flag?: string | null })[]
  members: Member[]
  totals: Record<string, number | null>
}
const ITEMS: [string, string][] = [['revenue', 'Revenue'], ['operating_income', 'Operating income'], ['gross_profit', 'Gross profit'], ['adjusted_ebitda', 'Adjusted EBITDA']]
/** A part's share of the sum; null (shown as –) when either number is missing or the sum is zero. */
const share = (v: number | null | undefined, sum: number | null) => (v == null || !sum ? null : v / sum)

// more segments than series colours: continue with softer shades
const EXTRA = ['#8a94a6', '#d4a017', '#3b9ae1', '#e0607e', '#7cb342', '#9575cd']

/** Revenue (or profit) split by product, business segment or region, with the company's own names. */
export function Segments({ t }: { t: string }) {
  const { settings, pref, setPref } = useSettings()
  const c = useChartColors()
  const period = pref('ui2', 'fin_period', settings.default_period) as Settings['default_period']
  const bd = pref<string>('ui2', 'seg_breakdown', '')
  const item = pref<string>('ui2', 'seg_item', 'revenue')
  const mix = pref('ui2', 'seg_mix', false)
  const span = pref<string>('ui2', 'seg_span', '10')
  const q = useQuery({
    queryKey: ['company', t, 'segments', period, bd, item],
    queryFn: () => api.get<SegData>(`/api/segments/${t}?period=${period}&breakdown=${encodeURIComponent(bd)}&item=${encodeURIComponent(item)}`),
    placeholderData: (prev) => prev,
  })
  const data = q.data

  const view = useMemo(() => {
    if (!data) return null
    const n = span === 'all' ? data.periods.length : +span * (period === 'FY' ? 1 : 4)
    const periods = data.periods.slice(-n)
    // the parts that add up to the total; a split the server could not mark (no "part" flags in these periods)
    // shows every reported line as a part instead of an empty chart and a 0.0 sum
    const flagged = data.members.some((m) => periods.some((p) => !!m.values[p.key]?.part))
    const inPart = (m: Member, p: Period) => (flagged ? !!m.values[p.key]?.part : m.values[p.key]?.v != null)
    const main = data.members.filter((m) => periods.some((p) => inPart(m, p)))
    // null when no part has a number in that period: "–", never a made-up 0.0
    const sumOf = (p: Period): number | null => {
      const xs = main.filter((m) => inPart(m, p)).map((m) => m.values[p.key]?.v).filter((v): v is number => v != null)
      return xs.length ? xs.reduce((a, b) => a + b, 0) : null
    }
    return { periods, main, others: data.members.filter((m) => !main.includes(m)), inPart, sumOf }
  }, [data, span, period])

  const colors = useMemo(() => [...c.series.slice(0, 5), ...EXTRA], [c])
  const option = useMemo(() => {
    if (!view || !view.main.length) return null
    const o = baseOption(c)
    const f = (x: number) => (mix ? fmt(x, 'pct') : big(x))
    return {
      ...o,
      color: colors,
      xAxis: { ...o.xAxis, type: 'category', data: view.periods.map((p) => p.label), axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
      yAxis: { ...o.yAxis, scale: false, max: mix ? 1 : null, axisLabel: { ...o.yAxis.axisLabel, formatter: f } },
      tooltip: { ...o.tooltip, ...BAR_TIP, formatter: axisTip(c, (_, x) => f(x)) },
      series: view.main.map((m) => ({
        name: m.label, type: 'bar', stack: 's', ...BAR_FIT, ...FOCUS,
        data: view.periods.map((p) => (view.inPart(m, p) ? (mix ? share(m.values[p.key]?.v, view.sumOf(p)) : m.values[p.key]?.v) : null)),
      })),
    }
  }, [view, mix, c, colors])
  const [exp, setExp] = useState<ExportSpec | null>(null)

  if (!data || !view) return <div className="text-muted-foreground">{q.isError ? 'Could not load the segments.' : 'Loading…'}</div>
  if (!data.breakdowns.length) return <Card className="p-10 text-center text-muted-foreground">No segment data.</Card>
  const cols = view.periods // oldest first, like the chart above it
  const items = ITEMS.filter(([k]) => data.items.includes(k))
  const itemLabel = ITEMS.find(([k]) => k === item)?.[1].toLowerCase() ?? item
  const show = (m: Member, p: Period, isMain: boolean) => {
    const cell = m.values[p.key]
    if (!cell || (isMain && !view.inPart(m, p))) return '–'
    return mix ? fmt(share(cell.v, view.sumOf(p)), 'pct') : fmt(cell.v, 'usd', { unit: 'M' })
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Split by" value={data.breakdown} onChange={(v) => setPref('ui2', 'seg_breakdown', v)} options={data.breakdowns.map((b) => ({ value: b.key, label: b.label }))} />
        {items.length > 1 && <Segmented label="Number" value={data.items.includes(item) ? item : items[0][0]} onChange={(v) => setPref('ui2', 'seg_item', v)} options={items.map(([k, l]) => ({ value: k, label: l }))} />}
        <div className="grow" />
        <Segmented label="Period" value={period} onChange={(v) => setPref('ui2', 'fin_period', v)} options={[{ value: 'FY', label: 'Annual' }, { value: 'Q', label: 'Quarterly' }, { value: 'TTM', label: 'TTM' }]} />
        <Popover>
          <PopoverTrigger asChild>
            <Button aria-label="View options">
              <SlidersHorizontal />
              <span className="max-sm:hidden">View options</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 space-y-3 p-3" onOpenAutoFocus={focusPanel}>
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">Years shown</div>
              <Segmented label="Years shown" value={span} onChange={(v) => setPref('ui2', 'seg_span', v)} options={[{ value: '5', label: '5Y' }, { value: '10', label: '10Y' }, { value: 'all', label: 'All' }]} />
            </div>
            <label className="flex items-center justify-between gap-3 text-[13px]">
              Show as share of the total
              <Switch checked={mix} onCheckedChange={(v) => setPref('ui2', 'seg_mix', v)} aria-label="Show as share of the total" />
            </label>
          </PopoverContent>
        </Popover>
        <Hint label="Export the chart as a picture (preview, title, theme, size)">
          <Button size="icon" aria-label="Export chart" disabled={!option} onClick={() => {
            const by = data.breakdowns.find((b) => b.key === data.breakdown)?.label.toLowerCase() ?? 'segment'
            setExp({
              title: `${t} · ${itemLabel[0].toUpperCase()}${itemLabel.slice(1)} by ${by}`,
              subtitle: [mix ? 'Share of the total' : 'USD, millions', period === 'TTM' ? 'Trailing 12 months' : period === 'Q' ? 'Quarters' : 'Fiscal years'].join(' · '),
              name: `${t} ${itemLabel} by ${by}`, source: 'Data: SEC filings',
              legend: view.main.map((m, i) => ({ name: m.label, color: colors[i % colors.length] })), echarts: () => option,
              csv: () => [['Period', ...view.main.map((m) => m.label)], ...view.periods.map((p) => [p.label, ...view.main.map((m) => (view.inPart(m, p) ? (m.values[p.key]?.v ?? '') : ''))])].map((r) => r.map((x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x))).join(',')).join('\r\n'),
            })
          }}><ImageDown /></Button>
        </Hint>
      </div>
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <Card className="min-w-0">
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 text-xs">
          {view.main.map((m, i) => (
            <span key={m.key} className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px]" style={{ background: colors[i % colors.length] }} />
              {m.label}
            </span>
          ))}
        </div>
        <div className="px-4 pt-2 pb-3">{option ? <EChart option={option} hoverTip className="h-[320px]" /> : <div className="py-8 text-center text-muted-foreground">Nothing to chart for this split.</div>}</div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
          <span>{[mix ? 'Share of the total' : 'USD · Millions', `Split by ${data.breakdowns.find((b) => b.key === data.breakdown)?.label.toLowerCase() ?? 'segment'}`, period === 'TTM' ? 'Trailing 12 months' : period === 'Q' ? 'Quarters' : 'Fiscal years', fiscalYearEnd(data.periods) && `Fiscal year ends ${fiscalYearEnd(data.periods)}`].filter(Boolean).join(' · ')}</span>
          <span className="sm:hidden">← Swipe for older periods</span>
        </div>
        <div ref={scrollToNewest} className="max-h-[calc(100vh-9rem)] overflow-auto border-t" role="region" aria-label="Segments table (scrolls sideways)">
          <table className="tbl fin sticky-first sticky-head edge">
            <thead>
              <tr>
                <th className="max-w-[40vw] sm:max-w-none sm:min-w-56">{period === 'FY' ? 'Fiscal year' : period === 'TTM' ? '12 months to' : 'Fiscal quarter'}</th>
                {cols.map((p) => (
                  <th key={p.key} className="font-semibold text-foreground">
                    {p.flag ? (
                      <Hint label={p.flag}>
                        <span>
                          {p.label}
                          <span className="ml-1 inline-block size-1.5 rounded-full bg-flag align-middle" />
                        </span>
                      </Hint>
                    ) : (
                      p.label
                    )}
                  </th>
                ))}
              </tr>
              <tr className="ends">
                <th className="max-w-[40vw] font-normal sm:max-w-none">Period ending</th>
                {cols.map((p) => (
                  <th key={p.key} className="font-normal">{shortDay(p.end)}</th>
                ))}
              </tr>
            </thead>
            <tbody onFocus={rowFocus} onKeyDown={(e) => rowKeys(e, () => {})}>
              {[...view.main, ...view.others].map((m, i) => {
                const isMain = i < view.main.length
                return (
                <tr key={m.key} tabIndex={i === 0 ? 0 : -1} className={cn(!isMain && 'derived text-muted-foreground')}>
                  <td className="max-w-[40vw] sm:max-w-none">
                    <span className={cn('inline-flex max-w-full items-center gap-2', !isMain && 'pl-4')} title={m.label}>
                      {isMain && <span className="size-2 rounded-[2px]" style={{ background: colors[i % colors.length] }} />}
                      <span className="truncate">{m.label}</span>
                    </span>
                  </td>
                  {cols.map((p) => {
                    const cell = m.values[p.key]
                    const title = cell && (!isMain || view.inPart(m, p))
                      ? `Source: ${cell.src}`
                      : cell && isMain
                        ? 'Superseded in this period by a later segment restatement'
                        : undefined
                    return (
                      <td key={p.key} title={title}>
                        {show(m, p, isMain)}
                      </td>
                    )
                  })}
                </tr>
                )
              })}
              <tr tabIndex={-1} className="subtotal font-semibold">
                <td>Sum of segments</td>
                {cols.map((p) => (
                  <td key={p.key}>{view.sumOf(p) == null ? '–' : mix ? '100%' : fmt(view.sumOf(p), 'usd', { unit: 'M' })}</td>
                ))}
              </tr>
              {!mix && (
                <tr tabIndex={-1} className="text-muted-foreground">
                  <td>Company total ({itemLabel})</td>
                  {cols.map((p) => (
                    <td key={p.key}>{fmt(data.totals[p.key], 'usd', { unit: 'M' })}</td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">
        Names as reported by the company. Grey rows are subtotals or another way to split the same number, so they are not in the chart.
        {view.main.some((m) => m.key === '_remainder') && ' "Other" or "Outside …" is the company total minus the parts it splits out.'}{' '}
        <span className="inline-block size-1.5 rounded-full bg-flag align-middle" /> on a period: the segments do not add up to the company total there.
      </p>
    </>
  )
}
