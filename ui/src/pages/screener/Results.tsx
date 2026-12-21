import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import type { ColumnDef } from '@tanstack/react-table'
import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpDown, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { TickerHover } from '@/components/app/TickerHover'
import { Hint } from '@/components/ui/tooltip'
import { fmt, big, niceName, pctSigned, tone } from '@/lib/format'
import { cn } from '@/lib/utils'
import { has, isOutlierMultiple, OUTLIER_CAPS, SIGNED } from './model'
import type { Field, Row } from './model'

const ratingText = (m: number) => (m < 1.5 ? 'Strong buy' : m < 2.5 ? 'Buy' : m < 3.5 ? 'Hold' : m < 4.5 ? 'Sell' : 'Strong sell')

/** One cell, the way every table in Tenkra writes it (fixed decimals per column, signs on changes, x on multiples). */
export function cellValue(fl: Field, v: unknown): ReactNode {
  if (fl.fmt === 'text') return v ? String(v) : <span className="text-muted-foreground">–</span>
  if (!has(v)) return <span className="text-muted-foreground">–</span>
  if ((fl.key === 'div_yield' || fl.key === 'div_yield_ttm') && v === 0) return <span className="text-muted-foreground">None</span>
  switch (fl.fmt) {
    case 'pct': return SIGNED.has(fl.key) || fl.key.endsWith('_yoy') ? <span className={tone(v)}>{pctSigned(v, fl.key === 'change' ? 2 : 1)}</span> : fl.key.endsWith('yield') || fl.key.endsWith('yield_ttm') ? fmt(v, 'pct2') : fmt(v, 'pct')
    case 'usd': return big(v)
    case 'int': return Math.round(v).toLocaleString('en-US')
    case 'days': return v === 0 ? 'today' : v === 1 ? 'tomorrow' : `${v} days`
    case 'num': return fl.key === 'rating' ? <span title={ratingText(v)} className={v < 2.5 ? 'text-up' : v >= 3.5 ? 'text-down' : ''}>{v.toFixed(1)}</span> : v.toFixed(2)
    default: return fl.key === 'peg' ? fmt(v, 'x', { noX: true }) : fmt(v, fl.fmt) // PEG is written without x, as on the stock page
  }
}

/** Fixed widths, so a sort never moves a column (blueprint §4.4: no reflow). */
const WIDTH: Record<string, number> = { usd: 96, pct: 92, x: 84, usdps: 92, int: 96, days: 100, num: 84, text: 168 }
export const colWidth = (fl: Field) => Math.max(WIDTH[fl.fmt] ?? 92, Math.ceil(fl.label.length * 8.2) + 40) // room for the label, the sort arrow and padding

type Props = {
  rows: Row[]
  cols: Field[]
  sortKey: string
  sortDir: 'asc' | 'desc'
  onSort: (key: string) => void
  onOpen: (r: Row, index: number, e: React.MouseEvent | React.KeyboardEvent) => void
  phone: boolean
  /** px from the top of the window where the table header sticks (under the top bar and the results bar) */
  stickTop: number
  capOutliers?: boolean
  selected?: string[]
  onToggleSelect?: (ticker: string) => void
  maxSelect?: number
}

/** The results: TanStack Table for the columns, TanStack Virtual (window scrolling) for the rows, so the whole
 *  universe scrolls smoothly without an inner scroll box. Sticky header and sticky ticker column. */
export function ResultsTable({ rows, cols, sortKey, sortDir, onSort, onOpen, phone, stickTop, capOutliers = false, selected = [], onToggleSelect, maxSelect = 5 }: Props) {
  const tickerW = phone ? 128 : (onToggleSelect ? 274 : 248)
  const columns = useMemo<ColumnDef<Row>[]>(
    () => [
      { id: 'ticker', header: 'Company', size: tickerW, meta: { key: 'ticker' } },
      ...cols.map((fl) => ({ id: fl.key, header: fl.label, size: colWidth(fl), meta: { key: fl.key, fl } }) as ColumnDef<Row>),
    ],
    [cols, tickerW],
  )
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (r) => r.ticker, manualSorting: true })
  const total = table.getTotalSize()

  // row height follows the density setting (--row-h), plus room for the name line on phones
  const [rowH, setRowH] = useState(36)
  useLayoutEffect(() => {
    const read = () => setRowH((parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h')) || 34) + (phone ? 10 : 2))
    read()
    const o = new MutationObserver(read)
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-density'] })
    return () => o.disconnect()
  }, [phone])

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

  // the header scrolls sideways with the body (two boxes: the header must stick to the window, the body scrolls x)
  const headRef = useRef<HTMLDivElement>(null)
  const onScrollX = () => { if (headRef.current && bodyRef.current) headRef.current.scrollLeft = bodyRef.current.scrollLeft }
  const [shadow, setShadow] = useState(false)
  const colSig = cols.map((c) => c.key).join(',')
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollLeft = 0
    if (headRef.current) headRef.current.scrollLeft = 0
    setShadow(false)
  }, [colSig])

  // keyboard: ↑/↓ move between rows (scrolling them into view), Enter opens
  const [focusAt, setFocusAt] = useState(0)
  const focusRow = useCallback((i: number) => {
    const n = Math.max(0, Math.min(rows.length - 1, i))
    setFocusAt(n)
    v.scrollToIndex(n, { align: 'auto' })
    requestAnimationFrame(() => (bodyRef.current?.querySelector(`[data-i="${n}"]`) as HTMLElement | null)?.focus({ preventScroll: true }))
  }, [rows.length, v])

  const headerCells = table.getHeaderGroups()[0].headers
  const items = v.getVirtualItems()
  return (
    <div role="table" aria-label="Companies that pass the filters" aria-rowcount={rows.length + 1} aria-colcount={headerCells.length} className="relative">
      <div ref={headRef} role="rowgroup" className="sticky z-10 overflow-hidden border-b bg-card" style={{ top: stickTop }}>
        <div role="row" aria-rowindex={1} className="flex" style={{ width: total }}>
          {headerCells.map((h, ci) => {
            const key = (h.column.columnDef.meta as { key: string }).key
            const fl = (h.column.columnDef.meta as { fl?: Field }).fl
            const on = key === sortKey || (key === 'ticker' && sortKey === 'ticker')
            return (
              <div
                key={h.id}
                role="columnheader"
                aria-sort={on ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                className={cn('flex shrink-0 items-center bg-card text-xs font-medium text-muted-foreground', ci === 0 ? 'sticky left-0 z-10 justify-start pl-3' : 'justify-end pr-3', ci === 0 && shadow && 'shadow-[6px_0_8px_-6px_rgba(0,0,0,0.25)]')}
                style={{ width: h.getSize(), height: 'calc(var(--row-h) + 4px)' }}
              >
                <Hint label={fl ? `${fl.tip} Sort by ${fl.label}.` : 'Sort by ticker'}>
                  <button type="button" onClick={() => onSort(key)} className={cn('inline-flex h-7 max-w-full items-center gap-1 rounded px-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', on && 'font-semibold text-foreground', ci > 0 && 'flex-row-reverse text-right')}>
                    <span className="truncate">{flexRender(h.column.columnDef.header, h.getContext())}</span>
                    {on ? sortDir === 'asc' ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" /> : <ArrowUpDown className="size-3 shrink-0 opacity-30" />}
                  </button>
                </Hint>
              </div>
            )
          })}
        </div>
      </div>
      <div ref={bodyRef} role="rowgroup" className="overflow-x-auto overflow-y-hidden [scrollbar-width:thin]" onScroll={(e) => { onScrollX(); setShadow((e.target as HTMLDivElement).scrollLeft > 2) }}>
        <div className="relative" style={{ width: total, height: v.getTotalSize() }}>
          {items.map((it) => {
            const r = rows[it.index]
            const row = table.getRowModel().rows[it.index]
            return (
              <div
                key={r.ticker}
                role="row"
                aria-rowindex={it.index + 2}
                data-i={it.index}
                tabIndex={it.index === focusAt ? 0 : -1}
                className="group absolute left-0 flex cursor-pointer border-b text-[length:var(--table-font)] outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                style={{ width: total, height: it.size, transform: `translateY(${it.start - v.options.scrollMargin}px)` }}
                onClick={(e) => { if ((e.target as HTMLElement).closest('a')) return; onOpen(r, it.index, e) }}
                onAuxClick={(e) => { if (e.button === 1 && !(e.target as HTMLElement).closest('a')) onOpen(r, it.index, e) }}
                onFocus={() => setFocusAt(it.index)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); focusRow(it.index + (e.key === 'ArrowDown' ? 1 : -1)) }
                  else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); focusRow(0) }
                  else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); focusRow(rows.length - 1) }
                  else if (e.key === 'Enter') onOpen(r, it.index, e)
                }}
              >
                {row.getVisibleCells().map((cell, ci) => {
                  const key = (cell.column.columnDef.meta as { key: string }).key
                  const fl = (cell.column.columnDef.meta as { fl?: Field }).fl
                  if (ci === 0) {
                    const checked = selected.includes(r.ticker)
                    const checkDisabled = !checked && selected.length >= maxSelect
                    return (
                      <div key={cell.id} role="cell" className={cn('sticky left-0 z-[1] flex shrink-0 items-center gap-2 bg-card pl-3 group-hover:bg-panel group-focus-visible:bg-panel', shadow && 'shadow-[6px_0_8px_-6px_rgba(0,0,0,0.25)]')} style={{ width: cell.column.getSize() }}>
                        {!phone && onToggleSelect && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.ticker} to compare`}
                            checked={checked}
                            disabled={checkDisabled}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => onToggleSelect(r.ticker)}
                            className="size-3.5 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-40"
                          />
                        )}
                        {!phone && <span className="num w-7 shrink-0 text-right text-xs text-muted-foreground">{it.index + 1}</span>}
                        <Logo t={r.ticker} size={phone ? 16 : 18} keep />
                        <TickerHover t={r.ticker}>
                        <div className={cn('min-w-0 flex-1', !phone && 'flex items-center gap-2')}>
                          <Link to={`/stock/${r.ticker}`} tabIndex={-1} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return; e.preventDefault(); onOpen(r, it.index, e) }} className={cn('block shrink-0 font-semibold hover:underline', !phone && 'w-14')}>{r.ticker}</Link>
                          <span className={cn('block truncate text-muted-foreground', phone ? 'text-[11px] leading-tight' : 'text-[13px]')}>{niceName(r.name)}</span>
                        </div>
                        </TickerHover>
                        {r.hidden && !phone && (
                          <Hint label={`${r.hidden}. These values are left out and sort last. See Data health.`}>
                            <span className="mr-1 inline-flex shrink-0 text-flag" aria-label={r.hidden}><TriangleAlert className="size-3.5" /></span>
                          </Hint>
                        )}
                      </div>
                    )
                  }
                  const flagged = (r.hidden_keys ?? []).includes(key)
                  const nm = capOutliers && isOutlierMultiple(key, r[key])
                  return (
                    <div key={cell.id} role="cell" className="num flex shrink-0 items-center justify-end pr-3 whitespace-nowrap" style={{ width: cell.column.getSize() }}>
                      {flagged ? (
                        <Hint label={`${r.hidden}. Left out of the sort (it goes last).`}>
                          <span className="inline-flex items-center gap-1 text-flag" aria-label={`Flagged: ${r.hidden}`}><TriangleAlert className="size-3.5" /> –</span>
                        </Hint>
                      ) : nm ? (
                        <Hint label={`Actual: ${fmt(r[key] as number, fl!.fmt)} — marked NM (≤ 0 or > ${OUTLIER_CAPS[key]}x)`}>
                          <span className="cursor-help text-muted-foreground">NM</span>
                        </Hint>
                      ) : (
                        <>
                          {cellValue(fl!, r[key])}
                          {key === 'price' && r.live && <span title="Live price" className="ml-1 inline-block size-1.5 rounded-full bg-up align-middle" />}
                        </>
                      )}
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
