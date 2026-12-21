// Home's market blocks (blueprint §6.1): a compact S&P 500 heatmap, the sectors over 1D · 1W · 1M and the earnings
// of the coming week. Each card has a fixed number of rows and a "View all" link (no scrollbars inside Home cards).
import { useQuery } from '@tanstack/react-query'
import { Clock, Moon, Sun } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Card } from '@/components/app/Page'
import { Logo } from '@/components/app/Logo'
import { usePerf } from '@/components/app/SectorPerf'
import { sectorPath } from '@/components/app/IndustryRank'
import { Bone } from '@/components/app/Skeleton'
import { HeatLegend, Treemap } from '@/components/app/Treemap'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import type { CompanyRow } from '@/lib/api'
import { big, signed, tone } from '@/lib/format'
import { periodInfo, useHeat, useScale } from '@/lib/heat'
import type { Period } from '@/lib/heat'
import { useSettings } from '@/lib/settings'
import { cn, rowFocus, rowKeys } from '@/lib/utils'
import { MoreLink, Section } from './blocks'

const SHORT: Period[] = ['1D', '1W', '1M']

/** A small S&P 500 map with its own period tabs; a sector name or "Full heatmap" opens the Heatmap page. */
export function MiniHeatmap() {
  const nav = useNavigate()
  const { pref, setPref } = useSettings()
  const p = (SHORT.includes(pref<string>('ui2', 'home_heat_p', '1D') as Period) ? pref<string>('ui2', 'home_heat_p', '1D') : '1D') as Period
  const heat = useHeat('sp500')
  const d = heat.data
  const scale = useScale(p, 'change')
  const label = d?.universes.find((x) => x.key === d.universe)?.label ?? 'S&P 500'
  const tabs = <Segmented label="Heatmap period" value={p} onChange={(v) => setPref('ui2', 'home_heat_p', v)} options={SHORT.map((x) => ({ value: x, label: x }))} className="scale-95" />
  return (
    <Section
      title={`${label} heatmap`}
      side={
        <>
          <span className="max-sm:hidden">{tabs}</span>
          <span className="grow" />
          <MoreLink to={`/heatmap?u=${d?.universe ?? 'sp500'}&p=${p}`}>Full heatmap</MoreLink>
        </>
      }
    >
      <Card className="flex min-w-0 flex-col gap-2 p-2">
        {d?.rows.length ? (
          <Treemap
            rows={d.rows}
            scale={scale}
            changeKey={periodInfo(p).key}
            height={372}
            compact
            onZoom={(s) => nav(`/heatmap?u=${d.universe}&p=${p}&s=${encodeURIComponent(s)}`)}
            onOpen={(t) => nav(`/stock/${t}`)}
            label={`${label} heatmap: ${scale.caption}`}
          />
        ) : heat.stored.isLoading ? (
          <Bone className="h-[372px] w-full rounded-lg" />
        ) : (
          <p className="p-3 text-muted-foreground">No companies with a market cap yet.</p>
        )}
        <div className="flex flex-wrap items-center gap-2 px-1 pb-0.5">
          {/* phones: the period tabs sit here, the header row has no room for them */}
          <span className="sm:hidden">{tabs}</span>
          <span className="text-xs text-muted-foreground">{scale.caption}</span>
          <span className="grow" />
          <HeatLegend scale={scale} className="scale-90 origin-right" />
        </div>
      </Card>
    </Section>
  )
}

/** Every sector's return today, this week and this month (basket by market cap), best today first. */
export function SectorsBlock() {
  const nav = useNavigate()
  const perf = usePerf()
  const d = perf.data
  const rows = useMemo(() => [...(d?.groups ?? [])].filter((g) => g.name !== 'Other').sort((a, b) => ((b.change as number) ?? -9) - ((a.change as number) ?? -9)).slice(0, 11), [d])
  return (
    <Section title="Sectors" side={<><span className="text-muted-foreground">By market cap</span><span className="grow" /><MoreLink to="/sectors">All sectors</MoreLink></>}>
      <Card className="min-w-0 overflow-x-auto py-1">
        {!d ? (
          <div className="p-3"><Bone className="h-[300px] w-full rounded-lg" /></div>
        ) : (
          <table className="tbl tight">
            <thead>
              <tr>
                <th className="text-left!">Sector</th>
                <th>1D</th>
                <th>1W</th>
                <th>1M</th>
              </tr>
            </thead>
            <tbody onFocus={rowFocus} onKeyDown={rowKeys}>
              {rows.map((g, i) => (
                <tr key={g.name} tabIndex={i === 0 ? 0 : -1} className="cursor-pointer" onClick={() => nav(sectorPath(g.name))}>
                  <td className="max-w-40 truncate font-medium" title={g.name}>{g.name}</td>
                  {(['change', 'r_1w', 'r_1m'] as const).map((k) => <td key={k} className={tone(g[k] as number | null)}>{signed(g[k] as number | null, 'pct')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </Section>
  )
}

type Next = { date: string; confirmed: boolean; expected: boolean; time: 'before' | 'after' | 'during' | null }
type Cal = { today: string; companies: { ticker: string; name: string; next: Next | null }[] }

const SESSION = {
  before: [Sun, 'Before the market opens', 'text-flag'],
  after: [Moon, 'After the market closes', 'text-primary'],
  during: [Clock, 'During the trading day', 'text-muted-foreground'],
} as const

/** The companies reporting in the coming 7 days, biggest first per day: session icon, countdown, market cap. */
export function EarningsWeek({ companies }: { companies?: CompanyRow[] }) {
  const nav = useNavigate()
  const url = '/api/earnings-calendar?scope=all&lite=1'
  // Lightweight upcoming-only request (skips 2-year price reaction reads on Home)
  const q = useQuery({ queryKey: ['earnings-cal', 'all', 'lite'], queryFn: () => api.get<Cal>(url) })
  const caps = useMemo(() => new Map((companies ?? []).map((r) => [r.ticker, r.market_cap ?? null])), [companies])
  const today = q.data?.today
  const rows = useMemo(() => {
    if (!q.data || !today) return []
    const end = new Date(today + 'T00:00:00')
    end.setDate(end.getDate() + 7)
    const last = end.toISOString().slice(0, 10)
    return q.data.companies
      .filter((c) => c.next && c.next.date >= today && c.next.date <= last)
      .sort((a, b) => a.next!.date.localeCompare(b.next!.date) || (caps.get(b.ticker) ?? 0) - (caps.get(a.ticker) ?? 0))
  }, [q.data, today, caps])
  const when = (d: string) => {
    const days = Math.round((+new Date(d + 'T00:00:00') - +new Date(today + 'T00:00:00')) / 864e5)
    return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`
  }
  return (
    <Section title="Earnings this week" side={<><span className="text-muted-foreground">{rows.length ? `${rows.length} ${rows.length === 1 ? 'company' : 'companies'}` : ''}</span><span className="grow" /><MoreLink to="/earnings">View all</MoreLink></>}>
      <Card className={cn('min-w-0 py-1')}>
        {q.isLoading ? (
          <div className="p-3"><Bone className="h-[220px] w-full rounded-lg" /></div>
        ) : !rows.length ? (
          <p className="px-4 py-3 text-muted-foreground">No results expected in the coming 7 days.</p>
        ) : (
          rows.slice(0, 7).map((c) => {
            const s = c.next!.time ? SESSION[c.next!.time] : null
            const Icon = s?.[0]
            return (
              <button key={c.ticker} type="button" onClick={() => nav(`/stock/${c.ticker}/earnings`)} className="flex w-full items-center gap-2.5 px-4 py-1.5 text-left outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                <Logo t={c.ticker} size={18} keep />
                <span className="w-12 shrink-0 text-[13px] font-semibold">{c.ticker}</span>
                <span className="w-5 shrink-0">
                  {Icon ? <Hint label={s![1]}><Icon aria-label={s![1]} className={cn('size-3.5', s![2])} /></Hint> : null}
                </span>
                <span className={cn('min-w-0 flex-1 truncate text-[13px]', !c.next!.confirmed && 'text-muted-foreground')}>
                  {new Date(c.next!.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short' })} · {when(c.next!.date)}{!c.next!.confirmed ? ' (expected)' : ''}
                </span>
                <span className="num text-xs text-muted-foreground">{big(caps.get(c.ticker))}</span>
              </button>
            )
          })
        )}
      </Card>
    </Section>
  )
}
