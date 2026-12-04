import { EXT_LABEL, etDay, etTime } from '@/components/app/ExtendedPrice'
import type { Ext } from '@/components/app/ExtendedPrice'
import type { ChartColors } from '@/components/chart/EChart'

/** The newest price there is: the pre-market / after-hours / overnight price when there is one (and the setting shows
 *  it), else the live price during the session. The longer price charts end on it and their % badges count to it, so
 *  every range (1D up to Max) measures to the same price, like Yahoo. */
export type Latest = { price: number; date: string; label: string; ext: boolean }

const etDate = (s: number) => new Date(s * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) // YYYY-MM-DD
const etClock = (s: number) => new Date(s * 1000).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' })

export function latestPrice(price: number | null | undefined, live: boolean | null | undefined, ext: Ext | null | undefined): Latest | null {
  const now = Math.floor(Date.now() / 1000)
  if (ext?.price) {
    const t = ext.time ?? now
    return { price: ext.price, date: `${etDate(t)}T${etClock(t)}`, label: `${EXT_LABEL[ext.session]}, ${etDay(t)} ${etTime(t)}`, ext: true }
  }
  if (live && price) return { price, date: etDate(now), label: `Live ${etTime(now)}`, ext: false }
  return null
}

/** Daily dates and values with the newest price at the end: a point of its own after the last close (pre-market,
 *  after hours, or a session not stored yet), or in place of today's stored close while the market is open.
 *  scale: for a total-return line, the price is multiplied by the last day's adjusted / plain close. */
export function withLatest(dates: string[], vals: number[], latest: Latest | null | undefined, scale = 1) {
  const n = dates.length
  if (!latest || !n) return { dates, vals, added: false }
  const v = latest.price * scale
  const last = dates[n - 1]
  if (!latest.ext && latest.date <= last) return { dates, vals: [...vals.slice(0, -1), v], added: false }
  if (latest.date.slice(0, 10) < last) return { dates, vals, added: false } // older than what is stored
  return { dates: [...dates, latest.date], vals: [...vals, v], added: true }
}

/** A price tag on the price axis, like Yahoo: light on a dark screen, dark on a light one. */
export const axisTag = (c: ChartColors, text: string) => ({
  show: true, position: 'end', distance: 5, formatter: text, color: c.card, backgroundColor: c.text, padding: [3, 5], borderRadius: 3, fontSize: 11, fontWeight: 600,
})

/** A dashed line across the chart with its value in a tag on the price axis: the newest price, the previous close. */
export const tagLine = (c: ChartColors, value: number, text: string) => ({
  yAxis: value, lineStyle: { type: 'dashed', color: c.muted, width: 1 }, label: axisTag(c, text),
})

/** The dashed line at the newest price with its value in a tag on the price axis (the same as on the 1D / 5D charts). */
export function lastPriceLine(c: ChartColors, value: number, text: string) {
  return { symbol: 'none', silent: true, animation: false, data: [tagLine(c, value, text)] }
}

/** The crosshair under the mouse, like Yahoo: dashed lines, the time in a tag on the time axis and the price in a tag
 *  on the price axis. */
export function crosshair(c: ChartColors, xLabel: (v: number | string) => string, yLabel: (v: number) => string) {
  return {
    type: 'cross',
    lineStyle: { color: c.muted, type: 'dashed', width: 1 },
    crossStyle: { color: c.muted, type: 'dashed', width: 1 },
    // the same gap from the chart as the price tags of the dashed lines (axisPointer's default is 3, a mark line's 5)
    label: {
      margin: 5, color: c.card, backgroundColor: c.text, padding: [3, 5], borderRadius: 3, fontSize: 11, fontWeight: 600,
      formatter: (p: { axisDimension: string; value: number | string }) => (p.axisDimension === 'x' ? xLabel(p.value) : yLabel(Number(p.value))),
    },
  }
}
