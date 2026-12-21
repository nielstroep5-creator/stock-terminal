// The Compare page keeps the whole chart in its address, exactly like the old screen, so Back / Forward, saved
// charts and links from other pages work in both designs:
//   #/compare?t=AAPL,MSFT&v=fin|price
//   fin:   f=number~number~number (up to 4), c=line~bar~line, p=FY|Q|TTM, m=value|growth|index, from=year, to=year,
//          vl=auto|on|off (numbers on the chart), e=0 (no analyst estimates), h=AAPL (hidden companies), ls=1 (log scale)
//   Every letter has a default that matches what older versions did, so an old link or saved chart opens unchanged.
//   price: r=1D..All, pm=price|total, sc=lin|log
//   studio (Step 2b): an f entry may be "NVDA@seg:..." (only that company) or a formula "fx!div!item:sbc!item:fcf!pct!SBC_%_of_FCF";
//          c also takes area / stack; so=series options (~ per f entry: L|R axis, c<hex> colour, avg|med|v<number> reference
//          line, h hidden, joined by _); ti=chart title; bm=1 board mode, b=a board chart (repeated), bc=2 two columns
import { ABOUT } from './numbers'

export type Period = 'FY' | 'Q' | 'TTM'
export type Mode = 'value' | 'growth' | 'index'
export type ChartType = 'line' | 'bar' | 'area' | 'stack'
export const CHART_TYPES: ChartType[] = ['line', 'bar', 'area', 'stack']
export type Chart = {
  t: string[]; v: '' | 'fin' | 'price'; f: string[]; c: ChartType[]; p: Period; m: Mode; from: string; to: string
  r: string; pm: 'price' | 'total'; sc: 'lin' | 'log'; vl: 'auto' | 'on' | 'off'; e: boolean; h: string[]; y: string; ls: boolean; trim: boolean
  /** per f entry: series options (see SeriesOpt) */
  so: string[]; ti: string; bm: boolean; b: string[]; bc: 1 | 2
}
/** key: the number (item:revenue, fx!...); only: the one company it is drawn for (a cherry-picked series) */
export type Field = { key: string; label: string; fmt: string; unknown?: boolean; only?: string; entry?: string }
export type FieldGroup = { group: string; fields: Field[] }

export const MAX_NUMBERS = 6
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
    c: f.map((_, i) => (CHART_TYPES.includes(c[i] as ChartType) ? (c[i] as ChartType) : 'line')),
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
    trim: p.get('trim') === '1',
    so: f.map((_, i) => (p.get('so') || '').split('~')[i] ?? ''),
    ti: p.get('ti') || '',
    bm: p.get('bm') === '1',
    b: p.getAll('b').filter(Boolean).slice(0, 12),
    bc: p.get('bc') === '2' ? 2 : 1,
  }
}

export function writeChart(c: Chart): string {
  const p = new URLSearchParams({ t: c.t.join(','), v: c.v, f: c.f.join('~'), c: c.c.join('~'), p: c.p, m: c.m, from: c.from, to: c.to, r: c.r, pm: c.pm, sc: c.sc, vl: c.vl })
  if (!c.v) p.delete('v')
  if (!c.e) p.set('e', '0')
  if (c.h.length) p.set('h', c.h.join(','))
  if (c.y) p.set('y', c.y)
  if (c.ls) p.set('ls', '1')
  if (c.trim) p.set('trim', '1')
  if (c.so.some(Boolean)) p.set('so', c.so.join('~'))
  if (c.ti) p.set('ti', c.ti)
  if (c.bm) p.set('bm', '1')
  for (const b of c.b) p.append('b', b)
  if (c.bc === 2) p.set('bc', '2')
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
const encOne = (k: string) => (k.startsWith('item:') && ITEM_KEYS.has(k.slice(5)) ? k.slice(5) : k.startsWith('metric:') && !ITEM_KEYS.has(k.slice(7)) ? k.slice(7) : k)
const decOne = (k: string) => (k.includes(':') ? k : ITEM_KEYS.has(k) ? `item:${k}` : `metric:${k}`)
/* "NVDA@seg:..." keeps its company; a formula (fx!...) is written as it is */
const encMetric = (e: string) => { const { only, key } = splitEntry(e); return (only ? `${only.toLowerCase()}@` : '') + (key.startsWith('fx!') ? key : encOne(key)) }
const decMetric = (e: string) => { const { only, key } = splitEntry(e); return (only ? `${only.toUpperCase()}@` : '') + (key.startsWith('fx!') ? key : decOne(key)) }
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
    if (k === 'b') { out.append('b', v); continue }
    if (k === 'c' && c.c.every((x) => x === 'line')) continue
    if (v !== (def.get(k) ?? '') && v !== '') out.set(k, v)
  }
  // the price range is kept for when you switch views, the financial range likewise
  if (c.v !== 'price' && c.r !== '1Y') out.set('r', c.r)
  const qs = out.toString().replace(/%2C/g, ',').replace(/%3A/g, ':').replace(/%7E/g, '~').replace(/%21/g, '!').replace(/%40/g, '@').replace(/%7C/g, '|')
  return qs ? `${path}?${qs}` : path
}

/** The chart in a readable address (list = the part after /compare/). */
export function fromUrl(list: string, p: URLSearchParams): Chart {
  const s = new URLSearchParams()
  s.set('t', list.split(',').map((x) => x.trim().toUpperCase().replace(/\./g, '-')).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(','))
  const metric = p.get('metric')
  if (metric) s.set('f', metric.split(',').filter(Boolean).map(decMetric).join('~'))
  const range = (p.get('range') || '').toLowerCase()
  for (const [k, v] of p) if (k !== 'metric' && k !== 'range') { if (k === 'b') s.append(k, v); else s.set(k, v) }
  if (range) {
    if (p.get('v') === 'price' || (!/^\d+y$/.test(range) && PRICE_RANGE_SET.has(range))) s.set('r', PRICE_RANGES.find((r) => r.toLowerCase() === range) ?? '1Y')
    else if (/^\d+y$/.test(range)) { s.set('from', range); s.delete('to') }
  }
  return readChart(s)
}

/** A readable Compare link for other pages: compareHref(['NVDA', 'AMD']) = /compare/nvda,amd */
export const compareHref = (t: string[], extra: Partial<Chart> = {}) => toUrl({ ...readChart(new URLSearchParams()), t, ...extra })

/* ------------------------------------------------------------------ Compare Studio (Wave 2 Step 2b) */

/** An f entry: "item:revenue" (every company) or "NVDA@seg:bd:dc:revenue" (only NVDA). */
export function splitEntry(e: string): { only?: string; key: string } {
  const m = /^([A-Za-z0-9.\-]{1,10})@(.+)$/.exec(e)
  return m ? { only: m[1].toUpperCase(), key: m[2] } : { key: e }
}

/** Options of one series (an f entry), written in the address as so=R_med~c2563eb */
export type SeriesOpt = { axis: 'auto' | 'L' | 'R'; color?: string; ref?: 'avg' | 'med' | number; hidden?: boolean }
export function readOpt(s: string | undefined): SeriesOpt {
  const o: SeriesOpt = { axis: 'auto' }
  for (const t of (s || '').split('_').filter(Boolean)) {
    if (t === 'L' || t === 'R') o.axis = t
    else if (t === 'h') o.hidden = true
    else if (t === 'avg' || t === 'med') o.ref = t
    else if (/^c[0-9a-fA-F]{6}$/.test(t)) o.color = '#' + t.slice(1).toLowerCase()
    else if (/^v-?[\d.]+(e-?\d+)?$/.test(t) && Number.isFinite(+t.slice(1))) o.ref = +t.slice(1)
  }
  return o
}
export function writeOpt(o: SeriesOpt): string {
  const out: string[] = []
  if (o.axis !== 'auto') out.push(o.axis)
  if (o.color) out.push('c' + o.color.replace('#', ''))
  if (o.ref !== undefined) out.push(typeof o.ref === 'number' ? 'v' + String(+o.ref.toPrecision(6)) : o.ref)
  if (o.hidden) out.push('h')
  return out.join('_')
}

/* Custom formulas: fx!<op>!<A>!<B>!<format>!<name> (op: add sub mul div; format: pct x usd num; name with _ for spaces) */
export type Op = 'add' | 'sub' | 'mul' | 'div'
export type Formula = { op: Op; a: string; b: string; fmt: 'pct' | 'x' | 'usd' | 'num'; name: string }
export const OP_SIGN: Record<Op, string> = { add: '+', sub: '−', mul: '×', div: '÷' }
export const FX_FORMATS: { value: Formula['fmt']; label: string; hint: string }[] = [
  { value: 'pct', label: '%', hint: 'A percentage (0.25 = 25%)' }, { value: 'x', label: 'x', hint: 'A multiple (12.5x)' },
  { value: 'usd', label: '$', hint: 'A dollar amount' }, { value: 'num', label: '#', hint: 'A plain number' },
]
export function readFormula(key: string): Formula | null {
  const p = key.split('!')
  if (p[0] !== 'fx' || p.length < 6 || !['add', 'sub', 'mul', 'div'].includes(p[1])) return null
  const fmt = (['pct', 'x', 'usd', 'num'].includes(p[4]) ? p[4] : 'num') as Formula['fmt']
  return { op: p[1] as Op, a: p[2], b: p[3], fmt, name: p.slice(5).join('!').replace(/_/g, ' ') }
}
export const writeFormula = (f: Formula) => `fx!${f.op}!${f.a}!${f.b}!${f.fmt}!${f.name.trim().replace(/[!~,|@]/g, '').replace(/\s+/g, '_')}`
export const FORMULA_PRESETS: Formula[] = [
  { op: 'div', a: 'item:sbc', b: 'item:fcf', fmt: 'pct', name: 'SBC % of FCF' },
  { op: 'div', a: 'item:capex', b: 'item:revenue', fmt: 'pct', name: 'CapEx % of Revenue' },
  { op: 'div', a: 'item:rnd', b: 'item:revenue', fmt: 'pct', name: 'R&D % of Revenue' },
]
/** Combine two values of the same period. A ratio of a negative base (FCF below zero) is left out. */
export function applyOp(op: Op, a: number, b: number): number | null {
  if (op === 'add') return a + b
  if (op === 'sub') return a - b
  if (op === 'mul') return a * b
  return b === 0 ? null : a / b
}

/* Board charts: b=<f entries ~>|<types ~>|<mode>|<so ~>|<title> */
export type BoardChart = { f: string[]; c: ChartType[]; m: Mode; so: string[]; ti: string }
export function readBoard(s: string): BoardChart {
  const [f = '', c = '', m = '', so = '', ti = ''] = s.split('|')
  const fs = f.split('~').filter(Boolean).slice(0, MAX_NUMBERS)
  const cs = c.split('~')
  const sos = so.split('~')
  return { f: fs.length ? fs : ['item:revenue'], c: fs.map((_, i) => (CHART_TYPES.includes(cs[i] as ChartType) ? (cs[i] as ChartType) : 'line')), m: (['value', 'growth', 'index'].includes(m) ? m : 'value') as Mode, so: fs.map((_, i) => sos[i] ?? ''), ti: ti.replace(/\|/g, '') }
}
export function writeBoard(b: BoardChart): string {
  const parts = [b.f.join('~'), b.c.join('~'), b.m === 'value' ? '' : b.m, b.so.some(Boolean) ? b.so.join('~') : '', b.ti.replace(/\|/g, '')]
  while (parts.length > 1 && !parts[parts.length - 1]) parts.pop()
  // a chart with only lines needs no types
  if (parts.length === 2 && b.c.every((x) => x === 'line')) parts.pop()
  return parts.join('|')
}
const one = (f: string, c: ChartType = 'line', ti = ''): string => writeBoard({ f: [f], c: [c], m: 'value', so: [''], ti })
export const BOARD_TEMPLATES: { key: string; label: string; hint: string; charts: string[] }[] = [
  { key: 'valuation', label: 'Valuation Pack', hint: 'P/E, EV/EBITDA, P/FCF and FCF yield', charts: [one('val:pe_ttm'), one('val:ev_ebitda_ttm'), one('val:pfcf_ttm'), one('val:fcf_yield')] },
  { key: 'growth', label: 'Growth & Margins', hint: 'Revenue, revenue growth, gross and operating margin', charts: [one('item:revenue', 'bar'), one('metric:revenue_yoy', 'bar'), one('metric:gross_margin'), one('metric:operating_margin')] },
  { key: 'cash', label: 'Cash Flow & Quality', hint: 'Operating cash flow, free cash flow, FCF margin and SBC % of FCF', charts: [one('item:operating_cf', 'bar'), one('item:fcf', 'bar'), one('metric:fcf_margin'), one(writeFormula(FORMULA_PRESETS[0]))] },
  { key: 'balance', label: 'Balance Sheet', hint: 'Cash, total debt, net cash and debt / equity', charts: [one('item:cash_and_sti', 'bar'), one('item:total_debt', 'bar'), one('metric:net_cash', 'bar'), one('metric:debt_to_equity')] },
]

const plain = (k: string) => (k.split(':').pop() || k).replace(/_/g, ' ')
/** The label of a number key, a formula included ("SBC % of FCF"). */
export function keyLabel(key: string, all: Field[]): string {
  const fx = readFormula(key)
  if (fx) return fx.name || `${keyLabel(fx.a, all)} ${OP_SIGN[fx.op]} ${keyLabel(fx.b, all)}`
  return all.find((f) => f.key === key)?.label ?? plain(key)
}
/** The f entries of a chart as fields: label, format, the one company of a cherry-picked series, and whether the
 *  companies have this number at all (unknown: an old link). groupsLoaded: the number list has arrived. */
export function resolveFields(entries: string[], all: Field[], groupsLoaded: boolean): Field[] {
  return entries.map((e) => {
    const { only, key } = splitEntry(e)
    const fx = readFormula(key)
    if (fx) return { key, entry: e, only, label: keyLabel(key, all), fmt: fx.fmt }
    const cands = all.filter((f) => f.key === key)
    // a segment of NVDA and one of AMD can share a key: take the label of the series' own company
    const f = (only && cands.find((x) => x.label.startsWith(`${only}:`))) || cands[0]
    return f ? { ...f, entry: e, only } : { key, entry: e, only, label: plain(key), fmt: 'num', unknown: groupsLoaded }
  })
}
/** How a series is named in a pill: "NVDA · Data Center revenue", "MSFT · Capital Expenditures", "Revenue". */
export function seriesName(f: Field): string {
  if (!f.only) return f.label
  return f.label.startsWith(`${f.only}:`) ? `${f.only} ·${f.label.slice(f.only.length + 1)}` : `${f.only} · ${f.label}`
}
