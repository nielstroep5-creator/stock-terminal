// The Screener's data model (blueprint §4.4): filters, presets, views, units, the plain-English echo, the filter
// search that understands plain words, and how a screen is written into the address (URL state).
import { big, fmt, pctSigned } from '@/lib/format'

export type Field = { key: string; label: string; group: string; fmt: string; tip: string }
export type Row = { ticker: string; name: string; sector?: string | null; industry?: string | null; live?: boolean; hidden?: string | null; hidden_keys?: string[] | null } & Record<string, number | string | boolean | string[] | null | undefined>
export type Op = '>' | '<' | 'between' | '='
export type Cond = { k: string; op: Op; a: number | null; b: number | null }
export type Screen = { f: Cond[]; sec: string[]; q: string; /** industries (a drill-down from Sectors) */ ind?: string[] }
export type Saved = { name: string; s: Screen }
export type View = 'general' | 'filtered' | 'valuation' | 'technical' | 'dividends' | 'performance' | 'charts' | 'map'

export const EMPTY: Screen = { f: [], sec: [], q: '' }
export const DEFAULT_SORT = 'market_cap:desc'

/** Name, one-line explainer (the "?"), and the filters. */
export const PRESETS: [string, string, [string, Op, number, number?][]][] = [
  ['Quality compounders', 'High returns on capital, steady growth and little debt: businesses that can reinvest at high rates.', [['roic', '>', 0.15], ['revenue_cagr_5y', '>', 0.08], ['net_margin', '>', 0.15], ['debt_to_equity', '<', 1]]],
  ['Cheap and profitable', 'A low P/E and a high free-cash-flow yield, while still earning a solid return on equity.', [['pe', 'between', 0, 15], ['fcf_yield', '>', 0.06], ['roe', '>', 0.12]]],
  ['Dividend growers', 'A decent yield that has grown for 10+ years and is covered by earnings.', [['div_yield', '>', 0.02], ['div_years_growth', '>', 10], ['payout_ratio', '<', 0.75], ['div_cagr_5y', '>', 0.05]]],
  ['Dividend payers', 'Every company that pays a regular dividend today.', [['div_yield', '>', 0]]],
  ['High yield', 'A dividend yield over 4% that earnings still cover (payout under 90%).', [['div_yield', '>', 0.04], ['payout_ratio', '<', 0.9]]],
  ['Fast growers', 'Revenue growing over 20% with analysts expecting more next year.', [['revenue_yoy', '>', 0.2], ['rev_growth_next', '>', 0.15], ['gross_margin', '>', 0.4]]],
  ['Analyst favourites', 'Big upside to the price target and a buy rating from many analysts.', [['target_upside', '>', 0.2], ['rating', '<', 2], ['analysts', '>', 10]]],
  ['Beaten-down quality', 'Well below the 52-week high, but still very cash generative.', [['from_high', '<', -0.25], ['fcf_margin', '>', 0.15], ['roic', '>', 0.1]]],
  ['Fortress balance sheet', 'More cash than debt, plenty of short-term liquidity and strong free cash flow.', [['net_cash', '>', 0], ['current_ratio', '>', 1.5], ['fcf_margin', '>', 0.15]]],
  ['Buyback machines', 'A shrinking share count, paid for by free cash flow.', [['shares_diluted_yoy', '<', -0.02], ['fcf_yield', '>', 0.04]]],
  ['Momentum leaders', 'Up strongly over the year and still near the 52-week high.', [['r_1y', '>', 0.3], ['from_high', '>', -0.1]]],
  ['Reporting soon', 'Results in the next two weeks.', [['earnings_in', 'between', 0, 14]]],
]
export const presetScreen = (p: (typeof PRESETS)[number]): Screen => ({ f: p[2].map((c) => ({ k: c[0], op: c[1], a: c[2], b: c[3] ?? null })), sec: [], q: '' })

/** The columns of each view. General is yours to change (the old screen's scrCols); the others start from these. */
export const VIEW_COLS: Record<Exclude<View, 'filtered' | 'charts' | 'map'>, string[]> = {
  general: ['market_cap', 'price', 'change', 'pe', 'revenue_yoy', 'operating_margin', 'roic', 'div_yield', 'r_1y'],
  valuation: ['market_cap', 'pe', 'fwd_pe', 'ps', 'pfcf', 'pb', 'ev_ebitda', 'peg', 'fcf_yield'],
  technical: ['price', 'change', 'from_high', 'from_low', 'r_1m', 'r_3m', 'r_6m', 'beta'],
  dividends: ['div_yield', 'div_yield_ttm', 'payout_ratio', 'div_cagr_5y', 'div_years_growth', 'div_years_paid', 'price'],
  performance: ['change', 'r_1w', 'r_1m', 'r_3m', 'r_6m', 'r_ytd', 'r_1y', 'r_3y', 'r_5y'],
}
export const VIEWS: [View, string][] = [['general', 'General'], ['filtered', 'Filtered on'], ['valuation', 'Valuation'], ['technical', 'Technical'], ['dividends', 'Dividends'], ['performance', 'Performance'], ['charts', 'Charts'], ['map', 'Map']]

export const SIGNED = new Set(['change', 'r_1w', 'r_1m', 'r_3m', 'r_6m', 'r_ytd', 'r_1y', 'r_3y', 'r_5y', 'from_high', 'from_low', 'target_upside'])
/** Smaller is the "good" end: sorting by these starts with the lowest. */
export const LOW_FIRST = (k: string, f?: Field) => f?.fmt === 'x' || ['debt_to_equity', 'net_debt_ebitda', 'payout_ratio', 'rating', 'earnings_in', 'beta'].includes(k)

export const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const near = (v: number, a: number) => Math.abs(v - a) <= Math.max(1e-9, Math.abs(a) * 0.005)
export const active = (c: Cond) => has(c.a) || (c.op === 'between' && has(c.b)) // a filter without a value does nothing yet
export const pass = (c: Cond, v: unknown) => {
  if (!active(c)) return true
  if (!has(v)) return false
  if (c.op === '>') return v > (c.a as number)
  if (c.op === '<') return v < (c.a as number)
  if (c.op === '=') return near(v, c.a as number)
  return (!has(c.a) || v >= c.a) && (!has(c.b) || v <= c.b)
}
export function filterRows(rows: Row[], s: Screen, skip = -1) {
  const words = (s.q || '').toLowerCase().split(/\s+/).filter(Boolean)
  const sec = new Set(s.sec)
  const ind = new Set(s.ind ?? [])
  return rows.filter((r) => (!sec.size || sec.has(r.sector || 'Other')) && (!ind.size || ind.has(r.industry || 'Other')) && words.every((w) => `${r.ticker} ${r.name} ${r.industry || ''}`.toLowerCase().includes(w)) && s.f.every((c, i) => i === skip || pass(c, r[c.k])))
}

export const OUTLIER_CAPS: Record<string, number> = { pe: 150, fwd_pe: 150, ev_ebitda: 150, pfcf: 150, pocf: 150, ps: 150, pb: 150, peg: 15 }
export const isOutlierMultiple = (key: string, v: unknown): boolean => key in OUTLIER_CAPS && has(v) && (v <= 0 || v > OUTLIER_CAPS[key])

/** Sorted with empty and flagged (implausible, hidden) values last, whatever the direction (blueprint §4.1). */
export function sortRows(rows: Row[], key: string, dir: 'asc' | 'desc', byKey: Record<string, Field>, capOutliers = false) {
  const s = dir === 'asc' ? 1 : -1
  const fl = byKey[key]
  const positiveOnlyAsc = dir === 'asc' && fl?.group === 'Valuation' && fl?.fmt === 'x' // a negative P/E is not "cheap"
  const val = (r: Row) => (key === 'name' ? (r.name || '').toLowerCase() : key === 'ticker' ? r.ticker : r[key])
  const ok = (r: Row, v: unknown) => v !== null && v !== undefined && v !== '' && !(r.hidden_keys ?? []).includes(key) && (!positiveOnlyAsc || (typeof v === 'number' && v > 0)) && (!capOutliers || !isOutlierMultiple(key, v))
  return [...rows].sort((x, y) => {
    const p = val(x)
    const q = val(y)
    const a = ok(x, p)
    const b = ok(y, q)
    if (!a && !b) return ((y.market_cap as number) || 0) - ((x.market_cap as number) || 0)
    if (!a) return 1
    if (!b) return -1
    return ((p as number) < (q as number) ? -1 : (p as number) > (q as number) ? 1 : 0) * s
  })
}

/* ------------------------------------------------------------------ units: what you type <-> the stored number */
export const UNIT: Record<string, string> = { pct: '%', usd: '', x: 'x', usdps: '$', days: 'days', int: '', num: '' }
const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9, t: 1e12 }
/** "2B", "500M", "1.5T", "$20", "15%", "15", "-3" -> the stored number (percent as a fraction, money in dollars;
 *  a dollar amount without a letter is read as billions). null when it is not a number. */
export function parseValue(text: string, f: string): number | null {
  const t = text.trim().toLowerCase().replace(/[,\s$]/g, '').replace(/−/g, '-')
  if (!t) return null
  const m = t.match(/^(-?\d*\.?\d+)(k|m|bn|b|t|%|x|pp|days?|d)?$/)
  if (!m) return null
  const n = +m[1]
  const suf = m[2] ?? ''
  if (Number.isNaN(n)) return null
  if (f === 'usd') return n * (SCALE[suf] ?? 1e9)
  if (f === 'pct') return n / 100
  return n
}
/** The stored number as you would type it back ("2B", "15", "0.5"). */
export function inputText(f: string, v: number | null): string {
  if (!has(v)) return ''
  const t = (x: number) => String(+x.toFixed(4))
  if (f === 'usd') {
    const a = Math.abs(v)
    return a >= 1e12 ? t(v / 1e12) + 'T' : a >= 1e9 || a === 0 ? t(v / 1e9) + 'B' : t(v / 1e6) + 'M'
  }
  if (f === 'pct') return t(v * 100)
  return t(v)
}
/** A value the way the table shows it, as text (for echo sentences, hints and titles). */
export function show(fl: Field, v: number): string {
  switch (fl.fmt) {
    case 'pct': return SIGNED.has(fl.key) || fl.key.endsWith('_yoy') ? pctSigned(v, 1) : fmt(v, 'pct')
    case 'usd': return (v < 0 ? '−$' : '$') + big(Math.abs(v))
    case 'usdps': return '$' + v.toFixed(2)
    case 'x': return fl.key === 'peg' ? fmt(v, 'x', { noX: true }) : fmt(v, 'x')
    case 'int': return Math.round(v).toLocaleString('en-US')
    case 'days': return `${v} days`
    default: return String(+v.toFixed(2))
  }
}
/** +/- step: one percentage point, one turn of a multiple, 10% of a dollar amount (at least $100M). */
export function step(fl: Field, v: number | null): number {
  if (fl.fmt === 'pct') return 0.01
  if (fl.fmt === 'usd') return Math.max(1e8, Math.abs(v ?? 1e9) * 0.1)
  if (fl.fmt === 'num') return fl.key === 'rating' || fl.key === 'beta' ? 0.1 : 1
  return 1
}
/** Round a suggested value to two significant digits so it is easy to read (15%, 2.0B, 21x). */
export function nice(fl: Field, v: number): number {
  if (!has(v) || v === 0) return 0
  const p = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 1)
  const r = Math.round(v / p) * p
  return fl.fmt === 'int' || fl.fmt === 'days' ? Math.round(r) : +r.toPrecision(2)
}

/* ------------------------------------------------------------------ plain English */
const LONG: Record<string, string> = {
  roic: 'Return on invested capital', roe: 'Return on equity', roa: 'Return on assets', rotce: 'Return on tangible equity',
  pe: 'The P/E (price to earnings)', fwd_pe: 'The forward P/E', ps: 'The price to sales', pfcf: 'The price to free cash flow',
  pocf: 'The price to operating cash flow', pb: 'The price to book', ev_ebitda: 'EV / EBITDA', ev_sales: 'EV / sales', peg: 'The PEG ratio',
  fcf: 'Free cash flow', fcf_yield: 'The free-cash-flow yield', div_yield: 'The dividend yield', market_cap: 'Market cap',
  change: "Today's move", net_cash: 'Net cash', debt_to_equity: 'Debt to equity', rating: 'The analyst rating (1 = strong buy)',
  earnings_in: 'The next results', from_high: 'The distance from the 52-week high', from_low: 'The distance from the 52-week low',
}
const lower = (s: string) => (/^[A-Z]{2,}|^[A-Z]\//.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1))
/** "Return on invested capital is over 15.0%" (the echo under a filter row). */
/** A typed filter value without a trailing ".0" ("15%", "$10B", "30x"); table cells keep full precision. */
const tidy = (fl: Field, v: number) => show(fl, v).replace(/\.0(?=[%xBMT]|$)/, '')
export function echo(c: Cond, fl: Field): string {
  const subject = LONG[c.k] ?? fl.label
  if (!active(c)) return `${subject}: type a value`
  const a = has(c.a) ? tidy(fl, c.a) : ''
  const b = has(c.b) ? tidy(fl, c.b) : ''
  if (c.k === 'earnings_in' && c.op === 'between') return `Results ${has(c.a) && c.a > 0 ? `between ${c.a} and ${c.b ?? '…'} days from now` : `in the next ${c.b} days`}`
  if (c.op === 'between') return has(c.a) && has(c.b) ? `${subject} is between ${a} and ${b}` : has(c.a) ? `${subject} is at least ${a}` : `${subject} is at most ${b}`
  return `${subject} is ${c.op === '>' ? 'over' : c.op === '<' ? 'under' : 'exactly'} ${a}`
}
/** "ROIC > 15%" (chips, the tab title). */
export function short(c: Cond, fl: Field): string {
  const a = has(c.a) ? tidy(fl, c.a) : '…'
  const b = has(c.b) ? tidy(fl, c.b) : '…'
  if (c.op === 'between') return `${fl.label} ${fl.fmt === 'x' ? a.replace(/x$/, '') : a}–${b}`
  return `${fl.label} ${c.op === '>' ? '>' : c.op === '<' ? '<' : '='} ${a}`
}
export { lower }

/* ------------------------------------------------------------------ filter search: abbreviations and plain words */
type Hit = { key: string; why?: string; cond?: Omit<Cond, 'k'> }
const WORDS: [RegExp, string, string[], Omit<Cond, 'k'>?][] = [
  [/^(pays? )?div(idend)?s?$|pays dividends?|dividend payers?/, 'pays dividends', ['div_yield'], { op: '>', a: 0, b: null }],
  [/^cheap|undervalued|value|bargain|inexpensive/, 'cheap', ['pe', 'pb', 'ev_ebitda', 'pfcf', 'ps', 'fcf_yield', 'peg']],
  [/^expensive|pricey/, 'expensive', ['pe', 'ps', 'ev_ebitda']],
  [/^safe|low risk|defensive|stable/, 'safe', ['debt_to_equity', 'net_debt_ebitda', 'net_cash', 'current_ratio', 'beta']],
  [/^debt|leverage|levered/, 'debt', ['debt_to_equity', 'net_debt_ebitda', 'net_cash']],
  [/^grow|growth|fast/, 'growth', ['revenue_yoy', 'revenue_cagr_5y', 'eps_diluted_yoy', 'rev_growth_next', 'eps_growth_next']],
  [/^profit|margin|profitable/, 'profitable', ['net_margin', 'operating_margin', 'gross_margin', 'fcf_margin', 'roe']],
  [/^quality|moat|compounder/, 'quality', ['roic', 'roe', 'gross_margin', 'fcf_margin']],
  [/^return on|returns? on capital/, 'returns on capital', ['roic', 'roe', 'roa', 'rotce']],
  [/^momentum|trend|winners?|performance|return/, 'momentum', ['r_1y', 'r_6m', 'r_3m', 'from_high']],
  [/^big|large|mega|size|small|tiny/, 'size', ['market_cap', 'revenue', 'enterprise_value']],
  [/^buyback|repurchase|shares? count/, 'buybacks', ['shares_diluted_yoy']],
  [/^volatil|risk|beta/, 'volatility', ['beta']],
  [/^analyst|target|rating|upside/, 'analysts', ['target_upside', 'rating', 'analysts']],
  [/^earning(s)? (date|soon)|report(ing)?|results/, 'results', ['earnings_in']],
  [/^cash ?flow|fcf/, 'cash flow', ['fcf', 'fcf_margin', 'fcf_yield', 'pfcf']],
]
const ABBR: Record<string, string> = { roic: 'roic', roe: 'roe', roa: 'roa', rotce: 'rotce', pe: 'pe', 'p/e': 'pe', pb: 'pb', 'p/b': 'pb', ps: 'ps', 'p/s': 'ps', 'p/fcf': 'pfcf', pfcf: 'pfcf', evebitda: 'ev_ebitda', 'ev/ebitda': 'ev_ebitda', mcap: 'market_cap', 'market cap': 'market_cap', cap: 'market_cap', yield: 'div_yield', dy: 'div_yield', fwd: 'fwd_pe', 'forward pe': 'fwd_pe', 'de': 'debt_to_equity', 'd/e': 'debt_to_equity', eps: 'eps_diluted_yoy', cagr: 'revenue_cagr_5y', ev: 'enterprise_value', peg: 'peg' }

/** Filters for what was typed: abbreviations first ("roic"), then plain words ("cheap", "safe", "pays dividends"),
 *  then label / group / key matches. */
export function searchFields(q: string, fields: Field[]): Hit[] {
  const t = q.trim().toLowerCase()
  const usable = fields.filter((f) => f.fmt !== 'text')
  if (!t) return usable.map((f) => ({ key: f.key }))
  const out: Hit[] = []
  const add = (h: Hit) => { if (usable.some((f) => f.key === h.key) && !out.some((o) => o.key === h.key && !o.cond === !h.cond)) out.push(h) }
  if (ABBR[t.replace(/\s+/g, ' ')]) add({ key: ABBR[t.replace(/\s+/g, ' ')] })
  for (const [re, why, keys, cond] of WORDS) if (re.test(t)) keys.forEach((k, i) => add({ key: k, why, cond: i === 0 ? cond : undefined }))
  const words = t.split(/\s+/)
  for (const f of usable) if (words.every((w) => `${f.label} ${f.group} ${f.key.replace(/_/g, ' ')} ${f.tip}`.toLowerCase().includes(w))) add({ key: f.key })
  return out
}

/* ------------------------------------------------------------------ the address (URL state) */
// One readable `f` per filter, characters the address never escapes:
//   /screener?f=roic-gt-0.15&f=pe-bt-0_30&f=from_high-lt--0.25&sec=Technology&v=valuation&c=pe,ps&s=pe-asc
const OPS: Record<string, Op> = { gt: '>', lt: '<', bt: 'between', eq: '=' }
const OPS_BACK: Record<Op, string> = { '>': 'gt', '<': 'lt', between: 'bt', '=': 'eq' }
const num = (v: number | null) => (has(v) ? String(+v.toPrecision(10)) : '')
export const encodeFilter = (c: Cond) => `${c.k}-${OPS_BACK[c.op]}-${num(c.a)}${c.op === 'between' ? '_' + num(c.b) : ''}`
export function decodeFilter(s: string): Cond | null {
  const m = s.match(/^([a-z0-9_]+)-(gt|lt|bt|eq)-(.*)$/)
  if (!m) return null
  const op = OPS[m[2]]
  const [x, y] = op === 'between' ? m[3].split('_') : [m[3], '']
  const read = (t: string | undefined) => (t === undefined || t === '' || Number.isNaN(+t) ? null : +t)
  return { k: m[1], op, a: read(x), b: op === 'between' ? read(y) : null }
}
