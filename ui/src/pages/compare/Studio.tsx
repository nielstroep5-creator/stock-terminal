// Compare Studio (blueprint Wave 2 Step 2b): the Metric Browser drawer, the Custom Formula builder, the per-series
// popover and the Multi-Chart Board. The default view stays calm: everything advanced sits in the drawer, in a
// series pill's popover or on the board.
import { ArrowDown, ArrowUp, ChartArea, ChartColumn, ChartColumnStacked, ChartLine, Check, ChevronDown, Copy, Eye, EyeOff, GripVertical, ImageDown, Maximize2, Plus, Search, Settings2, Sigma, Trash2, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { MutableRefObject, ReactNode } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { useAuth } from '@/lib/auth'
import { useCombo } from '@/lib/combo'
import { useSettings } from '@/lib/settings'
import { useToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { FinChart, Shape, exportSpec } from './FinChart'
import type { Exporter } from './FinChart'
import { ABOUT, matchNumbers } from './numbers'
import { BOARD_TEMPLATES, FORMULA_PRESETS, FX_FORMATS, MAX_NUMBERS, OP_SIGN, keyLabel, readBoard, readFormula, readOpt, resolveFields, seriesName, splitEntry, writeBoard, writeFormula, writeOpt } from './state'
import type { BoardChart, Chart, ChartType, Field, FieldGroup, Formula, Mode, Op, SeriesOpt } from './state'

export const label11 = 'text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'
const itemCls = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none'
const iconBtn = 'rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:pointer-events-none'

/* ------------------------------------------------------------------ number search (moved from ComparePage) */

/** Every number you can chart, by group, best match first for what you type, each with a line on what it is.
    Arrow keys and Enter work from the input above it; the list itself is not a row of Tab stops. */
function NumberList({ shown, at, current, onPick, onHover, option }: { shown: ReturnType<typeof matchNumbers>; at: number; current?: string; onPick: (key: string) => void; onHover: (i: number) => void; option: (i: number) => object }) {
  let group = ''
  if (!shown.length) return <div className="px-2 py-4 text-center text-[13px] text-muted-foreground">No number with that name. Try another word, like "sales", "profit" or "yield".</div>
  return (
    <>
      {shown.map((f, i) => {
        const head = f.group !== group ? ((group = f.group), <div aria-hidden className={cn(label11, 'px-2 pt-2 pb-1')}>{f.group}</div>) : null
        return (
          <div key={`${f.group}:${f.key}:${f.label}`}>
            {head}
            <button type="button" {...option(i)} ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(f.key)} onMouseMove={() => i !== at && onHover(i)} className={cn(itemCls, 'items-start', i === at && 'bg-secondary')}>
              <span className="min-w-0 flex-1">
                <span className="block">{f.label}</span>
                {ABOUT[f.key] && <span className="block truncate text-xs text-muted-foreground">{ABOUT[f.key]}</span>}
              </span>
              {f.key === current && <Check className="mt-0.5 size-3.5 text-primary" />}
            </button>
          </div>
        )
      })}
    </>
  )
}
/** An input with the list of numbers under it (typed words like "sales", "fcf" or "pe" work too). */
export function NumberSearch({ groups, current, onPick, placeholder, autoFocus, floating }: { groups: FieldGroup[]; current?: string; onPick: (key: string) => void; placeholder: string; autoFocus?: boolean; floating?: boolean }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const [open, setOpen] = useState(!floating)
  const shown = useMemo(() => matchNumbers(groups, q), [groups, q])
  const combo = useCombo(open, at, shown.length)
  const pick = (k: string) => { onPick(k); setQ(''); setAt(0); if (floating) setOpen(false) }
  return (
    <div className={cn('relative', floating && 'w-full min-w-0 flex-1 max-sm:basis-full sm:min-w-64')}>
      <Search className="pointer-events-none absolute top-[17px] left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={q} autoFocus={autoFocus} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-label={placeholder} className="pl-8" {...combo.input}
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true) }} onFocus={() => setOpen(true)} onBlur={() => floating && window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, shown.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter' && shown[at]) { e.preventDefault(); pick(shown[at].key) }
          else if (e.key === 'Escape' && floating) setOpen(false)
          else if (e.key === 'Tab' && floating) setOpen(false)
        }}
      />
      {open && <div {...combo.list} aria-label="Numbers" className={cn('max-h-[360px] overflow-y-auto p-1', floating && 'absolute top-full left-0 z-40 mt-1 w-full rounded-lg border bg-popover shadow-lg sm:min-w-80')}><NumberList shown={shown} at={at} current={current} onPick={pick} onHover={setAt} option={combo.option} /></div>}
    </div>
  )
}

/** A button that opens the number search in a popover (the formula builder's A and B, a board chart's numbers). */
function NumberPick({ groups, value, label, onPick, placeholder }: { groups: FieldGroup[]; value?: string; label: string; onPick: (k: string) => void; placeholder: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" className="h-8 w-full max-w-full min-w-0 justify-between gap-1 font-normal" aria-label={`${placeholder}: ${label}`}>
          <span className={cn('min-w-0 truncate', !value && 'text-muted-foreground')}>{value ? label : placeholder}</span><ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-1"><NumberSearch autoFocus groups={groups} current={value} placeholder="Search a number" onPick={(k) => { onPick(k); setOpen(false) }} /></PopoverContent>
    </Popover>
  )
}

/* ------------------------------------------------------------------ Metric Browser */

export const CATEGORIES = ['Income Statement', 'Balance Sheet', 'Cash Flow', 'Valuation', 'Margins & Returns', 'Growth', 'Per Share', 'Estimates', 'Segments', 'Custom Formulas'] as const
type Category = (typeof CATEGORIES)[number]
/** The browser's category of a number from /api/fields (its server group, its format). */
function categoryOf(group: string, f: Field): Category {
  if (group.startsWith('Segments')) return 'Segments'
  if (group.startsWith('Analyst')) return 'Estimates'
  if (group.startsWith('Valuation')) return 'Valuation'
  if (f.fmt === 'usdps' || group === 'Per share') return 'Per Share'
  if (group === 'Financials: Income statement') return 'Income Statement'
  if (group === 'Financials: Balance sheet' || group === 'Balance sheet') return 'Balance Sheet'
  if (group === 'Financials: Cash flow' || group === 'Capital return') return 'Cash Flow'
  if (group.startsWith('Growth') || /_yoy$|_cagr_/.test(f.key)) return 'Growth'
  return 'Margins & Returns'
}

/** The drawer next to the chart (a bottom sheet on phones): search every number, by category; add it for every
 *  company (peer mode) or for one company only (a cherry-picked series); segments always belong to their own
 *  company. The last category holds the Custom Formula builder. */
export function MetricBrowser({ groups, entries, tickers, onToggle, onClose, board }: {
  groups: FieldGroup[]; entries: string[]; tickers: string[]; onToggle: (entry: string) => void; onClose: () => void
  /** on the board a pick adds a chart instead of a series */
  board?: boolean
}) {
  const { pref, setPref } = useSettings()
  const [q, setQ] = useState('')
  const [target, setTarget] = useState<string>('')
  const cat = pref<string>('ui2', 'cmp_browser_cat', 'Income Statement') as Category
  const setCat = (c: Category) => setPref('ui2', 'cmp_browser_cat', c)
  const tgt = tickers.includes(target) ? target : ''
  const all = useMemo(() => groups.flatMap((g) => g.fields.map((f) => ({ ...f, group: g.group, cat: categoryOf(g.group, f) }))), [groups])
  const counts = useMemo(() => Object.fromEntries(CATEGORIES.map((c) => [c, all.filter((f) => f.cat === c).length])), [all])
  const shown = useMemo(() => {
    if (!q.trim()) return all.filter((f) => f.cat === cat)
    const hits = matchNumbers(groups, q)
    return hits.map((h) => all.find((f) => f.key === h.key && f.label === h.label)).filter((f): f is (typeof all)[number] => !!f).filter((f, i, a) => a.findIndex((x) => x.key === f.key && x.label === f.label) === i)
  }, [all, cat, q, groups])
  // a segment is one company's: "NVDA: Data Center revenue" -> NVDA@seg:...
  const entryOf = (f: Field & { cat: Category }) => {
    const own = f.cat === 'Segments' ? tickers.find((t) => f.label.startsWith(`${t}:`)) : undefined
    const only = own ?? tgt
    return only ? `${only}@${f.key}` : f.key
  }
  const full = entries.length >= MAX_NUMBERS
  let group = ''
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h2 className="text-[13px] font-semibold">Metrics</h2>
        <span className="text-xs text-muted-foreground">{board ? 'Click to add a chart to the board' : `${entries.length} of ${MAX_NUMBERS} series`}</span>
        <span className="grow" />
        <Hint label="Close the metric browser"><button type="button" aria-label="Close the metric browser" className={iconBtn} onClick={onClose}><X className="size-4" /></button></Hint>
      </div>
      <div className="space-y-2 border-b px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} placeholder="Search: revenue, capex, P/E, data center" aria-label="Search metrics" spellCheck={false} className="h-8 pl-8" onChange={(e) => setQ(e.target.value)} />
        </div>
        {!board && tickers.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Add for">
            <span className="shrink-0 text-xs text-muted-foreground">Add for</span>
            {['', ...tickers].map((t) => (
              <button key={t || 'all'} type="button" role="radio" aria-checked={tgt === t} onClick={() => setTarget(t)} className={cn('h-6 shrink-0 rounded-full border px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring', tgt === t ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-secondary')}>{t || 'All companies'}</button>
            ))}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        {!q.trim() && (
          <nav aria-label="Metric categories" className="flex shrink-0 gap-0.5 overflow-auto border-border p-1.5 [scrollbar-width:none] max-sm:border-b sm:w-36 sm:flex-col sm:border-r">
            {CATEGORIES.map((c) => (
              <button key={c} type="button" aria-current={cat === c ? 'true' : undefined} onClick={() => setCat(c)} className={cn('flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-left text-[12.5px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring sm:whitespace-normal', cat === c ? 'bg-secondary font-semibold text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground', c !== 'Custom Formulas' && !counts[c] && 'opacity-45')}>
                {c === 'Custom Formulas' && <Sigma className="size-3.5 shrink-0" />}<span className="min-w-0 flex-1">{c}</span>
                {c !== 'Custom Formulas' && <span className="num text-[11px] font-normal text-muted-foreground">{counts[c]}</span>}
              </button>
            ))}
          </nav>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {!q.trim() && cat === 'Custom Formulas' ? (
            <FormulaBuilder groups={groups} entries={entries} onPlot={(k) => onToggle(tgt ? `${tgt}@${k}` : k)} />
          ) : !shown.length ? (
            <p className="px-2 py-4 text-center text-[13px] text-muted-foreground">{q.trim() ? `No metric matches "${q}".` : cat === 'Segments' ? 'None of these companies reports revenue by segment.' : 'None of these companies has numbers in this category.'}</p>
          ) : shown.map((f) => {
            const e = entryOf(f)
            const on = !board && entries.includes(e)
            const head = q.trim() && f.cat !== group ? ((group = f.cat), <div aria-hidden className={cn(label11, 'px-2 pt-2 pb-1')}>{f.cat}</div>) : null
            return (
              <div key={`${f.key}:${f.label}`}>
                {head}
                <button type="button" aria-pressed={board ? undefined : on} disabled={!on && full && !board} onClick={() => onToggle(e)} className={cn(itemCls, 'items-start hover:bg-secondary focus-visible:bg-secondary disabled:opacity-50', on && 'bg-primary/8')}>
                  <span className="min-w-0 flex-1">
                    <span className="block">{f.label}{!f.label.includes(':') && tgt && !board ? <span className="text-muted-foreground"> · {tgt} only</span> : null}</span>
                    {ABOUT[f.key] && <span className="block truncate text-xs text-muted-foreground">{ABOUT[f.key]}</span>}
                  </span>
                  {on ? <Check className="mt-0.5 size-4 shrink-0 text-primary" /> : <Plus className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                </button>
              </div>
            )
          })}
          {full && !board && <p className="px-2 py-2 text-xs text-muted-foreground">{MAX_NUMBERS} series is the most one chart holds. Remove one, or use the Multi-Chart Board.</p>}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ Custom Formula builder */

/** Two numbers combined (+ − × ÷), with a format and a name, plotted for every company. Presets for the common
 *  ones; signed-in (and local) users keep their own formulas (prefs group "formulas"), guests can still plot. */
export function FormulaBuilder({ groups, entries, onPlot }: { groups: FieldGroup[]; entries: string[]; onPlot: (key: string) => void }) {
  const { settings, setPrefGroup } = useSettings()
  const { canUsePersonal, openSignInPrompt } = useAuth()
  const toast = useToast()
  const all = useMemo(() => groups.flatMap((g) => g.fields), [groups])
  const [fx, setFx] = useState<Formula>({ op: 'div', a: '', b: '', fmt: 'pct', name: '' })
  const [guestNote, setGuestNote] = useState(false)
  const saved = settings.prefs.formulas && typeof settings.prefs.formulas === 'object' ? (settings.prefs.formulas as Record<string, string>) : {}
  const auto = fx.a && fx.b ? `${keyLabel(fx.a, all)} ${OP_SIGN[fx.op]} ${keyLabel(fx.b, all)}` : ''
  const ready = !!fx.a && !!fx.b
  const key = ready ? writeFormula({ ...fx, name: fx.name.trim() || auto }) : ''
  const inChart = (k: string) => entries.some((e) => splitEntry(e).key === k)
  const save = () => {
    if (!ready) return
    if (!canUsePersonal) { setGuestNote(true); openSignInPrompt('Sign in to save your own formulas. You can still build and plot them as a guest.'); return }
    const name = fx.name.trim() || auto
    setPrefGroup('formulas', { ...saved, [name]: key })
    toast(`Formula saved: "${name}"`)
  }
  const presetBtn = (f: Formula) => {
    const k = writeFormula(f)
    return (
      <Hint key={f.name} label={`${keyLabel(f.a, all)} ${OP_SIGN[f.op]} ${keyLabel(f.b, all)}`}>
        <button type="button" aria-pressed={inChart(k)} onClick={() => onPlot(k)} className={cn('inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring', inChart(k) && 'border-primary bg-primary/10 text-primary')}>
          {inChart(k) ? <Check className="size-3" /> : <Plus className="size-3" />}{f.name}
        </button>
      </Hint>
    )
  }
  return (
    <div className="space-y-3 p-1.5">
      <div>
        <div className={cn(label11, 'pb-1.5')}>Presets</div>
        <div className="flex flex-wrap gap-1.5">{FORMULA_PRESETS.map(presetBtn)}</div>
      </div>
      <div className="space-y-2 rounded-lg border p-2.5">
        <div className={label11}>Build a formula</div>
        <div className="grid grid-cols-[1.5rem_1fr] items-center gap-x-2 gap-y-1.5">
          <span className="text-xs font-semibold text-muted-foreground">A</span>
          <NumberPick groups={groups} value={fx.a} label={keyLabel(fx.a, all)} placeholder="Metric A" onPick={(a) => setFx({ ...fx, a })} />
          <span />
          <Segmented label="Operation" value={fx.op} onChange={(op: Op) => setFx({ ...fx, op })} options={(['add', 'sub', 'mul', 'div'] as Op[]).map((o) => ({ value: o, label: OP_SIGN[o], hint: { add: 'Plus', sub: 'Minus', mul: 'Times', div: 'Divided by' }[o] }))} className="justify-self-start" />
          <span className="text-xs font-semibold text-muted-foreground">B</span>
          <NumberPick groups={groups} value={fx.b} label={keyLabel(fx.b, all)} placeholder="Metric B" onPick={(b) => setFx({ ...fx, b })} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Show as</span>
          <Segmented label="Format" value={fx.fmt} onChange={(f: Formula['fmt']) => setFx({ ...fx, fmt: f })} options={FX_FORMATS} />
        </div>
        <Input value={fx.name} maxLength={40} placeholder={auto || 'Name, e.g. SBC % of FCF'} aria-label="Formula name" className="h-8" onChange={(e) => setFx({ ...fx, name: e.target.value })} />
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="default" disabled={!ready} onClick={() => onPlot(key)}><Sigma /> Plot</Button>
          <Button size="sm" disabled={!ready} onClick={save}>Save</Button>
        </div>
        {guestNote && !canUsePersonal && <p className="text-xs text-muted-foreground">Saving needs an account. Your formula still plots: <button type="button" className="font-medium text-primary hover:underline" onClick={() => openSignInPrompt('Sign in to save your own formulas.')}>Sign in</button> to keep it.</p>}
      </div>
      {Object.keys(saved).length > 0 && (
        <div>
          <div className={cn(label11, 'pb-1')}>Your formulas</div>
          {Object.entries(saved).sort(([a], [b]) => a.localeCompare(b)).map(([n, k]) => {
            const f = readFormula(k)
            return (
              <div key={n} className="group flex items-center gap-1 rounded-md hover:bg-secondary">
                <button type="button" onClick={() => onPlot(k)} className={cn(itemCls, 'min-w-0 flex-1')}>
                  <span className="min-w-0 flex-1"><span className="block truncate">{n}</span>{f && <span className="block truncate text-xs text-muted-foreground">{keyLabel(f.a, all)} {OP_SIGN[f.op]} {keyLabel(f.b, all)}</span>}</span>
                  {inChart(k) ? <Check className="size-4 text-primary" /> : <Plus className="size-4 text-muted-foreground" />}
                </button>
                <Hint label="Delete this formula"><button type="button" aria-label={`Delete ${n}`} className={cn(iconBtn, 'mr-1 opacity-0 group-hover:opacity-100 hover:text-down focus-visible:opacity-100')} onClick={() => { const next = { ...saved }; delete next[n]; setPrefGroup('formulas', next) }}><Trash2 className="size-3.5" /></button></Hint>
              </div>
            )
          })}
        </div>
      )}
      <p className="px-0.5 text-xs text-muted-foreground">A formula is worked out per period for each company. A period where either number is missing (or B is zero for ÷) stays empty.</p>
    </div>
  )
}

/* ------------------------------------------------------------------ series pills + popover */

const TYPE_OPTS: { value: ChartType; icon: ReactNode; hint: string }[] = [
  { value: 'line', icon: <ChartLine />, hint: 'Line' }, { value: 'bar', icon: <ChartColumn />, hint: 'Bars' },
  { value: 'area', icon: <ChartArea />, hint: 'Area' }, { value: 'stack', icon: <ChartColumnStacked />, hint: 'Stacked bars (adds up with other stacked series on the same axis)' },
]
export const typeIcon = (t: ChartType) => TYPE_OPTS.find((o) => o.value === t)?.icon

/** A series in the chart as a pill; click it for its options: style, y axis, colour, reference line, hide, remove. */
export function SeriesPill({ field, i, type, opt, swatch, oneCompany, groups, canRemove, onType, onOpt, onRemove, onReplace }: {
  field: Field; i: number; type: ChartType; opt: SeriesOpt; swatch: string; oneCompany: boolean; groups: FieldGroup[]; canRemove: boolean
  onType: (t: ChartType) => void; onOpt: (o: SeriesOpt) => void; onRemove: () => void; onReplace: (key: string) => void
}) {
  const c = useChartColors()
  const [open, setOpen] = useState(false)
  const [changing, setChanging] = useState(false)
  const refKind = opt.ref === undefined ? 'none' : typeof opt.ref === 'number' ? 'value' : opt.ref
  const pct = field.fmt === 'pct'
  const [custom, setCustom] = useState(typeof opt.ref === 'number' ? String(opt.ref) : '')
  const name = seriesName(field)
  const set = (o: Partial<SeriesOpt>) => onOpt({ ...opt, ...o })
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setChanging(false) }}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`${name}: series options`} className={cn('inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border bg-card pr-2 pl-2.5 text-[13px] outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:border-primary', opt.hidden && 'text-muted-foreground opacity-60')}>
          <Shape i={i % 4} color={opt.hidden ? c.muted : swatch} />
          <span className={cn('min-w-0 truncate font-medium', opt.hidden && 'line-through')}>{name}</span>
          <span className="text-muted-foreground [&>svg]:size-3.5">{typeIcon(type)}</span>
          {opt.axis !== 'auto' && <span className="rounded bg-secondary px-1 text-[10px] font-semibold text-muted-foreground">{opt.axis === 'L' ? 'Left' : 'Right'}</span>}
          {opt.ref !== undefined && <span className="rounded bg-secondary px-1 text-[10px] font-semibold text-muted-foreground">{refKind === 'avg' ? 'Avg' : refKind === 'med' ? 'Med' : 'Ref'}</span>}
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-1rem))] space-y-3 p-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold">{name}</div>
            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setChanging(!changing)}>{changing ? 'Keep this metric' : 'Change metric…'}</button>
          </div>
        </div>
        {changing && <div className="rounded-md border p-1"><NumberSearch autoFocus groups={groups} current={field.key} placeholder="Search a number" onPick={(k) => { onReplace(k); setChanging(false) }} /></div>}
        <Row label="Style"><Segmented label="Style" value={type} onChange={onType} options={TYPE_OPTS} /></Row>
        <Row label="Y-axis"><Segmented label="Y-axis" value={opt.axis} onChange={(a: SeriesOpt['axis']) => set({ axis: a })} options={[{ value: 'auto', label: 'Auto', hint: 'An own axis when the units differ' }, { value: 'L', label: 'Left' }, { value: 'R', label: 'Right' }]} /></Row>
        <Row label="Colour">
          {oneCompany ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {c.series.map((col) => <button key={col} type="button" aria-label={`Colour ${col}`} aria-pressed={opt.color === col} className={cn('size-5 rounded-full outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-ring', opt.color === col && 'ring-2 ring-foreground')} style={{ background: col }} onClick={() => set({ color: col })} />)}
              <button type="button" className="h-5 rounded-full border px-1.5 text-[11px] text-muted-foreground hover:bg-secondary" aria-pressed={!opt.color} onClick={() => set({ color: undefined })}>Auto</button>
            </div>
          ) : <span className="text-xs text-muted-foreground">Each company keeps its own colour here. Change it with the dot on its chip.</span>}
        </Row>
        <Row label="Reference">
          <div className="space-y-1.5">
            <Segmented label="Reference line" value={refKind} onChange={(k: string) => set({ ref: k === 'none' ? undefined : k === 'value' ? (custom !== '' && Number.isFinite(+custom) ? +custom : 0) : (k as 'avg' | 'med') })} options={[{ value: 'none', label: 'None' }, { value: 'avg', label: 'Avg', hint: 'Average of the periods shown' }, { value: 'med', label: 'Median', hint: 'Median of the periods shown' }, { value: 'value', label: 'Custom', hint: 'A line at a value of your own' }]} />
            {refKind === 'value' && (
              <div className="flex items-center gap-1.5">
                <Input inputMode="decimal" value={custom} aria-label="Reference value" placeholder={pct ? '20' : '0'} className="h-7 w-24" onChange={(e) => { setCustom(e.target.value); const v = e.target.value.replace(',', '.'); if (v !== '' && Number.isFinite(+v)) set({ ref: +v }) }} />
                <span className="text-xs text-muted-foreground">{pct ? '% (type 20 for 20%)' : field.fmt === 'usd' ? 'dollars (e.g. 1e9 = $1B)' : field.fmt === 'x' ? 'times' : ''}</span>
              </div>
            )}
          </div>
        </Row>
        <div className="flex items-center gap-1.5 border-t pt-2.5">
          <Button size="sm" onClick={() => set({ hidden: !opt.hidden })}>{opt.hidden ? <><Eye /> Show</> : <><EyeOff /> Hide</>}</Button>
          <span className="grow" />
          {canRemove && <Button size="sm" className="hover:text-down" onClick={() => { setOpen(false); onRemove() }}><Trash2 /> Remove</Button>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[4.5rem_1fr] items-start gap-2"><span className="pt-1.5 text-xs text-muted-foreground">{label}</span><div className="min-w-0">{children}</div></div>
}
export { writeOpt, readOpt }

/* ------------------------------------------------------------------ Multi-Chart Board */

/** Several charts of the same companies and years, each with its own numbers and style. Templates fill it in one
 *  click; charts can be added, duplicated, moved (drag, or the arrows), customised and opened as the single chart. */
export function Board({ chart, tickers, colors, all, groups, go, legend, extra }: {
  chart: Chart; tickers: string[]; colors: string[]; all: Field[]; groups: FieldGroup[]
  go: (c: Partial<Chart>, replace?: boolean) => void; legend: { t: string; color: string; hidden: boolean }[]; extra?: ReactNode
}) {
  const charts = chart.b.map(readBoard)
  const set = (next: BoardChart[]) => go({ b: next.map(writeBoard) })
  const drag = useRef<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= charts.length) return; const n = [...charts]; [n[i], n[j]] = [n[j], n[i]]; set(n) }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Templates</span>
        {BOARD_TEMPLATES.map((t) => (
          <Hint key={t.key} label={`${t.hint}. Replaces the charts on the board.`}><Button size="sm" onClick={() => go({ b: t.charts })}>{t.label}</Button></Hint>
        ))}
        <span className="grow" />
        {extra}
        <AddChart groups={groups} onAdd={(k) => set([...charts, { f: [k], c: ['line'], m: 'value', so: [''], ti: '' }])} />
        <Segmented label="Columns" value={String(chart.bc)} onChange={(v) => go({ bc: v === '2' ? 2 : 1 })} options={[{ value: '1', label: '1 col', hint: 'One chart per row' }, { value: '2', label: '2 col', hint: 'Two charts per row' }]} />
      </div>
      {!charts.length ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">An empty board. Pick a template above, or <b className="font-medium text-foreground">+ Add chart</b>. Every chart follows the companies and years of this page.</div>
      ) : (
        <div className={cn('grid gap-3', chart.bc === 2 && 'lg:grid-cols-2')}>
          {charts.map((bc, i) => (
            <div
              key={`${i}:${writeBoard(bc)}`}
              onDragOver={(e) => { if (drag.current !== null) { e.preventDefault(); setOver(i) } }}
              onDragLeave={() => setOver((o) => (o === i ? null : o))}
              onDrop={(e) => { e.preventDefault(); const from = drag.current; drag.current = null; setOver(null); if (from === null || from === i) return; const n = [...charts]; const [x] = n.splice(from, 1); n.splice(i, 0, x); set(n) }}
              className={cn('rounded-lg', over === i && 'ring-2 ring-primary')}
            >
              <BoardCard
                bc={bc} i={i} n={charts.length} chart={chart} tickers={tickers} colors={colors} all={all} groups={groups} legend={legend}
                onDragStart={() => { drag.current = i }}
                onChange={(next) => set(charts.map((x, j) => (j === i ? next : x)))}
                onMove={(d) => move(i, d)}
                onDuplicate={() => { const n = [...charts]; n.splice(i + 1, 0, { ...bc }); set(n) }}
                onRemove={() => set(charts.filter((_, j) => j !== i))}
                onExpand={() => go({ bm: false, f: bc.f, c: bc.c, m: bc.m, so: bc.so, ti: bc.ti })}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AddChart({ groups, onAdd }: { groups: FieldGroup[]; onAdd: (k: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="default"><Plus /> Add chart</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-1"><NumberSearch autoFocus groups={groups} placeholder="The number for the new chart" onPick={(k) => { onAdd(k); setOpen(false) }} /></PopoverContent>
    </Popover>
  )
}

function BoardCard({ bc, i, n, chart, tickers, colors, all, groups, legend, onChange, onMove, onDuplicate, onRemove, onExpand, onDragStart }: {
  bc: BoardChart; i: number; n: number; chart: Chart; tickers: string[]; colors: string[]; all: Field[]; groups: FieldGroup[]; legend: { t: string; color: string; hidden: boolean }[]
  onChange: (b: BoardChart) => void; onMove: (d: number) => void; onDuplicate: () => void; onRemove: () => void; onExpand: () => void; onDragStart: () => void
}) {
  const exporter = useRef<Exporter | null>(null) as MutableRefObject<Exporter | null>
  const fields = useMemo(() => resolveFields(bc.f, all, all.length > 0), [bc.f, all])
  const sub: Chart = { ...chart, f: bc.f, c: bc.c, m: bc.m, so: bc.so, ti: bc.ti, bm: false, b: [] }
  const title = bc.ti || fields.filter((_, j) => !readOpt(bc.so[j]).hidden).map(seriesName).join(' · ')
  const [custom, setCustom] = useState(false)
  const [exp, setExp] = useState<ExportSpec | null>(null)
  return (
    <Card className="min-w-0 p-3">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="mb-1.5 flex items-center gap-1">
        <span draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart() }} className="cursor-grab text-muted-foreground" aria-hidden title="Drag to move"><GripVertical className="size-4" /></span>
        <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{title}<span className="font-normal text-muted-foreground">{bc.m === 'growth' ? ' · YoY growth' : bc.m === 'index' ? ' · indexed' : ''}</span></h3>
        <Popover open={custom} onOpenChange={setCustom}>
          <Hint label="Customize this chart"><PopoverTrigger asChild><button type="button" aria-label={`Customize ${title}`} className={iconBtn}><Settings2 className="size-4" /></button></PopoverTrigger></Hint>
          <PopoverContent align="end" className="w-[min(21rem,calc(100vw-2rem))] space-y-2.5 p-3">
            <div className="text-[13px] font-semibold">Customize chart {i + 1}</div>
            <Input value={bc.ti} maxLength={80} placeholder={fields.map(seriesName).join(' · ')} aria-label="Chart title" className="h-8" onChange={(e) => onChange({ ...bc, ti: e.target.value.replace(/\|/g, '') })} />
            <div className="flex flex-wrap gap-1.5">
              {fields.map((f, j) => (
                <span key={f.entry ?? f.key} className="inline-flex h-7 items-center gap-1 rounded-full border pr-1 pl-2 text-xs">
                  <span className="max-w-40 truncate font-medium">{seriesName(f)}</span>
                  <Segmented label="Style" className="scale-90" value={bc.c[j]} onChange={(t: ChartType) => onChange({ ...bc, c: bc.c.map((x, k) => (k === j ? t : x)) })} options={TYPE_OPTS} />
                  {fields.length > 1 && <button type="button" aria-label={`Remove ${seriesName(f)}`} className={cn(iconBtn, 'hover:text-down')} onClick={() => onChange({ f: bc.f.filter((_, k) => k !== j), c: bc.c.filter((_, k) => k !== j), so: bc.so.filter((_, k) => k !== j), m: bc.m, ti: bc.ti })}><X className="size-3" /></button>}
                </span>
              ))}
            </div>
            {bc.f.length < MAX_NUMBERS && <NumberPick groups={groups} label="" placeholder="Add a number to this chart" onPick={(k) => !bc.f.includes(k) && onChange({ ...bc, f: [...bc.f, k], c: [...bc.c, 'line'], so: [...bc.so, ''] })} />}
            <Segmented label="Show as" value={bc.m} onChange={(m: Mode) => onChange({ ...bc, m })} options={[{ value: 'value', label: 'Actuals' }, { value: 'growth', label: 'YoY Growth %' }, { value: 'index', label: 'Indexed' }]} />
          </PopoverContent>
        </Popover>
        <Hint label="Move up"><button type="button" aria-label="Move up" disabled={i === 0} className={iconBtn} onClick={() => onMove(-1)}><ArrowUp className="size-4" /></button></Hint>
        <Hint label="Move down"><button type="button" aria-label="Move down" disabled={i === n - 1} className={iconBtn} onClick={() => onMove(1)}><ArrowDown className="size-4" /></button></Hint>
        <Hint label="Export this chart as a picture"><button type="button" aria-label={`Export ${title}`} className={iconBtn} disabled={!tickers.length} onClick={() => { const ex = exporter.current; if (ex) setExp(exportSpec({ ...ex, title: title || ex.title }, tickers)) }}><ImageDown className="size-4" /></button></Hint>
        <Hint label="Duplicate"><button type="button" aria-label="Duplicate" className={iconBtn} onClick={onDuplicate}><Copy className="size-4" /></button></Hint>
        <Hint label="Open as the single chart"><button type="button" aria-label="Expand" className={iconBtn} onClick={onExpand}><Maximize2 className="size-4" /></button></Hint>
        <Hint label="Remove from the board"><button type="button" aria-label="Remove from the board" className={cn(iconBtn, 'hover:text-down')} onClick={onRemove}><Trash2 className="size-4" /></button></Hint>
      </div>
      {tickers.length ? (
        <FinChart compact chart={sub} tickers={tickers} colors={colors} fields={fields} full={false} exporter={exporter} onChange={() => {}} legend={legend.length > 1 ? legend.filter((x) => !x.hidden) : undefined} />
      ) : <div className="flex h-[200px] items-center justify-center text-muted-foreground">Add a company to start.</div>}
    </Card>
  )
}
