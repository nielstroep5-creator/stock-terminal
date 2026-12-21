import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Download, HandCoins, Search, Star } from 'lucide-react'
import { useMemo } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { Card, Page } from '@/components/app/Page'
import { SignInCard } from '@/components/app/SignInCard'
import { TableSkeleton } from '@/components/app/Skeleton'
import { useSortPref } from '@/components/app/SortTh'
import { TickerHover } from '@/components/app/TickerHover'
import { Empty } from '@/components/app/bits'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useCsvExport } from '@/lib/csv'
import { big, day, fmt, niceName } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type DivEvent = {
  ticker: string
  name: string
  etf: boolean
  sector?: string | null
  market_cap?: number | null
  amount?: number | null
  div_yield?: number | null
  frequency?: string | null
  held: boolean
  watched: boolean
  lists: string[]
  kind: 'ex' | 'pay'
  date: string
  expected: boolean
  special: boolean
}

type DivCal = {
  today: string
  scope: string
  events: DivEvent[]
  lists: { id: number; name: string; count: number }[]
  held_count?: number
  watched_count?: number
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parseDate = (s: string) => new Date(s + 'T12:00:00')
const addDays = (s: string, n: number) => {
  const d = parseDate(s)
  d.setDate(d.getDate() + n)
  return iso(d)
}
const monday = (s: string) => {
  const d = parseDate(s)
  return addDays(s, -((d.getDay() + 6) % 7))
}
/** A Sunday date belongs to the upcoming Mon–Fri week, matching the Earnings calendar. */
const slot = (s: string) => (parseDate(s).getDay() === 0 ? addDays(s, 1) : s)
const wday = (s: string) => parseDate(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
const short = (s: string) => parseDate(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

type RangeKey = 'past' | 'this' | 'next' | '30d'

export function DividendsCalendarPage() {
  const { scope: fromUrl } = useParams()
  const { pref, setPref } = useSettings()
  const { canUsePersonal } = useAuth()
  const nav = useNavigate()
  const csvExport = useCsvExport()
  const s = useSortPref('divcal_sort', 'size:desc', ['ticker', 'schedule', 'status'])
  const [params, setParams] = useSearchParams()

  const scope = fromUrl || 'all'
  const gated = !canUsePersonal && scope !== 'all'
  const query = params.get('q') ?? ''
  const dateKind = pref<'ex' | 'pay'>('ui2', 'divcal_date', 'ex')
  const assetKind = pref<'all' | 'stocks' | 'etfs'>('ui2', 'divcal_kind', 'all')
  const minYield = Number(pref<string>('ui2', 'divcal_min_y', '0')) || 0
  const rangeKey = (params.get('w') || pref<string>('ui2', 'divcal_range', 'this')) as RangeKey

  const q = useQuery({
    queryKey: ['dividend-calendar', gated ? 'all' : scope],
    queryFn: () => api.get<DivCal>(`/api/dividend-calendar?scope=${encodeURIComponent(gated ? 'all' : scope)}`),
    enabled: !gated,
  })

  const today = q.data?.today ?? iso(new Date())
  const nowMon = monday(slot(today))
  const shift = Number(params.get('offset') || 0) || 0

  const [from, to] = useMemo(() => {
    if (rangeKey === '30d') {
      const start = addDays(today, shift * 30)
      return [start, addDays(start, 29)]
    }
    const baseMon =
      rangeKey === 'past' ? addDays(nowMon, -7) : rangeKey === 'next' ? addDays(nowMon, 7) : nowMon
    const start = addDays(baseMon, shift * 7)
    return [start, addDays(start, 6)]
  }, [rangeKey, today, nowMon, shift])

  const setParamsPatch = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true, preventScrollReset: true })
  }

  const chooseScope = (s: string) => {
    nav({ pathname: s === 'all' ? '/dividends' : `/dividends/${s}`, search: params.toString() })
  }

  const filtered = useMemo(() => {
    const all = q.data?.events ?? []
    const needle = query.trim().toLowerCase()
    return all.filter((e) => {
      if (e.kind !== dateKind) return false
      if (e.date < from || e.date > to) return false
      if (assetKind === 'stocks' && e.etf) return false
      if (assetKind === 'etfs' && !e.etf) return false
      if (minYield > 0 && (e.div_yield == null || e.div_yield < minYield)) return false
      if (needle && !`${e.ticker} ${e.name} ${e.sector ?? ''}`.toLowerCase().includes(needle)) return false
      return true
    })
  }, [q.data, dateKind, from, to, assetKind, minYield, query])

  const grouped = useMemo(() => {
    const m = new Map<string, DivEvent[]>()
    for (const e of filtered) {
      m.set(e.date, [...(m.get(e.date) ?? []), e])
    }
    return [...m.entries()]
  }, [filtered])

  const avgYield = useMemo(() => {
    const ys = filtered.map((e) => e.div_yield).filter((v): v is number => typeof v === 'number' && v > 0)
    return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null
  }, [filtered])

  const saveCsv = async () => {
    await csvExport(
      `Dividend calendar ${from} to ${to}`,
      ['Date', 'Type', 'Ticker', 'Name', 'Asset', 'Amount/share', 'Yield %', 'Frequency', 'Expected', 'Special'],
      filtered.map((e) => [
        e.date,
        e.kind === 'pay' ? 'Pay date' : 'Ex-dividend',
        e.ticker,
        niceName(e.name),
        e.etf ? 'ETF' : 'Stock',
        e.amount != null ? e.amount.toFixed(4) : '',
        e.div_yield != null ? (e.div_yield * 100).toFixed(2) : '',
        e.frequency ?? '',
        e.expected ? 'Yes' : 'No',
        e.special ? 'Yes' : 'No',
      ]),
    )
  }

  if (gated) {
    return (
      <Page title="Dividend calendar">
        <SignInCard
          icon={HandCoins}
          title={`Sign in to filter by your ${scope === 'held' ? 'portfolio' : 'watchlist'}`}
          description="Sign in with Google to see upcoming dividends for the stocks and ETFs you own or watch, or browse all tracked payouts."
        />
      </Page>
    )
  }

  if (q.isLoading) return <TableSkeleton title="Dividend calendar" label="Loading dividends…" rows={12} />

  return (
    <Page
      title="Dividend calendar"
      actions={
        <Button size="sm" onClick={() => void saveCsv()} disabled={!filtered.length}>
          <Download /> CSV
        </Button>
      }
    >
      <div className="-mt-2 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button size="icon" aria-label="Previous period" onClick={() => setParamsPatch({ offset: String(shift - 1) })}>
              <ChevronLeft />
            </Button>
            <Segmented
              label="Date range"
              value={rangeKey}
              onChange={(v) => {
                setPref('ui2', 'divcal_range', v)
                setParamsPatch({ w: v, offset: null })
              }}
              options={[
                { value: 'past', label: 'Past week' },
                { value: 'this', label: 'This week' },
                { value: 'next', label: 'Next week' },
                { value: '30d', label: 'Next 30 days' },
              ]}
            />
            <Button size="icon" aria-label="Next period" onClick={() => setParamsPatch({ offset: String(shift + 1) })}>
              <ChevronRight />
            </Button>
          </div>
          <span className="text-[13px] text-muted-foreground">
            {short(from)} – {short(to)}
          </span>
          <div className="grow" />
          <label className="relative max-sm:w-full">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Find a ticker or name"
              placeholder="Find ticker or name"
              value={query}
              onChange={(e) => setParamsPatch({ q: e.target.value })}
              spellCheck={false}
              className="h-8 pl-8 text-[13px] sm:w-52"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Event date"
            value={dateKind}
            onChange={(v) => setPref('ui2', 'divcal_date', v)}
            options={[{ value: 'ex', label: 'Ex-dividend' }, { value: 'pay', label: 'Pay date' }]}
          />
          <Segmented
            label="Scope"
            value={scope === 'watch' || scope === 'held' ? scope : 'all'}
            onChange={chooseScope}
            options={[{ value: 'all', label: 'All' }, { value: 'watch', label: 'Watchlists' }, { value: 'held', label: 'Portfolio' }]}
          />
          <Segmented
            label="Asset type"
            value={assetKind}
            onChange={(v) => setPref('ui2', 'divcal_kind', v)}
            options={[{ value: 'all', label: 'All' }, { value: 'stocks', label: 'Stocks' }, { value: 'etfs', label: 'ETFs' }]}
          />
          <Segmented
            label="Minimum yield"
            value={String(minYield)}
            onChange={(v) => setPref('ui2', 'divcal_min_y', v)}
            options={[{ value: '0', label: 'Any yield' }, { value: '0.02', label: '≥2%' }, { value: '0.04', label: '≥4%' }]}
          />
          <div className="grow" />
          <span className="num text-xs text-muted-foreground">
            {filtered.length} {filtered.length === 1 ? 'payout' : 'payouts'}
            {avgYield != null ? ` · avg yield ${fmt(avgYield, 'pct2')}` : ''}
          </span>
        </div>
      </div>

      {q.isError ? (
        <Card>
          <Empty>Could not load the dividend calendar.</Empty>
        </Card>
      ) : !grouped.length ? (
        <Card>
          <Empty className="min-h-48">
            <span className="mb-1 flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <HandCoins className="size-5" />
            </span>
            <span className="text-[15px] font-semibold text-foreground">No {dateKind === 'pay' ? 'pay dates' : 'ex-dividend dates'} in this window</span>
            <span className="max-w-md">
              {dateKind === 'pay'
                ? 'Pay dates are only shown once announced by Yahoo. Try switching to Ex-dividend or extending the window to Next 30 days.'
                : 'Try loosening the yield filter or jumping to Next 30 days.'}
            </span>
          </Empty>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {grouped.map(([dtStr, items]) => (
            <Card key={dtStr} className="min-w-0 overflow-hidden">
              <div className="flex items-center justify-between border-b bg-panel/40 px-4 py-2 text-[13px] font-semibold">
                <span>
                  {wday(dtStr)}
                  {dtStr === today && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary">Today</span>}
                </span>
                <span className="num text-xs font-normal text-muted-foreground">{items.length}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="tbl tight sm:table-fixed">
                  <colgroup>
                    <col className="sm:w-[34%]" />
                    <col className="max-sm:hidden sm:w-[13%]" />
                    <col className="sm:w-[12%]" />
                    <col className="max-md:hidden md:w-[16%]" />
                    <col className="max-md:hidden md:w-[12%]" />
                    <col className="sm:w-[13%]" />
                  </colgroup>
                  <thead>
                    <tr>
                      {s.th('ticker', 'Company', { left: true })}
                      {s.th('amount', 'Amount', { className: 'max-sm:hidden' })}
                      {s.th('yield', 'Yield')}
                      {s.th('schedule', 'Schedule', { left: true, className: 'pl-6! max-md:hidden' })}
                      {s.th('size', 'Size', { className: 'max-md:hidden' })}
                      {s.th('status', 'Status', { className: 'text-right!' })}
                    </tr>
                  </thead>
                  <tbody>
                    {s.sort(items, (e, k) => {
                      if (k === 'ticker') return e.ticker
                      if (k === 'amount') return e.amount
                      if (k === 'yield') return e.div_yield
                      if (k === 'schedule') return e.frequency
                      if (k === 'size') return e.market_cap
                      if (k === 'status') return e.special ? 'Special' : e.expected ? 'Expected' : e.date >= today ? (e.kind === 'pay' ? 'Pay date' : 'Confirmed') : e.date
                      return e.market_cap
                    }).map((e) => (
                      <tr
                        key={`${e.ticker}-${e.date}-${e.kind}`}
                        className="cursor-pointer"
                        onClick={() => nav(e.etf ? `/etf/${encodeURIComponent(e.ticker)}` : `/stock/${encodeURIComponent(e.ticker)}/dividends`)}
                      >
                        <td>
                          <div className="flex items-center gap-2">
                            <Logo t={e.ticker} size={18} keep />
                            <TickerHover t={e.ticker}>
                              <span className="font-semibold">{e.ticker}</span>
                            </TickerHover>
                            {e.watched && (
                              <Hint label={e.lists.length ? `On watchlist: ${e.lists.join(', ')}` : 'On your watchlist'}>
                                <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" />
                              </Hint>
                            )}
                            {e.held && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-primary">Held</span>}
                            {e.etf && <span className="rounded bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">ETF</span>}
                            <span className="max-w-52 truncate text-muted-foreground max-sm:hidden">{niceName(e.name)}</span>
                          </div>
                        </td>
                        <td className="max-sm:hidden">{e.amount != null ? `$${e.amount.toFixed(4)}` : '–'}</td>
                        <td className="font-medium">{e.div_yield != null ? fmt(e.div_yield, 'pct2') : '–'}</td>
                        <td className="text-left! pl-6! text-muted-foreground max-md:hidden">{e.frequency ?? '–'}</td>
                        <td className="text-muted-foreground max-md:hidden">{e.market_cap ? big(e.market_cap) : '–'}</td>
                        <td className="text-right! whitespace-nowrap">
                          {e.special ? (
                            <span className="rounded-md bg-secondary px-1.5 py-0.5 text-xs font-semibold">Special</span>
                          ) : e.expected ? (
                            <span className="rounded-md border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground">Expected</span>
                          ) : (
                            <span className={cn('rounded-md px-1.5 py-0.5 text-xs font-medium', e.date >= today ? 'bg-up-bg text-up' : 'bg-secondary text-muted-foreground')}>
                              {e.date >= today ? (e.kind === 'pay' ? 'Pay date' : 'Confirmed') : day(e.date, false)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Announced dates come from Yahoo Finance; future &ldquo;Expected&rdquo; dates are estimated from each ticker&apos;s recent dividend rhythm. Click any row to open its Dividends tab.
      </p>
    </Page>
  )
}
