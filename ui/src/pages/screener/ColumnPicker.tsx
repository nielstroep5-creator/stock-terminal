import { ArrowDown, ArrowUp, Check, Columns3, GripVertical, Lock, RotateCcw, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { groupLabel, itemCls } from './Filters'
import type { Field } from './model'

/** Choose and order the columns of the current view: search, a grouped checklist, drag (or ↑/↓) to reorder, the
 *  ticker column locked first, reset to the view's default (blueprint §4.4, Finviz's picker). */
export function ColumnPicker({ fields, cols, onChange, onReset, viewLabel, custom }: { fields: Field[]; cols: string[]; onChange: (cols: string[]) => void; onReset: () => void; viewLabel: string; custom: boolean }) {
  const [q, setQ] = useState('')
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const byKey = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f])), [fields])
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = fields.filter((f) => words.every((w) => `${f.label} ${f.group} ${f.key} ${f.tip}`.toLowerCase().includes(w)))
  const on = new Set(cols)
  const toggle = (k: string) => onChange(on.has(k) ? cols.filter((x) => x !== k) : [...cols, k])
  const move = (from: number, to: number) => {
    if (to < 0 || to >= cols.length || from === to) return
    const next = [...cols]
    const [x] = next.splice(from, 1)
    next.splice(to, 0, x)
    onChange(next)
  }
  let group = ''
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button><Columns3 /> <span className="max-sm:sr-only">Columns</span></Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-[min(620px,calc(100vw-1.5rem))] grid-cols-1 gap-0 p-0 sm:grid-cols-2">
        <div className="flex min-h-0 flex-col border-b sm:border-r sm:border-b-0">
          <div className="relative p-1.5">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns" spellCheck={false} aria-label="Search columns" className="h-8 pl-8" />
          </div>
          <div className="max-h-[360px] overflow-y-auto px-1 pb-1">
            {shown.map((f) => {
              const head = f.group !== group ? ((group = f.group), <div className={groupLabel}>{f.group}</div>) : null
              const checked = on.has(f.key)
              return (
                <div key={f.key}>
                  {head}
                  <button type="button" role="menuitemcheckbox" aria-checked={checked} title={f.tip} onClick={() => toggle(f.key)} className={itemCls}>
                    <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', checked && 'border-primary bg-primary text-primary-foreground')}>{checked && <Check className="size-3" />}</span>
                    {f.label}
                  </button>
                </div>
              )
            })}
            {!shown.length && <div className="px-2 py-4 text-center text-[13px] text-muted-foreground">No column with that name</div>}
          </div>
        </div>
        <div className="flex min-h-0 flex-col">
          <div className="flex items-center justify-between px-3 pt-2.5 pb-1">
            <span className="text-[13px] font-semibold">{viewLabel}: {cols.length + 1} columns</span>
            <Button size="sm" variant="ghost" disabled={!custom} onClick={onReset}><RotateCcw /> Default</Button>
          </div>
          <ol className="max-h-[360px] overflow-y-auto px-1.5 pb-1.5" aria-label="Column order (drag, or use the arrows)">
            <li className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground">
              <Lock className="size-3.5" /> Company (ticker) <span className="ml-auto text-[11px]">always first</span>
            </li>
            {cols.map((k, i) => (
              <li
                key={k}
                draggable
                onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move' }}
                onDragOver={(e) => { e.preventDefault(); setOver(i) }}
                onDragLeave={() => setOver((o) => (o === i ? null : o))}
                onDrop={(e) => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null) }}
                onDragEnd={() => { setDrag(null); setOver(null) }}
                className={cn('group flex h-8 items-center gap-1.5 rounded-md px-1 text-[13px] hover:bg-secondary', drag === i && 'opacity-50', over === i && drag !== null && drag !== i && 'ring-2 ring-ring')}
              >
                <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
                <span className="flex-1 truncate">{byKey[k]?.label ?? k}</span>
                <button type="button" aria-label={`Move ${byKey[k]?.label} up`} disabled={i === 0} onClick={() => move(i, i - 1)} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
                <button type="button" aria-label={`Move ${byKey[k]?.label} down`} disabled={i === cols.length - 1} onClick={() => move(i, i + 1)} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
                <button type="button" aria-label={`Hide ${byKey[k]?.label}`} onClick={() => toggle(k)} className="rounded p-1 text-muted-foreground outline-none hover:text-down focus-visible:ring-2 focus-visible:ring-ring"><X className="size-3.5" /></button>
              </li>
            ))}
          </ol>
        </div>
      </PopoverContent>
    </Popover>
  )
}
