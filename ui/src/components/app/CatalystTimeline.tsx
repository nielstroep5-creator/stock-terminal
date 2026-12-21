import { useQuery } from '@tanstack/react-query'
import { CalendarDays } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { Card } from '@/components/app/Page'
import { Empty } from '@/components/app/bits'
import { Segmented } from '@/components/ui/segmented'
import { api } from '@/lib/api'
import { big, fmt } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type N = number | null | undefined
type CatalystItem = {
  ticker: string
  name: string
  type: 'earnings' | 'ex_dividend' | 'dividend_payment'
  date: string
  date_to?: string | null
  source: 'held' | 'watched' | 'both'
  lists: string[]
  t212_ticker?: string | null
  confirmed?: boolean
  expected?: boolean
  eps_avg?: N
  revenue_avg?: N
  per_share?: N
  estimate?: N
  currency?: string
}
type CatalystData = {
  today: string
  ahead_days: number
  held_count: number
  watched_count: number
  lists: { id: number; name: string; count: number }[]
  items: CatalystItem[]
}

const TYPE_META: Record<CatalystItem['type'], [string, string]> = {
  earnings: ['Results', 'bg-primary/10 text-primary'],
  ex_dividend: ['Ex-div', 'bg-up-bg text-up'],
  dividend_payment: ['Pay date', 'bg-up-bg text-up'],
}

const fmtDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
const countdown = (d: string, today: string) => {
  const n = Math.round((new Date(d + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 864e5)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  return `in ${n}d`
}

/** Unified chronological timeline of upcoming earnings & dividend events for portfolio holdings and watchlists. */
export function CatalystTimeline({ defaultScope = 'all', compact = false }: { defaultScope?: 'all' | 'held' | 'watched'; compact?: boolean }) {
  const nav = useNavigate()
  const { pref, setPref } = useSettings()
  const scope = pref<'all' | 'held' | 'watched'>('ui2', 'cat_scope', defaultScope)
  const kind = pref<'all' | 'earnings' | 'dividends'>('ui2', 'cat_type', 'all')

  const q = useQuery({
    queryKey: ['catalysts'],
    queryFn: () => api.get<CatalystData>('/api/catalysts'),
    staleTime: 5 * 60_000,
  })
  const d = q.data

  const items = useMemo(() => {
    if (!d) return []
    return d.items.filter((x) => {
      if (scope === 'held' && x.source === 'watched') return false
      if (scope === 'watched' && x.source === 'held') return false
      if (kind === 'earnings' && x.type !== 'earnings') return false
      if (kind === 'dividends' && x.type === 'earnings') return false
      return true
    })
  }, [d, scope, kind])

  const grouped = useMemo(() => {
    const out: [string, CatalystItem[]][] = []
    let curMonth = ''
    for (const it of items) {
      const m = it.date.slice(0, 7)
      if (m !== curMonth) {
        curMonth = m
        out.push([m, [it]])
      } else {
        out[out.length - 1][1].push(it)
      }
    }
    return out
  }, [items])

  if (q.isLoading) return <Card><Empty>Loading catalyst timeline…</Empty></Card>
  if (q.isError || !d) return <Card><Empty>Could not load upcoming catalysts.</Empty></Card>

  const detail = (it: CatalystItem) => {
    if (it.type === 'earnings') {
      const parts: string[] = []
      if (typeof it.eps_avg === 'number') parts.push(`EPS est. ${fmt(it.eps_avg, 'usdps')}`)
      if (typeof it.revenue_avg === 'number') parts.push(`Rev ${big(it.revenue_avg)}`)
      if (!parts.length) parts.push(it.expected ? 'Expected from prior rhythm' : it.confirmed ? 'Confirmed' : 'Unconfirmed date')
      return parts.join(' · ')
    }
    const parts: string[] = []
    if (typeof it.per_share === 'number') parts.push(`$${it.per_share.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}/sh`)
    if (typeof it.estimate === 'number' && it.estimate > 0) parts.push(`est. ${it.currency === 'EUR' ? '€' : '$'}${it.estimate.toFixed(2)}`)
    if (it.expected) parts.push('expected')
    return parts.join(' · ')
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Source"
          value={scope}
          onChange={(v) => setPref('ui2', 'cat_scope', v)}
          options={[
            { value: 'all', label: `All (${d.held_count + d.watched_count > 0 ? items.length : 0})` },
            { value: 'held', label: 'Portfolio' },
            { value: 'watched', label: 'Watchlist' },
          ]}
        />
        <Segmented
          label="Event type"
          value={kind}
          onChange={(v) => setPref('ui2', 'cat_type', v)}
          options={[
            { value: 'all', label: 'All events' },
            { value: 'earnings', label: 'Results' },
            { value: 'dividends', label: 'Dividends' },
          ]}
        />
        <div className="grow" />
        <span className="text-xs text-muted-foreground">Next {d.ahead_days} days · {items.length} {items.length === 1 ? 'catalyst' : 'catalysts'}</span>
      </div>
      <Card className={cn('overflow-x-auto', compact ? 'px-3 py-2' : 'px-4 pb-3 pt-1')}>
        {!grouped.length ? (
          <Empty>
            <CalendarDays className="size-5" />
            No upcoming catalysts match this filter.
          </Empty>
        ) : (
          <div className="min-w-[600px]">
            {grouped.map(([m, list]) => (
              <div key={m}>
                <div className="pt-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {new Date(m + '-15T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                </div>
                {list.map((it) => {
                  const [label, cls] = TYPE_META[it.type]
                  const href = it.t212_ticker && it.source !== 'watched' ? `/portfolio/${encodeURIComponent(it.t212_ticker)}` : `/stock/${encodeURIComponent(it.ticker)}`
                  return (
                    <div
                      key={`${it.ticker}-${it.type}-${it.date}`}
                      onClick={() => nav(href)}
                      className="-mx-2 grid cursor-pointer grid-cols-[6.75rem_3.25rem_5rem_minmax(0,12rem)_5.5rem_minmax(0,1fr)] items-center gap-3 rounded-lg px-2 py-2 text-[13px] hover:bg-panel"
                    >
                      <span className="num text-muted-foreground">{it.expected && '≈ '}{fmtDate(it.date)}</span>
                      <span className="num text-xs text-muted-foreground">{countdown(it.date, d.today)}</span>
                      <span>
                        <span className={cn('rounded-md px-1.5 py-0.5 text-xs font-medium', cls, it.expected && 'border border-dashed border-current bg-transparent')}>
                          {label}
                        </span>
                      </span>
                      <span className="flex min-w-0 items-center gap-2">
                        <Logo t={it.ticker} size={16} keep />
                        <span className="w-12 shrink-0 font-semibold">{it.ticker}</span>
                        <span className="truncate text-muted-foreground">{it.name}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        {(it.source === 'held' || it.source === 'both') && (
                          <span className="rounded bg-accent px-1.5 py-0.5 text-[10.5px] font-medium text-accent-foreground">Held</span>
                        )}
                        {(it.source === 'watched' || it.source === 'both') && (
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground" title={it.lists.join(', ')}>Watch</span>
                        )}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{detail(it)}</span>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
