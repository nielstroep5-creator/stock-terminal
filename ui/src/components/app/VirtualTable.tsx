import { getCoreRowModel, useReactTable } from '@tanstack/react-table'
import type { ColumnDef } from '@tanstack/react-table'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** One column of a VirtualTable. The width is fixed, so a sort never moves a column (blueprint §4.4). */
export type VCol<R> = {
  key: string
  label: string
  width: number
  /** the first column sticks to the left edge while the table scrolls sideways */
  align?: 'left' | 'right'
  tip?: string
  /** false: not sortable (a plain header) */
  sort?: boolean
  render: (r: R, index: number) => ReactNode
}

type Props<R> = {
  label: string
  rows: R[]
  cols: VCol<R>[]
  rowKey: (r: R) => string
  sortKey?: string
  sortDir?: 'asc' | 'desc'
  onSort?: (key: string) => void
  onOpen?: (r: R, e: React.MouseEvent | React.KeyboardEvent) => void
  /** px from the top of the window where the header sticks (under the top bar and anything sticky above it) */
  stickTop: number
  /** extra height per row on top of the density row height (a second line on phones) */
  extra?: number
  empty?: ReactNode
  /** the first column grows to fill the card (no empty band on the right; on phones the table fits the screen) */
  fill?: boolean
}

/** A long table that scrolls with the window (no inner scroll box): TanStack Table for the columns, TanStack
 *  Virtual for the rows. Sticky header, sticky first column, keyboard-accessible sort buttons with aria-sort,
 *  ↑/↓/Enter on rows. The same pattern as the Screener results (pages/screener/Results.tsx). */
export function VirtualTable<R>({ label, rows, cols: given, rowKey, sortKey, sortDir = 'desc', onSort, onOpen, stickTop, extra = 2, empty, fill }: Props<R>) {
  const outerRef = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(0)
  useLayoutEffect(() => {
    const el = outerRef.current
    if (!el || !fill) return
    const f = () => setBoxW(el.clientWidth)
    f()
    const ro = new ResizeObserver(f)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fill])
  const cols = useMemo(() => {
    if (!fill || !boxW || !given.length) return given
    const rest = given.slice(1).reduce((a, c) => a + c.width, 0)
    return [{ ...given[0], width: Math.max(given[0].width, boxW - rest) }, ...given.slice(1)]
  }, [given, fill, boxW])
  const columns = useMemo<ColumnDef<R>[]>(() => cols.map((c) => ({ id: c.key, header: c.label, size: c.width })), [cols])
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: rowKey, manualSorting: true })
  const total = table.getTotalSize()

  const [rowH, setRowH] = useState(36)
  useLayoutEffect(() => {
    const read = () => setRowH((parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h')) || 34) + extra)
    read()
    const o = new MutationObserver(read)
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-density'] })
    return () => o.disconnect()
  }, [extra])

  const bodyRef = useRef<HTMLDivElement>(null)
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const f = () => setMargin(el.getBoundingClientRect().top + window.scrollY)
    f()
    const ro = new ResizeObserver(f)
    ro.observe(document.body)
    return () => ro.disconnect()
  }, [])
  const v = useWindowVirtualizer({ count: rows.length, estimateSize: () => rowH, overscan: 12, scrollMargin: margin })
  useEffect(() => v.measure(), [rowH, v])

  const headRef = useRef<HTMLDivElement>(null)
  const [shadow, setShadow] = useState(false)
  const [focusAt, setFocusAt] = useState(0)
  const focusRow = useCallback((i: number) => {
    const n = Math.max(0, Math.min(rows.length - 1, i))
    setFocusAt(n)
    v.scrollToIndex(n, { align: 'auto' })
    requestAnimationFrame(() => (bodyRef.current?.querySelector(`[data-i="${n}"]`) as HTMLElement | null)?.focus({ preventScroll: true }))
  }, [rows.length, v])

  const sticky = (ci: number) => (ci === 0 ? cn('sticky left-0 z-[1] bg-card', shadow && 'shadow-[6px_0_8px_-6px_rgba(0,0,0,0.25)]') : '')
  return (
    <div role="table" aria-label={label} aria-rowcount={rows.length + 1} aria-colcount={cols.length} ref={outerRef} className="relative min-w-0">
      <div ref={headRef} role="rowgroup" className="sticky z-10 overflow-hidden border-b bg-card" style={{ top: stickTop }}>
        <div role="row" aria-rowindex={1} className="flex" style={{ width: total }}>
          {cols.map((c, ci) => {
            const on = c.key === sortKey
            const left = (c.align ?? (ci === 0 ? 'left' : 'right')) === 'left'
            const inner = (
              <span className="truncate">{c.label}</span>
            )
            return (
              <div
                key={c.key}
                role="columnheader"
                aria-sort={c.sort === false || !onSort ? undefined : on ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                className={cn('flex shrink-0 items-center bg-card text-xs font-medium text-muted-foreground', left ? 'justify-start pl-3' : 'justify-end pr-3', sticky(ci), ci === 0 && 'z-10')}
                style={{ width: c.width, height: 'calc(var(--row-h) + 4px)' }}
              >
                {c.sort === false || !onSort ? (
                  c.tip ? <Hint label={c.tip}><span className="cursor-help truncate">{c.label}</span></Hint> : inner
                ) : (
                  <Hint label={`${c.tip ? c.tip + ' ' : ''}Sort by ${c.label.toLowerCase()}.`}>
                    <button type="button" onClick={() => onSort(c.key)} className={cn('inline-flex h-7 max-w-full items-center gap-1 rounded px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', on && 'font-semibold text-foreground', !left && 'flex-row-reverse text-right')}>
                      {inner}
                      {on ? sortDir === 'asc' ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" /> : <ArrowUpDown className="size-3 shrink-0 opacity-30" />}
                    </button>
                  </Hint>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div
        ref={bodyRef}
        role="rowgroup"
        className="relative overflow-x-auto overflow-y-hidden [scrollbar-width:thin]"
        onScroll={(e) => {
          const x = (e.target as HTMLDivElement).scrollLeft
          if (headRef.current) headRef.current.scrollLeft = x
          setShadow(x > 2)
        }}
      >
        {!rows.length && empty ? <div className="px-4 py-10 text-center text-muted-foreground">{empty}</div> : null}
        <div className="relative" style={{ width: total, height: v.getTotalSize() }}>
          {v.getVirtualItems().map((it) => {
            const r = rows[it.index]
            return (
              <div
                key={rowKey(r)}
                role="row"
                aria-rowindex={it.index + 2}
                data-i={it.index}
                tabIndex={it.index === focusAt ? 0 : -1}
                className={cn('group absolute left-0 flex border-b text-[length:var(--table-font)] outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', onOpen && 'cursor-pointer')}
                style={{ width: total, height: it.size, transform: `translateY(${it.start - v.options.scrollMargin}px)` }}
                onClick={(e) => { if (!onOpen || (e.target as HTMLElement).closest('a,button')) return; onOpen(r, e) }}
                onFocus={() => setFocusAt(it.index)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); focusRow(it.index + (e.key === 'ArrowDown' ? 1 : -1)) }
                  else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); focusRow(0) }
                  else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); focusRow(rows.length - 1) }
                  else if (e.key === 'Enter' && onOpen && e.target === e.currentTarget) onOpen(r, e)
                }}
              >
                {cols.map((c, ci) => {
                  const left = (c.align ?? (ci === 0 ? 'left' : 'right')) === 'left'
                  return (
                    <div
                      key={c.key}
                      role="cell"
                      className={cn('flex shrink-0 items-center whitespace-nowrap', left ? 'justify-start pl-3' : 'num justify-end pr-3', sticky(ci), ci === 0 && 'group-hover:bg-panel group-focus-visible:bg-panel')}
                      style={{ width: c.width }}
                    >
                      {c.render(r, it.index)}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
