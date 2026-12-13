// The Compare page keeps the whole chart in its address, exactly like the old screen, so Back / Forward, saved
// charts and links from other pages work in both designs:
//   #/compare?t=AAPL,MSFT&v=fin|price
//   fin:   f=number~number~number (up to 4), c=line~bar~line, p=FY|Q|TTM, m=value|growth|index, from=year, to=year,
//          vl=auto|on|off (numbers on the chart), e=0 (no analyst estimates), h=AAPL (hidden companies), ls=1 (log scale)
//   Every letter has a default that matches what older versions did, so an old link or saved chart opens unchanged.
//   price: r=1D..All, pm=price|total, sc=lin|log
import { ABOUT } from './numbers'

export type Period = 'FY' | 'Q' | 'TTM'
export type Mode = 'value' | 'growth' | 'index'
export type ChartType = 'line' | 'bar'
export type Chart = {
  t: string[]; v: '' | 'fin' | 'price'; f: string[]; c: ChartType[]; p: Period; m: Mode; from: string; to: string
  r: string; pm: 'price' | 'total'; sc: 'lin' | 'log'; vl: 'auto' | 'on' | 'off'; e: boolean; h: string[]; y: string; ls: boolean
}
export type Field = { key: string; label: string; fmt: string; unknown?: boolean }
export type FieldGroup = { group: string; fields: Field[] }

export const MAX_NUMBERS = 4
export const SHAPES = ['circle', 'diamond', 'triangle', 'rect'] as const
export const PRICE_RANGES = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', '10Y', 'Max', 'All']
const RANGE_DAYS: Record<string, number> = { '1M': 31, '3M': 92, '6M': 183, '1Y': 365, '3Y': 1096, '5Y': 1826, '10Y': 3652 }
export const EXTRA_COLORS = ['#0b3d91', '#c0392b', '#16a085', '#f39c12', '#2c3e50', '#7f8c8d', '#a0522d', '#ff6f91']

const list = (s: string | null, sep: string) => (s || '').split(sep).filter(Boolean)
const oneOf = <T extends string>(v: string | null, all: readonly T[], fallback: T) => (all.includes(v as T) ? (v as T) : fallback)

export function readChart(p: URLSearchParams): Chart {
  const f = list(p.get('f') || 'item:revenue', '~').slice(0, MAX_NUMBERS)
  const c = list(p.get('c') || 'line', '~')
  return {
    t: list(p.get('t'), ',').map((x) => x.toUpperCase()),
    v: oneOf(p.get('v'), ['', 'fin', 'price'] as const, ''),
    f,
    c: f.map((_, i) => (c[i] === 'bar' ? 'bar' : 'line')),
    p: oneOf(p.get('p'), ['FY', 'Q', 'TTM'] as const, 'TTM'),
    m: oneOf(p.get('m'), ['value', 'growth', 'index'] as const, 'value'),
    from: p.get('from') || '',
    to: p.get('to') || '',
    r: oneOf(p.get('r'), PRICE_RANGES, '1Y'),
    pm: oneOf(p.get('pm'), ['price', 'total'] as const, 'price'),
    sc: oneOf(p.get('sc'), ['lin', 'log'] as const, 'lin'),
    vl: oneOf(p.get('vl'), ['auto', 'on', 'off'] as const, 'auto'),
    e: p.get('e') !== '0',
    h: list(p.get('h'), ','),
    y: p.get('y') || '',
    ls: p.get('ls') === '1',
  }
}

export function writeChart(c: Chart): string {
  const p = new URLSearchParams({ t: c.t.join(','), v: c.v, f: c.f.join('~'), c: c.c.join('~'), p: c.p, m: c.m, from: c.from, to: c.to, r: c.r, pm: c.pm, sc: c.sc, vl: c.vl })
  if (!c.v) p.delete('v')
  if (!c.e) p.set('e', '0')
  if (c.h.length) p.set('h', c.h.join(','))
  if (c.y) p.set('y', c.y)
  if (c.ls) p.set('ls', '1')
  return p.toString()
}

export function sinceDate(range: string, lastDate: string) {
  const last = new Date(lastDate)
  if (range === 'YTD') return `${last.getFullYear()}-01-01`
  return new Date(last.getTime() - (RANGE_DAYS[range] ?? 1e6) * 864e5).toISOString().slice(0, 10)
}

/** Own colour per company, kept like the old screen does: "AAPL:#1d5fd1,NVDA:#27ae60". */
export const colorMap = (text: string): Record<string, string> => Object.fromEntries(text.split(',').filter(Boolean).map((x) => x.split(':') as [string, string]))

const mix = (hex: string, k: number) => {
  const h = hex.replace('#', '')
  if (h.length !== 6) return hex
  const ch = (i: number) => Math.round(parseInt(h.slice(i, i + 2), 16) * (1 - k) + 255 * k).toString(16).padStart(2, '0')
  return `#${ch(0)}${ch(2)}${ch(4)}`
}
/** Colour of one company's number. One company: every number its own colour. Several companies: the
    company's colour; in one combined chart a lighter shade of it for the 2nd, 3rd and 4th number, while in the
    stacked small charts (a chart per number) a company keeps exactly its own colour in every chart. */
export function numberColor(colors: string[], palette: string[], ti: number, mi: number, stacked = false) {
  const own = colors[ti]
  if (colors.length === 1) return [own, ...palette.filter((c) => c !== own)][mi % palette.length]
  if (stacked) return own
  return mi ? mix(own, [0, 0.35, 0.55, 0.7][mi] ?? 0.7) : own
}

export const csvLine = (cells: unknown[]) => cells.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')

/** Each company's colour in a chart: its own chosen colour (pref state.cmpColors), else by its place in the chart. */
export const tickerColor = (t: string, all: string[], cmap: Record<string, string>, palette: string[]) => chartColors(all, cmap, palette)[t] ?? palette[0]

const rgb = (hex: string) => { const h = hex.replace('#', ''); return h.length === 6 ? [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) : null }
const near = (a: string, b: string) => { const x = rgb(a), y = rgb(b); return !!x && !!y && Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 70 }

/** Every company's colour: a colour picked for it, else the palette in order, skipping colours that another
    company in the chart already has (a picked red for AAPL made the 8th company red too). */
export function chartColors(all: string[], cmap: Record<string, string>, palette: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const taken = all.map((t) => cmap[t]).filter(Boolean)
  const free = palette.filter((c) => !taken.some((x) => near(x, c)))
  let i = 0
  for (const t of all) {
    if (cmap[t]) { out[t] = cmap[t]; continue }
    out[t] = free.length ? free[i % free.length] : palette[all.indexOf(t) % palette.length]
    i++
  }
  return out
}

/* ------------------------------------------------------------------ the readable address (blueprint §6.4)
 * /compare/nvda,amd,avgo?metric=gross_margin&range=10y
 *   path: the companies (lower case, BRK-B style); metric: the numbers, comma separated, written without "item:" /
 *   "metric:" (val:, est:, seg: keep theirs); range: 10y (financials: the last 10 reported years) or 1y / ytd / max
 *   (price); the other letters of the stored form (v, c, p, m, from, to, pm, sc, vl, e, h, y, ls) only when they
 *   differ from the default. Saved charts, Home and the "compare" view choice keep the stored form (writeChart). */
/** Statement lines (item:...) the app knows by name, so a bare "revenue" in a link reads back as item:revenue
 *  (a fixed list: a link must read the same before and after the number list has loaded). */
const ITEM_KEYS = new Set(Object.keys(ABOUT).filter((k) => k.startsWith('item:')).map((k) => k.slice(5)))
const encMetric = (k: string) => (k.startsWith('item:') && ITEM_KEYS.has(k.slice(5)) ? k.slice(5) : k.startsWith('metric:') && !ITEM_KEYS.has(k.slice(7)) ? k.slice(7) : k)
const decMetric = (k: string) => (k.includes(':') ? k : ITEM_KEYS.has(k) ? `item:${k}` : `metric:${k}`)
const PRICE_RANGE_SET = new Set(PRICE_RANGES.map((r) => r.toLowerCase()))

export function toUrl(c: Chart): string {
  const path = `/compare${c.t.length ? '/' + c.t.map((t) => t.toLowerCase()).join(',') : ''}`
  const stored = new URLSearchParams(writeChart(c))
  const def = new URLSearchParams(writeChart({ ...readChart(new URLSearchParams()), t: c.t }))
  const out = new URLSearchParams()
  if (c.v) out.set('v', c.v)
  if (stored.get('f') !== def.get('f')) out.set('metric', c.f.map(encMetric).join(','))
  const rel = /^\d+y$/.test(c.from) && !c.to
  if (c.v === 'price') { if (c.r !== '1Y') out.set('range', c.r.toLowerCase()) }
  else if (rel) out.set('range', c.from)
  for (const [k, v] of stored) {
    if (k === 't' || k === 'f' || k === 'v' || k === 'r' || (k === 'from' && rel)) continue
    if (v !== (def.get(k) ?? '') && v !== '') out.set(k, v)
  }
  // the price range is kept for when you switch views, the financial range likewise
  if (c.v !== 'price' && c.r !== '1Y') out.set('r', c.r)
  const qs = out.toString().replace(/%2C/g, ',').replace(/%3A/g, ':').replace(/%7E/g, '~')
  return qs ? `${path}?${qs}` : path
}

/** The chart in a readable address (list = the part after /compare/). */
export function fromUrl(list: string, p: URLSearchParams): Chart {
  const s = new URLSearchParams()
  s.set('t', list.split(',').map((x) => x.trim().toUpperCase().replace(/\./g, '-')).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(','))
  const metric = p.get('metric')
  if (metric) s.set('f', metric.split(',').filter(Boolean).map(decMetric).join('~'))
  const range = (p.get('range') || '').toLowerCase()
  for (const [k, v] of p) if (k !== 'metric' && k !== 'range') s.set(k, v)
  if (range) {
    if (p.get('v') === 'price' || (!/^\d+y$/.test(range) && PRICE_RANGE_SET.has(range))) s.set('r', PRICE_RANGES.find((r) => r.toLowerCase() === range) ?? '1Y')
    else if (/^\d+y$/.test(range)) { s.set('from', range); s.delete('to') }
  }
  return readChart(s)
}

/** A readable Compare link for other pages: compareHref(['NVDA', 'AMD']) = /compare/nvda,amd */
export const compareHref = (t: string[], extra: Partial<Chart> = {}) => toUrl({ ...readChart(new URLSearchParams()), t, ...extra })
