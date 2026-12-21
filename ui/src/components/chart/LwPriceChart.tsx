import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts'
import type { IChartApi, ISeriesApi, MouseEventParams, SeriesMarker, SeriesType, Time, UTCTimestamp } from 'lightweight-charts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { EXT_ICON, EXT_LABEL, EXT_TINT } from '@/components/app/ExtendedPrice'
import type { ChartColors } from '@/components/chart/EChart'
import { useChartColors } from '@/components/chart/EChart'
import { pctSigned, tone } from '@/lib/format'
import { cn } from '@/lib/utils'

/** The price chart on TradingView Lightweight Charts (blueprint §9.5): a line / area or candles, volume underneath,
 *  pre-market and after hours shaded on the 1D / 5D charts, E / D / S markers, and a crosshair whose date and price
 *  tags sit on the axes in place of the tick labels. Fundamentals stay on ECharts.
 *
 *  Times: a daily chart uses 'YYYY-MM-DD'; an intraday chart uses seconds already shifted to the exchange's clock
 *  (t + utc_offset), so the UTC formatters below print New York time. */
export type LwPoint = { time: string | number; value: number }
export type LwCandle = { time: string | number; open: number; high: number; low: number; close: number }
export type LwLine = { name: string; color: string; data: LwPoint[]; main?: boolean }
export type LwMarker = { time: string | number; letter: 'E' | 'D' | 'S'; title: string; text: string }
export type LwProps = {
  /** a line per series (the company, and SPY / QQQ when compared); the main one gets the area fill */
  lines?: LwLine[]
  candles?: LwCandle[]
  volume?: { time: string | number; value: number; up: boolean }[]
  /** intraday: 0 pre-market, 1 regular, 2 after hours, 3 overnight, per point */
  sessions?: { time: number; s: number }[]
  markers?: LwMarker[]
  /** dashed lines with a tag on the price axis (previous close) */
  priceLines?: { price: number; title: string }[]
  intraday?: boolean
  percent?: boolean
  /** baseline price for the signed % change in the top-left legend (defaults to the first point of the range) */
  base?: number
  /** words for the newest point when it is a live / after-hours price instead of a close */
  lastLabel?: string
  /** studies, each in its own pane under the price with its name in the pane's corner ("RSI (14)"); levels = dotted guides */
  studies?: { name: string; color: string; data: LwPoint[]; levels?: number[] }[]
  className?: string
  /** the chart export dialog: draw in these colours (another theme) instead of the page's */
  colors?: ChartColors
  /** the chart export dialog: called once the chart has drawn its data */
  onChart?: (chart: IChartApi) => void
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SESSION_KEY: Record<number, keyof typeof EXT_ICON> = { 0: 'pre', 2: 'post', 3: 'overnight' }
// E in the accent colour, D in the text colour, S grey: told apart by letter and colour in every palette
const MARK_COLOR = (c: ChartColors, l: LwMarker['letter']) => (l === 'E' ? c.primary : l === 'D' ? c.text : c.muted)

function toDate(t: Time): Date {
  if (typeof t === 'number') return new Date(t * 1000)
  if (typeof t === 'string') return new Date(t + 'T00:00:00Z')
  return new Date(Date.UTC(t.year, t.month - 1, t.day))
}
const hm = (d: Date) => {
  const h = d.getUTCHours()
  const m = d.getUTCMinutes()
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
const dayText = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
const timeKey = (t: string | number | Time) => (typeof t === 'object' ? `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}` : String(t))

const fmtPrice = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)}%`
const fmtVol = (v: number) => (v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : String(Math.round(v)))
const alpha = (hex: string, a: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + a : hex)

type Legend = { when: string; session?: keyof typeof EXT_ICON; rows: { name: string; color: string; text: string; change?: number | null }[]; vol?: string; ohlc?: string; ohlcChange?: number | null; event?: { title: string; text: string }; studies?: string[] }

export default function LwPriceChart({ lines = [], candles, volume, sessions, markers, priceLines, intraday, percent, base, lastLabel, studies, className, colors, onChart }: LwProps) {
  const pageColors = useChartColors()
  const c = colors ?? pageColors
  const box = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const [legend, setLegend] = useState<Legend | null>(null)
  const [hovering, setHovering] = useState(false)
  const [paneTops, setPaneTops] = useState<number[]>([])

  const fmtV = percent ? fmtPct : fmtPrice
  const refBase = useMemo(
    () => base ?? (candles?.length ? candles[0].close : lines.find((l) => l.main)?.data[0]?.value),
    [base, candles, lines],
  )
  const lastKey = useMemo(() => {
    const d = candles?.length ? candles[candles.length - 1].time : lines.find((l) => l.main)?.data.at(-1)?.time
    return d === undefined ? null : String(d)
  }, [candles, lines])
  const whenText = useMemo(
    () => (t: Time) => {
      if (lastLabel && timeKey(t) === lastKey) return lastLabel
      const d = toDate(t)
      return intraday ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${hm(d)} ET` : dayText(d)
    },
    [intraday, lastLabel, lastKey],
  )

  useEffect(() => {
    const el = box.current
    if (!el) return
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: c.muted,
        fontSize: 11,
        fontFamily: getComputedStyle(document.body).fontFamily,
        attributionLogo: false, // the TradingView link sits under the chart instead (Apache-2.0 NOTICE)
      },
      grid: { vertLines: { visible: false }, horzLines: { color: alpha(c.border, '') } },
      rightPriceScale: { borderVisible: false, minimumWidth: 64, entireTextOnly: true, scaleMargins: { top: 0.1, bottom: volume?.length ? 0.24 : 0.08 } },
      timeScale: {
        // intraday ticks in 12-hour New York time ("10 AM", "1:30 PM"); daily ticks show year / month / "Mon D" (never bare day digits)
        tickMarkFormatter: intraday
          ? (t: Time, kind: number) => { const d = toDate(t); return kind <= 2 ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}` : d.getUTCMinutes() ? hm(d).replace(' ', '\u00a0') : `${d.getUTCHours() % 12 || 12} ${d.getUTCHours() < 12 ? 'AM' : 'PM'}` }
          : (t: Time, kind: number) => { const d = toDate(t); return kind === 0 ? String(d.getUTCFullYear()) : kind === 1 ? MONTHS[d.getUTCMonth()] : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}` },
        borderVisible: false, timeVisible: !!intraday, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
      crosshair: {
        mode: CrosshairMode.Magnet,
        // the date and price tags replace the axis labels under them (they are drawn over the axis, opaque)
        vertLine: { color: c.muted, style: LineStyle.Dashed, width: 1, labelBackgroundColor: c.text },
        horzLine: { color: c.muted, style: LineStyle.Dashed, width: 1, labelBackgroundColor: c.text },
      },
      // vertical swipes scroll the page on phones; horizontal drag still pans the chart
      handleScroll: { vertTouchDrag: false, horzTouchDrag: true, mouseWheel: false, pressedMouseMove: true },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: { time: true, price: false } },
      localization: {
        locale: 'en-US',
        // prices are formatted per series (priceFormat below): a study pane (RSI) has its own scale
        timeFormatter: (t: Time) => {
          const d = toDate(t)
          return intraday ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${hm(d)}` : dayText(d)
        },
      },
    })
    chartRef.current = chart

    // the hours outside the regular session: a soft band behind the line (a full-height column per minute)
    if (intraday && sessions?.length) {
      const band = chart.addSeries(HistogramSeries, { priceScaleId: 'sess', lastValueVisible: false, priceLineVisible: false, base: 0 })
      band.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false })
      band.setData(sessions.map((p) => ({ time: p.time as UTCTimestamp, value: 1, color: p.s === 1 ? 'rgba(0,0,0,0)' : alpha(c.muted, '1c') })))
    }

    let main: ISeriesApi<SeriesType> | null = null
    const all: { s: ISeriesApi<SeriesType>; name: string; color: string; isMain?: boolean }[] = []
    if (candles?.length) {
      const s = chart.addSeries(CandlestickSeries, {
        priceFormat: { type: 'custom', formatter: fmtV, minMove: 0.01 },
        upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down, wickUpColor: c.up, wickDownColor: c.down,
        priceLineColor: c.muted, priceLineStyle: LineStyle.Dashed,
      })
      s.setData(candles.map((k) => ({ ...k, time: k.time as Time })))
      main = s
      all.push({ s, name: 'Price', color: c.text, isMain: true })
    }
    for (const l of lines) {
      const opts = { priceFormat: { type: 'custom' as const, formatter: fmtV, minMove: percent ? 0.0001 : 0.01 }, color: l.color, lineWidth: (l.main ? 2 : 1.5) as 2 | 1, priceLineVisible: !!l.main, priceLineStyle: LineStyle.Dashed, priceLineColor: c.muted, crosshairMarkerRadius: 4, lastValueVisible: !!l.main || !!percent }
      const s = l.main && !percent && lines.length === 1
        ? chart.addSeries(AreaSeries, { ...opts, lineColor: l.color, topColor: alpha(l.color, '33'), bottomColor: alpha(l.color, '00') })
        : chart.addSeries(LineSeries, opts)
      s.setData(l.data.map((p) => ({ time: p.time as Time, value: p.value })))
      if (l.main || !main) main = s
      all.push({ s, name: l.name, color: l.color, isMain: !!l.main })
    }
    if (main && priceLines) for (const p of priceLines) main.createPriceLine({ price: p.price, color: c.muted, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: true, title: p.title })

    let vol: ISeriesApi<'Histogram'> | null = null
    if (volume?.length) {
      vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false })
      vol.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false })
      vol.setData(volume.map((v) => ({ time: v.time as Time, value: v.value, color: alpha(v.up ? c.up : c.down, '55') })))
    }

    // studies: one pane each under the price, about 90 px high, a dotted line per level (30 / 70 for RSI)
    const st: ISeriesApi<'Line'>[] = []
    ;(studies ?? []).forEach((x, i) => {
      const s = chart.addSeries(LineSeries, { color: x.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, crosshairMarkerRadius: 3, priceFormat: { type: 'custom', formatter: (v: number) => v.toFixed(0), minMove: 0.1 } }, i + 1)
      s.setData(x.data.map((p) => ({ time: p.time as Time, value: p.value })))
      s.priceScale().applyOptions({ scaleMargins: { top: 0.15, bottom: 0.15 }, minimumWidth: 64, entireTextOnly: true })
      for (const lv of x.levels ?? []) s.createPriceLine({ price: lv, color: c.muted, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: '' })
      chart.panes()[i + 1]?.setHeight(90)
      st.push(s)
    })
    // where each study pane starts, for its name in the corner
    const tops = () => { const ps = chart.panes(); let y = 0; const out: number[] = []; ps.forEach((p, i) => { if (i) out.push(y + 1); y += p.getHeight() + 1 }); setPaneTops(out) }
    const ro = studies?.length ? new ResizeObserver(() => requestAnimationFrame(tops)) : null
    if (ro) { ro.observe(el); requestAnimationFrame(tops) } else setPaneTops([])

    const evAt = new Map<string, LwMarker>()
    if (main && markers?.length) {
      const ms: SeriesMarker<Time>[] = markers.map((m) => {
        evAt.set(String(m.time), m)
        return { time: m.time as Time, position: 'belowBar', shape: 'circle', color: MARK_COLOR(c, m.letter), text: m.letter, size: 0.8 }
      })
      createSeriesMarkers(main, ms)
    }
    chart.timeScale().fitContent()

    // the legend in the top-left corner: the hovered point, or the newest one
    const show = (p?: MouseEventParams<Time>) => {
      const t = p?.time ?? (main ? (main.data().at(-1)?.time as Time | undefined) : undefined)
      if (t === undefined) return setLegend(null)
      const rows = all.map(({ s, name, color, isMain }) => {
        const d = (p ? p.seriesData.get(s) : s.data().at(-1)) as { value?: number; close?: number } | undefined
        const v = d?.value ?? d?.close
        const change = !percent && isMain && v !== undefined && refBase ? v / refBase - 1 : null
        return { name, color, text: v === undefined ? '–' : fmtV(v), change }
      })
      const k = (p ? p.seriesData.get(all[0]?.s) : all[0]?.s.data().at(-1)) as { open?: number; high?: number; low?: number; close?: number } | undefined
      const vd = vol ? ((p ? p.seriesData.get(vol) : vol.data().at(-1)) as { value?: number } | undefined) : undefined
      const sess = intraday && sessions?.length ? sessions.find((x) => x.time === t)?.s : undefined
      setLegend({
        when: whenText(t),
        session: sess !== undefined ? SESSION_KEY[sess] : undefined,
        rows: candles?.length ? [] : rows,
        ohlc: candles?.length && k?.open !== undefined ? `O ${fmtPrice(k.open)}  H ${fmtPrice(k.high!)}  L ${fmtPrice(k.low!)}  C ${fmtPrice(k.close!)}` : undefined,
        ohlcChange: candles?.length && !percent && k?.close !== undefined && refBase ? k.close / refBase - 1 : null,
        vol: vd?.value !== undefined ? fmtVol(vd.value) : undefined,
        event: evAt.get(timeKey(t)),
        studies: st.map((s) => { const d = (p ? p.seriesData.get(s) : s.data().at(-1)) as { value?: number } | undefined; return d?.value === undefined ? '–' : d.value.toFixed(1) }),
      })
    }
    show()
    let exportTimer: number | undefined
    if (onChart) {
      requestAnimationFrame(() => {
        if (el.clientWidth > 0 && el.clientHeight > 0) chart.resize(el.clientWidth, el.clientHeight)
        chart.timeScale().fitContent()
        exportTimer = window.setTimeout(() => {
          chart.timeScale().fitContent()
          requestAnimationFrame(() => onChart(chart))
        }, 80)
      })
    }
    chart.subscribeCrosshairMove((p) => {
      const on = p.time !== undefined && !!p.point
      setHovering(on)
      show(on ? p : undefined)
    })
    return () => {
      window.clearTimeout(exportTimer)
      ro?.disconnect()
      chart.remove()
      chartRef.current = null
    }
    // the chart is rebuilt when its data or colours change: cheap at these sizes, and no stale series left behind
  }, [c, lines, candles, volume, sessions, markers, priceLines, intraday, percent, refBase, fmtV, whenText, studies])

  return (
    <div className={cn('relative min-h-[320px]', className)}>
      <div ref={box} className="absolute inset-0" />
      {(studies ?? []).map((x, i) => paneTops[i] !== undefined && (
        <div key={x.name} className="pointer-events-none absolute left-1 z-[2] rounded bg-card/85 px-1.5 py-0.5 text-[11px] font-semibold num" style={{ top: paneTops[i] + 2 }}>
          {x.name} <span className="font-medium" style={{ color: x.color }}>{legend?.studies?.[i] ?? ''}</span>
        </div>
      ))}
      {legend && (
        <div className={cn('pointer-events-none absolute top-1 left-1 z-[2] max-w-[calc(100%-5rem)] rounded-md bg-card/85 px-2 py-1 text-xs num', hovering && 'bg-popover/95 shadow-sm')}>
          <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
            <span>{legend.when}</span>
            {legend.session && (() => {
              const Icon = EXT_ICON[legend.session]
              return (
                <span className="inline-flex items-center gap-1 font-medium">
                  <span>·</span>
                  <Icon aria-hidden className={cn('size-3.5', EXT_TINT[legend.session])} />
                  <span>{EXT_LABEL[legend.session]}</span>
                </span>
              )
            })()}
          </div>
          {legend.ohlc && (
            <div className="flex flex-wrap items-baseline gap-x-2 font-medium whitespace-pre">
              <span>{legend.ohlc}</span>
              {legend.ohlcChange !== null && legend.ohlcChange !== undefined && (
                <span className={tone(legend.ohlcChange)}>{pctSigned(legend.ohlcChange)}</span>
              )}
            </div>
          )}
          {legend.rows.length > 0 && (
            <div className="flex flex-wrap gap-x-3">
              {legend.rows.map((r) => (
                <span key={r.name} className="inline-flex items-center gap-1 font-medium">
                  {legend.rows.length > 1 && <span className="size-2 rounded-full" style={{ background: r.color }} />}
                  {legend.rows.length > 1 && <span className="text-muted-foreground">{r.name}</span>}
                  <span>{r.text}</span>
                  {r.change !== null && r.change !== undefined && (
                    <span className={cn('ml-0.5', tone(r.change))}>{pctSigned(r.change)}</span>
                  )}
                </span>
              ))}
            </div>
          )}
          {legend.vol && <div className="text-muted-foreground">Volume {legend.vol}</div>}
          {legend.event && (
            <div className="mt-1 border-t pt-1">
              <span className="font-semibold">{legend.event.title}</span>
              <div className="text-muted-foreground">{legend.event.text}</div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
