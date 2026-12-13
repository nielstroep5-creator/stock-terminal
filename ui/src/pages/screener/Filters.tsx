import { Check, ChevronDown, Globe, Info, Minus, Plus, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { active, echo, filterRows, has, inputText, LOW_FIRST, nice, parseValue, searchFields, show, step, UNIT } from './model'
import type { Cond, Field, Op, Row, Screen } from './model'

export const groupLabel = 'px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'
export const itemCls = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary'
const chip = 'inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-2.5 text-[13px] font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring'

/** The search over every filter: abbreviations ("roic") and plain words ("cheap", "safe", "pays dividends").
 *  Picking one adds it at the end of the list and empties the box (blueprint §4.4). */
export function FilterSearch({ fields, onAdd, autoFocus, inline }: { fields: Field[]; onAdd: (c: Cond) => void; autoFocus?: boolean; inline?: boolean }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [act, setAct] = useState(0)
  const byKey = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f])), [fields])
  const hits = useMemo(() => searchFields(q, fields), [q, fields])
  const at = Math.min(act, Math.max(0, hits.length - 1))
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  const pick = (i: number) => {
    const h = hits[i]
    if (!h) return
    const fl = byKey[h.key]
    onAdd({ k: h.key, op: h.cond?.op ?? (LOW_FIRST(h.key, fl) ? '<' : '>'), a: h.cond?.a ?? null, b: h.cond?.b ?? null })
    setQ('') // never "dividend yieldcheap"
    setAct(0)
    setOpen(false)
  }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      setAct(Math.max(0, Math.min(hits.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(at)
    } else if (e.key === 'Escape') setOpen(false)
  }
  let group = ''
  const list = (
    <div ref={listRef} role="listbox" aria-label="Filters" className={cn('overflow-y-auto p-1', inline ? 'max-h-none' : 'max-h-[360px]')}>
      {hits.map((h, i) => {
        const fl = byKey[h.key]
        const label = h.why ?? fl.group
        const head = label !== group ? ((group = label), <div className={groupLabel}>{h.why ? `“${h.why}”` : label}</div>) : null
        return (
          <div key={h.key + (h.cond ? '+' : '')}>
            {head}
            <button type="button" role="option" aria-selected={i === at} data-active={i === at} title={fl.tip} onMouseEnter={() => setAct(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)} className={cn(itemCls, i === at && 'bg-secondary')}>
              <span className="flex-1">{fl.label}</span>
              {h.cond && <span className="text-xs text-muted-foreground">{h.cond.op === '>' ? 'over' : 'under'} {show(fl, h.cond.a ?? 0)}</span>}
            </button>
          </div>
        )
      })}
      {!hits.length && <div className="px-2 py-4 text-center text-[13px] text-muted-foreground">No filter for “{q}”. Try a word like cheap, safe, growth or dividends.</div>}
    </div>
  )
  const box = (
    <label className="relative block min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        autoFocus={autoFocus}
        value={q}
        onChange={(e) => { setQ(e.target.value); setAct(0); setOpen(true) }}
        onFocus={() => q && setOpen(true)}
        onKeyDown={keys}
        placeholder={`Search ${fields.filter((f) => f.fmt !== 'text').length} filters (“roic”, “cheap”, “pays dividends”)`}
        spellCheck={false}
        aria-label="Search filters"
        role="combobox"
        aria-expanded={inline || open}
        className="h-9 w-full pl-8"
      />
    </label>
  )
  if (inline) return <div className="flex min-h-0 flex-1 flex-col gap-2">{box}{list}</div>
  return (
    <Popover open={open && !!q} onOpenChange={setOpen}>
      <PopoverAnchor asChild>{box}</PopoverAnchor>
      <PopoverContent align="start" className="w-[min(420px,calc(100vw-2rem))] p-0" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
        {list}
      </PopoverContent>
    </Popover>
  )
}

/** Every number, grouped (the "+ Add filter" list, no typing needed). */
export function AddFilter({ fields, onAdd }: { fields: Field[]; onAdd: (c: Cond) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="default"><Plus /> Add filter</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex max-h-[min(480px,70vh)] w-80 flex-col p-1.5">
        <FilterSearch fields={fields} inline autoFocus onAdd={(c) => { onAdd(c); setOpen(false) }} />
      </PopoverContent>
    </Popover>
  )
}

const OPS: { value: Op; label: string }[] = [{ value: '>', label: 'Over' }, { value: '<', label: 'Under' }, { value: 'between', label: 'Between' }, { value: '=', label: 'Exactly' }]

/** One filter: comparator, typed value(s) with units, − / + steppers, quick values underneath, the plain-English
 *  echo and the typical range. Typing updates the results live (debounced by the page). */
export function FilterRow({ c, fl, rows, screen, index, onChange, onRemove, focus }: { c: Cond; fl: Field; rows: Row[]; screen: Screen; index: number; onChange: (c: Cond) => void; onRemove: () => void; focus?: boolean }) {
  const [a, setA] = useState(inputText(fl.fmt, c.a))
  const [b, setB] = useState(inputText(fl.fmt, c.b))
  // the address changed under us (Undo, Back): show its values
  useEffect(() => { if (parseValue(a, fl.fmt) !== c.a) setA(inputText(fl.fmt, c.a)) }, [c.a]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (parseValue(b, fl.fmt) !== c.b) setB(inputText(fl.fmt, c.b)) }, [c.b]) // eslint-disable-line react-hooks/exhaustive-deps
  const vals = useMemo(() => filterRows(rows, screen, index).map((r) => r[c.k]).filter(has).sort((x, y) => x - y), [rows, screen, index, c.k])
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.floor(p * vals.length))]
  const quick = useMemo(() => {
    if (vals.length < 8) return []
    const pts = c.op === '<' || (c.op === 'between' && !has(c.a)) ? [0.1, 0.25, 0.5] : [0.5, 0.75, 0.9]
    const out = [...new Set(pts.map((p) => nice(fl, q(p))))]
    if (fl.fmt === 'pct' && ['div_yield', 'div_yield_ttm', 'net_cash'].includes(fl.key)) out.unshift(0)
    return [...new Set(out)].slice(0, 4)
  }, [vals, c.op, fl]) // eslint-disable-line react-hooks/exhaustive-deps
  const unit = fl.key === 'peg' ? '' : UNIT[fl.fmt]
  const valueRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (focus) valueRef.current?.focus() }, [focus])
  const commit = (op: Op, ta: string, tb: string) => onChange({ k: c.k, op, a: parseValue(ta, fl.fmt), b: op === 'between' ? parseValue(tb, fl.fmt) : null })
  const bump = (which: 'a' | 'b', dir: 1 | -1) => {
    const cur = which === 'a' ? c.a : c.b
    const base = has(cur) ? cur : vals.length ? q(0.5) : 0
    const next = +(base + dir * step(fl, base)).toPrecision(10)
    const text = inputText(fl.fmt, next)
    if (which === 'a') { setA(text); commit(c.op, text, b) } else { setB(text); commit(c.op, a, text) }
  }
  const box = (which: 'a' | 'b', text: string, set: (t: string) => void, ph: string) => {
    const bad = text.trim() !== '' && parseValue(text, fl.fmt) === null
    return (
      <span className={cn('inline-flex h-8 items-center rounded-md border bg-card', bad && 'border-down')}>
        <button type="button" aria-label={`Lower ${fl.label}`} className="flex h-full w-7 items-center justify-center rounded-l-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => bump(which, -1)}><Minus className="size-3.5" /></button>
        {unit === '$' && <span className="pl-1 text-[13px] text-muted-foreground">$</span>}
        <input
          ref={which === 'a' ? valueRef : undefined}
          inputMode="decimal"
          value={text}
          placeholder={ph}
          aria-label={`${fl.label} ${which === 'a' ? (c.op === 'between' ? 'from' : 'value') : 'to'}`}
          aria-invalid={bad || undefined}
          className="num h-full w-[72px] bg-transparent px-1.5 text-right text-[13px] outline-none"
          onChange={(e) => { set(e.target.value); if (which === 'a') commit(c.op, e.target.value, b); else commit(c.op, a, e.target.value) }}
        />
        {unit && unit !== '$' && <span className="pr-1 text-[12px] text-muted-foreground">{unit}</span>}
        <button type="button" aria-label={`Raise ${fl.label}`} className="flex h-full w-7 items-center justify-center rounded-r-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => bump(which, 1)}><Plus className="size-3.5" /></button>
      </span>
    )
  }
  const typical = vals.length >= 8 ? `Most companies: ${show(fl, q(0.25))} to ${show(fl, q(0.75))}` : vals.length ? `${vals.length} companies have a value` : 'No company has a value with your other filters'
  return (
    <div className={cn('flex flex-col gap-1.5 rounded-lg border bg-panel/40 px-2.5 py-2', !active(c) && 'border-dashed')} data-filter={c.k}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Hint label={fl.tip}>
          <span className="min-w-[104px] text-[13px] font-semibold">{fl.label}</span>
        </Hint>
        <Segmented label={`How to compare ${fl.label}`} value={c.op} onChange={(op) => commit(op, a, op === 'between' ? b : '')} options={OPS} itemClassName="h-7 px-2 text-xs" />
        {box('a', a, setA, fl.fmt === 'usd' ? 'e.g. 2B' : c.op === 'between' ? 'From' : 'Value')}
        {c.op === 'between' && (
          <>
            <span className="text-xs text-muted-foreground">and</span>
            {box('b', b, setB, fl.fmt === 'usd' ? 'e.g. 50B' : 'To')}
          </>
        )}
        <div className="grow" />
        <Button variant="ghost" size="icon-sm" aria-label={`Remove the filter on ${fl.label}`} onClick={onRemove}><X /></Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className={cn('font-medium', active(c) ? 'text-foreground' : 'text-muted-foreground italic')} aria-live="off">“{echo(c, fl)}”</span>
        <span className="inline-flex items-center gap-1 text-muted-foreground"><Info className="size-3" /> {typical}</span>
        {quick.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1">
            {quick.map((v) => (
              <button key={v} type="button" className="h-6 rounded-full border bg-card px-2 text-[11px] font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { const t = inputText(fl.fmt, v); if (c.op === 'between' && has(c.a)) { setB(t); commit(c.op, a, t) } else { setA(t); commit(c.op, t, b) } }}>
                {show(fl, v)}
              </button>
            ))}
          </span>
        )}
      </div>
    </div>
  )
}

/** The default universe (Tenkra's data is US companies) as a visible chip, and the sectors. */
export function UniverseChips({ rows, screen, sectors, onSectors, onIndustries }: { rows: Row[]; screen: Screen; sectors: string[]; onSectors: (s: string[]) => void; onIndustries?: (x: string[]) => void }) {
  const count = useMemo(() => {
    const n: Record<string, number> = {}
    for (const r of filterRows(rows, { ...screen, sec: [] })) n[r.sector || 'Other'] = (n[r.sector || 'Other'] || 0) + 1
    return n
  }, [rows, screen])
  return (
    <>
      <Hint label="Tenkra covers companies listed in the United States (SEC filers). Every screen starts from them.">
        <span className={cn(chip, 'cursor-default')} tabIndex={0}><Globe className="size-3.5 text-muted-foreground" /> US stocks</span>
      </Hint>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className={cn(chip, !screen.sec.length && 'text-muted-foreground')}>{screen.sec.length ? (screen.sec.length === 1 ? screen.sec[0] : `${screen.sec.length} sectors`) : 'All sectors'} <ChevronDown className="size-3.5" /></button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1">
          <div className={groupLabel}>Sectors</div>
          {sectors.map((k) => {
            const on = screen.sec.includes(k)
            return (
              <button key={k} type="button" role="menuitemcheckbox" aria-checked={on} className={itemCls} onClick={() => onSectors(sectors.filter((x) => (x === k ? !on : screen.sec.includes(x))))}>
                <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', on && 'border-primary bg-primary text-primary-foreground')}>{on && <Check className="size-3" />}</span>
                <span className="flex-1">{k}</span>
                <span className="num text-xs text-muted-foreground">{count[k] || 0}</span>
              </button>
            )
          })}
          <div className="mt-1 border-t p-1 pt-2"><Button size="sm" className="w-full" onClick={() => onSectors([])}>All sectors</Button></div>
        </PopoverContent>
      </Popover>
      {!!screen.ind?.length && onIndustries && (
        // an industry from a Sectors drill-down: shown, and removable in one click
        <button type="button" aria-label={`Remove the industry filter ${screen.ind.join(', ')}`} onClick={() => onIndustries([])} className={cn(chip, 'gap-1')}>
          {screen.ind.length === 1 ? screen.ind[0] : `${screen.ind.length} industries`} <X className="size-3.5 text-muted-foreground" />
        </button>
      )}
    </>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed px-3 py-3 text-[13px] text-muted-foreground">{children}</div>
}
