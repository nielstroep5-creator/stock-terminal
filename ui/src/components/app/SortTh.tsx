import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { Hint } from '@/components/ui/tooltip'
import { useSettings } from '@/lib/settings'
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

/** The remembered sort of one table (pref `ui2.<prefKey>` = "key:asc|desc"): `by` flips or picks a column, `sort` orders
 *  rows with empty values always last, and `th` draws a SortTh for a column. Text columns start A to Z, numbers and dates
 *  biggest / newest first. */
export function useSortPref(prefKey: string, fallback: string, textKeys: string[] = []) {
  const { pref, setPref } = useSettings()
  const [k, d0] = (pref<string>('ui2', prefKey, '') || fallback).split(':')
  const d = (d0 === 'asc' ? 'asc' : 'desc') as 'asc' | 'desc'
  const by = (key: string) => setPref('ui2', prefKey, k !== key ? `${key}:${textKeys.includes(key) ? 'asc' : 'desc'}` : `${key}:${d === 'asc' ? 'desc' : 'asc'}`)
  const sort = <T,>(rows: T[], get: (r: T, key: string) => unknown) => {
    const sign = d === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const x = get(a, k), y = get(b, k)
      if (x == null || x === '') return y == null || y === '' ? 0 : 1
      if (y == null || y === '') return -1
      if (typeof x === 'string' || typeof y === 'string') return sign * String(x).localeCompare(String(y))
      return sign * ((x as number) - (y as number))
    })
  }
  const th = (key: string, label: ReactNode, opts: { tip?: string; left?: boolean; className?: string; width?: number } = {}) => <SortTh key={key} label={label} on={k === key} dir={d} onSort={() => by(key)} {...opts} />
  return { k, d, by, sort, th }
}
