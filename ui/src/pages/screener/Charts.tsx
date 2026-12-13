import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { TickerHover } from '@/components/app/TickerHover'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { api } from '@/lib/api'
import { niceName, pctSigned, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { cellValue } from './Results'
import type { Field, Row } from './model'

const PAGE = 24

function Spark({ xs, up }: { xs: number[]; up: boolean }) {
  if (xs.length < 2) return <div className="flex h-16 items-center justify-center text-xs text-muted-foreground">No price history</div>
  const lo = Math.min(...xs)
  const hi = Math.max(...xs)
  const pts = xs.map((v, i) => `${(i / (xs.length - 1)) * 100},${38 - ((v - lo) / (hi - lo || 1)) * 36}`).join(' ')
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-16 w-full" aria-hidden>
      <polyline points={`0,40 ${pts} 100,40`} className={up ? 'fill-up/10' : 'fill-down/10'} stroke="none" />
      <polyline points={pts} fill="none" strokeWidth={1.4} vectorEffect="non-scaling-stroke" className={up ? 'stroke-up' : 'stroke-down'} />
    </svg>
  )
}

/** The Charts view: a 2 / 3 / 4-column grid of three-month mini charts, each with the ticker, today's signed change
 *  and the number the screen is sorted by (blueprint §6.5). Tiles open the stock like a table row. */
export function ChartsView({ rows, sortField, onOpen }: { rows: Row[]; sortField?: Field; onOpen: (r: Row, i: number, e: React.MouseEvent) => void }) {
  const { pref, setPref } = useSettings()
  const n = pref<string>('ui2', 'scr_chart_cols', '3')
  const [limit, setLimit] = useState(PAGE)
  const shown = rows.slice(0, limit)
  const tickers = useMemo(() => shown.map((r) => r.ticker), [shown])
  // one request per page of tiles (60 at most), cached
  const chunks = useMemo(() => Array.from({ length: Math.ceil(tickers.length / PAGE) }, (_, i) => tickers.slice(i * PAGE, (i + 1) * PAGE)), [tickers])
  const sparks = useQuery({
    queryKey: ['screener', 'sparks', chunks.map((c) => c.join(',')).join('|')],
    queryFn: async () => Object.assign({}, ...(await Promise.all(chunks.map((c) => api.get<Record<string, number[]>>(`/api/screener/sparks?t=${c.join(',')}`))))) as Record<string, number[]>,
    enabled: tickers.length > 0,
    staleTime: 10 * 60_000,
    placeholderData: (prev) => prev,
  })
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Three months of daily closes{sortField ? `, with ${sortField.label} (the sort)` : ''}.</span>
        <div className="grow" />
        <Segmented label="Charts per row" value={n} onChange={(v) => setPref('ui2', 'scr_chart_cols', v)} options={[{ value: '2', label: '2' }, { value: '3', label: '3' }, { value: '4', label: '4' }]} itemClassName="h-7 px-2.5 text-xs" className="max-sm:hidden" />
      </div>
      <ul className={cn('grid grid-cols-1 gap-3 sm:grid-cols-2', n === '3' && 'lg:grid-cols-3', n === '4' && 'lg:grid-cols-3 xl:grid-cols-4')}>
        {shown.map((r, i) => {
          const xs = sparks.data?.[r.ticker] ?? []
          const ch = typeof r.change === 'number' ? r.change : null
          const up = xs.length > 1 ? xs[xs.length - 1] >= xs[0] : (ch ?? 0) >= 0
          return (
            <li key={r.ticker}>
              <Link to={`/stock/${r.ticker}`} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return; e.preventDefault(); onOpen(r, i, e) }} className="flex flex-col gap-1 rounded-lg border bg-card p-3 outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring">
                <div className="flex items-center gap-2">
                  <Logo t={r.ticker} size={18} keep />
                  <TickerHover t={r.ticker}><span className="font-semibold">{r.ticker}</span></TickerHover>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{niceName(r.name)}</span>
                  <span className={cn('num text-[13px] font-medium', tone(ch))}>{ch === null ? '–' : pctSigned(ch, 2)}</span>
                </div>
                {sparks.isLoading && !xs.length ? <div className="h-16 animate-pulse rounded bg-secondary/60" /> : <Spark xs={xs} up={up} />}
                {sortField && sortField.key !== 'change' && (
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{sortField.label}</span>
                    <span className="num font-medium text-foreground">{cellValue(sortField, r[sortField.key])}</span>
                  </div>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
      {rows.length > limit && <div className="flex justify-center"><Button onClick={() => setLimit((l) => l + PAGE * 2)}>Show {Math.min(PAGE * 2, rows.length - limit)} more charts ({rows.length - limit} left)</Button></div>}
    </div>
  )
}
