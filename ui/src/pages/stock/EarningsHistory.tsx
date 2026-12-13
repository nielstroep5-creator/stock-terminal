import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CalendarClock, Copy, Download, ImageDown, Moon, Sun, SunMedium } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Bone, TableBones } from '@/components/app/Skeleton'
import { useToast } from '@/lib/toast'
import { copyRows } from '@/lib/utils'
import { useMemo, useState } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { useSortPref } from '@/components/app/SortTh'
import { useCsvExport } from '@/lib/csv'
import type { ReactNode } from 'react'
import { Card } from '@/components/app/Page'
import { HowToRead } from '@/components/app/bits'
import { BAR_FIT, BAR_TIP, EChart, FOCUS, FOCUS_SELF, STRIPES, baseOption, useChartColors } from '@/components/chart/EChart'
import type { ChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, day, pctSigned, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type N = number | null | undefined
type When = 'before' | 'during' | 'after' | null
type Word = 'beat' | 'miss' | 'inline' | null
type Result = {
  date: string | null
  time: When
  label: string
  quarter_end?: string | null
  eps_est: N
  eps_act: N
  eps_pct: N
  eps_word: Word
  eps_gaap?: N
  revenue_est: N
  revenue: N
  revenue_pct: N
  revenue_word: Word
  revenue_from?: 'sec' | 'press' | null
  revenue_est_from?: 'watch' | 'snapshot' | null
  analysts?: N
  move: N
}
type Count = { beats: number; misses: number; counted: number; avg: N }
export type HistoryData = {
  ticker: string
  results: Result[]
  next: { date: string; time: When; label?: string | null; eps_est: N; revenue_est: N } | null
  eps: Count
  revenue: Count
  revenue_all: Count
  streak: number
  move_avg: N
  move_up: number
  move_counted: number
  first: string | null
  revenue_since: string | null
  currency: string
  converted: boolean
  fetched: string | null
  problem: string | null
}
type Metric = 'eps' | 'revenue' | 'surprise' | 'move'

const has = (v: N): v is number => v !== null && v !== undefined
const usd = (v: N) => (has(v) ? (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2) : '–')
const rev = (v: N) => (has(v) ? '$' + big(v) : '–')
const WHEN: Record<string, string> = { before: 'before the open', during: 'during trading', after: 'after the close' }
const WORD: Record<string, string> = { beat: 'Beat', miss: 'Miss', inline: 'In line' }
/** "in 12 days", "tomorrow", "today" for a coming date. */
function until(d: string) {
  const n = Math.round((new Date(d + 'T12:00:00').getTime() - new Date(new Date().toDateString() + ' 12:00:00').getTime()) / 864e5)
  return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`
}

function WhenIcon({ w }: { w: When }) {
  if (!w) return null
  const Icon = w === 'before' ? SunMedium : w === 'after' ? Moon : Sun
  return (
    <Hint label={`Reported ${WHEN[w]}`}>
      <Icon className="inline size-3.5 text-muted-foreground" aria-label={`Reported ${WHEN[w]}`} />
    </Hint>
  )
}

function Verdict({ w, p }: { w: Word; p: N }) {
  if (!w) return <span className="text-muted-foreground">–</span>
  return (
    <span className={cn('num rounded-md px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap', w === 'beat' ? 'bg-up-bg text-up' : w === 'miss' ? 'bg-down-bg text-down' : 'bg-secondary')}>
      {WORD[w]} {pctSigned(p, 1)}
    </span>
  )
}

function Tile({ label, value, sub, hint, className }: { label: string; value: ReactNode; sub?: ReactNode; hint?: string; className?: string }) {
  const body = (
    <Card className="h-full p-3.5">
      <div className={cn('text-xs text-muted-foreground', hint && 'underline decoration-dotted underline-offset-2')}>{label}</div>
      <div className={cn('num mt-0.5 text-lg font-bold tracking-tight whitespace-nowrap', className)}>{value}</div>
      <div className="num line-clamp-2 min-h-4 text-xs text-muted-foreground">{sub}</div>
    </Card>
  )
  return hint ? (
    <Hint label={hint}>
      <div>{body}</div>
    </Hint>
  ) : (
    body
  )
}

/** The coming results, the way the Earnings calendar shows them: when, which session, how long until, and what analysts expect. */
function NextCard({ d }: { d: HistoryData }) {
  const n = d.next
  if (!n) return <Card className="flex items-center gap-3 px-4 py-3 text-[13px] text-muted-foreground"><CalendarClock className="size-4" /> No next results date announced yet.</Card>
  const Icon = n.time === 'before' ? SunMedium : n.time === 'after' ? Moon : n.time === 'during' ? Sun : null
  return (
    <Card className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="flex size-9 items-center justify-center rounded-lg bg-secondary"><CalendarClock className="size-4.5 text-primary" /></span>
        <div>
          <div className="text-xs text-muted-foreground">Next results{n.label ? ` · ${n.label}` : ''}</div>
          <div className="flex items-center gap-1.5 text-[15px] font-semibold">
            {day(n.date)}
            {Icon && <Icon className={cn('size-4', n.time === 'after' ? 'text-primary' : 'text-flag')} aria-hidden />}
            <span className="text-[13px] font-normal text-muted-foreground">{n.time ? WHEN[n.time] : 'time not set'}</span>
          </div>
        </div>
      </div>
      <span className="rounded-full bg-secondary px-2.5 py-1 text-xs font-semibold">{until(n.date)}</span>
      <div className="flex gap-6">
        <div><div className="text-xs text-muted-foreground">EPS estimate</div><div className="num font-semibold">{usd(n.eps_est)}</div></div>
        <div><div className="text-xs text-muted-foreground">Revenue estimate</div><div className="num font-semibold">{rev(n.revenue_est)}</div></div>
      </div>
      <div className="grow" />
      <span className="text-xs text-muted-foreground">Date from Yahoo's calendar; the company confirms it a few weeks before.</span>
    </Card>
  )
}

function Tiles({ d }: { d: HistoryData }) {
  const e = d.eps
  const r = d.revenue_all
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Tile
        label="EPS beats"
        value={e.counted ? `${e.beats} of ${e.counted}` : '–'}
        sub={e.counted ? (d.streak > 1 ? `${d.streak} beats in a row` : `last ${e.counted} quarters`) : 'no reported results yet'}
        className={e.counted ? (e.beats * 2 > e.counted ? 'text-up' : e.misses * 2 > e.counted ? 'text-down' : '') : ''}
        hint="Quarters in which the reported EPS was more than half a percent above what analysts expected, out of the last eight (two years)."
      />
      <Tile label="Average EPS surprise" value={pctSigned(e.avg, 1)} sub={e.counted ? `last ${e.counted} quarters` : ''} className={tone(e.avg)} hint="How far reported EPS was above (+) or below (−) the analyst estimate, on average over the last eight quarters." />
      <Tile
        label="Revenue beats"
        value={r.counted ? `${r.beats} of ${r.counted}` : '–'}
        sub={r.counted ? `average ${pctSigned(r.avg, 1)}` : d.revenue_since ? `counts from the first results after ${day(d.revenue_since, false)}` : 'counts once the app has kept an estimate'}
        className={r.counted ? (r.beats * 2 > r.counted ? 'text-up' : r.misses * 2 > r.counted ? 'text-down' : '') : ''}
        hint="Revenue against the analyst estimate. No free source keeps old revenue estimates, so the app saves the estimate every day itself: every quarter reported after that counts here."
      />
      <Tile
        label="Average move on results"
        value={has(d.move_avg) ? '±' + (d.move_avg * 100).toFixed(1) + '%' : '–'}
        sub={d.move_counted ? `up ${d.move_up} of ${d.move_counted} times` : ''}
        hint="How much the share price moved on the results, up or down, on average over the last eight quarters: from the last close before the results to the first close after them."
      />
    </div>
  )
}

/** Estimate (striped) and reported bar per quarter; the reported bar is green for a beat and red for a miss. */
function barsOption(c: ChartColors, rows: Result[], k: 'eps' | 'revenue') {
  const o = baseOption(c)
  const est = (r: Result) => (k === 'eps' ? r.eps_est : r.revenue_est)
  const act = (r: Result) => (k === 'eps' ? r.eps_act : r.revenue)
  const w = (r: Result) => (k === 'eps' ? r.eps_word : r.revenue_word)
  const p = (r: Result) => (k === 'eps' ? r.eps_pct : r.revenue_pct)
  const f = k === 'eps' ? usd : rev
  const color = (r: Result) => (w(r) === 'beat' ? c.up : w(r) === 'miss' ? c.down : c.primary)
  return {
    ...o,
    grid: { ...o.grid, top: 24 },
    xAxis: { ...o.xAxis, type: 'category', data: rows.map((r) => r.label), axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
    yAxis: { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: (x: number) => (k === 'eps' ? '$' + x.toFixed(2) : '$' + big(x)) } },
    tooltip: {
      ...o.tooltip, ...BAR_TIP,
      formatter: (ps: { dataIndex: number }[]) => {
        const r = rows[ps[0].dataIndex]
        const head = `<b>${r.label}</b>${r.date ? ` <span style="color:${c.muted}">reported ${day(r.date)}${r.time ? ', ' + WHEN[r.time] : ''}</span>` : ''}`
        const lines = [`Estimate: <b>${f(est(r))}</b>`, `Reported: <b>${f(act(r))}</b>`]
        if (w(r)) lines.push(`<span style="color:${color(r)}">${WORD[w(r) as string]} ${pctSigned(p(r), 1)}</span>`)
        else if (k === 'revenue' && has(act(r)) && !has(est(r))) lines.push(`<span style="color:${c.muted}">no estimate kept for this quarter</span>`)
        return [head, ...lines].join('<br>')
      },
    },
    series: [
      { name: 'Estimate', type: 'bar', ...BAR_FIT, ...FOCUS_SELF, itemStyle: { color: c.muted + '99', decal: STRIPES, borderRadius: [3, 3, 0, 0] }, data: rows.map(est) },
      {
        name: 'Reported', type: 'bar', ...BAR_FIT, ...FOCUS_SELF,
        data: rows.map((r) => ({ value: act(r), itemStyle: { color: color(r), borderRadius: [3, 3, 0, 0] } })),
        label: { show: rows.length <= (window.innerWidth < 640 ? 6 : 16), position: 'top', fontSize: 10.5, color: c.muted, formatter: (x: { dataIndex: number }) => (w(rows[x.dataIndex]) ? pctSigned(p(rows[x.dataIndex]), 1) : '') },
      },
    ],
  }
}

/** Surprise % (EPS and revenue) or the price move per quarter, around zero. */
function pctOption(c: ChartColors, rows: Result[], m: 'surprise' | 'move') {
  const o = baseOption(c)
  const series =
    m === 'move'
      ? [{ name: 'Price move', type: 'bar', ...BAR_FIT, ...FOCUS_SELF, data: rows.map((r) => ({ value: r.move, itemStyle: { color: has(r.move) && r.move < 0 ? c.down : c.up, borderRadius: 2 } })) }]
      : [
          // signed around zero: above the estimate in the up colour, below it in the down colour (blue / orange in the
          // colour-blind palette); revenue in the same colours, lighter
          { name: 'EPS surprise', type: 'bar', ...BAR_FIT, ...FOCUS, data: rows.map((r) => ({ value: r.eps_pct ?? null, itemStyle: { color: has(r.eps_pct) && r.eps_pct < 0 ? c.down : c.up, borderRadius: 2 } })) },
          ...(rows.some((r) => has(r.revenue_pct)) ? [{ name: 'Revenue surprise', type: 'bar', ...BAR_FIT, ...FOCUS, data: rows.map((r) => ({ value: r.revenue_pct ?? null, itemStyle: { color: (has(r.revenue_pct) && r.revenue_pct < 0 ? c.down : c.up) + '80', borderRadius: 2 } })) }] : []),
        ]
  return {
    ...o,
    xAxis: { ...o.xAxis, type: 'category', data: rows.map((r) => r.label), axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
    yAxis: { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: (x: number) => (x * 100).toFixed(0) + '%' } },
    tooltip: {
      ...o.tooltip, ...BAR_TIP,
      formatter: (ps: { dataIndex: number }[]) => {
        const r = rows[ps[0].dataIndex]
        const head = `<b>${r.label}</b>${r.date ? ` <span style="color:${c.muted}">reported ${day(r.date)}</span>` : ''}`
        if (m === 'move') return `${head}<br>Price move: <b>${pctSigned(r.move, 1)}</b>${r.time ? `<br><span style="color:${c.muted}">results ${WHEN[r.time]}</span>` : ''}`
        return `${head}<br>EPS surprise: <b>${pctSigned(r.eps_pct, 1)}</b><br>Revenue surprise: <b>${has(r.revenue_pct) ? pctSigned(r.revenue_pct, 1) : 'no estimate kept'}</b>`
      },
    },
    series,
  }
}

export function EarningsHistory({ t }: { t: string }) {
  const { pref, setPref } = useSettings()
  const c = useChartColors()
  const toast = useToast()
  const stored = useQuery({ queryKey: ['company', t, 'earnings-history'], queryFn: () => api.get<HistoryData>(`/api/earnings-history/${t}`) })
  // then Yahoo, only when a results day passed since the last download (or once a week)
  const fresh = useQuery({ queryKey: ['company', t, 'earnings-history', 'refresh'], queryFn: () => api.get<HistoryData>(`/api/earnings-history/${t}?refresh=1`), retry: false })
  const d = fresh.data ?? stored.data
  const metric = pref<string>('ui2', 'earnh_metric', 'eps') as Metric
  const years = pref<string>('ui2', 'earnh_years', '5')
  const all = pref('ui2', 'earnh_all', false)
  const [exp, setExp] = useState<ExportSpec | null>(null)
  const hs = useSortPref('earnh_sort', 'date:desc')
  const csvExport = useCsvExport()

  const rows = useMemo(() => {
    const rs = (d?.results ?? []).filter((r) => r.date || r.quarter_end).slice()
    const cut = years === 'all' ? 0 : +years * 4
    return (cut ? rs.slice(0, cut) : rs).reverse() // oldest on the left
  }, [d, years])

  const option = useMemo(() => {
    if (!rows.length) return null
    if (metric === 'eps' || metric === 'revenue') {
      const rs = metric === 'revenue' ? rows.filter((r) => has(r.revenue)) : rows
      return rs.length ? barsOption(c, rs, metric) : null
    }
    return pctOption(c, rows, metric)
  }, [rows, metric, c])

  if (!d)
    return stored.isError ? (
      <Card className="p-10 text-center text-muted-foreground">Could not load the earnings history. Try the refresh button at the top.</Card>
    ) : (
      <div aria-busy className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Bone key={i} className="h-[86px] rounded-xl" />)}</div>
        <Bone className="h-[340px] rounded-xl" />
        <Card className="p-2"><TableBones rows={8} /></Card>
      </div>
    )
  if (!d.results.length)
    return (
      <Card className="p-10 text-center text-muted-foreground">
        {fresh.isFetching ? 'Getting the reported results from Yahoo…' : d.problem ? `No earnings history yet: ${d.problem}. It is fetched again the next time you open this tab.` : `No reported results with analyst estimates for ${t}.`}
      </Card>
    )
  const shown = hs.sort(all ? d.results : d.results.slice(0, 12), (r, k) => (k === 'date' ? r.date ?? r.quarter_end : k === 'eps' ? r.eps_act : k === 'eps_pct' ? r.eps_pct : k === 'rev' ? r.revenue : k === 'rev_pct' ? r.revenue_pct : r.move))
  const saveCsv = () => void csvExport(`${t} results history`, ['Quarter', 'Reported', 'Session', 'EPS estimate', 'EPS', 'EPS surprise', 'Revenue estimate', 'Revenue', 'Revenue surprise', 'Price move'],
    d.results.map((r) => [r.label, r.date, r.time ? WHEN[r.time] : '', r.eps_est, r.eps_act, has(r.eps_pct) ? (r.eps_pct * 100).toFixed(1) + '%' : '', r.revenue_est, r.revenue, has(r.revenue_pct) ? (r.revenue_pct * 100).toFixed(1) + '%' : '', has(r.move) ? (r.move * 100).toFixed(1) + '%' : '']))
  // no revenue estimate kept for any reported quarter on screen: two columns of dashes say nothing, a line says why
  // (the coming quarter nearly always has one; it is in the Next results tile then)
  const revEst = shown.some((r) => has(r.revenue_est))
  const copyTable = async () => {
    const head = ['Quarter', 'Reported', 'EPS estimate', 'EPS', 'EPS surprise %', 'Revenue estimate', 'Revenue', 'Revenue surprise %', 'Price move %']
    const pc = (v: N) => (has(v) ? Math.round(v * 1000) / 10 : '')
    const ok = await copyRows([
      [`${t} results, USD`, ...head.slice(1)],
      ...shown.map((r) => [r.label, r.date ?? '', r.eps_est ?? '', r.eps_act ?? '', pc(r.eps_pct), r.revenue_est ?? '', r.revenue ?? '', pc(r.revenue_pct), pc(r.move)]),
    ])
    toast(ok ? 'Table copied: paste it into a spreadsheet' : 'Could not copy to the clipboard')
  }
  const names: Record<Metric, string> = { eps: 'EPS: estimate and reported', revenue: 'Revenue: estimate and reported', surprise: 'Surprise against the estimate', move: 'Share price move on the results' }
  const legend = (color: string, name: string, striped = false) => (
    <span key={name} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="size-2.5 rounded-[3px]" style={{ background: striped ? `repeating-linear-gradient(-45deg, ${color}99 0 2px, transparent 2px 4px)` : color }} />
      {name}
    </span>
  )

  return (
    <>
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <NextCard d={d} />
      <Tiles d={d} />
      <Card className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
          <h2 className="text-[15px] font-semibold">{names[metric]}</h2>
          <div className="grow" />
          {(metric === 'eps' || metric === 'revenue') && (
            <>
              {legend(c.muted, 'Estimate', true)}
              {legend(c.up, 'Beat')}
              {legend(c.down, 'Miss')}
              {rows.some((r) => (metric === 'eps' ? r.eps_word : r.revenue_word) === 'inline') && legend(c.primary, 'In line')}
            </>
          )}
          {(metric === 'surprise' || metric === 'move') && (
            <>
              {legend(c.up, metric === 'move' ? 'Up' : 'Above the estimate')}
              {legend(c.down, metric === 'move' ? 'Down' : 'Below')}
              {metric === 'surprise' && rows.some((r) => has(r.revenue_pct)) && <span className="text-xs text-muted-foreground">light bars: revenue</span>}
            </>
          )}
          <Segmented label="What the chart shows" value={metric} onChange={(v) => setPref('ui2', 'earnh_metric', v)} options={[{ value: 'eps', label: 'EPS' }, { value: 'revenue', label: 'Revenue' }, { value: 'surprise', label: 'Surprise' }, { value: 'move', label: 'Price move' }]} />
          <Segmented label="Years shown" value={years} onChange={(v) => setPref('ui2', 'earnh_years', v)} options={[{ value: '2', label: '2Y' }, { value: '5', label: '5Y' }, { value: '10', label: '10Y' }, { value: 'all', label: 'All' }]} />
          <Hint label="Export the chart as a picture (preview, title, theme, size)">
            <Button size="icon" variant="ghost" aria-label="Export chart" disabled={!option} onClick={() => setExp({
              title: `${t} · ${names[metric]}`, subtitle: `Quarterly results · ${years === 'all' ? 'all history' : `last ${years} years`}`, name: `${t} ${names[metric]}`,
              legend: metric === 'surprise' ? [{ name: 'Above the estimate', color: c.up }, { name: 'Below the estimate', color: c.down }] : metric === 'move' ? [{ name: 'Up', color: c.up }, { name: 'Down', color: c.down }] : [{ name: 'Estimate', color: c.muted }, { name: 'Beat', color: c.up }, { name: 'Miss', color: c.down }],
              echarts: () => option, source: 'Data: Yahoo Finance, SEC filings',
              csv: () => [['Quarter', 'Reported', 'EPS estimate', 'EPS', 'EPS surprise', 'Revenue estimate', 'Revenue', 'Revenue surprise', 'Price move'], ...rows.map((r) => [r.label, r.date ?? '', r.eps_est ?? '', r.eps_act ?? '', r.eps_pct ?? '', r.revenue_est ?? '', r.revenue ?? '', r.revenue_pct ?? '', r.move ?? ''])].map((x) => x.join(',')).join('\r\n'),
            })}>
              <ImageDown />
            </Button>
          </Hint>
        </div>
        <div className="px-4 pt-1 pb-3">
          {option ? <EChart focusPeriod={metric !== 'surprise'} hoverTip={metric === 'surprise'} option={option} className="h-[280px]" /> : <div className="py-10 text-center text-muted-foreground">No reported revenue for these quarters in the SEC filings.</div>}
        </div>
      </Card>
      <Card className="min-w-0">
        <div className="flex items-center gap-3 border-b px-4 py-3">
          <h2 className="text-[15px] font-semibold">Results history</h2>
          <div className="grow" />
          <Button size="sm" variant="ghost" onClick={() => void copyTable()}>
            <Copy /> Copy
          </Button>
          <Button size="sm" onClick={saveCsv}>
            <Download /> CSV
          </Button>
          <HowToRead>
            <div className="max-w-sm space-y-2 text-[13px]">
              <p>EPS is the adjusted EPS analysts estimate (Yahoo Finance), which can differ from the GAAP EPS in the filing. A result within half a percent of the estimate counts as in line.</p>
              <p>Revenue is the number the company first reported to the SEC. Its estimate is the analyst consensus the app saved the day before the results{d.revenue_since ? ` (saved every day since ${day(d.revenue_since)})` : ''}: no free source keeps older revenue estimates, so earlier quarters show no revenue surprise.</p>
              <p>Price move: the last close before the results to the first close after them.</p>
              {d.converted && <p>{t} reports in {d.currency}: every number is converted to US dollars at the rate of the results day.</p>}
            </div>
          </HowToRead>
        </div>
        <div className="relative overflow-x-auto">
          <table className="tbl sticky-first">
            <thead>
              <tr>
                <th>Quarter</th>
                {hs.th('date', 'Reported', { left: true })}
                <th>EPS estimate</th>
                {hs.th('eps', 'EPS')}
                {hs.th('eps_pct', 'EPS surprise', { tip: 'Reported EPS against the average analyst estimate: (actual − estimate) / |estimate|' })}
                {revEst && <th>Revenue estimate</th>}
                {hs.th('rev', 'Revenue')}
                {revEst && hs.th('rev_pct', 'Revenue surprise')}
                {hs.th('move', 'Price move', { tip: 'The share price from the last close before the results to the first close after them.' })}
              </tr>
            </thead>
            <tbody>
              {d.next && (
                <tr>
                  <td>{d.next.label ?? '–'}</td>
                  <td className="text-left!">
                    <span className="inline-flex items-center gap-1.5">
                      {day(d.next.date)} <WhenIcon w={d.next.time} />
                    </span>
                  </td>
                  <td>{usd(d.next.eps_est)}</td>
                  <td />
                  <td>
                    <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap">Upcoming · {until(d.next.date)}</span>
                  </td>
                  {revEst && <td>{rev(d.next.revenue_est)}</td>}
                  <td />
                  {revEst && <td />}
                  <td />
                </tr>
              )}
              {shown.map((r) => (
                <tr key={r.date ?? r.quarter_end ?? r.label}>
                  <td>{r.label}</td>
                  <td className="text-left!">
                    <span className="inline-flex items-center gap-1.5">
                      {r.date ? day(r.date) : '–'} <WhenIcon w={r.time} />
                    </span>
                  </td>
                  <td>{usd(r.eps_est)}</td>
                  <td>
                    {has(r.eps_act) ? (
                      has(r.eps_gaap) && Math.abs(r.eps_gaap - r.eps_act) > 0.005 ? (
                        <Hint label={`GAAP EPS in the filing: ${usd(r.eps_gaap)}`}>
                          <span className="cursor-help">{usd(r.eps_act)}</span>
                        </Hint>
                      ) : (
                        usd(r.eps_act)
                      )
                    ) : (
                      <span className="text-muted-foreground">waiting</span>
                    )}
                  </td>
                  <td>
                    <Verdict w={r.eps_word} p={r.eps_pct} />
                  </td>
                  {revEst && <td>{rev(r.revenue_est)}</td>}
                  <td>{r.revenue_from === 'press' ? <Hint label="From the press release; the SEC filing follows"><span className="cursor-help">{rev(r.revenue)}*</span></Hint> : rev(r.revenue)}</td>
                  {revEst && (
                    <td>
                      <Verdict w={r.revenue_word} p={r.revenue_pct} />
                    </td>
                  )}
                  <td className={tone(r.move)}>{pctSigned(r.move, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!revEst && (
          <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
            No revenue estimates for these quarters: no free source keeps old ones, so the app saves the analysts' revenue estimate itself every day
            {d.revenue_since ? ` (since ${day(d.revenue_since)})` : ''}. Revenue beats and misses show up from the first results after that.
          </p>
        )}
        {d.results.length > 12 && (
          <div className="border-t p-3 text-center">
            <Button size="sm" onClick={() => setPref('ui2', 'earnh_all', !all)}>
              {all ? 'Show the last 12' : `Show all ${d.results.length}`}
            </Button>
          </div>
        )}
      </Card>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          EPS estimates and results: Yahoo Finance{d.first ? `, since ${day(d.first)}` : ''}. Revenue: the company's SEC filings, against the analyst consensus the app saves every day. All numbers in US dollars.
          {d.fetched ? ` Checked ${day(d.fetched.slice(0, 10))}.` : ''}
          {fresh.isError || (fresh.data?.problem && d.results.length) ? ' Yahoo could not be reached just now: this is what the app had stored.' : ''}
        </span>
        <Link to="/earnings" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">Earnings calendar <ArrowRight className="size-3.5" /></Link>
      </p>
    </>
  )
}
