import { compareHref } from '@/pages/compare/state'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, ArrowRight, ChartColumn, ChartLine, Copy, Download, ExternalLink, Hash, ImageDown, Percent, SlidersHorizontal, X } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { Term } from '@/components/app/Term'
import { useCsvExport } from '@/lib/csv'
import { IncomeFlow } from '@/pages/stock/IncomeFlow'
import { BAR_FIT, BAR_TIP, EChart, FOCUS, axisTip, baseOption, useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { IconToggle } from '@/components/ui/toggle'
import { Popover, PopoverContent, PopoverTrigger, focusPanel } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, day, fmt, pctSigned } from '@/lib/format'
import type { Unit } from '@/lib/format'
import { usePhone } from '@/lib/phone'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { cn, copyRows, rowFocus, rowKeys } from '@/lib/utils'
import { useToast } from '@/lib/toast'
import { yearBefore } from '@/pages/stock/types'
import type { Cell, Period, Row, Statements } from '@/pages/stock/types'

type PeriodKind = Settings['default_period']
type Span = '5' | '10' | 'all'

const DEFAULT_CHART: Record<string, string[]> = {
  income: ['revenue', 'gross_profit', 'operating_income', 'net_income'],
  balance: ['total_assets', 'total_liabilities', 'total_equity'],
  cashflow: ['operating_cf', 'fcf'],
  ratios: ['gross_margin', 'operating_margin', 'net_margin'],
}
const MAX_CHARTED = 6
const MARGIN_OF: Record<string, string> = { gross_profit: 'Gross margin', operating_income: 'Operating margin', ebitda: 'EBITDA margin', net_income: 'Net margin', fcf: 'Free cash flow margin' }
const METHOD_TEXT: Record<string, string> = {
  reported: 'Reported in the filing',
  ytd_diff: 'Calculated: year-to-date minus previous year-to-date',
  fy_minus_ytd: 'Calculated: full year minus first 9 months',
  fy_minus_q: 'Calculated: full year minus Q1–Q3',
  fy_avg_minus_q: 'Calculated from full-year average',
  derived: 'Calculated with a formula',
  ttm: 'Sum of the last 4 quarters',
  scale_fixed: 'Reported in the filing with an obvious scaling mistake (factor 1000); corrected',
  sign_fixed: 'Reported in the filing with the wrong sign (negative); corrected',
  from_weighted: 'The filing gives 0; the weighted average share count of the period is used',
  from_cover: 'The filing tags shares issued (including bought-back shares) as outstanding; the cover-page count is used',
}

/** statement / ratio rows that have a glossary card (definition + formula only) */
const TERM_OF: Record<string, string> = {
  revenue_yoy: 'rev_growth', eps_diluted_yoy: 'eps_growth', gross_margin: 'gross_margin', operating_margin: 'operating_margin', net_margin: 'net_margin',
  ebitda_margin: 'ebitda_margin', fcf_margin: 'fcf_margin', roe: 'roe', roa: 'roa', roic: 'roic', rotce: 'roe_rotce', net_cash: 'net_cash',
  net_debt_ebitda: 'net_debt_ebitda', debt_to_equity: 'debt_to_equity', current_ratio: 'current_ratio', payout_ratio: 'payout_ratio',
  effective_tax_rate: 'effective_tax_rate', capital_returned_to_fcf: 'capital_returned_to_fcf', book_value_per_share: 'bvps', loss_ratio: 'loss_ratio',
  loans_to_deposits: 'loans_deposits', efficiency_ratio: 'efficiency', fcf: 'fcf', ebitda: 'ebitda',
}

const val = (c: Cell | undefined) => (c && c.v !== null && c.v !== undefined ? c.v : null)

function growth(all: Period[], row: Row, p: Period): number | null {
  if (row.fmt === 'pct') return null
  const prev = yearBefore(all, p)
  const a = val(row.values[p.key])
  const b = prev ? val(row.values[prev.key]) : null
  return a !== null && b !== null && b > 0 ? a / b - 1 : null
}

type Tip = { row: Row; cell: Cell; g: number | null; p: Period }

type Mode = 'fin' | 'rat'

/** Financial statements. */
export function Financials(props: { t: string; name: string }) {
  return <Board {...props} mode="fin" />
}

/** Ratios: the same board (chart on top, table below), grouped instead of split in statements. */
export function Ratios(props: { t: string; name: string }) {
  return <Board {...props} mode="rat" />
}

/** A table with the oldest year on the left opens scrolled to the right end, where the newest years are.
 *  The first column stays in view (sticky); the column that would sit half under it ("85.1B" for 385.1B)
 *  is scrolled fully out of sight instead, with a little room added after the newest column for that. */
export function scrollToNewest(el: HTMLDivElement | null) {
  if (!el) return
  requestAnimationFrame(() => {
    const table = el.querySelector('table')
    const row = table?.querySelector('tr')
    if (!table || !row) return
    table.style.marginRight = ''
    el.scrollLeft = el.scrollWidth
    const cells = [...row.children] as HTMLElement[]
    if (cells.length < 3 || el.scrollLeft <= 0) return
    const edge = cells[0].offsetWidth + el.scrollLeft // where the sticky names column ends, in table pixels
    const cut = cells.slice(1).find((c) => c.offsetLeft < edge && c.offsetLeft + c.offsetWidth > edge)
    if (!cut) return
    const extra = cut.offsetLeft + cut.offsetWidth - edge
    table.style.marginRight = `${extra}px`
    el.scrollLeft = el.scrollWidth
  })
}

function Board({ t, name, mode }: { t: string; name: string; mode: Mode }) {
  const fin = mode === 'fin'
  const { settings, pref, setPref } = useSettings()
  const c = useChartColors()
  const phone = usePhone()
  const statement = fin ? pref<string>('ui2', 'fin_statement', 'income') : 'ratios'
  const period = pref('ui2', `${mode}_period`, settings.default_period) as PeriodKind
  const unit = pref('ui2', `${mode}_unit`, 'M') as Unit
  // oldest first by default, the same direction as the chart above the table (Niels's choice, 2026-11-17)
  const newest = pref('ui2', `${mode}_newest_first`, false)
  const span = pref('ui2', `${mode}_span`, '10') as Span
  const kind = pref('ui2', `${mode}_chart`, fin ? 'bar' : 'line') as 'bar' | 'line'
  const labels = pref('ui2', `${mode}_labels`, false)
  const extra = fin && pref('ui2', 'fin_growth_rows', true)
  const commonSizePref = fin && pref('ui2', 'fin_common_size', false)
  const fcfExSbc = pref('ui2', 'fin_fcf_ex_sbc', false)
  const showSpark = pref('ui2', `${mode}_sparklines`, true)
  const sparkCol = showSpark && !phone
  const chartedPref = pref<string>('ui2', `${mode}_rows_${statement}`, '')
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const toast = useToast()
  const [exp, setExp] = useState<ExportSpec | null>(null)
  const [pinned, setPinned] = useState<{ tip: Tip; x: number; y: number } | null>(null)
  const pinnedRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pinned) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPinned(null) }
    const onDown = (e: MouseEvent) => {
      if (pinnedRef.current?.contains(e.target as Node)) return
      if ((e.target as HTMLElement)?.closest?.('td[data-r]')) return
      setPinned(null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [pinned])

  const q = useQuery({ queryKey: ['company', t, fin ? 'statements' : 'metrics', period], queryFn: () => api.get<Statements>(`/api/${fin ? 'statements' : 'metrics'}/${t}?period=${period}`), placeholderData: (prev) => prev })
  const data = q.data

  // a line found in only a few old years (American Tower's gross profit, 2009 to 2011) is left out: it reads as
  // missing data more than as information. Lines with any of the latest three periods always stay.
  const canFcfExSbc = useMemo(() => {
    if (!data) return false
    const ks = new Set(data.rows.map((r) => r.key))
    return (fin && ks.has('fcf') && ks.has('sbc')) || (!fin && ks.has('fcf_margin') && ks.has('sbc_to_revenue'))
  }, [data, fin])
  const allRows = useMemo(() => {
    if (!data) return []
    const list = [...data.rows]
    if (fcfExSbc && fin) {
      const fcfRow = list.find((r) => r.key === 'fcf')
      const sbcRow = list.find((r) => r.key === 'sbc')
      if (fcfRow && sbcRow) {
        const vals: Record<string, Cell> = {}
        for (const p of data.periods) {
          const fv = val(fcfRow.values[p.key])
          const sv = val(sbcRow.values[p.key])
          if (fv !== null && sv !== null) {
            vals[p.key] = { v: fv - sv, m: 'derived', src: 'fcf - sbc' }
          }
        }
        const idx = list.indexOf(fcfRow)
        list.splice(idx + 1, 0, { key: 'fcf_ex_sbc', label: 'Free Cash Flow (ex-SBC)', statement: 'cashflow', fmt: 'usd', bold: true, values: vals })
      }
    } else if (fcfExSbc && !fin) {
      const fm = list.find((r) => r.key === 'fcf_margin')
      const sr = list.find((r) => r.key === 'sbc_to_revenue')
      if (fm && sr) {
        const vals: Record<string, Cell> = {}
        for (const p of data.periods) {
          const fv = val(fm.values[p.key])
          const sv = val(sr.values[p.key])
          if (fv !== null && sv !== null) {
            vals[p.key] = { v: fv - sv, m: 'derived', src: 'fcf_margin - sbc_to_revenue' }
          }
        }
        const idx = list.indexOf(fm)
        list.splice(idx + 1, 0, { key: 'fcf_ex_sbc_margin', label: 'FCF ex-SBC Margin', group: fm.group, fmt: 'pct', bold: false, values: vals })
      }
    }
    return list
  }, [data, fcfExSbc, fin])
  const rows = useMemo(() => {
    if (!data) return []
    const recent = data.periods.slice(-3).map((p) => p.key)
    return allRows.filter((r) => {
      if (fin && r.statement !== statement) return false
      const n = data.periods.filter((p) => val(r.values[p.key]) !== null).length
      if (!n) return false
      return !fin || recent.some((k) => val(r.values[k]) !== null) || n >= data.periods.length / 4
    })
  }, [data, allRows, statement, fin])
  const revenue = useMemo(() => data?.rows.find((r) => r.key === 'revenue'), [data])
  const totalAssets = useMemo(() => data?.rows.find((r) => r.key === 'total_assets'), [data])
  const baseRow = fin ? (statement === 'balance' ? totalAssets : revenue) : undefined
  const baseLabel = statement === 'balance' ? 'total assets' : 'revenue'
  const commonSize = !!(commonSizePref && baseRow)
  const periods = useMemo(() => {
    if (!data) return []
    const n = span === 'all' ? data.periods.length : +span * (period === 'FY' ? 1 : 4)
    return data.periods.slice(-n)
  }, [data, span, period])

  const charted = useMemo(() => {
    const keys = chartedPref === '-' ? [] : chartedPref ? chartedPref.split(',') : (DEFAULT_CHART[statement] ?? [])
    return keys.map((k) => rows.find((r) => r.key === k)).filter((r): r is Row => !!r)
  }, [chartedPref, rows, statement])
  const colorOf = (key: string) => c.series[charted.findIndex((r) => r.key === key) % c.series.length]

  const toggleRow = (key: string) => {
    const keys = charted.map((r) => r.key)
    const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key].slice(-MAX_CHARTED)
    setPref('ui2', `${mode}_rows_${statement}`, next.length ? next.join(',') : '-')
  }

  const option = useMemo(() => {
    const shown = charted.filter((r) => !hidden.has(r.key))
    if (!shown.length || !periods.length) return null
    const o = baseOption(c)
    const main = shown[0].fmt === 'shares' ? 'usd' : shown[0].fmt
    const axisOf = (r: Row) => ((r.fmt === 'shares' ? 'usd' : r.fmt) === main ? 0 : 1)
    const second = shown.find((r) => axisOf(r) === 1)
    const show = (f: string) => (x: number) => (f === 'usd' || f === 'shares' ? big(x) : fmt(x, f))
    return {
      ...o,
      grid: { ...o.grid, top: labels ? 26 : 14 },
      xAxis: { ...o.xAxis, type: 'category', data: periods.map((p) => p.label), axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
      yAxis: [
        { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: show(main) } },
        { ...o.yAxis, scale: false, show: !!second, splitLine: { show: false }, axisLabel: { ...o.yAxis.axisLabel, formatter: show(second?.fmt ?? main) } },
      ],
      tooltip: { ...o.tooltip, ...(kind === 'bar' ? BAR_TIP : {}), formatter: axisTip(c, (i, x) => show(shown[i].fmt)(x)) },
      series: shown.map((r) => {
        const col = colorOf(r.key)
        const type = axisOf(r) === 1 ? 'line' : kind
        return {
          name: r.label, type, yAxisIndex: axisOf(r), data: periods.map((p) => val(r.values[p.key])),
          itemStyle: { color: col, borderRadius: [3, 3, 0, 0] }, lineStyle: { color: col, width: 2 },
          symbol: 'circle', symbolSize: 6, showSymbol: type === 'line' && periods.length <= 24, connectNulls: true,
          label: { show: labels && periods.length <= 12 && periods.length * shown.length <= (phone ? 8 : 30), position: 'top', fontSize: 10, color: c.muted, formatter: (p: { value: number | null }) => (p.value === null ? '' : show(r.fmt)(p.value)) },
          labelLayout: { hideOverlap: true },
          ...BAR_FIT, ...FOCUS,
        }
      }),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [charted, hidden, periods, kind, labels, phone, c])

  /* one floating tooltip for the whole table: where a number comes from, and its change against a year earlier */
  const [tip, setTip] = useState<Tip | null>(null)
  const tipBox = useRef<HTMLDivElement>(null)
  const moveTip = (e: React.MouseEvent) => {
    const el = tipBox.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    el.style.left = Math.min(e.clientX + 14, window.innerWidth - w - 10) + 'px'
    el.style.top = (e.clientY + 18 + h > window.innerHeight ? e.clientY - h - 10 : e.clientY + 18) + 'px'
  }
  const overCell = (e: React.MouseEvent) => {
    const td = (e.target as HTMLElement).closest<HTMLElement>('td[data-r]')
    if (!td || !data) return setTip(null)
    const row = rows.find((r) => r.key === td.dataset.r)
    const p = data.periods.find((x) => x.key === td.dataset.p)
    const cell = row && p ? row.values[p.key] : null
    if (!row || !p || !cell || val(cell) === null) return setTip(null)
    if (tip?.row !== row || tip.p !== p) setTip({ row, cell, p, g: growth(data.periods, row, p) })
  }

  const ratioVal = (row: Row, p: Period): number | null => {
    if (!baseRow) return null
    const n = val(row.values[p.key])
    const d = val(baseRow.values[p.key])
    return n !== null && d !== null && d > 0 ? n / d : null
  }
  const cellText = (row: Row, p: Period): string => {
    if (commonSize && row.fmt === 'usd') return fmt(ratioVal(row, p), 'pct')
    return fmt(val(row.values[p.key]), row.fmt, { unit })
  }
  const cellExport = (row: Row, p: Period): string | number => {
    if (commonSize && row.fmt === 'usd') {
      const rv = ratioVal(row, p)
      return rv === null ? '' : `${(rv * 100).toFixed(2)}%`
    }
    const v = val(row.values[p.key])
    if (v === null) return ''
    if (row.fmt === 'usd' || row.fmt === 'shares') {
      if (unit === 'K') return +(v / 1e3).toFixed(2)
      if (unit === 'M') return +(v / 1e6).toFixed(2)
      if (unit === 'B') return +(v / 1e9).toFixed(4)
    }
    return v
  }
  const unitTag = commonSize
    ? `% of ${baseLabel}`
    : unit === 'K' ? 'USD Thousands' : unit === 'M' ? 'USD Millions' : unit === 'B' ? 'USD Billions' : 'USD'

  const copyTable = async () => {
    if (!data) return
    const cols = newest ? [...periods].reverse() : periods
    const ok = await copyRows([[`${name} (${t}), ${unitTag}`, ...cols.map((p) => p.label)], ...rows.map((r) => [r.label, ...cols.map((p) => cellExport(r, p))])])
    toast(ok ? 'Table copied: paste it into a spreadsheet' : 'Could not copy to the clipboard')
  }
  const csvExport = useCsvExport()
  const saveCsv = async () => {
    if (!data) return
    const cols = newest ? [...periods].reverse() : periods
    const title = fin ? data.statements[statement] : 'Ratios'
    await csvExport(`${t} ${title} ${period}`, [`${name} (${t}), ${title}, ${unitTag}`, ...cols.map((p) => p.label)], rows.map((r) => [r.label, ...cols.map((p) => cellExport(r, p))]))
  }
  const flowView = fin && statement === 'income' && pref<string>('ui2', 'fin_income_view', 'table') === 'flow'

  const clickCell = (e: React.MouseEvent) => {
    const td = (e.target as HTMLElement).closest<HTMLElement>('td[data-r]')
    if (!td || !data) return
    const row = rows.find((r) => r.key === td.dataset.r)
    const p = data.periods.find((x) => x.key === td.dataset.p)
    const cell = row && p ? row.values[p.key] : null
    if (!row || !p || !cell || val(cell) === null) return
    const x = Math.min(e.clientX + 10, window.innerWidth - 310)
    const y = Math.min(e.clientY + 12, window.innerHeight - 230)
    setTip(null)
    setPinned({ tip: { row, cell, p, g: growth(data.periods, row, p) }, x: Math.max(10, x), y: Math.max(10, y) })
  }

  if (!data) return <div className="text-muted-foreground">{q.isError ? 'Could not load these numbers.' : 'Loading…'}</div>
  const cols = newest ? [...periods].reverse() : periods
  const unitWord = unit === 'K' ? 'thousands' : unit === 'M' ? 'millions' : unit === 'B' ? 'billions' : 'auto-scaled'
  const cur = data.currency && data.currency !== 'USD' ? data.currency : '$'
  const spanCols = cols.length + (sparkCol ? 3 : 2)

  // growth and margin lines: signs only, never green / red (blueprint §4.2: statements are colour-neutral)
  const subRow = (key: string, label: string, cells: (number | null)[], signedPct: boolean) => (
    <tr key={key} className="derived text-muted-foreground">
      <td className="max-w-[40vw] pl-6! text-xs sm:max-w-none sm:pl-8!"><div className="truncate" title={label}>{label}</div></td>
      <td />
      {sparkCol && <td />}
      {cells.map((g, i) => (
        <td key={i} className="text-xs">
          {g === null ? '–' : signedPct ? pctSigned(g, 1) : fmt(g, 'pct')}
        </td>
      ))}
    </tr>
  )
  const fyEnd = fiscalYearEnd(data.periods)
  const caption = [
    commonSize ? `Common-size (% of ${baseLabel})` : cur === '$' ? 'USD' : cur,
    commonSize ? '' : fin ? `${unitWord[0].toUpperCase()}${unitWord.slice(1)} (except per share)` : `Ratios; amounts in ${unitWord}`,
    period === 'TTM' ? 'Trailing 12 months' : period === 'Q' ? 'Quarters' : 'Fiscal years',
    fyEnd && `Fiscal year ends ${fyEnd}`,
  ].filter(Boolean).join(' · ')
  const shownCharted = charted.filter((r) => !hidden.has(r.key))

  return (
    <>
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      {/* one line: what to show, the period, the order, everything else in View options, copy and CSV */}
      <div className="flex flex-wrap items-center gap-2">
        {fin && <Segmented label="Statement" value={statement} onChange={(v) => { setPref('ui2', 'fin_statement', v); setHidden(new Set()) }} options={Object.entries(data.statements).map(([k, l]) => ({ value: k, label: l }))} className="max-sm:w-full max-sm:overflow-x-auto" />}
        {fin && statement === 'income' && <Segmented label="Show the income statement as" value={flowView ? 'flow' : 'table'} onChange={(v) => setPref('ui2', 'fin_income_view', v)} options={[{ value: 'table', label: 'Table' }, { value: 'flow', label: 'Income flow' }]} />}
        <div className="grow" />
        {!flowView && <>
        <Segmented label="Period" value={period} onChange={(v) => setPref('ui2', `${mode}_period`, v)} options={[{ value: 'FY', label: 'Annual' }, { value: 'Q', label: 'Quarterly' }, { value: 'TTM', label: 'TTM' }]} />
        {fin && statement === 'cashflow' && canFcfExSbc && (
          <IconToggle on={fcfExSbc} onChange={(v) => setPref('ui2', 'fin_fcf_ex_sbc', v)} label="Show Free Cash Flow minus stock-based compensation" text="ex-SBC" className="max-sm:hidden">
            <Hash />
          </IconToggle>
        )}
        {fin && baseRow && (
          <IconToggle on={commonSize} onChange={(v) => setPref('ui2', 'fin_common_size', v)} label={`Show common-size (% of ${baseLabel})`} text="%" className="max-sm:hidden">
            <Percent />
          </IconToggle>
        )}
        <Hint label={newest ? 'Newest period on the left. Click for oldest on the left.' : 'Oldest period on the left. Click for newest on the left.'}>
          <Button size="icon" aria-label="Swap the order of the columns" aria-pressed={newest} onClick={() => setPref('ui2', `${mode}_newest_first`, !newest)}>
            <ArrowLeftRight />
          </Button>
        </Hint>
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
              <Segmented label="Years shown" value={span} onChange={(v) => setPref('ui2', `${mode}_span`, v)} options={[{ value: '5', label: '5Y' }, { value: '10', label: '10Y' }, { value: 'all', label: 'All' }]} />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">Numbers in</div>
              <Segmented label="Numbers in" value={unit} onChange={(v) => setPref('ui2', `${mode}_unit`, v)} options={[{ value: 'K', label: 'K' }, { value: 'M', label: 'M' }, { value: 'B', label: 'B' }, { value: 'auto', label: 'Auto' }]} />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">Chart</div>
              <div className="flex items-center gap-2">
                <Segmented label="Draw as" value={kind} onChange={(v) => setPref('ui2', `${mode}_chart`, v)} options={[{ value: 'bar', icon: <ChartColumn />, hint: 'Bars' }, { value: 'line', icon: <ChartLine />, hint: 'Lines' }]} />
                <IconToggle on={labels} onChange={(v) => setPref('ui2', `${mode}_labels`, v)} label="Numbers on the chart" text="Labels">
                  <Hash />
                </IconToggle>
              </div>
            </div>
            {fin && statement === 'cashflow' && canFcfExSbc && (
          <IconToggle on={fcfExSbc} onChange={(v) => setPref('ui2', 'fin_fcf_ex_sbc', v)} label="Show Free Cash Flow minus stock-based compensation" text="ex-SBC" className="max-sm:hidden">
            <Hash />
          </IconToggle>
        )}
        {fin && baseRow && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                Common-size (% of {baseLabel})
                <Switch checked={commonSize} onCheckedChange={(v) => setPref('ui2', 'fin_common_size', v)} aria-label={`Common-size (% of ${baseLabel})`} />
              </label>
            )}
            {canFcfExSbc && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                FCF ex-SBC
                <Switch checked={fcfExSbc} onCheckedChange={(v) => setPref('ui2', 'fin_fcf_ex_sbc', v)} aria-label="Show Free Cash Flow minus stock-based compensation" />
              </label>
            )}
            <label className="flex items-center justify-between gap-3 text-[13px]">
              Row sparklines
              <Switch checked={showSpark} onCheckedChange={(v) => setPref('ui2', `${mode}_sparklines`, v)} aria-label="Show inline trend sparklines" />
            </label>
            {fin && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                Growth and margin rows
                <Switch checked={extra} onCheckedChange={(v) => setPref('ui2', 'fin_growth_rows', v)} aria-label="Growth and margin rows under the main lines" />
              </label>
            )}
            {/* phones: copy and CSV live here, so the toolbar stays on one line */}
            <div className="flex gap-2 sm:hidden">
              <Button onClick={() => void copyTable()}>
                <Copy /> Copy
              </Button>
              <Button onClick={() => void saveCsv()}>
                <Download /> CSV
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2 border-t pt-2">
              <Link to={compareHref([t])} className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">
                Open in Compare <ArrowRight className="size-3.5" />
              </Link>
              <Link to={`/stock/${t}/filings`} className="inline-flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:text-foreground hover:underline">
                SEC filings <ArrowRight className="size-3.5" />
              </Link>
            </div>
          </PopoverContent>
        </Popover>
        <Hint label="Copy this table to paste into Excel or another spreadsheet">
          <Button size="icon" className="max-sm:hidden" aria-label="Copy this table" onClick={() => void copyTable()}>
            <Copy />
          </Button>
        </Hint>
        <Hint label="Save this table as a spreadsheet (CSV)">
          <Button size="icon" className="max-sm:hidden" aria-label="Save this table as a spreadsheet" onClick={() => void saveCsv()}>
            <Download />
          </Button>
        </Hint>
        </>}
      </div>
      {flowView && <IncomeFlow t={t} name={name} />}
      {(data.annual_only || data.converted_from) && (
        <div className="text-[13px] text-muted-foreground">
          {data.annual_only && `${t} reports once a year (a foreign company, annual report on form 20-F or 40-F): the SEC has no quarterly numbers for it, so TTM shows the latest full year. `}
          {data.converted_from && `Converted from ${data.converted_from} to US dollars: amounts for a year at that year's average exchange rate, the balance sheet at the rate on its date.`}
        </div>
      )}

      {!flowView && <Card className="min-w-0">
        {/* the rows picked with their chart button, drawn in a fixed-height panel above the table (it never replaces it) */}
        {charted.length > 0 && (
          <div className="border-b px-4 pt-3 pb-2">
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:overflow-x-auto sm:flex-wrap">
                {charted.map((r) => {
                  const off = hidden.has(r.key)
                  const g = cagr(r, periods, period)
                  return (
                    <button
                      key={r.key}
                      type="button"
                      aria-pressed={!off}
                      onClick={() => setHidden((h) => { const n = new Set(h); if (off) n.delete(r.key); else n.add(r.key); return n })}
                      className={cn('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring', off && 'text-muted-foreground line-through opacity-60')}
                    >
                      <span className="size-2.5 rounded-[3px]" style={{ background: colorOf(r.key) }} />
                      {r.label}
                      {g && <span className="num font-normal text-muted-foreground">{g.text}</span>}
                    </button>
                  )
                })}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Hint label="Export the chart as a picture (preview, title, theme, size)">
                  <Button size="icon" variant="ghost" aria-label="Export chart" disabled={!option || !shownCharted.length} onClick={() => setExp({
                    title: `${t} · ${shownCharted.map((r) => r.label).join(' · ')}`, subtitle: caption, name: `${t} ${shownCharted.map((r) => r.label).join(' ')}`,
                    legend: shownCharted.map((r) => ({ name: r.label, color: colorOf(r.key) })), echarts: () => option,
                    csv: () => [['Period', ...shownCharted.map((r) => r.label)], ...periods.map((p) => [p.label ?? p.key, ...shownCharted.map((r) => val(r.values[p.key]) ?? '')])].map((row) => row.map((x) => /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x)).join(',')).join('\r\n'),
                    source: 'Data: SEC filings',
                  })}>
                    <ImageDown />
                  </Button>
                </Hint>
                <Hint label="Remove all rows from the chart">
                  <Button size="icon" variant="ghost" aria-label="Clear the chart" onClick={() => setPref('ui2', `${mode}_rows_${statement}`, '-')}>
                    <X />
                  </Button>
                </Hint>
              </div>
            </div>
            <div className="pt-2">{option && shownCharted.length ? <EChart option={option} hoverTip className="h-[160px] sm:h-[240px]" /> : <div className="flex h-[160px] sm:h-[240px] items-center justify-center text-muted-foreground">All lines hidden: click a name above to show it.</div>}</div>
          </div>
        )}

        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2 text-xs text-muted-foreground">
          <span>{caption}</span>
          <span className="sm:hidden">← Swipe for older periods</span>
          {charted.length === 0 && <span className="max-sm:hidden">Click the chart button of a row to draw it.</span>}
        </div>
        <div ref={newest ? undefined : scrollToNewest} className="max-h-[calc(100vh-9rem)] overflow-auto border-t outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" tabIndex={0} role="region" aria-label="Table (scrolls sideways and down)" onMouseOver={overCell} onMouseMove={moveTip} onMouseLeave={() => setTip(null)} onClick={clickCell}>
          <h2 className="sr-only">{fin ? (data.statements[statement] ?? 'Financial statements') : 'Ratios'}, {period === 'FY' ? 'per year' : 'per quarter'}</h2>
          <table className="tbl fin sticky-first sticky-head edge">
            <thead>
              <tr>
                <th className="max-w-[40vw] sm:max-w-none sm:min-w-56">{period === 'FY' ? 'Fiscal year' : period === 'TTM' ? '12 months to' : 'Fiscal quarter'}</th>
                <th className="w-8 px-0! sm:w-9" />
                {sparkCol && <th className="w-16 text-center! text-[11px] font-normal text-muted-foreground">Trend</th>}
                {cols.map((p) => (
                  <th key={p.key} className="font-semibold text-foreground">{p.label}</th>
                ))}
              </tr>
              <tr className="ends">
                <th className="max-w-[40vw] font-normal sm:max-w-none">Period ending</th>
                <th className="px-0!" />
                {sparkCol && <th className="px-1!" />}
                {cols.map((p) => (
                  <th key={p.key} className="font-normal">{shortDay(p.end)}</th>
                ))}
              </tr>
            </thead>
            <tbody onFocus={rowFocus} onKeyDown={(e) => rowKeys(e, (row) => row.dataset.row && toggleRow(row.dataset.row))}>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={spanCols} className="text-muted-foreground">
                    No numbers for this statement.
                  </td>
                </tr>
              )}
              {rows.map((r, ri) => {
                const on = charted.some((x) => x.key === r.key)
                const margin = !commonSize && statement !== 'balance' && MARGIN_OF[r.key] && revenue
                return (
                  <Fragment key={r.key}>
                    {!fin && r.group && r.group !== rows[ri - 1]?.group && (
                      <tr>
                        <td colSpan={spanCols} className="bg-panel pt-3! text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                          {r.group}
                        </td>
                      </tr>
                    )}
                    <tr data-row={r.key} tabIndex={ri === 0 ? 0 : -1} aria-label={`${r.label}: Enter to ${on ? 'remove it from' : 'draw it in'} the chart`} className={cn(r.bold && 'subtotal font-semibold', on && 'charted')}>
                      <td className="max-w-[40vw] sm:max-w-none"><div className="truncate" title={r.label}>{TERM_OF[r.key] ? <Term k={TERM_OF[r.key]}>{r.label}</Term> : r.label}</div></td>
                      <td className="px-0!">
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={on ? `Remove ${r.label} from the chart` : `Show ${r.label} in the chart`}
                          aria-pressed={on}
                          title={on ? 'Remove from the chart' : 'Show in the chart'}
                          onClick={() => toggleRow(r.key)}
                          className={cn('inline-flex size-7 items-center justify-center rounded-md align-middle outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring', !on && 'text-muted-foreground/70 hover:text-foreground')}
                          style={on ? { color: colorOf(r.key) } : undefined}
                        >
                          <ChartColumn className="size-3.5" />
                        </button>
                      </td>
                      {sparkCol && (
                        <td className="px-1.5! py-0!">
                          <RowSpark values={periods.map((p) => (commonSize && r.fmt === 'usd' ? ratioVal(r, p) : val(r.values[p.key])))} color={on ? colorOf(r.key) : undefined} />
                        </td>
                      )}
                      {cols.map((p) => {
                        const cell = r.values[p.key]
                        const v = val(cell)
                        const derived = cell?.m && cell.m !== 'reported' && cell.m !== 'ttm'
                        return (
                          <td key={p.key} data-r={r.key} data-p={p.key} className={cn('cursor-pointer hover:bg-secondary/60', v === null ? 'text-muted-foreground' : derived && 'text-muted-foreground')}>
                            {cellText(r, p)}
                            {cell?.flag && <span className="ml-1 inline-block size-1.5 rounded-full bg-flag align-middle" />}
                          </td>
                        )
                      })}
                    </tr>
                    {extra && r.bold && r.fmt !== 'pct' && subRow(r.key + '_g', 'Growth', cols.map((p) => growth(data.periods, r, p)), true)}
                    {extra && margin && subRow(r.key + '_m', MARGIN_OF[r.key], cols.map((p) => { const n = val(r.values[p.key]); const d = val(revenue.values[p.key]); return n !== null && d !== null && d > 0 ? n / d : null }), false)}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </Card>}

      {!flowView && fin && statement === 'income' && allRows.some((r) => r.key === 'ffo') && (
        <ReitBridge allRows={allRows} periods={cols.slice(-5)} unit={unit} />
      )}

      {!flowView && <p className="text-xs text-muted-foreground">
        {fin ? (
          <>
            Bold lines are totals. ↑ / ↓ move between rows, Enter draws a row in the chart. Hover a number to see its source, or click it to open the SEC filing and copy the XBRL tag. Grey numbers are calculated (for example Q4 = full year minus 9 months).{' '}
            <span className="inline-block size-1.5 rounded-full bg-flag align-middle" /> marks a value that did not pass a consistency check.
          </>
        ) : (
          'Enter or the chart button draws a row. Growth compares with the same period one year earlier. Returns use average equity, assets and invested capital.'
        )}
      </p>}

      <div ref={tipBox} className={cn('pointer-events-none fixed z-50 max-w-xs rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg', (!tip || pinned) && 'hidden')}>
        {tip && (
          <>
            <div className="font-semibold">
              {tip.row.label} · {tip.p.label} <span className="font-normal text-muted-foreground">(ends {day(tip.p.end)})</span>
            </div>
            {tip.cell?.flag && <div className="text-flag">{tip.cell.flag}</div>}
            {tip.g !== null && <div>{pctSigned(tip.g, 1)} vs. a year earlier</div>}
            {tip.cell?.src && <div className="break-all">Source: {tip.cell.src}</div>}
            {tip.cell?.m && <div className="text-muted-foreground">{METHOD_TEXT[tip.cell.m.split('+')[0]] ?? tip.cell.m}</div>}
            {tip.cell?.orig !== undefined && <div className="text-muted-foreground">Originally reported: {fmt(tip.cell.orig, tip.row.fmt)} (restated later)</div>}
            {tip.cell?.filed && <div className="text-muted-foreground">Filed {tip.cell.filed}</div>}
            {(tip.cell?.accn || tip.cell?.src) && (
              <div className="mt-1 text-[11px] text-primary">
                {tip.cell?.m && tip.cell.m !== 'reported' ? 'Click cell for formula breakdown' : 'Click cell for SEC filing & tag'}
              </div>
            )}
          </>
        )}
      </div>

      {pinned && (() => {
        const pt = pinned.tip
        const ref = pt.cell?.accn ? data.filings?.[pt.cell.accn] : undefined
        const filingUrl = ref?.url
        return (
          <div
            ref={pinnedRef}
            role="dialog"
            aria-label={`${pt.row.label} ${pt.p.label} source details`}
            className="fixed z-50 w-76 max-w-[calc(100vw-20px)] rounded-xl border bg-popover p-3 text-xs shadow-xl"
            style={{ left: pinned.x, top: pinned.y }}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold">{pt.row.label} · {pt.p.label}</div>
                <div className="text-muted-foreground">Period ending {day(pt.p.end)} · {fmt(val(pt.cell), pt.row.fmt, { unit })}</div>
              </div>
              <button type="button" aria-label="Close source details" onClick={() => setPinned(null)} className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground">
                <X className="size-3.5" />
              </button>
            </div>
            {pt.cell?.flag && <div className="mt-1.5 text-flag">{pt.cell.flag}</div>}
            {pt.g !== null && <div className="mt-1.5">{pctSigned(pt.g, 1)} vs. a year earlier</div>}
            {pt.cell?.src && (
              <div className="mt-2 rounded-md bg-secondary/70 px-2 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] break-all">{pt.cell.src}</span>
                  <button
                    type="button"
                    aria-label={pt.cell?.m && pt.cell.m !== 'reported' ? 'Copy formula' : 'Copy XBRL tag'}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(pt.cell!.src!)
                        toast(pt.cell?.m && pt.cell.m !== 'reported' ? 'Formula copied' : 'XBRL tag copied')
                      } catch {
                        toast('Could not copy')
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-card"
                  >
                    <Copy className="size-3" /> Copy
                  </button>
                </div>
              </div>
            )}
            {(() => {
              const trail = buildAuditTrail(pt.row, pt.cell, pt.p, allRows, data.periods, unit)
              if (!trail.length) return null
              return (
                <div className="mt-2 space-y-1 rounded-md border bg-panel/60 px-2.5 py-2 text-[11.5px]">
                  <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">How it&apos;s calculated</div>
                  {trail.map((ln, idx) => (
                    <div key={idx} className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-muted-foreground">{ln.op ? `${ln.op} ` : ''}{ln.label}</span>
                      <span className="num shrink-0 font-medium">{ln.val}</span>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-3 border-t pt-1 font-semibold">
                    <span>= {pt.row.label}</span>
                    <span className="num">{fmt(val(pt.cell), pt.row.fmt, { unit })}</span>
                  </div>
                </div>
              )
            })()}
            {pt.cell?.m && <div className="mt-1.5 text-muted-foreground">{METHOD_TEXT[pt.cell.m.split('+')[0]] ?? pt.cell.m}</div>}
            {pt.cell?.orig !== undefined && <div className="mt-1 text-muted-foreground">Originally reported: {fmt(pt.cell.orig, pt.row.fmt)} (restated later)</div>}
            {(pt.cell?.filed || ref?.filed) && <div className="mt-1 text-muted-foreground">Filed {day(pt.cell?.filed || ref?.filed)}</div>}
            {filingUrl && (
              <a
                href={filingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                Open in SEC filing{ref?.form ? ` (${ref.form})` : ''} <ExternalLink className="size-3.5" />
              </a>
            )}
          </div>
        )
      })()}
    </>
  )
}

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "Sep 27, '25": the period-end row under the fiscal labels (narrow enough for quarterly columns). */
export function shortDay(d: string | null | undefined) {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return '–'
  return `${MONTH[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ’${d.slice(2, 4)}`
}
/** "late September": when the fiscal year ends, from the year-end periods (blueprint §4.1 units line). */
export function fiscalYearEnd(periods: Period[]) {
  const ends = periods.filter((p) => p.fq === 4 || p.fq === null || p.fq === undefined || /^FY/.test(p.label)).map((p) => p.end).filter(Boolean)
  const e = ends[ends.length - 1]
  if (!e) return null
  const dd = +e.slice(8, 10)
  const m = +e.slice(5, 7) - 1
  // a 52/53-week year ending in the first days of a month really ends "late" in the month before
  if (dd <= 7) return `late ${MONTH_LONG[(m + 11) % 12]}`
  return `${dd >= 21 ? 'late' : dd >= 11 ? 'mid' : 'early'} ${MONTH_LONG[m]}`
}
function RowSpark({ values, color }: { values: (number | null)[]; color?: string }) {
  const pts = values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null && Number.isFinite(x.v))
  if (pts.length < 2) return <span className="inline-block h-[18px] w-14" aria-hidden />
  const W = 56
  const H = 18
  const pad = 2
  const min = Math.min(...pts.map((p) => p.v))
  const max = Math.max(...pts.map((p) => p.v))
  const span = max - min || 1
  const n = Math.max(1, values.length - 1)
  const xOf = (i: number) => pad + (i / n) * (W - pad * 2)
  const yOf = (v: number) => H - pad - ((v - min) / span) * (H - pad * 2)
  const d = pts.map((p, k) => `${k === 0 ? 'M' : 'L'}${xOf(p.i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ')
  const zeroY = min < 0 && max > 0 ? yOf(0) : null
  const last = pts[pts.length - 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden className={cn('inline-block align-middle', !color && 'text-primary/75')}>
      {zeroY !== null && <line x1={pad} x2={W - pad} y1={zeroY} y2={zeroY} stroke="currentColor" strokeOpacity={0.25} strokeDasharray="2 2" strokeWidth={1} />}
      <path d={d} fill="none" stroke={color ?? 'currentColor'} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={xOf(last.i)} cy={yOf(last.v)} r={1.8} fill={color ?? 'currentColor'} />
    </svg>
  )
}

/** The legend's growth figure for a charted row: CAGR over the shown span (a margin or ratio: the change in points). */
function cagr(r: Row, periods: Period[], period: string): { text: string } | null {
  const vs = periods.map((p) => val(r.values[p.key]))
  const i = vs.findIndex((v) => v !== null)
  const j = vs.length - 1 - [...vs].reverse().findIndex((v) => v !== null)
  if (i < 0 || j <= i) return null
  const a = vs[i] as number
  const b = vs[j] as number
  const years = period === 'FY' ? j - i : (j - i) / 4
  if (years < 1) return null
  const span = `${Math.round(years)}Y`
  if (r.fmt === 'pct') return { text: `${b - a >= 0 ? '+' : '−'}${Math.abs((b - a) * 100).toFixed(1)} pp ${span}` }
  if (a <= 0 || b <= 0) return null
  const g = (b / a) ** (1 / years) - 1
  return { text: `CAGR ${pctSigned(g, 1)} ${span}` }
}

type AuditLine = { op: string; label: string; val: string }

/** Build a human-readable formula breakdown for derived statement / ratio cells. */
function buildAuditTrail(row: Row, cell: Cell, p: Period, allRows: Row[], allPeriods: Period[], unit: Unit): AuditLine[] {
  if (!cell) return []
  const m = (cell.m || '').split('+')[0]
  if (m === 'reported' || !m) return []
  const byKey = new Map(allRows.map((r) => [r.key, r]))
  const out: AuditLine[] = []
  // Period derivation: TTM = sum of last 4 quarters, or Q4 = FY - (Q1+Q2+Q3)
  if (m === 'ttm' && row.fmt !== 'pct') {
    const idx = allPeriods.findIndex((x) => x.key === p.key)
    if (idx >= 3) {
      const qs = allPeriods.slice(idx - 3, idx + 1)
      const qVals = qs.map((q) => val(row.values[q.key]))
      if (qVals.every((x) => x !== null)) {
        return qs.map((q, i) => ({ op: i === 0 ? '' : '+', label: q.label, val: fmt(qVals[i], row.fmt, { unit }) }))
      }
    }
    return []
  }
  if (m === 'derived' && cell.src) {
    const expr = cell.src.replace(/\s*\([^)]*\)\s*$/, '').trim()
    // Match terms separated by +, -, or /
    const tokens = expr.match(/(?:^|[+\-/])\s*[a-z0-9_]+\??/gi)
    if (tokens && tokens.length >= 2) {
      for (const raw of tokens) {
        const tm = raw.trim().match(/^([+\-/]?)\s*([a-z0-9_]+)\??$/i)
        if (!tm) continue
        const op = tm[1] === '-' ? '−' : tm[1] === '/' ? '÷' : tm[1]
        const key = tm[2]
        const refRow = byKey.get(key)
        const v = refRow ? val(refRow.values[p.key]) : null
        if (refRow && v !== null) {
          out.push({ op: out.length === 0 && op === '+' ? '' : op, label: refRow.label, val: fmt(v, refRow.fmt, { unit }) })
        }
      }
    }
  }
  return out
}

/** Explicit REIT FFO & estimated AFFO reconciliation bridge. */
function ReitBridge({ allRows, periods, unit }: { allRows: Row[]; periods: Period[]; unit: Unit }) {
  const byKey = useMemo(() => new Map(allRows.map((r) => [r.key, r])), [allRows])
  const vAt = (k: string, pk: string) => val(byKey.get(k)?.values[pk])
  if (!periods.length) return null
  const upkeep = (pk: string) => {
    const ci = vAt('capital_improvements', pk)
    const ti = vAt('tenant_improvements', pk)
    if (ci !== null || ti !== null) return (ci ?? 0) + (ti ?? 0)
    return vAt('capex', pk)
  }
  const ffoVal = (pk: string) => vAt('ffo', pk)
  const affoVal = (pk: string) => {
    const f = ffoVal(pk)
    const c = upkeep(pk)
    return f === null ? null : c === null ? f : f - c
  }
  const moneyRow = (label: string, fn: (pk: string) => number | null, bold?: boolean, signPrefix?: string) => (
    <tr className={cn(bold && 'subtotal font-semibold')}>
      <td className={cn(!bold && 'pl-5! text-muted-foreground')}>{label}</td>
      {periods.map((p) => {
        const x = fn(p.key)
        return <td key={p.key}>{x === null ? '–' : `${signPrefix && x > 0 ? signPrefix : ''}${fmt(x, 'usd', { unit })}`}</td>
      })}
    </tr>
  )
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="border-b px-4 py-2.5">
        <h2 className="text-[15px] font-semibold">REIT FFO &amp; AFFO reconciliation</h2>
        <p className="text-xs text-muted-foreground">NAREIT-style bridge from GAAP Net Income to Funds from Operations (FFO) and estimated Adjusted FFO (less recurring upkeep CapEx).</p>
      </div>
      <div className="overflow-x-auto">
        <table className="tbl fin sticky-first">
          <thead>
            <tr>
              <th className="sm:min-w-56">Line item</th>
              {periods.map((p) => <th key={p.key}>{p.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {moneyRow('Net Income', (pk) => vAt('net_income', pk))}
            {moneyRow('+ Depreciation & Amortization', (pk) => vAt('d_and_a', pk))}
            {moneyRow('− Gains on Sale of Real Estate', (pk) => (vAt('real_estate_gains', pk) === null ? null : -(vAt('real_estate_gains', pk) as number)))}
            {moneyRow('+ Real Estate Impairments', (pk) => vAt('real_estate_impairment', pk))}
            {moneyRow('= FFO', ffoVal, true)}
            {moneyRow('− Recurring Upkeep CapEx', (pk) => (upkeep(pk) === null ? null : -(upkeep(pk) as number)))}
            {moneyRow('= Estimated AFFO', affoVal, true)}
            <tr>
              <td className="pl-5! text-muted-foreground">AFFO / diluted share</td>
              {periods.map((p) => {
                const a = affoVal(p.key)
                const sh = vAt('shares_diluted', p.key)
                return <td key={p.key}>{a !== null && sh && sh > 0 ? fmt(a / sh, 'usdps') : '–'}</td>
              })}
            </tr>
            <tr>
              <td className="pl-5! text-muted-foreground">Dividends / AFFO payout</td>
              {periods.map((p) => {
                const a = affoVal(p.key)
                const dv = vAt('dividends_paid', p.key)
                return <td key={p.key}>{a !== null && a > 0 && dv !== null ? fmt(dv / a, 'pct') : '–'}</td>
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  )
}
