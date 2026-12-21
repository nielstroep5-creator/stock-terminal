// How numbers are written, the same on every page (the same rules as the old screen).
export type Fmt = 'pct' | 'pct2' | 'x' | 'usdps' | 'usd' | 'shares' | 'num' | 'idx'
export type Unit = 'K' | 'M' | 'B' | 'auto'

const DASH = '–'
const MINUS = '−' // a real minus sign: as wide as a plus, and it doesn't break a line like a hyphen can
const isNum = (v: unknown): v is number => typeof v === 'number' && !Number.isNaN(v)

/** 5.18T, 478.8B, 93.0B, 12.3M: one fixed precision per unit (blueprint §4.1), so $93.0B sits next to $216.8B */
export function big(v: number | null | undefined): string {
  if (!isNum(v)) return DASH
  if (v < 0) return MINUS + big(-v)
  const a = Math.abs(v)
  if (a >= 1e12) return (v / 1e12).toFixed(2) + 'T'
  if (a >= 1e9) return (v / 1e9).toFixed(1) + 'B'
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M'
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export function fmt(v: number | null | undefined, f: Fmt | string = 'num', opts: { unit?: Unit; noX?: boolean } = {}): string {
  if (!isNum(v)) return DASH
  if (v < 0 && !Object.is(v, -0)) {
    const body = fmt(-v, f, opts)
    return shownZero(body) ? body : MINUS + body
  }
  const a = Math.abs(v)
  switch (f) {
    case 'pct':
    case 'pct2':
      // 1,016% rather than 1016.0%: past 1,000% decimals add nothing
      if (a >= 10) return Math.round(v * 100).toLocaleString('en-US') + '%'
      return (v * 100).toFixed(f === 'pct2' ? 2 : 1) + '%'
    case 'idx':
      // an index (first year = 100): whole numbers past 100, one decimal below
      return v.toLocaleString('en-US', { maximumFractionDigits: a >= 100 ? 0 : 1 })
    case 'x':
      return v.toFixed(a >= 100 ? 0 : 1) + (opts.noX ? '' : 'x')
    case 'usdps':
      return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    case 'shares':
    case 'usd':
      if (opts.unit === 'K') return (v / 1e3).toLocaleString('en-US', { maximumFractionDigits: 0 })
      // millions: whole numbers, one fixed decimal below 100M (45.0, never 45 next to 45.3); no ".00" on millions
      if (opts.unit === 'M') {
        const d = a < 1e8 ? 1 : 0
        return (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
      }
      if (opts.unit === 'B') return (v / 1e9).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      return big(v)
    default:
      return v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  }
}

/** The same number with its sign: "+12.4B", "−3.1%", "0.0%" (a real minus sign, never a hyphen).
 *  Every change shown in the app carries a sign, so colour is never the only cue (blueprint §4.8). */
export function signed(v: number | null | undefined, f: Fmt | string = 'num', opts: { unit?: Unit; noX?: boolean } = {}): string {
  if (!isNum(v)) return DASH
  const body = fmt(Math.abs(v), f, opts)
  // a value that rounds to zero is written without a sign: "0.0%", never "−0.0%"
  if (shownZero(body)) return body
  return v > 0 ? '+' + body : v < 0 ? MINUS + body : body
}

/** True for a written number that reads as zero ("0", "0.0%", "0.00", "0.0x"): it gets no sign, arrow or colour. */
export const shownZero = (s: string) => /^0(\.0+)?(%|x| pp)?$/.test(s.replace(/^[+−-]/, ''))

/** A change in percentage points ("+2.1 pp"), for margins and other ratios: never a growth rate of a margin. */
export function pp(v: number | null | undefined, digits = 1): string {
  if (!isNum(v)) return DASH
  const a = Math.abs(v * 100).toFixed(digits)
  if (shownZero(a)) return `${a} pp`
  return `${v > 0 ? '+' : v < 0 ? MINUS : ''}${a} pp`
}

/** ▲ / ▼ for headline changes (price headers, change pills, index cards, tiles, heatmap tiles, hover cards).
 *  Not inside dense number tables: there the sign alone is enough (blueprint §8.2). */
export function arrow(v: number | null | undefined): string {
  return !isNum(v) || v === 0 ? '' : v > 0 ? '▲' : '▼'
}

/** A number with exactly `digits` decimals ("33.0", "1,204.50"): one precision per column, never trimmed. */
export function fixed(v: number | null | undefined, digits = 1): string {
  if (!isNum(v)) return DASH
  if (v < 0 && !Object.is(v, -0)) return MINUS + fixed(-v, digits)
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** +1.17% / −0.40% */
export function pctSigned(v: number | null | undefined, digits = 2): string {
  if (!isNum(v)) return DASH
  const a = Math.abs(v * 100)
  const body = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toFixed(digits)
  if (shownZero(body)) return body + '%'      // −0.004% at 2 decimals is "0.00%", not "−0.00%"
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${body}%`
}

export const money = (v: number | null | undefined) => {
  if (!isNum(v)) return DASH
  const body = '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return v < 0 && !shownZero(body.slice(1)) ? MINUS + body : body
}

/** Text colour for a number where up is good and down is bad. */
// below 0.005% a change reads as 0.00% (or 0.0%): no colour, like no change
export const tone = (v: number | null | undefined) => (!isNum(v) || Math.abs(v) < 5e-5 ? '' : v > 0 ? 'text-up' : 'text-down')

/** SEC names come in capitals ("NVIDIA CORP"): make them readable. */
export function niceName(n: string | null | undefined): string {
  if (!n || n !== n.toUpperCase()) return n || ''
  const trimmed = n.trim()
  if (trimmed.length <= 4 && /^[A-Z0-9.&-]+$/.test(trimmed)) return trimmed
  return n
    .toLowerCase()
    .replace(/(^|[\s\-&(.])([a-z])/g, (_m, a: string, c: string) => a + c.toUpperCase())
    .replace(/ \/[a-z]{2}\/?$/i, '')
}

/** Nov 13, 2026 */
export function day(d: string | null | undefined, year = true): string {
  if (!d) return DASH
  return new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
}

/** A short date for narrow phone tables: "Apr 7 '24". */
export function dayShort(d: string | null | undefined): string {
  if (!d) return DASH
  return `${day(d, false)} '${d.slice(2, 4)}`
}

/** Axis labels for daily dates: "Mar 4" on short ranges, "Mar '26" on longer ones, years on very long ones. */
export function dateTick(dates: string[]) {
  const span = dates.length > 1 ? (+new Date(dates[dates.length - 1]) - +new Date(dates[0])) / 864e5 : 0
  return (v: string) => {
    if (!/^\d{4}-\d\d-\d\d/.test(v)) return v
    const d = new Date(v.slice(0, 10) + 'T12:00:00')
    if (span > 12 * 366) return String(d.getFullYear())
    if (span > 100) return d.toLocaleDateString('en-US', { month: 'short' }) + " '" + String(d.getFullYear()).slice(2)
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }
}

/** Axis labels for a daily date axis: only on the first day of a month (or year, or week for short ranges),
 *  thinned to about 8, so a label never repeats ("Mar '26 Mar '26") and the newest month shows too. */
export function dateAxis(dates: string[]) {
  const span = dates.length > 1 ? (+new Date(dates[dates.length - 1]) - +new Date(dates[0])) / 864e5 : 0
  const unit = span > 12 * 366 ? 'y' : span > 100 ? 'm' : 'd'
  const key = (v: string) => (unit === 'y' ? v.slice(0, 4) : unit === 'm' ? v.slice(0, 7) : v.slice(0, 10))
  const starts: number[] = []
  dates.forEach((v, i) => {
    if (i > 0 && key(v) !== key(dates[i - 1])) starts.push(i)
  })
  // for short ranges (days) label about weekly; otherwise every n-th month or year start
  const pool = unit === 'd' ? dates.map((_, i) => i).filter((i) => i > 0) : starts
  const n = Math.max(1, Math.ceil(pool.length / 8))
  const show = new Set(pool.filter((_, k) => (pool.length - 1 - k) % n === 0))
  return { formatter: dateTick(dates), interval: (i: number) => show.has(i) }
}
