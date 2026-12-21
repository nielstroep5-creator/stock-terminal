import { useQueries, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Check, Copy, Loader2, Pencil } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { BAR_FIT, EChart, STRIPES, baseOption, hoveredSeries, useChartColors } from '@/components/chart/EChart'
import type { ChartOption, echarts } from '@/components/chart/EChart'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Bone } from '@/components/app/Skeleton'
import { IconToggle } from '@/components/ui/toggle'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { fmt } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { useToast } from '@/lib/toast'
import { copyRows, cn } from '@/lib/utils'
import { scrollToNewest } from '@/pages/stock/Financials'
import { HowToRead } from '@/components/app/bits'
import { SHAPES, applyOp, csvLine, numberColor, readFormula, readOpt } from './state'
import type { Chart, ChartType, Field } from './state'
import { Input } from '@/components/ui/input'
import { ScrollRow } from '@/components/app/ScrollRow'

// [calendar-quarter date, value, fiscal label, warning, period end date]
type Pt = [string, number | null, string, string | null | undefined, string | undefined]
type EstYear = { fy: number; est: boolean; revenue?: number | null; eps?: number | null; revenue_growth?: number | null; eps_growth?: number | null }
type Cell = { v: number | null; fiscal: string; end?: string; flag?: string | null; est: boolean; partial?: boolean; g?: number | null }
export type Exporter = {
  title: string; png: () => Promise<string | null>; csv: () => string; rows?: () => (string | number | null)[][]
  /** the Export chart dialog: the option on screen and the legend drawn above it */
  option?: () => ChartOption | null; legend?: () => { name: string; color: string }[]
}
/** The Export chart dialog's input for a Compare chart: its title, the companies as the subtitle, the legend. */
export function exportSpec(ex: Exporter, tickers: string[], source?: string): ExportSpec {
  return { title: ex.title, subtitle: tickers.join(' · '), name: `Compare ${ex.title}`, legend: ex.legend?.(), echarts: ex.option, csv: ex.csv, source }
}
/** A company in the legend above the chart: shown or hidden (the eye), with its colour. */
export type LegendItem = { t: string; color: string; hidden: boolean }

/* Numbers that have analyst estimates for the coming fiscal years: how to read them from /api/estimates_annual. */
const EST_FIELDS: Record<string, (a: EstYear) => number | null | undefined> = {
  'item:revenue': (a) => a.revenue, 'item:eps_diluted': (a) => a.eps, 'metric:revenue_yoy': (a) => a.revenue_growth, 'metric:eps_diluted_yoy': (a) => a.eps_growth,
}
/** Can the Estimates switch do anything for these numbers and this period? */
export const hasEstimates = (keys: string[], period: string, cal: boolean) => period === 'FY' && !cal && keys.some((k) => !!EST_FIELDS[k])
const EST_GROWTH: Record<string, 'revenue_growth' | 'eps_growth'> = { 'item:revenue': 'revenue_growth', 'item:eps_diluted': 'eps_growth' }
/* The slot of a period on the x-axis. Annual: the calendar year in which the fiscal year ENDS (Apple's year to
   Sep 2026 and Nvidia's year to Jan 2026 are both 2026; a 52/53-week year ending in the first days of January
   belongs to the year before). Quarterly / TTM: the calendar quarter. */
function slotOf(p: Pt, period: string) {
  if (period === 'FY') {
    const end = p[4] || p[0]
    const y = +end.slice(0, 4)
    return String(end.slice(5) <= '01-07' ? y - 1 : y)
  }
  return `${p[0].slice(0, 4)} Q${Math.ceil(+p[0].slice(5, 7) / 3)}`
}
const prevSlot = (k: string, period: string) => (period === 'FY' ? String(+k - 1) : `${+k.slice(0, 4) - 1}${k.slice(4)}`)
const longDate = (d?: string) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const signed = (v: number) => (v > 0 ? '+' : '') + fmt(v, 'pct')
const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;')
/* change of a percentage (a margin) over the years shown: in percentage points, not as growth */
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2 }
const signedPp = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)} pp`
/* one chart with several numbers: number 1 solid, 2 dashed, 3 dotted, 4 dash-dot (with the shapes of the points) */
const LINE_TYPES: (string | number[])[] = ['solid', 'dashed', 'dotted', [8, 3, 2, 3]]
const DASH_SVG = [undefined, '5 3', '1.5 3', '6 2 1.5 2']
/** Short axis labels: 600B not 600.0B, 40% not 40.0%, $2.5 not $2.50. */
/** The next round axis limit at or above x: 1 or 2 times a power of ten (100%, 200%, 1,000%, ...). */
function roundUp(x: number) {
  const p = 10 ** Math.floor(Math.log10(x))
  return ([1, 2, 10].find((m) => m * p >= x - 1e-12) ?? 10) * p
}

function axisFmt(x: number, unit: string) {
  const a = Math.abs(x)
  const sign = x < 0 ? '−' : ''
  const trim = (v: number, d = 2) => String(+v.toFixed(d))
  if (unit === 'usd' || unit === 'shares' || unit === 'num' || unit === 'idx') {
    if (a >= 1e12) return sign + trim(a / 1e12) + 'T'
    if (a >= 1e9) return sign + trim(a / 1e9) + 'B'
    if (a >= 1e6) return sign + trim(a / 1e6) + 'M'
    if (a >= 1e4) return sign + trim(a / 1e3) + 'K'
    return sign + trim(a)
  }
  if (unit === 'pct') return sign + (a >= 10 ? Math.round(a * 100).toLocaleString('en-US') : trim(a * 100, 1)) + '%'
  if (unit === 'x') return sign + trim(a, 1) + 'x'
  if (unit === 'usdps') return sign + '$' + trim(a)
  return sign + trim(a)
}
type Span = { total: number; cagr: number | null; pp?: boolean; avg?: number }

function Shape({ i, color }: { i: number; color: string }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0" style={{ fill: color }}>
      {i === 0 ? <circle cx="6" cy="6" r="5" /> : i === 1 ? <path d="M6 0.5 11.5 6 6 11.5 0.5 6z" /> : i === 2 ? <path d="M6 1 11.5 11H0.5z" /> : <rect x="1.5" y="1.5" width="9" height="9" rx="1" />}
    </svg>
  )
}
export { Shape }

/** True on phone-width screens (below Tailwind's `sm`, 640px). */
function usePhone() {
  const q = '(max-width: 639px)'
  const [on, setOn] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const f = () => setOn(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  return on
}

/** The year slider under the chart: a dot per year, two handles. Drag a handle or the coloured part, click a
    year, or use the arrow keys on a handle (Home / End jump to the first / last year). Until you move the start
    it is the first year every company has. */
function YearSlider({ years, estYears, from, to, lockFrom, onChange }: { years: number[]; estYears: Set<number>; from: number; to: number; lockFrom: boolean; onChange: (r: { from: string; to: string }) => void }) {
  const n = years.length
  const track = useRef<HTMLDivElement>(null)
  const [live, setLive] = useState<[number, number] | null>(null)
  const phone = usePhone()
  const a0 = Math.max(0, years.indexOf(from))
  const b0 = Math.max(a0, years.indexOf(to) < 0 ? n - 1 : years.indexOf(to))
  const [a, b] = live ?? [a0, b0]
  if (n < 2) return null
  const pos = (i: number) => (i / (n - 1)) * 100
  const step = Math.max(1, Math.ceil(n / 9))
  // Phones (< 640px) label only the first, middle and last year, so the labels never run into each other
  const mid = Math.round((n - 1) / 2)
  const labelled = (i: number) => (phone ? i === 0 || i === n - 1 || (i === mid && n > 4) : i === n - 1 || (i % step === 0 && n - 1 - i >= step * 0.6))
  const commit = (x: number, y: number, fromSet: boolean) => onChange({ from: fromSet ? String(years[x]) : '', to: y < n - 1 ? String(years[y]) : '' })
  const at = (clientX: number) => {
    const r = track.current!.getBoundingClientRect()
    return Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (n - 1))
  }
  const drag = (e: React.PointerEvent, what: 'a' | 'b' | 'w') => {
    e.preventDefault()
    e.stopPropagation()
    const start = at(e.clientX)
    let cur: [number, number] = [a0, b0]
    const move = (ev: PointerEvent) => {
      const i = at(ev.clientX)
      if (what === 'a') cur = [Math.min(i, b0), b0]
      else if (what === 'b') cur = [a0, Math.max(i, a0)]
      else { const d = Math.max(-a0, Math.min(n - 1 - b0, i - start)); cur = [a0 + d, b0 + d] }
      setLive(cur)
    }
    const up = () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      setLive(null)
      if (cur[0] !== a0 || cur[1] !== b0) commit(cur[0], cur[1], what === 'b' ? lockFrom : true)
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }
  const key = (e: React.KeyboardEvent, h: 'a' | 'b') => {
    const d = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'Home' ? -n : e.key === 'End' ? n : 0
    if (!d) return
    e.preventDefault()
    if (h === 'a') commit(Math.max(0, Math.min(b0, a0 + d)), b0, true)
    else commit(a0, Math.min(n - 1, Math.max(a0, b0 + d)), lockFrom)
  }
  const handle = 'absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border-[3px] border-primary bg-card shadow outline-none focus-visible:ring-2 focus-visible:ring-ring'
  const label = (y: number) => `${y}${estYears.has(y) ? ' (estimate)' : ''}`
  return (
    <div className="min-w-0 flex-1 px-3 pt-2 pb-1 select-none">
      <div
        ref={track} className="relative h-4 cursor-pointer"
        onPointerDown={(e) => {
          const i = at(e.clientX)
          if (Math.abs(i - a0) <= Math.abs(i - b0) && i <= b0) commit(i, b0, true)
          else commit(a0, Math.max(i, a0), lockFrom)
        }}
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border" />
        <div className="absolute top-1/2 h-1 -translate-y-1/2 cursor-grab rounded-full bg-primary" style={{ left: `${pos(a)}%`, width: `${pos(b) - pos(a)}%` }} onPointerDown={(e) => drag(e, 'w')} />
        {years.map((y, i) => (
          <span key={y} className={cn('pointer-events-none absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full', i >= a && i <= b ? 'bg-primary-foreground/80' : 'bg-muted-foreground/50')} style={{ left: `${pos(i)}%` }} />
        ))}
        <button type="button" role="slider" aria-label="First year" aria-valuemin={years[0]} aria-valuemax={years[b]} aria-valuenow={years[a]} aria-valuetext={label(years[a])} title={`Start: ${years[a]}`} className={handle} style={{ left: `${pos(a)}%` }} onPointerDown={(e) => drag(e, 'a')} onKeyDown={(e) => key(e, 'a')} />
        <button type="button" role="slider" aria-label="Last year" aria-valuemin={years[a]} aria-valuemax={years[n - 1]} aria-valuenow={years[b]} aria-valuetext={label(years[b])} title={`End: ${years[b]}`} className={handle} style={{ left: `${pos(b)}%` }} onPointerDown={(e) => drag(e, 'b')} onKeyDown={(e) => key(e, 'b')} />
      </div>
      <div className="num relative mt-1 h-4 text-[11px] text-muted-foreground">
        {years.map((y, i) => (labelled(i) ? <span key={y} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${pos(i)}%` }}>{y}{estYears.has(y) ? ' (E)' : ''}</span> : null))}
      </div>
    </div>
  )
}

/** The chart picture with its title and legend drawn on top (the page shows them as part of the page). */
async function withLegend(url: string, title: string, items: { name: string; color: string }[], bg: string, text: string, muted: string) {
  const img = new Image()
  await new Promise((ok2, bad) => { img.onload = ok2; img.onerror = bad; img.src = url })
  const r = 2
  const W = img.width
  const pad = 16 * r
  const c0 = document.createElement('canvas').getContext('2d')!
  c0.font = `${12 * r}px Inter, system-ui, sans-serif`
  // lay the legend items out in rows that fit the width
  const rows: { name: string; color: string; x: number }[][] = [[]]
  let x = pad
  for (const it of items) {
    const w = 14 * r + c0.measureText(it.name).width + 18 * r
    if (x + w > W - pad && rows[rows.length - 1].length) { rows.push([]); x = pad }
    rows[rows.length - 1].push({ ...it, x })
    x += w
  }
  const head = pad + 18 * r + rows.length * 20 * r + 8 * r
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = img.height + head
  const g = cv.getContext('2d')!
  g.fillStyle = bg
  g.fillRect(0, 0, cv.width, cv.height)
  g.fillStyle = text
  g.font = `600 ${14 * r}px Inter, system-ui, sans-serif`
  g.textBaseline = 'middle'
  g.fillText(title, pad, pad + 6 * r)
  g.font = `${12 * r}px Inter, system-ui, sans-serif`
  rows.forEach((row, i) => {
    const y = pad + 18 * r + i * 20 * r + 10 * r
    for (const it of row) {
      g.fillStyle = it.color
      g.beginPath()
      g.arc(it.x + 5 * r, y, 5 * r, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = muted
      g.fillStyle = text
      g.fillText(it.name, it.x + 14 * r, y)
    }
  })
  g.drawImage(img, 0, head)
  return cv.toDataURL('image/png')
}

/** In a legend pill, by kind of number (blueprint §4.8):
    - dollars, per share, counts: latest · growth per year (CAGR)
    - multiples (P/E, EV/EBITDA, P/FCF): latest · change over the years shown, neutral (a lower multiple is not "bad")
    - percentages (margins, yields): latest · change in percentage points (never a CAGR of a margin)
    - Growth mode: the average growth rate. */
function PillStats({ l }: { l: { last: number | null; unit: string; span: Span | null } }) {
  const sp = l.span
  const tone = (v: number) => (v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-muted-foreground')
  return (
    <span className="num inline-flex items-center gap-1 text-muted-foreground">
      {l.last !== null && <span className="text-foreground">{fmt(l.last, l.unit)}</span>}
      {sp?.avg !== undefined ? (
        <Hint label="Average of the growth rates over the periods shown"><span className={tone(sp.avg)}>· avg {signed(sp.avg)}</span></Hint>
      ) : sp?.pp ? (
        <Hint label="Change in percentage points over the years shown"><span className={tone(sp.total)}>· {signedPp(sp.total)}</span></Hint>
      ) : sp && l.unit === 'x' ? (
        <Hint label="Change over the years shown"><span>· {signed(sp.total)}</span></Hint>
      ) : sp && sp.cagr !== null && l.unit !== 'idx' ? (
        <Hint label="Growth per year (CAGR) over the years shown"><span className={cn('font-semibold', tone(sp.cagr))}>· {signed(sp.cagr)}/yr</span></Hint>
      ) : sp ? (
        <Hint label="Change over the years shown"><span>· {signed(sp.total)}</span></Hint>
      ) : null}
    </span>
  )
}

/** Financial numbers: one series per company and number, side by side per year or per calendar quarter. Stacked
    (the default): a small chart per number, a company in its own colour in each. Combined: all numbers in one
    chart (numbers in different units get their own axis). Analyst estimates (annual only) are hatched bars and
    dashed lines. Pointing at a period shows every company and number of that period in one box.
    compact: the small version on Home (no layout switch, year slider, notes or table). */
export function FinChart({ chart, tickers, colors, fields, full, exporter, onChange, compact, legend, onToggle, noFin }: {
  chart: Chart; tickers: string[]; colors: string[]; fields: Field[]; full: boolean; exporter: MutableRefObject<Exporter | null>
  onChange: (c: Partial<Chart>, replace?: boolean) => void; compact?: boolean
  /** every company of the chart (also the hidden ones), for the legend above the chart */
  legend?: LegendItem[]; onToggle?: (t: string) => void
  /** companies without financial statements (ETFs, funds) */
  noFin?: Set<string>
}) {
  const c = useChartColors()
  const toast = useToast()
  const { settings, pref, setPref } = useSettings()
  const period = chart.p
  const mode = chart.m
  // annual: fiscal years by the year they end in, or calendar years (a setting; an old link with y= still wins)
  const cal = period === 'FY' && (chart.y || settings.compare_years) === 'cal'
  const per = cal ? 'TTM' : period
  // one request per company and number: adding a company loads only that company, the others come from memory
  // a cherry-picked series ("NVDA · Data Center") is loaded only for its own company
  const pairs = useMemo(() => fields.flatMap((fi, mi) => tickers.map((t, ti) => [fi.key, t, mi, ti] as const).filter(([, t]) => !fi.only || fi.only === t)), [fields, tickers])
  const at = useMemo(() => new Map(pairs.map(([, , mi, ti], i) => [`${mi}|${ti}`, i])), [pairs])
  const qc = useQueryClient()
  const one = (t: string, k: string) => qc.fetchQuery({ queryKey: ['compare-series-raw', t, k, per], queryFn: () => api.get<Record<string, Pt[]>>(`/api/series?tickers=${encodeURIComponent(t)}&field=${encodeURIComponent(k)}&period=${per}`).then((r) => r[t] ?? Object.values(r)[0] ?? []), staleTime: 300_000 })
  const data = useQueries({
    queries: pairs.map(([k, t]) => ({
      queryKey: ['compare-series', t, k, per],
      // a custom formula: both numbers of the same period combined (A ÷ B ...); a period one of them lacks stays empty
      queryFn: async (): Promise<Pt[]> => {
        const fx = readFormula(k)
        if (!fx) return one(t, k)
        const [a, b] = await Promise.all([one(t, fx.a), one(t, fx.b)])
        const bBy = new Map(b.map((p) => [p[0], p]))
        return a.map((p): Pt => { const q = bBy.get(p[0]); const v = q && ok(p[1]) && ok(q[1]) ? applyOp(fx.op, p[1], q[1]) : null; return [p[0], v, p[2], p[3] || q?.[3], p[4]] })
      },
      staleTime: 300_000,
    })),
  })
  const opts = useMemo(() => fields.map((_, i) => readOpt(chart.so[i])), [fields, chart.so])
  const estOn = chart.e && hasEstimates(fields.map((f) => f.key), period, cal)
  const est = useQueries({ queries: (estOn ? tickers : []).map((t) => ({ queryKey: ['compare-est', t], queryFn: () => api.get<Record<string, EstYear[]>>(`/api/estimates_annual?tickers=${encodeURIComponent(t)}`).then((r) => r[t] ?? []), staleTime: 300_000 })) })
  const loaded = data.every((d) => d.data !== undefined || d.isError) && est.every((e) => e.data !== undefined || e.isError)
  const stamp = data.map((d) => d.dataUpdatedAt).join() + est.map((e) => e.dataUpdatedAt).join()
  const box = useRef<HTMLDivElement>(null)
  const inst = useRef<echarts.ECharts | null>(null)
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? Math.min(900, Math.max(280, window.innerWidth - 48)) : 900))
  useEffect(() => {
    const el = box.current
    if (!el) return
    if (el.clientWidth > 0) setWidth(el.clientWidth)
    const ro = new ResizeObserver(([e]) => {
      setWidth(e.contentRect.width)
      inst.current?.resize()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const newest = pref('ui2', 'cmp_newest_first', false)
  // 2 to 4 numbers: a small chart per number under each other (default), or all in one chart
  const layout = pref('ui2', 'cmp_layout', 'stack') as 'stack' | 'one'

  const built = useMemo(() => {
    if (!loaded) return null
    // a series moved to the left or right axis: everything in one chart
    const anyAxis = opts.some((o) => o.axis !== 'auto')
    const stacked = layout === 'stack' && fields.length > 1 && !anyAxis
    const unitOf = (fi: Field) => (mode === 'value' ? fi.fmt : mode === 'growth' ? 'pct' : 'idx')
    // the y axes: a series set to Left / Right takes that axis; the others join the axis of their unit, else the next free one
    const axU: (string | undefined)[] = []
    const axisFor: number[] = []
    fields.forEach((fi, mi) => { const o = opts[mi]; if (o.axis !== 'auto') { const a = o.axis === 'L' ? 0 : 1; axisFor[mi] = a; axU[a] ??= unitOf(fi) } })
    fields.forEach((fi, mi) => {
      if (axisFor[mi] !== undefined) return
      const u = unitOf(fi)
      let a = axU.indexOf(u)
      if (a < 0) { a = 0; while (axU[a] !== undefined) a++; axU[a] = u }
      axisFor[mi] = a
    })
    const units = Array.from(axU, (u) => u ?? 'num')
    const estBy = Object.fromEntries(tickers.map((t, i) => [t, (estOn && est[i]?.data) || []]))
    const missing: { t: string; label: string }[] = []
    // per number and company: slot -> cell
    const maps = fields.map((fi, mi) => tickers.map((t, ti) => {
      const m = new Map<string, Cell>()
      const qi = at.get(`${mi}|${ti}`)
      if (qi === undefined) return m
      const pts = (data[qi]?.data ?? []) as Pt[]
      if (!pts.length && !opts[mi]?.hidden) missing.push({ t, label: fi.label })
      const quarterEnd = fi.key.startsWith('val:')
      const snapshot = fi.key.startsWith('est:')
      if (cal) {
        // calendar years: the trailing 12 months at each December quarter; the current year is the latest TTM (partial)
        for (const p of pts) {
          const y = p[0].slice(0, 4)
          const whole = p[0].slice(5, 7) === '12'
          const mon = new Date(p[0] + 'T00:00:00').toLocaleDateString('en-US', { month: 'short' })
          m.set(y, { v: p[1], fiscal: whole ? `Jan–Dec ${y} (${p[2]})` : `Jan–${mon} ${y}: partial, last 12 months (${p[2]})`, end: p[4], flag: p[3], est: false, partial: !whole })
        }
      } else for (const p of pts) {
        // P/E and the other valuation numbers are quarter-end values, analyst numbers daily snapshots: no fiscal period
        const fiscal = quarterEnd ? `quarter end ${longDate(p[0])}` : snapshot ? p[2] : p[2]
        m.set(slotOf(p, period), { v: p[1], fiscal, end: quarterEnd || snapshot ? undefined : p[4], flag: p[3], est: false })
      }
      const read = EST_FIELDS[fi.key]
      const list = estBy[t]
      const last = pts[pts.length - 1]
      if (read && last && list.length) {
        // estimate years go in the slots that follow from the last reported year (FY label -> slot offset)
        const off = +slotOf(last, 'FY') - +String(last[2]).replace(/\D/g, '')
        for (const a of list) {
          if (!a.est) continue
          const k = String(a.fy + off)
          const v = read(a)
          if (ok(v) && !m.has(k)) m.set(k, { v, fiscal: `FY${a.fy} (E)`, est: true, g: EST_GROWTH[fi.key] ? a[EST_GROWTH[fi.key]] : undefined })
        }
      }
      return m
    }))
    const allSlots = [...new Set(maps.flatMap((ms) => ms.flatMap((m) => [...m.keys()])))].sort()
    const yrs = [...new Set(allSlots.map((k) => +k.slice(0, 4)))].sort((x, y) => x - y)
    const estYears = new Set(yrs.filter((y) => allSlots.filter((k) => +k.slice(0, 4) === y).every((k) => maps.every((ms) => ms.every((m) => !m.get(k) || m.get(k)!.est)))))
    // start unlocked: the first year every company (with data) has
    const firsts = tickers.map((_, ti) => allSlots.find((k) => maps.some((ms) => ok(ms[ti].get(k)?.v)))).filter(Boolean).map((k) => +k!.slice(0, 4))
    const clamp = (y: number) => (yrs.length ? Math.min(yrs[yrs.length - 1], Math.max(yrs[0], y)) : y)
    const lastRep = [...yrs].reverse().find((y) => !estYears.has(y)) ?? yrs[yrs.length - 1]
    // "10y" (the readable range=10y): the last 10 reported years, however many years the data has
    const rel = /^(\d+)y$/.exec(chart.from)
    const yFrom = rel ? clamp(lastRep - +rel[1] + 1) : chart.from ? clamp(+chart.from) : firsts.length ? Math.max(...firsts) : yrs[0]
    const yTo = chart.to === 'rep' ? Math.max(yFrom, lastRep) : chart.to ? Math.max(yFrom, clamp(+chart.to)) : yrs[yrs.length - 1]
    const slots = allSlots.filter((k) => +k.slice(0, 4) >= yFrom && +k.slice(0, 4) <= yTo)
    const any = (k: string, f: (x: Cell) => boolean | undefined) => maps.some((ms) => ms.some((m) => { const x = m.get(k); return !!x && !!f(x) }))
    const label = (k: string) => (cal && any(k, (x) => x.partial) ? `${k} (partial)` : any(k, (x) => x.est) && !any(k, (x) => !x.est) ? `${k} (E)` : k)
    const multi = fields.length > 1
    let skipped = 0
    // how many series a company already has before this one: its 2nd, 3rd series get a lighter shade and another dash
    const seen: Record<string, number> = {}
    const lines = fields.flatMap((fi, mi) => tickers.map((t, ti) => {
      if ((fi.only && fi.only !== t) || opts[mi]?.hidden) return null
      const occ = (seen[t] = (seen[t] ?? -1) + 1)
      const m = maps[mi][ti]
      const base = slots.map((s) => m.get(s)).find((y) => y && ok(y.v) && y.v > 0)
      const vals = slots.map((k) => {
        const x = m.get(k)
        if (!x || !ok(x.v)) return null
        if (mode === 'growth') {
          if (x.est && ok(x.g)) return x.g // estimate: growth on the analysts' basis
          const p = m.get(prevSlot(k, period))
          if (p && ok(p.v) && p.v <= 0) skipped++
          return p && ok(p.v) && p.v > 0 ? x.v / p.v - 1 : null
        }
        if (mode === 'index') return base ? (x.v / (base.v as number)) * 100 : null
        return x.v
      })
      // total change and yearly growth over the years shown; for a percentage (a margin) the change in percentage
      // points; for growth rates their average (a growth rate of a growth rate means nothing)
      const idx = vals.map((v, i) => [v, i] as const).filter((x): x is readonly [number, number] => x[0] !== null)
      let span: Span | null = null
      const unit = unitOf(fi)
      if (mode === 'growth' && idx.length > 1) {
        span = { total: 0, cagr: null, avg: idx.reduce((s, x) => s + x[0], 0) / idx.length }
      } else if (idx.length > 1 && unit === 'pct') {
        span = { total: idx[idx.length - 1][0] - idx[0][0], cagr: null, pp: true }
      } else if (mode === 'value' && idx.length > 1 && idx[0][0] > 0 && idx[idx.length - 1][0] > 0) {
        const [a, i0] = idx[0]
        const [b, i1] = idx[idx.length - 1]
        const n = period === 'FY' ? +slots[i1] - +slots[i0] : (i1 - i0) / 4
        span = { total: b / a - 1, cagr: n > 0 ? Math.pow(b / a, 1 / n) - 1 : null }
      }
      const rep = idx.filter(([, i]) => !m.get(slots[i])?.est)
      const lastI = rep.length ? rep[rep.length - 1][1] : -1
      // a segment number already names its company ("AAPL: iPhone revenue")
      const own = fi.key.startsWith('seg:') && fi.label.startsWith(`${t}:`)
      const name = multi ? (own ? fi.label : `${t} · ${fi.label}`) : t
      const type: ChartType = chart.c[mi] ?? 'line'
      const kind: 'bar' | 'line' = type === 'bar' || type === 'stack' ? 'bar' : 'line'
      // an own colour (series popover) where the series is one company's
      const own1 = opts[mi]?.color && (tickers.length === 1 || !!fi.only) ? opts[mi].color! : null
      const color = own1 ?? numberColor(colors, c.series, ti, Math.min(occ, 3), stacked)
      const ref = opts[mi]?.ref
      const okVals = vals.filter(ok)
      const refV = ref === undefined || !okVals.length ? null : typeof ref === 'number' ? (unit === 'pct' ? ref / 100 : ref) : ref === 'avg' ? okVals.reduce((a, b) => a + b, 0) / okVals.length : median(okVals)
      return { name, t, fi, mi, ti, occ, type, kind, unit, axis: axisFor[mi], color, cells: slots.map((k) => m.get(k)), vals, span, last: lastI >= 0 ? (vals[lastI] as number) : null, ref: ref === undefined ? null : { kind: ref, v: refV } }
    }).filter((l): l is NonNullable<typeof l> => l !== null))
    // sizes that differ a lot in one number: say so and offer Indexed / Log scale
    let sizeHint: { big: string; small: string; times: number; label: string } | null = null
    if (mode === 'value' && !chart.ls && tickers.length > 1) {
      for (const fi of fields) {
        if (fi.fmt !== 'usd') continue
        const ls = lines.filter((l) => l.fi.key === fi.key && l.last !== null && l.last > 0)
        if (ls.length < 2) continue
        const hi = ls.reduce((a, b) => (b.last! > a.last! ? b : a))
        const lo = ls.reduce((a, b) => (b.last! < a.last! ? b : a))
        const times = hi.last! / lo.last!
        if (times >= 30 && (!sizeHint || times > sizeHint.times)) sizeHint = { big: hi.t, small: lo.t, times, label: fi.label }
      }
    }
    // growth from a tiny base (a quarter with almost no profit) can be +5,000% and flatten every other line: in
    // Growth mode each panel's axis stops at a sensible limit; the hover box still shows the real number
    const caps: Record<number, number> = {}
    const trimBounds: Record<number, { min: number; max: number }> = {}
    let capped = 0
    let trimmed = 0
    let suggestTrim = false
    const panels = new Set(lines.map((l) => (stacked ? l.mi : l.axis)))
    if (mode === 'growth' && !chart.trim) {
      for (const ax of panels) {
        const all = lines.filter((l) => (stacked ? l.mi : l.axis) === ax).flatMap((l) => l.vals.filter(ok)).map(Math.abs).sort((a, b) => a - b)
        if (all.length < 8) continue
        const p90 = all[Math.floor(all.length * 0.9)]
        // only real outliers: the limit is well above nine in ten values, and something goes far beyond it
        const lim = roundUp(Math.max(p90 * 3, 1))
        if (all[all.length - 1] < lim * 3) continue
        caps[ax] = lim
        capped += all.filter((v) => v > lim).length
      }
    } else if (chart.trim) {
      for (const ax of panels) {
        const all = lines.filter((l) => (stacked ? l.mi : l.axis) === ax).flatMap((l) => l.vals.filter(ok)).sort((a, b) => a - b)
        if (all.length < 6) continue
        const p10 = all[Math.floor(all.length * 0.1)]
        const p90 = all[Math.min(all.length - 1, Math.floor(all.length * 0.9))]
        const span = Math.max(p90 - p10, Math.abs(p90) * 0.15, 1e-6)
        let lo = p10 - span * 0.25
        const hi = p90 + span * 0.25
        if (all[0] >= 0) lo = Math.max(0, lo)
        if (all[all.length - 1] > hi || all[0] < lo) {
          trimBounds[ax] = { min: +lo.toPrecision(4), max: +hi.toPrecision(4) }
          trimmed += all.filter((v) => v > hi || v < lo).length
        }
      }
    } else {
      for (const ax of panels) {
        const all = lines.filter((l) => (stacked ? l.mi : l.axis) === ax).flatMap((l) => l.vals.filter(ok)).map(Math.abs).sort((a, b) => a - b)
        if (all.length >= 8) {
          const p90 = all[Math.floor(all.length * 0.9)]
          if (p90 > 0 && all[all.length - 1] > p90 * 4) suggestTrim = true
        }
      }
    }
    const autoTitle = fields.filter((_, i) => !opts[i]?.hidden).map((f) => f.label).join(' · ') + { FY: cal ? ' · calendar years (Jan–Dec)' : ' · fiscal years', Q: ' · quarterly', TTM: ' · trailing 12 months' }[period] + (mode === 'growth' ? ' · growth vs. a year earlier' : mode === 'index' ? ' · indexed (first year = 100)' : '') + (chart.ls ? ' · log scale' : '') + (chart.trim && trimmed > 0 ? ' · trimmed' : '')
    const title = chart.ti || autoTitle
    // periods that are analyst estimates only: a tinted "Estimates" zone
    const estIdx = slots.map((_, i) => i).filter((i) => lines.some((l) => l.cells[i]?.est) && lines.every((l) => !l.cells[i] || l.cells[i]!.est))
    return {
      autoTitle, estIdx,
      fields, stacked, mode, period, units, slots, yrs, estYears, yFrom, yTo, lastRep, label, lines, multi, title, missing, skipped, sizeHint, caps, capped, trimBounds, trimmed, suggestTrim,
      hasEst: lines.some((l) => l.cells.some((x) => x?.est)), flagged: lines.some((l) => l.cells.some((x, i) => x?.flag && l.vals[i] !== null)),
      quarterEnd: fields.some((f) => f.key.startsWith('val:') || f.key.startsWith('est:')),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, stamp, tickers, fields, colors, chart, cal, c, layout, estOn, opts, at])

  // while new numbers load, the chart that was there stays (a little faded) instead of going blank
  const kept = useRef<typeof built>(null)
  if (built) kept.current = built
  const model = built ?? kept.current
  const busy = !built && !!model

  const option = useMemo(() => {
    if (!model) return null
    const o = baseOption(c)
    const { slots, lines, units, stacked, fields: fs } = model
    const n = stacked ? fs.length : 1
    const plotW = Math.max(200, width - (width < 480 ? 56 : 140))
    const panelOf = (l: (typeof lines)[number]) => (stacked ? l.mi : l.axis)
    const series: Record<string, unknown>[] = []
    const byT: Record<string, number[]> = {}
    // the latest numbers of several lines in one chart: pushed apart by at least one label height
    // (echarts' own moveOverlap does not move labels of different lines, so 479.8B sat on 471.1B)
    const endShift = new Map<(typeof lines)[number], number>()
    const totalH = full ? window.innerHeight - 330 : compact ? (stacked ? (fs.length > 2 ? 480 : 380) : 260) : stacked ? 230 * fs.length : 420
    const plotH = (stacked ? totalH / n : totalH) - 60
    // log scale only where every value is above zero (a loss or a negative growth rate has no place on it)
    const logOk = (ax: number) => model.mode !== 'growth' && lines.filter((l) => panelOf(l) === ax).every((l) => l.vals.every((v) => v === null || v > 0))
    for (let ax = 0; ax < (stacked ? n : units.length); ax++) {
      const on = lines.filter((l) => panelOf(l) === ax && l.kind === 'line')
      const all = on.flatMap((l) => l.vals.filter((v): v is number => v !== null))
      if (on.length < 2 || !all.length) continue
      const tb = model.trimBounds[ax]
      const cap = model.caps[ax]
      const lo = tb ? tb.min : cap ? Math.min(0, ...all) : Math.min(0, ...all)
      const hi = tb ? tb.max : cap ? cap : Math.max(...all)
      const clampedY = (v: number) => Math.max(8, Math.min(plotH - 8, hi === lo ? plotH / 2 : ((hi - v) / (hi - lo)) * plotH))
      const ends = on
        .map((l) => { const v = [...l.vals].reverse().find((x) => x !== null); return [l, v === null || v === undefined ? null : clampedY(v)] as const })
        .filter((x): x is readonly [(typeof lines)[number], number] => x[1] !== null)
        .sort((a, b) => a[1] - b[1])
      const GAP = 24
      const pos = ends.map(([, y]) => y)
      for (let i = 1; i < pos.length; i++) {
        if (pos[i] < pos[i - 1] + GAP) pos[i] = pos[i - 1] + GAP
      }
      // Pull back up from bottom edge if spreading pushed the last pill below plotH
      const overflow = pos[pos.length - 1] - (plotH - 8)
      if (overflow > 0) {
        pos[pos.length - 1] -= overflow
        for (let i = pos.length - 2; i >= 0; i--) {
          if (pos[i] > pos[i + 1] - GAP) pos[i] = pos[i + 1] - GAP
        }
      }
      ends.forEach(([l, rawY], i) => {
        endShift.set(l, pos[i] - rawY)
      })
    }
    const pillsOut = width >= 480 && (stacked || units.length === 1) && chart.vl === 'auto'
    for (const l of lines) {
      const panel = lines.filter((x) => panelOf(x) === panelOf(l))
      const barsHere = panel.filter((x) => x.kind === 'bar').length
      const linesHere = panel.filter((x) => x.kind === 'line').length
      // numbers on every bar / point only when they fit: few periods and few series, else only the latest
      const room = l.kind === 'bar' ? slots.length * Math.max(barsHere, 1) <= plotW / 42 && barsHere <= 4 : slots.length <= plotW / 55 && linesHere <= 2 && !(barsHere && linesHere)
      const all = model.mode === 'index' && model.fields.length > 1 ? false : room
      const showAll = chart.vl === 'on' || (chart.vl === 'auto' && all)
      // a growth rate or other signed change: diverging bars around zero, the number with its sign
      const signedNum = model.mode === 'growth' || (l.unit === 'pct' && /_yoy$|cagr|growth|change/.test(fs[l.mi]?.key ?? ''))
      const diverge = signedNum && l.kind === 'bar' && barsHere === 1 && tickers.length === 1
      const pt = (i: number, onlyEst?: boolean) => {
        const x = l.cells[i]
        const v = l.vals[i]
        if (v === null || !x || (onlyEst !== undefined && x.est !== onlyEst)) return { value: null }
        const d: Record<string, unknown> = { value: chart.ls && v <= 0 ? null : v, cell: x, span: l.span }
        if (x.flag) Object.assign(d, { symbol: 'triangle', symbolSize: 9, itemStyle: { color: '#d97706', opacity: 1 } })
        if (l.kind === 'bar' && x.est) d.itemStyle = { color: l.color, opacity: 0.7, decal: STRIPES }
        else if (l.kind === 'bar' && x.partial) d.itemStyle = { color: l.color, opacity: 0.45 }
        // one bar series of growth rates: diverging bars around zero, up / down colour (colour-blind safe palette too)
        if (diverge && v !== null) d.itemStyle = { ...((d.itemStyle as object) ?? {}), color: v >= 0 ? c.up : c.down }
        return d
      }
      // dollar amounts in one scale per line with one decimal (89.1B next to 303.0B, not 89.10B)
      const top = Math.max(0, ...l.vals.map((v) => Math.abs(v ?? 0)))
      const scale: [number, string] | null = l.unit === 'usd' || l.unit === 'shares' ? (top >= 1e12 ? [1e12, 'T'] : top >= 1e9 ? [1e9, 'B'] : top >= 1e6 ? [1e6, 'M'] : null) : null
      const label = (v: number) => (signedNum ? signed(v) : scale ? (v / scale[0]).toFixed(Math.abs(v / scale[0]) >= 1000 ? 0 : 1) + scale[1] : fmt(v, l.unit))
      const lineType = stacked ? 'solid' : LINE_TYPES[l.occ] ?? 'solid'
      const base = {
        name: l.name, type: l.kind, ...(l.type === 'stack' ? { stack: `stk${l.axis}${stacked ? l.mi : ''}` } : {}), ...(l.type === 'area' ? { areaStyle: { color: l.color, opacity: 0.14 } } : {}), yAxisIndex: stacked ? l.mi : l.axis, xAxisIndex: stacked ? l.mi : 0, ...BAR_FIT, connectNulls: model.mode !== 'growth', z: l.kind === 'line' ? 5 : 2,
        // points only show where labels do, or on hover (a dot on every year made the lines busy)
        symbol: SHAPES[l.occ % SHAPES.length], symbolSize: slots.length < 60 ? 7 : 4, showSymbol: l.kind === 'line',
        emphasis: { focus: 'series', itemStyle: { opacity: 1 } }, blur: { itemStyle: { opacity: 0.18 }, lineStyle: { opacity: 0.18 }, label: { opacity: 0.25 } },
        lineStyle: { width: 2.5, type: lineType }, itemStyle: l.kind === 'line' ? { color: l.color, borderColor: c.card, borderWidth: 1.5, opacity: showAll ? 1 : 0 } : { color: l.color, borderRadius: l.type === 'stack' ? 0 : [2, 2, 0, 0] },
        label: { show: showAll, position: 'top', distance: 5, fontSize: 11, fontWeight: 600, color: c.text, textBorderColor: c.card, textBorderWidth: 2.5, opacity: 1, formatter: (p: { value: number | null; data: { hide?: boolean } }) => (p.value === null || p.value === undefined || p.data.hide ? '' : label(p.value)) },
        labelLayout: showAll ? { hideOverlap: true } : { moveOverlap: 'shiftY', hideOverlap: false },
      }
      const latest = (rows: Record<string, unknown>[]) => {
        if (showAll || chart.vl !== 'auto') return rows
        const i = rows.map((d) => d.value !== null && d.value !== undefined).lastIndexOf(true)
        // a bar's number sits centred on it; a line's ends at its last point so it never runs off the chart
        // a line ends in a pill in its own colour (blueprint §5 #8): right of the last point, or inside the plot when a
        // second y axis sits on the right (the pill would cover its ticks); pushed apart by endShift
        if (i >= 0) rows[i] = { ...rows[i], label: l.kind === 'bar' ? { show: barsHere <= 4 } : { show: true, ...(pillsOut ? { position: 'right', distance: 6, align: 'left' } : { align: 'right' }), offset: [pillsOut ? 0 : 4, endShift.get(l) ?? 0], backgroundColor: l.color, color: '#fff', textBorderWidth: 0, padding: [3, 6], borderRadius: 6, fontWeight: 700 }, itemStyle: { ...((rows[i].itemStyle as object) ?? {}), opacity: 1 } }
        return rows
      }
      const add = (s: Record<string, unknown>) => { (byT[l.t] ??= []).push(series.length); series.push(s) }
      // a reference line (series popover): the average or median of the periods shown, or a value of your own
      const refLine = l.ref && l.ref.v !== null ? { markLine: { silent: true, symbol: 'none', animation: false, lineStyle: { type: [5, 4], width: 1.5, color: l.color }, label: { position: 'insideStartTop', color: l.color, backgroundColor: c.card, borderColor: l.color, borderWidth: 1, borderRadius: 4, padding: [2, 5], fontSize: 11, fontWeight: 600, formatter: `${l.ref.kind === 'avg' ? 'Average' : l.ref.kind === 'med' ? 'Median' : 'Ref'} ${fmt(l.ref.v, l.unit)}` }, data: [{ yAxis: l.ref.v }] } } : {}
      // the estimate years: a tinted zone behind the first series of each chart
      const firstOfGrid = !series.some((x) => x.xAxisIndex === base.xAxisIndex)
      const zone = firstOfGrid && model.estIdx.length && lines.some((x) => (stacked ? x.mi === l.mi : true) && x.cells.some((y) => y?.est)) ? { markArea: { silent: true, itemStyle: { color: c.muted, opacity: 0.08 }, label: { show: true, position: 'insideTop', color: c.muted, fontSize: 11, fontWeight: 600, formatter: 'Estimates' }, data: [[{ xAxis: model.estIdx[0] - 0.5 }, { xAxis: model.estIdx[model.estIdx.length - 1] + 0.5 }]] } } : {}
      if (l.kind === 'bar') { add({ ...base, ...refLine, ...zone, data: latest(slots.map((_, i) => pt(i))) }); continue }
      // lines: the reported part solid, estimates as a dashed continuation from the last reported year
      add({ ...base, ...refLine, ...zone, data: latest(slots.map((_, i) => pt(i, false))) })
      if (l.cells.some((x) => x?.est)) {
        const lastRep = slots.reduce((a, _, i) => (l.cells[i] && !l.cells[i]!.est && l.vals[i] !== null ? i : a), -1)
        add({ ...base, lineStyle: { width: 2.5, type: 'dashed' }, itemStyle: { ...base.itemStyle, opacity: 1 }, showSymbol: true, data: slots.map((_, i) => (i === lastRep ? { ...pt(i), hide: true } : pt(i, true))) })
      }
    }
    const xData = slots.map(model.label)
    // stacked: one grid per number, the same years under each other; only the bottom one has year labels
    const unitOfMi = (mi: number) => lines.find((l) => l.mi === mi)?.unit ?? 'num'
    const hasBar = (ax: number) => lines.some((l) => panelOf(l) === ax && l.kind === 'bar')
    const band = 100 / n
    const grids = stacked
      ? fs.map((_, mi) => ({ left: 8, right: pillsOut ? 72 : width < 480 ? 12 : 24, top: `${mi * band + 6}%`, height: `${band - 13}%`, containLabel: true }))
      : [{ left: 8, right: units.length > 2 ? 72 : pillsOut ? 72 : width < 480 ? 12 : 24, top: 28, bottom: 8, containLabel: true }]
    const xAxes = stacked
      ? fs.map((_, mi) => ({ ...o.xAxis, gridIndex: mi, type: 'category', data: xData, boundaryGap: true, axisLabel: { ...o.xAxis.axisLabel, show: mi === n - 1 } }))
      : { ...o.xAxis, type: 'category', data: xData, boundaryGap: true }
    // bars always start at zero (a margin bar from 35% made 40% look three times 37%); lines may zoom in, except
    // dollar amounts in Value mode
    const yAxis = (ax: number, unit: string, extra: Record<string, unknown>) => {
      const log = chart.ls && logOk(ax)
      // a capped growth axis: ticks at half the limit, the low end at 0, -half or -limit
      const cap = model.caps[ax]
      const tb = model.trimBounds[ax]
      const lo = cap ? Math.min(0, ...lines.filter((l) => panelOf(l) === ax).flatMap((l) => l.vals.filter(ok))) : 0
      return {
        ...o.yAxis, ...extra, ...(cap ? { min: lo >= 0 ? 0 : lo >= -cap / 2 ? -cap / 2 : -cap, max: cap, interval: cap / 2 } : tb ? { min: tb.min, max: tb.max } : {}), ...(log ? { type: 'log', logBase: 10, scale: true } : { scale: !hasBar(ax) && (model.mode !== 'value' || unit !== 'usd') }),
        axisLabel: { color: c.muted, fontSize: 11, formatter: (x: number) => axisFmt(x, unit), hideOverlap: true },
      }
    }
    const yAxes = stacked
      ? fs.map((fi, mi) => yAxis(mi, unitOfMi(mi), { gridIndex: mi, name: fi.label, nameLocation: 'end', nameGap: 8, nameTextStyle: { align: 'left', color: c.text, fontWeight: 600, fontSize: 12 } }))
      : units.map((u, i) => yAxis(i, u, { position: i ? 'right' : 'left', offset: i > 1 ? 72 : 0, splitLine: i ? { show: false } : o.yAxis.splitLine, ...(units.length > 1 && model.lines.some((l) => l.axis === i) ? { name: model.lines.filter((l) => l.axis === i).map((l) => l.fi.label).filter((x, j, a) => a.indexOf(x) === j).join(', ').slice(0, 40), nameLocation: 'end', nameGap: 10, nameTextStyle: { color: c.muted, fontSize: 11, align: i ? 'right' : 'left' } } : {}) }))
    // pointing at a period: one box with every company (and number) of that period, highest first
    const tip = (i: number) => {
      const on = hoveredSeries()
      const groups = model.multi ? fs.map((fi, mi) => [fi.label, lines.filter((l) => l.mi === mi)] as const) : [['', lines] as const]
      const body = groups.map(([head, ls]) => {
        const rows = ls.filter((l) => l.vals[i] !== null && l.cells[i]).sort((a, b) => (b.vals[i] as number) - (a.vals[i] as number))
        if (!rows.length) return ''
        return (head ? `<div style="margin-top:6px;font-weight:600;color:${c.text}">${esc(head)}</div>` : '') + rows.map((l) => {
          const x = l.cells[i]!
          const me = on === l.name
          const when = x.est ? `${x.fiscal} · estimate` : `${x.fiscal}${x.end ? ` · to ${longDate(x.end)}` : ''}`
          return `<div style="display:flex;align-items:center;gap:8px;margin-top:3px;font-weight:${me ? 700 : 400}">`
            + `<span style="width:9px;height:9px;border-radius:50%;background:${l.color};flex:none"></span>`
            + `<span style="min-width:44px">${esc(l.t)}</span><span style="color:${c.muted};font-size:11px;flex:1">${esc(when)}</span>`
            + `<span style="margin-left:14px;font-weight:700">${fmt(l.vals[i], l.unit)}${x.est ? ' (E)' : ''}${x.flag ? ' <span style="color:#d97706">▲</span>' : ''}</span></div>`
            + (x.flag ? `<div style="color:#d97706;max-width:340px;white-space:normal;font-size:11px;margin-left:17px">${esc(x.flag)}</div>` : '')
        }).join('')
      }).join('')
      return body ? `<div style="color:${c.text};min-width:220px"><div style="font-weight:600">${esc(model.label(slots[i]))}</div>${body}</div>` : ''
    }
    return {
      option: {
        ...o,
        grid: grids,
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
        // title and legend are drawn into a saved picture separately (withLegend): on the page they are part of the page
        xAxis: xAxes,
        yAxis: yAxes,
        tooltip: {
          ...o.tooltip, trigger: 'axis', confine: true, axisPointer: { type: lines.some((l) => l.kind === 'bar') ? 'shadow' : 'line', ...o.tooltip.axisPointer },
          formatter: (ps: { dataIndex: number }[] | { dataIndex: number }) => { const p = Array.isArray(ps) ? ps[0] : ps; return p ? tip(p.dataIndex) : '' },
        },
        series,
      },
      byT,
    }
  }, [model, c, width, chart.vl, chart.ls, full, compact])
  const [editing, setEditing] = useState<string | null>(null)

  const pct = (l: { unit: string }) => l.unit === 'pct'
  const rows = (): (string | number | null)[][] => (model ? [['Period', ...model.lines.map((l) => `${l.name}${pct(l) ? ' (%)' : ''}`)], ...model.slots.map((k, i) => [model.label(k), ...model.lines.map((l) => (l.vals[i] === null ? null : pct(l) ? +((l.vals[i] as number) * 100).toFixed(4) : l.vals[i]))])] : [])
  exporter.current = {
    title: model?.title ?? '',
    csv: () => rows().map((r) => csvLine(r.map((v) => v ?? ''))).join('\r\n'),
    rows,
    option: () => option?.option ?? null,
    legend: () => (!model ? [] : model.stacked || !model.multi ? tickers.map((t, i) => ({ name: t, color: colors[i] })) : model.lines.map((l) => ({ name: l.name, color: l.color }))),
    png: async () => {
      const ch = inst.current && !inst.current.isDisposed() ? inst.current : null
      if (!ch || !model) return null
      const url = ch.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: c.card })
      const items = model.stacked || !model.multi ? tickers.map((t, i) => ({ name: t, color: colors[i] })) : model.lines.map((l) => ({ name: l.name, color: l.color }))
      return withLegend(url, model.title, items, c.card, c.text, c.muted)
    },
  }

  // the legend above the chart: lift a company's lines while pointing at it
  const liftName = (name: string | null) => {
    const ch = inst.current && !inst.current.isDisposed() ? inst.current : null
    if (!ch) return
    ch.dispatchAction({ type: 'downplay' })
    if (name) ch.dispatchAction({ type: 'highlight', seriesName: name })
  }
  const lift = (t: string | null) => {
    const ch = inst.current && !inst.current.isDisposed() ? inst.current : null
    if (!ch || !option) return
    ch.dispatchAction({ type: 'downplay' })
    if (t && option.byT[t]) ch.dispatchAction({ type: 'highlight', seriesIndex: option.byT[t] })
  }
  const stacked = model?.stacked ?? (layout === 'stack' && fields.length > 1)
  const height = full ? 'h-[calc(100vh-330px)] min-h-[320px]' : compact ? (stacked ? (fields.length > 2 ? 'h-[480px]' : 'h-[380px]') : 'h-[260px]') : stacked ? (['', '', 'h-[500px]', 'h-[680px]', 'h-[860px]'][fields.length] ?? 'h-[860px]') : 'h-[clamp(300px,calc(100vh-420px),440px)]'
  if (!tickers.length) return <div className="flex h-[260px] items-center justify-center text-muted-foreground">{legend?.length ? 'Every company is hidden. Click a name above to show it again.' : 'Add a company to start the chart.'}</div>
  // the first series of a company (for its legend pill)
  const latestOf = (t: string) => model?.lines.find((l) => l.t === t)
  const visStats = model ? model.lines.filter((l) => l.vals.some((v) => v !== null)) : []
  const unknown = fields.filter((f) => f.unknown)
  const known = (m: { label: string }) => !unknown.some((f) => f.label === m.label)
  const missingText = model?.missing.some(known)
    ? model.missing.filter(known).reduce<Record<string, string[]>>((a, m) => { (a[m.t] ??= []).push(m.label); return a }, {})
    : null
  return (
    <>
      <div ref={box} className="min-w-0">
        {(model || !compact) && (
          <div className={cn('mb-1 flex flex-wrap items-center gap-x-3 gap-y-1', compact && 'mb-0')}>
            {!compact && model && (editing !== null ? (
              <form className="mr-auto flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); onChange({ ti: editing.trim() === model.autoTitle ? '' : editing.trim().slice(0, 80) }); setEditing(null) }}>
                <Input autoFocus value={editing} maxLength={80} aria-label="Chart title" className="h-7 max-w-md text-[13px] font-semibold" onChange={(e) => setEditing(e.target.value)} onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
                <Button size="icon" type="submit" className="size-7" aria-label="Keep this title"><Check /></Button>
                {chart.ti && <Button size="sm" type="button" className="h-7" onClick={() => { onChange({ ti: '' }); setEditing(null) }}>Automatic title</Button>}
              </form>
            ) : (
              <button type="button" className="group mr-auto inline-flex min-w-0 items-center gap-1.5 rounded text-left text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Click to rename the chart" onClick={() => setEditing(model.title)}>
                <span className="min-w-0 truncate">{model.title}</span><Pencil className="size-3 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100" />
              </button>
            ))}
          </div>
        )}
        {model?.multi && !compact && visStats.length > 0 && (
          <ScrollRow className="mb-1 gap-1.5" role="group" aria-label="Series in the chart: latest value, change and growth per year over the years shown">
            {visStats.map((l) => (
              <span key={`${l.mi}|${l.t}`} className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs" onMouseEnter={() => liftName(l.name)} onMouseLeave={() => liftName(null)}>
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
                <span className="font-semibold">{l.name}</span>
                <PillStats l={l} />
              </span>
            ))}
          </ScrollRow>
        )}
        {legend && legend.length > 0 && !(model?.multi && !compact) && (
          <ScrollRow className="mb-1 gap-1.5" role="group" aria-label="Companies in the chart: click to hide or show. Each shows the latest value, the change and the growth per year over the years shown">
            {legend.map((it) => {
              const l = latestOf(it.t)
              const inner = (
                <>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: it.hidden ? 'transparent' : it.color, boxShadow: it.hidden ? `inset 0 0 0 1.5px ${it.color}` : undefined }} />
                  <span className="font-semibold">{it.t}</span>
                  {!it.hidden && l ? <PillStats l={l} /> : !it.hidden && l?.last !== null && l?.last !== undefined && <span className="num text-muted-foreground">{fmt(l.last, l.unit)}</span>}
                </>
              )
              const cls = cn('inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none', it.hidden && 'text-muted-foreground line-through opacity-60')
              return onToggle ? (
                <button key={it.t} type="button" aria-pressed={!it.hidden} title={it.hidden ? `Show ${it.t}` : `Hide ${it.t}`} className={cn(cls, 'hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring')} onClick={() => onToggle(it.t)} onMouseEnter={() => lift(it.t)} onMouseLeave={() => lift(null)} onFocus={() => lift(it.t)} onBlur={() => lift(null)}>{inner}</button>
              ) : <span key={it.t} className={cls}>{inner}</span>
            })}
          </ScrollRow>
        )}
        <div className="relative min-w-0">
          {option ? (
            <EChart hoverTip key={stacked ? 'stack' : 'one'} label={`${model?.title ?? 'Chart'}. Use the left and right arrow keys to read the values, or View as table.`} option={option.option} onReady={(ch) => { inst.current = ch }} className={cn(height, busy && 'opacity-60 transition-opacity')} />
          ) : data.some((d) => d.isError) ? (
            <div className={cn('flex items-center justify-center text-muted-foreground', height)}>Could not load these numbers.</div>
          ) : (
            <Bone className={cn('w-full', height)} />
          )}
          {busy && <Loader2 aria-label="Updating" className="absolute top-1 right-1 size-4 animate-spin text-muted-foreground motion-reduce:animate-none" />}
        </div>
      </div>
      {model && !compact && (
        <div className="flex flex-wrap items-center gap-2">
          <YearSlider years={model.yrs} estYears={model.estYears} from={model.yFrom} to={model.yTo} lockFrom={!!chart.from} onChange={(r) => onChange(r, true)} />
        </div>
      )}
      {model && !compact && (missingText || unknown.length > 0 || model.skipped > 0 || model.capped > 0 || model.trimmed > 0 || model.suggestTrim || model.sizeHint || model.quarterEnd) && (
        <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
          {unknown.length > 0 && <p>{unknown.map((f) => `"${f.label}"`).join(', ')}: not a number these companies have (an old link?). Pick another number above.</p>}
          {missingText && (
            <p>
              No data for{' '}
              {Object.entries(missingText).map(([t, ls], i) => (
                <span key={t}>{i ? '; ' : ''}<b className="font-medium text-foreground">{t}</b> {noFin?.has(t) ? '(an ETF or fund: no financial statements)' : ls.length === fields.length - unknown.length && ls.length > 1 ? '(none of these numbers)' : `(${ls.join(', ')})`}</span>
              ))}
              .
            </p>
          )}
          {model.capped > 0 && <p>A few growth figures from a very small base run off the chart ({model.capped} {model.capped === 1 ? 'value' : 'values'}), so the rest stays readable. Point at a period to see the real number.</p>}
          {model.trimmed > 0 && (
            <p>
              Outliers trimmed on the y-axis ({model.trimmed} {model.trimmed === 1 ? 'value' : 'values'} outside p10–p90); hover to see exact figures.{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange({ trim: false })}>Show full range</button>.
            </p>
          )}
          {model.suggestTrim && (
            <p>
              An extreme historical spike is compressing the rest of the chart.{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange({ trim: true })}>Trim outliers</button> to inspect normal periods clearly.
            </p>
          )}
          {model.skipped > 0 && <p>Growth is left out where the period a year before was a loss or zero: a percentage from a negative base means nothing.</p>}
          {model.quarterEnd && <p>P/E, yields and the other valuation numbers are the values at each quarter end (Annual: the last quarter of each year); analyst numbers are daily snapshots.</p>}
          {model.sizeHint && (
            <p>
              {model.sizeHint.big} is {Math.round(model.sizeHint.times)}x {model.sizeHint.small} in {model.sizeHint.label}, so the smaller lines hug the bottom.{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange({ m: 'index' })}>Show as Indexed</button>
              {' or '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange({ ls: true })}>use a log scale</button>.
            </p>
          )}
        </div>
      )}
      {model && (
        <div className={cn('mt-2 grid grid-cols-1 gap-x-8 gap-y-1 border-t pt-3 text-[13px] md:grid-cols-2', (!compact || !model.multi || model.lines.length > 4) && 'hidden')}>
          {model.lines.filter((l) => l.vals.some((v) => v !== null)).map((l) => (
            <div key={`${l.mi}|${l.t}`} className="flex items-center gap-2">
              <Shape i={l.occ % 4} color={l.color} />
              {!model.stacked && model.multi && <svg aria-hidden viewBox="0 0 22 4" className="h-1 w-5 shrink-0"><line x1="0" y1="2" x2="22" y2="2" stroke={l.color} strokeWidth="2.5" strokeDasharray={DASH_SVG[l.occ]} /></svg>}
              <span className="min-w-0 truncate font-medium">{l.name}</span>
              <span className="grow" />
              {l.span?.avg !== undefined ? (
                <Hint label="Average of the growth rates over the periods shown"><span className={cn('num w-28 text-right font-semibold', l.span.avg >= 0 ? 'text-up' : 'text-down')}>avg {signed(l.span.avg)}</span></Hint>
              ) : l.span?.pp ? (
                <Hint label="Change in percentage points over the years shown"><span className={cn('num w-24 text-right font-semibold', l.span.total >= 0 ? 'text-up' : 'text-down')}>{signedPp(l.span.total)}</span></Hint>
              ) : l.span ? (
                <>
                  <Hint label="Total change over the years shown"><span className="num text-muted-foreground">{signed(l.span.total)}</span></Hint>
                  {l.span.cagr !== null && <Hint label="Growth per year over the years shown"><span className={cn('num w-24 text-right font-semibold', l.span.cagr >= 0 ? 'text-up' : 'text-down')}>{signed(l.span.cagr)} / yr</span></Hint>}
                </>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {model && !compact && (model.hasEst || cal || model.flagged) && (
        <HowToRead className="mt-2">
          {cal ? 'Calendar years: the four quarters that fall in January to December added up (balance sheet: the value at the end of the year). The current year is not complete yet: its lighter bar shows the last 12 months up to the latest quarter. ' : model.hasEst ? 'Hatched bars and dashed lines marked (E) are analyst estimates for fiscal years not reported yet. Years sit in the calendar year in which the fiscal year ends. ' : ''}
          {model.flagged && <>A <span className="text-flag">▲</span> marks a value that did not pass a consistency check; point at it to see why.</>}
        </HowToRead>
      )}
      {model && !full && !compact && (
        <div className="-mx-4 mt-4 border-t px-4 pt-3">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-[15px] font-semibold">Numbers in this chart</h2>
            <div className="grow" />
            <Hint label="Copy the table, to paste in Excel or Sheets"><Button size="sm" onClick={async () => toast((await copyRows(rows())) ? 'Copied: paste it in Excel or Sheets' : 'Could not copy')}><Copy /> Copy</Button></Hint>
            <IconToggle on={newest} onChange={(v) => setPref('ui2', 'cmp_newest_first', v)} label={newest ? 'Newest first. Click for oldest first.' : 'Oldest first. Click for newest first.'}><ArrowLeftRight /></IconToggle>
          </div>
          <div ref={newest ? undefined : scrollToNewest} id="cmp-numbers" className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0} role="region" aria-label="Numbers in this chart (scrolls sideways)">
            <table className="tbl tight sticky-first edge">
              <thead>
                <tr>
                  <th><span className="sr-only">Name</span></th>
                  {(newest ? model.slots.map((_, i) => i).reverse() : model.slots.map((_, i) => i)).map((i) => <th key={model.slots[i]}>{model.label(model.slots[i])}</th>)}
                </tr>
              </thead>
              <tbody>
                {model.lines.filter((l) => l.vals.some((v) => v !== null)).map((l) => (
                  <tr key={`${l.mi}|${l.t}`}>
                    <td><span className="flex items-center gap-2"><Shape i={l.occ % 4} color={l.color} /><span className="font-medium">{l.name}</span></span></td>
                    {(newest ? model.slots.map((_, i) => i).reverse() : model.slots.map((_, i) => i)).map((i) => <td key={i} className={cn(l.cells[i]?.est && 'text-muted-foreground italic')}>{l.vals[i] === null ? '–' : fmt(l.vals[i], l.unit)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}
