// Sector and industry performance (blueprint §6.6, §5 #14): every group's return over 1D … 5Y (its companies held
// together by market cap, like an index), a diverging bar chart around zero for the chosen horizon, a drill-down
// into the industries and a seeded Screener (the group's companies, sorted by that horizon).
// Used on /sectors, /sectors/<sector> and (compact) on Home.
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, ListFilter } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { sectorPath } from '@/components/app/IndustryRank'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { signed, tone } from '@/lib/format'
import { PERIODS, periodInfo } from '@/lib/heat'
import type { Period } from '@/lib/heat'
import { cn, rowFocus, rowKeys } from '@/lib/utils'

export type PerfGroup = { name: string; count: number; market_cap: number | null; up: number; down: number } & Record<string, number | null | string>
export type Perf = { horizons: { key: string; label: string }[]; sector: string | null; groups: PerfGroup[]; all: PerfGroup; as_of: string | null; live: boolean }

/** The performance table of all sectors, or of the industries of one sector: stored at once, then with live prices. */
export function usePerf(sector?: string) {
  const qs = sector ? `sector=${encodeURIComponent(sector)}&` : ''
  const stored = useQuery({ queryKey: ['sector-perf', sector ?? '', 'stored'], queryFn: () => api.get<Perf>(`/api/sectors/performance?${qs}`), retry: false })
  const live = useQuery({ queryKey: ['sector-perf', sector ?? '', 'live'], queryFn: () => api.get<Perf>(`/api/sectors/performance?${qs}live=1`), enabled: !!stored.data?.groups.length, refetchInterval: 120_000, retry: false })
  return { data: live.data ?? stored.data, stored, at: live.dataUpdatedAt }
}

/** The Screener with this group's companies, sorted by the horizon's return (best first). */
export function screenerHref(sector: string | null, industry: string | null, period: Period) {
  const p = new URLSearchParams()
  if (sector) p.append('sec', sector)
  if (industry) p.append('ind', industry)
  p.set('v', 'performance')
  // the Screener has no 1W column of its own in older links: r_1w is a column now
  p.set('s', `${periodInfo(period).key}-desc`)
  return `/screener?${p}`
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Bars to the left (down) or right (up) of a zero line, scaled to the largest move. Signed labels, so colour is not the only cue. */
export function DivergingBars({ groups, period, open, compact = false }: { groups: PerfGroup[]; period: Period; open: (g: PerfGroup) => void; compact?: boolean }) {
  const key = periodInfo(period).key
  const sorted = [...groups].sort((a, b) => (num(b[key]) ?? -Infinity) - (num(a[key]) ?? -Infinity))
  const max = Math.max(...sorted.map((g) => Math.abs(num(g[key]) ?? 0)), 1e-9)
  return (
    <ul className="flex flex-col" aria-label={`${periodInfo(period).long} by group, best first`}>
      {sorted.map((g) => {
        const v = num(g[key])
        const w = v === null ? 0 : (Math.abs(v) / max) * 50
        return (
          <li key={g.name}>
            <button type="button" onClick={() => open(g)} className={cn('group flex w-full items-center gap-2 rounded-md px-1.5 text-left text-[13px] outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring', compact ? 'h-7' : 'h-8')}>
              <span className={cn('shrink-0 truncate', compact ? 'w-32' : 'w-40 max-sm:w-28')} title={g.name}>{g.name}</span>
              <span className="relative h-4 flex-1">
                <span aria-hidden className="absolute inset-y-[-3px] left-1/2 w-px bg-border" />
                {v !== null && (
                  <span
                    aria-hidden
                    className={cn('absolute inset-y-0 rounded-[3px]', v >= 0 ? 'bg-up/80' : 'bg-down/80')}
                    style={v >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }}
                  />
                )}
              </span>
              <span className={cn('num w-16 shrink-0 text-right font-semibold', tone(v))}>{signed(v, 'pct')}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** Every horizon side by side, sorted by the chosen one; a column header picks the horizon. */
export function PerfTable({ d, period, onPeriod, open, industries }: { d: Perf; period: Period; onPeriod: (p: Period) => void; open: (g: PerfGroup) => void; industries: boolean }) {
  const key = periodInfo(period).key
  const sorted = [...d.groups].sort((a, b) => (num(b[key]) ?? -Infinity) - (num(a[key]) ?? -Infinity))
  const sector = d.sector
  return (
    <div className="overflow-x-auto">
      <table className="tbl tight sticky-first">
        <thead>
          <tr>
            <th className="text-left!">{industries ? 'Industry' : 'Sector'}</th>
            {PERIODS.map((p) => (
              <th key={p.value} aria-sort={p.value === period ? 'descending' : undefined}>
                <button type="button" onClick={() => onPeriod(p.value)} title={`Sort by the ${p.long}`} className={cn('hover:text-foreground', p.value === period && 'font-semibold text-foreground underline decoration-primary decoration-2 underline-offset-4')}>{p.value}</button>
              </th>
            ))}
            <th className="w-8"><span className="sr-only">Open in the Screener</span></th>
          </tr>
        </thead>
        <tbody onFocus={rowFocus} onKeyDown={rowKeys}>
          {sorted.map((g, i) => (
            <tr key={g.name} tabIndex={i === 0 ? 0 : -1} title={industries ? 'Open industry peer ranks' : 'Open sector overview'} className="cursor-pointer" onClick={() => open(g)}>
              <td>
                <span className="inline-flex items-center gap-1 font-semibold">{g.name}<ChevronRight className="size-3.5 text-muted-foreground" /></span>
                <span className="ml-1.5 text-xs text-muted-foreground">{g.count}</span>
              </td>
              {PERIODS.map((p) => {
                const v = num(g[p.key])
                return <td key={p.value} className={cn(tone(v), p.value === period && 'bg-panel font-semibold')}>{signed(v, 'pct')}</td>
              })}
              <td>
                <Hint label={`Open the ${g.name} companies in the Screener, sorted by ${period} return`}>
                  <Link aria-label={`${g.name} in the Screener`} to={screenerHref(sector ?? g.name, sector ? g.name : null, period)} onClick={(e) => e.stopPropagation()} className="inline-flex rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground">
                    <ListFilter className="size-4" />
                  </Link>
                </Hint>
              </td>
            </tr>
          ))}
          <tr className="text-muted-foreground [&>td]:border-t-2">
            <td className="font-medium">{sector ? `Whole sector (${d.all.count})` : `All ${d.all.count} companies`}</td>
            {PERIODS.map((p) => <td key={p.value} className={cn(p.value === period && 'bg-panel')}>{signed(num(d.all[p.key]), 'pct')}</td>)}
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** Opening a group: a sector opens its page, an industry opens its page. */
export function useOpenGroup(d?: Perf) {
  const nav = useNavigate()
  return (g: PerfGroup) => nav(d?.sector ? sectorPath(d.sector, g.name) : sectorPath(g.name))
}
