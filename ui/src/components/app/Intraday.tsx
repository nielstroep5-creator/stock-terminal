import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { EChart, baseOption, echarts, useChartColors } from '@/components/chart/EChart'
import type { ChartColors } from '@/components/chart/EChart'
import { api } from '@/lib/api'
import { money, pctSigned } from '@/lib/format'
import { cn } from '@/lib/utils'

/** The 1D and 5D ranges of the price charts: minute prices live from Yahoo (`/api/intraday/{symbol}`), with pre-market
 *  and after hours shaded and a dotted line at the previous close. 1D asks again every minute while it is in view. */
export type IntradayRange = '1D' | '5D'
export type IntradayData = {
  range: IntradayRange
  t: number[] // unix seconds
  close: number[]
  session: number[] // 0 pre-market, 1 regular session, 2 after hours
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

const SESSION = ['Pre-market', '', 'After hours']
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
const dayKey = (ts: number, off: number) => Math.floor((ts + off) / 86400)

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
  const shade = c.muted + '1c'
  const when = (ts: number) => {
    const dt = clock(ts, off)
    return `${one ? '' : `${WEEKDAYS[dt.getUTCDay()]} `}${MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${hhmm(dt)} ${d.tz}`
  }
  // x: 1D = the clock of the whole trading day (4 AM to 8 PM for US listings, so the line fills up as the day goes);
  // 5D = one step per 5 minutes, without the nights and weekends in between
  const xs: number[] = one ? d.t : d.t.map((_, i) => i)
  const mine = d.close.map((v, i) => [xs[i], pct ? v / base - 1 : v])
  let theirs: (number | null)[][] = []
  if (vs?.close.length) {
    if (one) theirs = vs.t.map((ts, i) => [ts, vs.close[i] / vsBase - 1])
    else {
      const at = new Map(vs.t.map((ts, i) => [ts, vs.close[i]]))
      theirs = d.t.map((ts, i) => [i, at.has(ts) ? (at.get(ts) as number) / vsBase - 1 : null])
    }
  }
  // shaded: pre-market and after hours
  const areas: object[] = []
  const day0 = Math.floor((d.t[0] + off) / 86400) * 86400 - off
  if (d.extended && one && d.open_min !== null && d.close_min !== null) {
    areas.push([{ xAxis: day0 + 4 * 3600 }, { xAxis: day0 + d.open_min * 60 }], [{ xAxis: day0 + d.close_min * 60 }, { xAxis: day0 + 20 * 3600 }])
  } else if (d.extended) {
    let s = -1
    for (let i = 0; i <= n; i++) {
      const out = i < n && d.session[i] !== 1
      if (out && s < 0) s = i
      if (!out && s >= 0) {
        areas.push([{ xAxis: s }, { xAxis: Math.min(i, n - 1) }])
        s = -1
      }
    }
  }
  // 5D: a label and a thin line where each day starts
  const starts = new Set<number>()
  if (!one) d.t.forEach((ts, i) => (i === 0 || dayKey(ts, off) !== dayKey(d.t[i - 1], off)) && starts.add(i))
  const xAxis = one
    ? {
        ...o.xAxis, type: 'value', show: !compact,
        min: d.extended ? day0 + 4 * 3600 : Math.floor(d.t[0] / 3600) * 3600,
        max: d.extended ? day0 + 20 * 3600 : Math.max(d.t[n - 1], Math.floor(d.t[0] / 3600) * 3600 + 3600),
        interval: 2 * 3600,
        axisLabel: { ...o.xAxis.axisLabel, formatter: (v: number) => hhmm(clock(v, off), true), hideOverlap: true },
      }
    : {
        ...o.xAxis, type: 'category', show: !compact, data: xs, boundaryGap: false,
        axisLabel: { ...o.xAxis.axisLabel, interval: (i: number) => starts.has(i), formatter: (_: string, i: number) => { const dt = clock(d.t[i], off); return `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()}` } },
        splitLine: { show: !compact, interval: (i: number) => starts.has(i) && i > 0, lineStyle: { color: c.border } },
      }
  const ref = pct ? 0 : base
  const line = (data: (number | null)[][], color: string, name: string, main: boolean) => ({
    type: 'line', name, data, showSymbol: false, connectNulls: true, animation: false,
    lineStyle: { width: main ? (compact ? 1.6 : 1.7) : 1.4, color }, itemStyle: { color },
    ...(main && !pct ? { areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + '30' }, { offset: 1, color: color + '00' }]) } } : {}),
    ...(pct && !compact ? { endLabel: { show: true, formatter: () => `${name} ${pctSigned((data.filter((x) => x[1] !== null).pop()?.[1] as number) ?? 0)}`, color: '#fff', backgroundColor: color, padding: [3, 6], borderRadius: 4, fontSize: 11, fontWeight: 600 } } : {}),
    ...(main
      ? {
          markArea: areas.length ? { silent: true, itemStyle: { color: shade }, data: areas } : undefined,
          markLine: d.prev_close !== null || pct
            ? { symbol: 'none', silent: true, animation: false, lineStyle: { type: 'dotted', color: c.muted, width: 1 }, label: { show: !compact && !pct && one, position: 'insideStartTop', color: c.muted, fontSize: 11, formatter: `Previous close ${price(base)}` }, data: [{ yAxis: ref }] }
            : undefined,
        }
      : {}),
  })
  return {
    ...o,
    animation: false,
    grid: compact ? { left: 0, right: 0, top: 4, bottom: 4 } : { left: 4, right: pct ? 96 : 4, top: 14, bottom: 0, containLabel: true },
    xAxis,
    yAxis: {
      ...o.yAxis, position: 'right', show: !compact, scale: true,
      // the previous close always in view, so the dotted line is there to compare with
      min: (v: { min: number; max: number }) => Math.min(v.min, ref) - (Math.max(v.max, ref) - Math.min(v.min, ref)) * 0.04,
      max: (v: { min: number; max: number }) => Math.max(v.max, ref) + (Math.max(v.max, ref) - Math.min(v.min, ref)) * 0.04,
      axisLabel: { ...o.yAxis.axisLabel, formatter: pct ? (x: number) => pctSigned(x, 1) : (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2)) },
    },
    tooltip: {
      ...o.tooltip, trigger: 'axis',
      formatter: (ps: { dataIndex: number; seriesIndex: number; value: (number | null)[] }[]) => {
        const p = ps.find((x) => x.seriesIndex === 0) ?? ps[0]
        const i = p.dataIndex
        const ts = one ? (p.value[0] as number) : d.t[i]
        const ses = SESSION[d.session[p.seriesIndex === 0 ? i : 0]] ?? ''
        const head = `${when(ts)}${ses && p.seriesIndex === 0 ? ` · ${ses}` : ''}`
        if (pct) return head + ps.filter((x) => x.value[1] !== null).map((x) => `<br>${x.seriesIndex === 0 ? me : vsName} <b>${pctSigned(x.value[1] as number)}</b>`).join('')
        const v = d.close[i]
        return `${head}<br><b>${price(v)}</b>${base ? ` <span style="color:${v >= base ? c.up : c.down}">${pctSigned(v / base - 1)}</span>` : ''}`
      },
    },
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
          Times in {d.tz}.{d.extended ? ' Shaded: pre-market and after hours.' : ''} Dotted line: {range === '1D' ? 'the previous close. Updates every minute.' : 'the close before these 5 days.'}
        </p>
      )}
    </>
  )
}
