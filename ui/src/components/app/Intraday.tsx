import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { EChart, baseOption, useChartColors } from '@/components/chart/EChart'
import type { ChartColors } from '@/components/chart/EChart'
import { api } from '@/lib/api'
import { money, pctSigned } from '@/lib/format'
import { crosshair, tagLine } from '@/lib/latest'
import { cn } from '@/lib/utils'

/** The 1D and 5D ranges of the price charts: minute prices live from Yahoo (`/api/intraday/{symbol}`), with pre-market
 *  and after hours on a dotted background, green above / red below a dotted line at the previous close. 1D asks again every minute while it is in view. */
export type IntradayRange = '1D' | '5D'
export type IntradayData = {
  range: IntradayRange
  t: number[] // unix seconds
  close: number[]
  session: number[] // 0 pre-market, 1 regular session, 2 after hours, 3 overnight
  day_starts: number[] // where each trading day starts
  day0: number // midnight that starts the last trading day
  prev_close: number | null
  utc_offset: number // seconds: exchange clock = t + utc_offset
  tz: string
  extended: boolean
  open_min: number | null
  close_min: number | null
}

export const INTRADAY: IntradayRange[] = ['1D', '5D']
export const isIntraday = (r: string | undefined | null): r is IntradayRange => r === '1D' || r === '5D'
export const INTRADAY_WORDS: Record<IntradayRange, string> = { '1D': 'today', '5D': 'past 5 days' }

/** raw: the symbol is already a Yahoo symbol (a holding such as VUSA.L) instead of a ticker of the app. */
export function useIntraday(symbol: string | null | undefined, range: string, opts: { raw?: boolean; enabled?: boolean } = {}) {
  const on = isIntraday(range) && !!symbol && (opts.enabled ?? true)
  return useQuery({
    queryKey: ['intraday', symbol, range, !!opts.raw],
    queryFn: () => api.get<IntradayData>(`/api/intraday/${encodeURIComponent(symbol as string)}?range=${range}${opts.raw ? '&raw=1' : ''}`),
    enabled: on,
    refetchInterval: range === '1D' ? 60_000 : 5 * 60_000,
    staleTime: 30_000,
    retry: false,
  })
}

/** The change over the range: the last minute against the previous close (the same as "today" in the header). */
export function intradayChange(d: IntradayData | null | undefined): number | null {
  if (!d?.close.length) return null
  const base = d.prev_close ?? d.close[0]
  return base ? d.close[d.close.length - 1] / base - 1 : null
}

const SESSION = ['Pre-market', '', 'After hours', 'Overnight']
// the sunrise / dusk (sun-moon) / moon of the price line under the big price (lucide icons, drawn inline for the hover box)
const ICON_PATHS = [
  ['M12 2v8', 'm4.93 10.93 1.41 1.41', 'M2 18h2', 'M20 18h2', 'm19.07 10.93-1.41 1.41', 'M22 22H2', 'm8 6 4-4 4 4', 'M16 18a4 4 0 0 0-8 0'],
  [],
  ['M12 2v2', 'M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715', 'M16 12a4 4 0 0 0-4-4', 'm19 5-1.256 1.256', 'M20 12h2'],
  ['M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401'],
]
// amber, orange and indigo like the price line (lighter on a dark background)
const TINT = { light: ['#f59e0b', '', '#f97316', '#6366f1'], dark: ['#fbbf24', '', '#fb923c', '#a5b4fc'] }
const isDark = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
const sessionIcon = (s: number) => {
  const col = TINT[isDark() ? 'dark' : 'light'][s]
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin-right:4px">${ICON_PATHS[s].map((d) => `<path d="${d}"/>`).join('')}</svg>`
}
/** A small dot pattern, repeated over the hours outside the regular session. */
const dots = (color: string) => {
  if (typeof document === 'undefined') return color
  const cv = document.createElement('canvas')
  cv.width = cv.height = 6
  const g = cv.getContext('2d')
  if (!g) return color
  g.fillStyle = color
  g.fillRect(2, 2, 1.2, 1.2)
  return { image: cv, repeat: 'repeat' } as unknown as string
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** The exchange's clock for a moment (read with getUTC*). */
const clock = (ts: number, off: number) => new Date((ts + off) * 1000)
const hhmm = (dt: Date, short = false) => {
  const h = dt.getUTCHours()
  const m = dt.getUTCMinutes()
  const h12 = h % 12 || 12
  return short && m === 0 ? `${h12} ${h < 12 ? 'AM' : 'PM'}` : `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

type Opts = { vs?: IntradayData | null; me?: string; vsName?: string; compact?: boolean; price?: (x: number) => string }

export function intradayOption(c: ChartColors, d: IntradayData, { vs, me = '', vsName = '', compact, price = money }: Opts) {
  const o = baseOption(c)
  const off = d.utc_offset
  const n = d.close.length
  const one = d.range === '1D'
  const pct = !!vs?.close.length // "vs S&P 500": both lines as % from their own previous close
  const base = d.prev_close ?? d.close[0]
  const vsBase = vs ? vs.prev_close ?? vs.close[0] : 1
  const last = d.close[n - 1]
  const col = pct ? c.primary : last >= base ? c.up : c.down
  // outside regular hours (pre-market, after hours, overnight): a dotted background, like Yahoo
  const dotted = dots(isDark() ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.2)')
  const zone = () => ({ itemStyle: { color: dotted } })
  const when = (ts: number) => {
    const dt = clock(ts, off)
    return `${one ? '' : `${WEEKDAYS[dt.getUTCDay()]} `}${MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${hhmm(dt)} ${d.tz}`
  }
  // x: 1D = the clock of the whole trading day (4 AM to 8 PM for US listings, so the line fills up as the day goes);
  // 5D = one step per 5 minutes, without the nights and weekends in between
  // 1D at night: the overnight prices after 8 PM on the same clock (Sunday night right after Friday's after hours)
  const day0 = d.day0
  const night = d.session.includes(3)
  const nightX = (ts: number) => {
    const start = Math.floor((ts + off - 20 * 3600) / 86400) * 86400 + 20 * 3600 - off // the 8 PM before it
    return day0 + 20 * 3600 + (ts - start)
  }
  const xs: number[] = one ? d.t.map((ts, i) => (d.session[i] === 3 ? nightX(ts) : ts)) : d.t.map((_, i) => i)
  const realT = new Map(xs.map((x, i) => [x, d.t[i]]))
  const mine = d.close.map((v, i) => [xs[i], pct ? v / base - 1 : v])
  let theirs: (number | null)[][] = []
  if (vs?.close.length) {
    if (one) theirs = vs.t.map((ts, i) => [vs.session[i] === 3 ? nightX(ts) : ts, vs.close[i] / vsBase - 1])
    else {
      const at = new Map(vs.t.map((ts, i) => [ts, vs.close[i]]))
      theirs = d.t.map((ts, i) => [i, at.has(ts) ? (at.get(ts) as number) / vsBase - 1 : null])
    }
  }
  // the hours outside the regular session dotted (1D: on the clock; 5D: each stretch)
  const areas: object[] = []
  if (d.extended && one && d.open_min !== null && d.close_min !== null) {
    if (night) areas.push([{ xAxis: day0 + 20 * 3600, ...zone() }, { xAxis: day0 + 28 * 3600 }])
    areas.push([{ xAxis: day0 + 4 * 3600, ...zone() }, { xAxis: day0 + d.open_min * 60 }], [{ xAxis: day0 + d.close_min * 60, ...zone() }, { xAxis: day0 + 20 * 3600 }])
  } else if (d.extended) {
    let st = 0
    for (let i = 1; i <= n; i++) {
      if (i < n && d.session[i] === d.session[st]) continue
      if (d.session[st] !== 1) areas.push([{ xAxis: st, ...zone() }, { xAxis: Math.min(i, n - 1) }])
      st = i
    }
  }
  // 5D: a label and a thin line where each day starts
  const starts = new Set<number>(d.day_starts ?? [0])
  const xAxis = one
    ? {
        ...o.xAxis, type: 'value', show: !compact,
        // 4 AM to 8 PM, on to 4 AM when there are overnight prices
        min: d.extended ? day0 + 4 * 3600 : Math.floor(d.t[0] / 3600) * 3600,
        max: d.extended ? day0 + (night ? 28 : 20) * 3600 : Math.max(d.t[n - 1], Math.floor(d.t[0] / 3600) * 3600 + 3600),
        interval: 2 * 3600,
        axisLabel: { ...o.xAxis.axisLabel, formatter: (v: number) => hhmm(clock(v, off), true), hideOverlap: true },
      }
    : {
        ...o.xAxis, type: 'category', show: !compact, data: xs, boundaryGap: false,
        axisLabel: { ...o.xAxis.axisLabel, interval: (i: number) => starts.has(i), formatter: (_: string, i: number) => { const dt = clock(d.t[i], off); return `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()}` } },
        splitLine: { show: !compact, interval: (i: number) => starts.has(i) && i > 0, lineStyle: { color: c.border } },
      }
  const ref = pct ? 0 : base
  const axisNum = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2))
  // the price line: green above the previous close and red below it (visualMap), filled to the previous close
  const updown = (main: boolean) => main && !pct && one
  const line = (data: (number | null)[][], color: string, name: string, main: boolean) => ({
    type: 'line', name, data, showSymbol: false, connectNulls: true, animation: false,
    lineStyle: { width: main ? (compact ? 1.6 : 1.7) : 1.4, ...(updown(main) ? {} : { color }) },
    ...(updown(main) ? { areaStyle: { origin: base, opacity: isDark() ? 0.22 : 0.14 } } : { itemStyle: { color } }),
    // 5D: one colour (up or down over the 5 days), filled down to the bottom
    ...(main && !pct && !one ? { areaStyle: { origin: 'start', opacity: isDark() ? 0.22 : 0.14, color } } : {}),
    ...(pct && !compact ? { endLabel: { show: true, formatter: () => `${name} ${pctSigned((data.filter((x) => x[1] !== null).pop()?.[1] as number) ?? 0)}`, color: '#fff', backgroundColor: color, padding: [3, 6], borderRadius: 4, fontSize: 11, fontWeight: 600 } } : {}),
    ...(main
      ? {
          markArea: areas.length ? { silent: true, data: areas } : undefined,
          markLine: d.prev_close !== null || pct
            ? {
                symbol: 'none', silent: true, animation: false, lineStyle: { type: 'dotted', color: c.muted, width: 1 }, label: { show: false },
                // like Yahoo: the previous close and the last price as dashed lines, each with its value in a tag on the axis
                // 5D: no previous-close line (Niels's choice), only the last price
                data: pct ? [{ yAxis: ref }] : [...(one ? [compact ? { yAxis: ref } : tagLine(c, ref, axisNum(ref))] : []), ...(compact ? [] : [tagLine(c, last, axisNum(last))])],
              }
            : undefined,
        }
      : {}),
  })
  return {
    ...o,
    animation: false,
    grid: compact ? { left: 0, right: 0, top: 4, bottom: 4 } : { left: 4, right: pct ? 96 : 18, top: 14, bottom: 0, containLabel: true },
    xAxis,
    yAxis: {
      ...o.yAxis, position: 'right', show: !compact, scale: true,
      // 1D: the previous close always in view, so its line is there to compare with
      min: (v: { min: number; max: number }) => { const r = one || pct ? ref : v.min; return Math.min(v.min, r) - (Math.max(v.max, r) - Math.min(v.min, r)) * 0.04 },
      max: (v: { min: number; max: number }) => { const r = one || pct ? ref : v.max; return Math.max(v.max, r) + (Math.max(v.max, r) - Math.min(v.min, r)) * 0.04 },
      axisLabel: { ...o.yAxis.axisLabel, formatter: pct ? (x: number) => pctSigned(x, 1) : axisNum },
    },
    tooltip: {
      ...o.tooltip, trigger: 'axis',
      ...(compact ? {} : { axisPointer: crosshair(c, (v) => (one ? hhmm(clock(Number(v), off)) : when(d.t[Number(v)] ?? d.t[n - 1]).replace(` ${d.tz}`, '')), (v) => (pct ? pctSigned(v) : axisNum(v))) }),
      formatter: (ps: { dataIndex: number; seriesIndex: number; value: (number | null)[] }[]) => {
        const p = ps.find((x) => x.seriesIndex === 0 && x.value[1] !== null) ?? ps[0]
        const i = p.dataIndex
        const ts = one ? realT.get(p.value[0] as number) ?? (p.value[0] as number) : d.t[i]
        const s = p.seriesIndex === 0 ? d.session[i] : 1
        const head = `${when(ts)}${s !== 1 && SESSION[s] ? `<br>${sessionIcon(s)}${SESSION[s]}` : ''}`
        if (pct) {
          const mineAt = ps.find((x) => x.seriesIndex === 0 && x.value[1] !== null)
          const vsAt = ps.find((x) => x.seriesIndex === 1 && x.value[1] !== null)
          return head + (mineAt ? `<br>${me} <b>${pctSigned(mineAt.value[1] as number)}</b>` : '') + (vsAt ? `<br>${vsName} <b>${pctSigned(vsAt.value[1] as number)}</b>` : '')
        }
        const v = d.close[i]
        return `${head}<br><b>${price(v)}</b>${base ? ` <span style="color:${v >= base ? c.up : c.down}">${pctSigned(v / base - 1)}</span>` : ''}`
      },
    },
    // green above the previous close, red below it (open-ended pieces crash ECharts 6, hence the far limits)
    ...(!pct && one ? { visualMap: { type: 'piecewise', show: false, seriesIndex: 0, dimension: 1, pieces: [{ gte: base, lte: 1e12, color: c.up }, { gte: -1e12, lt: base, color: c.down }] } } : {}),
    series: [line(mine, col, me, true), ...(theirs.length ? [line(theirs, c.muted, vsName, false)] : [])],
  }
}

/** The chart of a 1D / 5D range, or what is wrong (offline, Yahoo has nothing). */
/** scale: multiply the prices (a London listing quoted in pence, shown in pounds). */
export function IntradayChart({ symbol, range, raw, vs, compact, price, scale = 1, className, note = !compact }: { symbol: string; range: IntradayRange; raw?: boolean; vs?: string; compact?: boolean; price?: (x: number) => string; scale?: number; className?: string; note?: boolean }) {
  const c = useChartColors()
  const q = useIntraday(symbol, range, { raw })
  const vq = useIntraday(vs, range, { enabled: !!vs && vs !== symbol })
  const d = useMemo(() => (q.data && scale !== 1 ? { ...q.data, close: q.data.close.map((v) => v * scale), prev_close: q.data.prev_close === null ? null : q.data.prev_close * scale } : q.data), [q.data, scale])
  const option = useMemo(() => (d?.close.length ? intradayOption(c, d, { vs: vs && vs !== symbol ? vq.data : null, me: symbol, vsName: vs, compact, price }) : null), [c, d, vq.data, vs, symbol, compact, price])
  if (!option) {
    return (
      <div className={cn('flex items-center justify-center px-2 text-center text-muted-foreground', compact ? 'text-xs' : 'text-sm', className)}>
        {q.isLoading ? (range === '1D' ? 'Loading today’s prices…' : 'Loading the past 5 days…') : 'Live prices are not available right now (no internet connection?). The longer ranges show the stored history.'}
      </div>
    )
  }
  return (
    <>
      <EChart option={option} className={className} />
      {note && d && (
        <p className="mt-2 text-xs text-muted-foreground">
          Times in {d.tz}.{d.extended ? ' Dotted background: pre-market, after hours and overnight.' : ''} {range === '1D' ? 'Dashed lines: the previous close and the last price. Updates every minute.' : 'Dashed line: the last price.'}
          {d.session.includes(3) ? ' Yahoo keeps no overnight history, so the overnight line starts when the app first asked for it.' : ''}
        </p>
      )}
    </>
  )
}
