import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** A sortable header cell for a plain `.tbl` table: a real button (keyboard), aria-sort on the cell, and an arrow slot
 *  that is always there (faint when not sorted), so a column never gets wider or narrower when you sort (§4.4). */
export function SortTh({ label, on, dir, onSort, tip, left, className, width }: {
  label: ReactNode
  on: boolean
  dir: 'asc' | 'desc'
  onSort: () => void
  tip?: string
  left?: boolean
  className?: string
  /** a fixed width in px (the column keeps it whatever is in it) */
  width?: number
}) {
  const btn = (
    <button
      type="button"
      onClick={onSort}
      className={cn('inline-flex items-center gap-1 rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', on && 'font-semibold text-foreground', !left && 'flex-row-reverse')}
    >
      <span>{label}</span>
      {on ? dir === 'asc' ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" /> : <ArrowUpDown className="size-3 shrink-0 opacity-30" />}
    </button>
  )
  return (
    <th aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn(left && 'text-left!', className)} style={width ? { width, minWidth: width } : undefined}>
      {tip ? <Hint label={tip}>{btn}</Hint> : btn}
    </th>
  )
}
