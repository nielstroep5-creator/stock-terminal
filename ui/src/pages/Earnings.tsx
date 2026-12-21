import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowRight, ArrowUp, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, LayoutGrid, List, Loader2, Moon, Plus, Search, Star, Sun, SunMedium, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Card, Page } from '@/components/app/Page'
import { Empty, H2, HowToRead, Stat } from '@/components/app/bits'
import { Logo } from '@/components/app/Logo'
import { TickerHover, useCanHover } from '@/components/app/TickerHover'
import { Bone, TableBones } from '@/components/app/Skeleton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import type { CompanyRow } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useCsvExport } from '@/lib/csv'
import { big, day, niceName, pctSigned, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

/* The Earnings page (stockterminal/earnings_cal.py, /api/earnings-calendar): always covers all companies in
   the database by default, with a subtle watchlist indicator and optional portfolio/watchlist filters. */

type N = number | null | undefined
type Rating = { step: number; reasons: string[] }
type Next = {
  date: string; date_to: string | null; confirmed: boolean; expected: boolean; time: 'before' | 'after' | 'during' | null
  eps_avg: N; eps_low: N; eps_high: N; revenue_avg: N; analysts: N; growth: N; year_ago_eps: N; rating: Rating | null
}
type Result = {
  date: string; eps_est: N; eps_act: N; surprise: N; reaction?: N; quarter_end: boolean; preliminary?: boolean
  revenue?: N; revenue_est?: N; revenue_pct?: N; press_url?: string | null
}
type Co = { ticker: string; name: string; held: boolean; watched?: boolean; lists: string[]; next: Next | null; results: Result[]; beats: number; counted: number; avg_surprise: N }
type Cal = { today: string; scope: string; companies: Co[]; missing: string[]; stale?: number; etfs: string[]; held_count: number; watched_count?: number; total_companies?: number; lists: { id: number; name: string; count: number }[] }

const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const eps = (v: N) => (has(v) ? v.toFixed(2) : '–')
const href = (t: string) => `/stock/${encodeURIComponent(t)}/estimates`
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const date = (s: string) => new Date(s + 'T12:00:00')
const addDays = (s: string, n: number) => { const d = date(s); d.setDate(d.getDate() + n); return iso(d) }
const monday = (s: string) => { const d = date(s); return addDays(s, -((d.getDay() + 6) % 7)) }
/** The day a report goes on in the week view: a Sunday date with the Monday after it (Saturday stays with Friday). */
const slot = (s: string) => (date(s).getDay() === 0 ? addDays(s, 1) : s)
const short = (s: string) => date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const wday = (s: string) => date(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

const TIME: Record<string, [ReactNode, string]> = {
  before: [<Sun key="b" className="size-3.5 text-flag" />, 'Before the market opens'],
  during: [<SunMedium key="d" className="size-3.5 text-flag" />, 'During market hours'],
  after: [<Moon key="a" className="size-3.5 text-primary" />, 'After the market closes'],
}

/** The stored answer first (instant), then a fresh one from Yahoo for what is older than 20 hours. */
function useCalendar(scope: string) {
  const url = `/api/earnings-calendar?scope=${encodeURIComponent(scope)}`
  const stored = useQuery({ queryKey: ['earnings-cal', scope, 'stored'], queryFn: () => api.get<Cal>(url) })
  // only when something stored is older than 20 hours (or missing): otherwise the stored answer is the answer
  const fresh = useQuery({ queryKey: ['earnings-cal', scope, 'fresh'], queryFn: () => api.get<Cal>(url + '&refresh=1'), retry: false, staleTime: 10 * 60_000, enabled: !!stored.data && stored.data.stale !== 0 })
  return { data: fresh.data ?? stored.data, loading: stored.isLoading, error: stored.error, updating: fresh.isFetching }
}

/** Subtle star shown when a company is on one of your watchlists. */
function WatchBadge({ c, compact }: { c: Co; compact?: boolean }) {
  if (!c.watched && !c.lists.length) return null
  const label = c.lists.length ? `On your watchlist: ${c.lists.join(', ')}` : 'On your watchlist'
  return (
    <Hint label={label}>
      <span aria-label={label} className="inline-flex shrink-0 items-center">
        <Star className={cn('fill-amber-400 text-amber-500', compact ? 'size-3' : 'size-3.5')} />
      </span>
    </Hint>
  )
}

/** One company on one day of the calendar: the report it is expected to give, or the one it gave. */
type Entry = { c: Co; date: string; result: Result | null; cap: number | null }

/** The weeks you can jump to; a custom range is from= and to= in the address. */
type Range = { from: string; to: string; kind: 'past' | 'this' | 'next' | 'week' | 'custom' }
function readRange(params: URLSearchParams, today: string): Range {
  const f = params.get('from'), t = params.get('to')
  const ok = (x: string | null): x is string => !!x && /^\d{4}-\d{2}-\d{2}$/.test(x)
  if (ok(f) && ok(t) && f <= t) return { from: f, to: t > addDays(f, 92) ? addDays(f, 92) : t, kind: 'custom' }
  const now = monday(slot(today))
  const w = params.get('w')
  const start = w === 'next' ? addDays(now, 7) : w === 'past' ? addDays(now, -7) : ok(w) ? monday(w) : now
  const kind = start === now ? 'this' : start === addDays(now, 7) ? 'next' : start === addDays(now, -7) ? 'past' : 'week'
  return { from: start, to: addDays(start, 6), kind }
}
const daysBetween = (a: string, b: string) => Math.round((date(b).getTime() - date(a).getTime()) / 864e5)
const countdown = (d: string, today: string) => {
  const n = daysBetween(today, d)
  return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`
}
const SESSION_WORD: Record<string, string> = { before: 'Before open', after: 'After close', during: 'During the day' }

export function EarningsPage() {
  const { scope: fromUrl } = useParams()
  const { pref, setPref } = useSettings()
  const { canUsePersonal, oauthEnabled, signIn, openSignInPrompt } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const want = fromUrl || 'all'
  // guests ask for their watchlist or portfolio: an honest sign-in prompt in place, and nothing personal is fetched
  const gated = !canUsePersonal && want !== 'all'
  const { data: d, loading, error, updating } = useCalendar(gated ? 'all' : want)
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => api.get<CompanyRow[]>('/api/companies'), staleTime: 5 * 60_000, retry: false })
  const caps = useMemo(() => new Map((companies.data ?? []).map((r) => [r.ticker, r.market_cap ?? null])), [companies.data])
  const allCaps = pref('ui2', 'earn_caps_all', false)
  const query = params.get('q') ?? ''
  const view = (params.get('v') ?? pref<string>('ui2', 'earn_view', 'list')) === 'map' ? 'map' : 'list'
  const mapBy = pref('ui2', 'earn_map_c', 'surprise') as 'surprise' | 'reaction'
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const choose = (s: string) => {
    if (canUsePersonal) setPref('ui2', 'earn_scope', s)
    nav({ pathname: s === 'all' ? '/earnings' : `/earnings/${s}`, search: params.toString() })
  }
  const today = d?.today ?? iso(new Date())
  const range = readRange(params, today)
  const goWeek = (w: string | null) => {
    // a Monday that is this, next or last week is written as such, so the tabs light up and links stay readable
    const now = monday(slot(today))
    const v = w === now ? null : w === addDays(now, 7) ? 'next' : w === addDays(now, -7) ? 'past' : w
    set({ w: v, from: null, to: null })
  }

  const entries = useMemo(() => {
    if (!d) return [] as Entry[]
    const q = query.trim().toLowerCase()
    const out: Entry[] = []
    for (const c of d.companies) {
      if (q && !c.ticker.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q)) continue
      const cap = caps.get(c.ticker) ?? null
      if (!allCaps && caps.size && (cap ?? 0) < 2e9) continue
      // reported in the range (a quarter-end date is not a report day), else the next report if it falls in it
      const r = c.results.find((x) => !x.quarter_end && x.date >= range.from && x.date <= range.to)
      if (r) out.push({ c, date: r.date, result: r, cap })
      else if (c.next && slot(c.next.date) >= range.from && slot(c.next.date) <= range.to) out.push({ c, date: slot(c.next.date), result: null, cap })
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || (b.cap ?? 0) - (a.cap ?? 0) || a.c.ticker.localeCompare(b.c.ticker))
  }, [d, query, caps, allCaps, range.from, range.to])
  const days = useMemo(() => {
    const m = new Map<string, Entry[]>()
    for (const e of entries) m.set(e.date, [...(m.get(e.date) ?? []), e])
    return [...m.entries()]
  }, [entries])
  const hidden = useMemo(() => (d && !allCaps && caps.size ? d.companies.filter((c) => (caps.get(c.ticker) ?? 0) < 2e9 && ((c.next && slot(c.next.date) >= range.from && slot(c.next.date) <= range.to) || c.results.some((x) => !x.quarter_end && x.date >= range.from && x.date <= range.to))).length : 0), [d, allCaps, caps, range.from, range.to])

  const scopeOpts = [{ value: 'all', label: 'All companies' }, { value: 'watch', label: 'Watchlist' }, { value: 'held', label: 'Portfolio' }]
  const listName = want !== 'all' && want !== 'watch' && want !== 'held' ? d?.lists.find((l) => String(l.id) === want)?.name : null
  const label = range.kind === 'this' ? 'This week' : range.kind === 'next' ? 'Next week' : range.kind === 'past' ? 'Past week' : null
  const span = `${short(range.from)} – ${short(range.kind === 'custom' ? range.to : addDays(range.from, 4))}`
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null)
  const csvExport = useCsvExport()
  const exportCsv = () => void csvExport(
    `Earnings ${span}`,
    ['Date', 'Ticker', 'Company', 'Time (ET)', 'Market cap', 'EPS est.', 'EPS actual', 'Surprise (%)', 'Revenue est.', 'Revenue actual', 'Beats (4Q)', 'Status'],
    entries.map((e) => {
      const r = e.result
      const n = e.c.next
      return [
        e.date,
        e.c.ticker,
        niceName(e.c.name),
        r ? '' : n?.time ? SESSION_WORD[n.time] : '',
        e.cap ?? '',
        has(r ? r.eps_est : n?.eps_avg) ? (r ? r.eps_est : n?.eps_avg)!.toFixed(2) : '',
        has(r?.eps_act) ? r!.eps_act!.toFixed(2) : '',
        has(r?.surprise) ? (r!.surprise! * 100).toFixed(2) : '',
        has(r ? r.revenue_est : n?.revenue_avg) ? Math.round((r ? r.revenue_est : n?.revenue_avg)!) : '',
        has(r?.revenue) ? Math.round(r!.revenue!) : '',
        e.c.counted ? `${e.c.beats}/${e.c.counted}` : '',
        r ? 'Reported' : n?.expected ? 'Expected' : n?.confirmed ? 'Confirmed' : 'Unconfirmed',
      ]
    }),
  )

  const controls = (
    <div className="-mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button size="icon" aria-label="Week before" onClick={() => goWeek(addDays(range.from, -7))}><ChevronLeft /></Button>
          <Segmented
            label="Which week"
            value={range.kind === 'past' || range.kind === 'this' || range.kind === 'next' ? range.kind : ''}
            onChange={(v) => goWeek(v === 'this' ? null : v)}
            options={[{ value: 'past', label: 'Past week' }, { value: 'this', label: 'This week' }, { value: 'next', label: 'Next week' }]}
          />
          <Button size="icon" aria-label="Week after" onClick={() => goWeek(addDays(range.from, 7))}><ChevronRight /></Button>
        </div>
        <Popover onOpenChange={(o) => setCustom(o ? { from: range.from, to: range.kind === 'custom' ? range.to : addDays(range.from, 4) } : null)}>
          <PopoverTrigger asChild>
            <button type="button" className={cn('inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] font-medium outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring', range.kind === 'custom' && 'border-primary')}>
              <CalendarDays className="size-3.5 text-muted-foreground" /> {span} <ChevronDown className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="flex w-64 flex-col gap-2 p-3">
            <span className="text-[13px] font-semibold">Custom range</span>
            <label className="flex items-center justify-between gap-2 text-[13px]">From <Input type="date" value={custom?.from ?? ''} onChange={(e) => setCustom((c) => c && { ...c, from: e.target.value })} className="h-8 w-40" /></label>
            <label className="flex items-center justify-between gap-2 text-[13px]">To <Input type="date" value={custom?.to ?? ''} onChange={(e) => setCustom((c) => c && { ...c, to: e.target.value })} className="h-8 w-40" /></label>
            <span className="text-xs text-muted-foreground">Up to three months.</span>
            <Button variant="default" disabled={!custom?.from || !custom?.to || custom.from > custom.to} onClick={() => custom && set({ w: null, from: custom.from, to: custom.to })}>Show</Button>
          </PopoverContent>
        </Popover>
        <div className="grow" />
        <label className="relative max-sm:w-full">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Find a company" placeholder="Find ticker or name" value={query} onChange={(e) => set({ q: e.target.value })} spellCheck={false} className="h-8 pl-8 text-[13px] sm:w-52" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Show as" value={view} onChange={(v) => { setPref('ui2', 'earn_view', v); set({ v: v === 'map' ? 'map' : null }) }} options={[{ value: 'list', icon: <List />, label: 'List' }, { value: 'map', icon: <LayoutGrid />, label: 'Map' }]} />
        <Segmented label="Whose companies" value={listName ? '' : want} onChange={choose} options={scopeOpts} />
        {listName && <button type="button" aria-label={`Show all companies instead of the list ${listName}`} onClick={() => choose('all')} className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium">List: {listName} <X className="size-3" /></button>}
        {allCaps ? (
          <button type="button" onClick={() => setPref('ui2', 'earn_caps_all', false)} className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-xs text-muted-foreground hover:text-foreground"><Plus className="size-3" /> Large &amp; mid caps only</button>
        ) : (
          <Hint label="Companies worth $2 billion or more. Remove the chip to see every company.">
            <button type="button" aria-label="Remove the filter Large and mid caps (market cap $2B or more)" onClick={() => setPref('ui2', 'earn_caps_all', true)} className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium">Large &amp; mid caps ($2B+) <X className="size-3" /></button>
          </Hint>
        )}
        {!allCaps && hidden > 0 && <span className="text-xs text-muted-foreground">{hidden} smaller {hidden === 1 ? 'company' : 'companies'} hidden</span>}
        {updating && <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Checking Yahoo…</span>}
        <div className="grow" />
        <Hint label="Download the visible earnings calendar rows as CSV">
          <Button size="sm" disabled={!entries.length} onClick={exportCsv}><Download /> <span className="max-sm:sr-only">CSV</span></Button>
        </Hint>
      </div>
    </div>
  )

  if (gated)
    return (
      <Page title="Earnings">
        {controls}
        <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Star className="size-5 text-amber-500" />
          <h2 className="text-base font-semibold">Sign in to see the earnings of your {want === 'held' ? 'portfolio' : 'watchlist'}</h2>
          <p className="max-w-md text-[13px] text-muted-foreground">Watchlists and portfolios belong to an account. The calendar of every company stays open to everyone.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="default" onClick={() => (oauthEnabled ? signIn() : openSignInPrompt('Sign in with Google to follow the earnings of your watchlist and portfolio.'))}>Sign in with Google</Button>
            <Button onClick={() => choose('all')}>Show all companies</Button>
          </div>
        </Card>
      </Page>
    )
  if (loading)
    return (
      <Page title="Earnings">
        {controls}
        <div role="status" aria-busy="true" className="flex flex-col gap-4">
          <span className="sr-only">Loading earnings calendar…</span>
          <Bone className="h-[76px] w-full rounded-xl" />
          <TableBones rows={8} />
        </div>
      </Page>
    )
  if (error || !d) {
    const gone = String((error as Error | null)?.message || '').includes('no longer exists')
    return (
      <Page title="Earnings">
        <Card><Empty>{gone ? 'That watchlist no longer exists.' : 'The earnings calendar could not be loaded.'}<Button onClick={() => choose('all')}>Show all companies</Button></Empty></Card>
      </Page>
    )
  }
  const reported = entries.filter((e) => e.result)
  const beats = reported.filter((e) => has(e.result!.surprise) && e.result!.surprise! > 0.005).length
  const counted = reported.filter((e) => has(e.result!.surprise)).length
  const biggest = [...entries].sort((a, b) => (b.cap ?? 0) - (a.cap ?? 0))[0]
  const missingShown = d.missing.slice(0, 12)
  const missingMore = d.missing.length - missingShown.length
  return (
    <Page title="Earnings">
      {controls}
      <Card className="grid grid-cols-2 gap-4 p-card md:grid-cols-4">
        <Stat label={label ?? 'In this range'} value={entries.length} sub={span} />
        <Stat label="Reported so far" value={reported.length} sub={entries.length ? `${entries.length - reported.length} still to come` : undefined} />
        <Stat label="Beat the estimate" tip="Of the results reported in this range: how often reported EPS was above the average analyst estimate." value={counted ? `${Math.round((beats / counted) * 100)}%` : '–'} sub={counted ? `${beats} of ${counted} results` : 'no results yet'} />
        <Stat label="Biggest company" value={biggest ? biggest.c.ticker : '–'} sub={biggest ? `${big(biggest.cap)} · ${wday(biggest.date)}` : undefined} />
      </Card>
      {!days.length ? (
        <Card>
          <Empty>
            <CalendarDays className="size-5" />
            {query.trim() ? `No companies match "${query.trim()}" in this range.` : 'No earnings in this range.'}
            {hidden > 0 && <Button onClick={() => setPref('ui2', 'earn_caps_all', true)}>Show {hidden} smaller companies</Button>}
            {query.trim() && <Button onClick={() => set({ q: null })}>Clear the search</Button>}
          </Empty>
        </Card>
      ) : (
        view === 'map' ? <EarningsMap days={days} today={today} by={mapBy} setBy={(v) => setPref('ui2', 'earn_map_c', v)} /> : (
        <div className="flex flex-col gap-4">
          {days.map(([dd, list]) => <DayCard key={dd} day={dd} today={today} list={list} />)}
        </div>
      ))}
      <Past d={d} />
      <div className="flex flex-col items-start gap-1 text-xs text-muted-foreground">
        <HowToRead>
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5">{TIME.before[0]} before the market opens (9:30 AM ET) · {TIME.after[0]} after it closes (4:00 PM ET). Dates and times are New York time.</span>
            <span>“(expected)”: the date is not confirmed by the company yet: a range Yahoo gives, or a date expected from the company's own rhythm (about 52 weeks after the same quarter last year).</span>
            <span>Estimates are the average analyst estimate of adjusted EPS and of revenue. Beat or miss = reported EPS against that estimate. Dates, estimates and results from Yahoo, looked up again after 20 hours.</span>
          </div>
        </HowToRead>
        {!!d.etfs.length && <span>ETFs are left out (funds report no results): {d.etfs.slice(0, 12).join(', ')}{d.etfs.length > 12 ? ` and ${d.etfs.length - 12} more` : ''}.</span>}
        {!!d.missing.length && <span>No calendar from Yahoo yet for: {missingShown.join(', ')}{missingMore > 0 ? ` and ${missingMore} more` : ''}.</span>}
      </div>
    </Page>
  )
}

// written out twice: Tailwind only finds class names that appear whole in the source
const DESK = 'grid grid-cols-[minmax(0,1fr)_104px_140px_76px_72px_88px_196px_56px_16px] items-center gap-x-3'
const DESK_MD = 'lg:grid lg:grid-cols-[minmax(0,1fr)_104px_140px_76px_72px_88px_196px_56px_16px] lg:items-center lg:gap-x-3'

/** One day of the calendar: a card with the day, then a row per company, biggest first (Home's row anatomy). */
function DayCard({ day: dd, today, list }: { day: string; today: string; list: Entry[] }) {
  const isToday = dd === today
  return (
    <Card className={cn('min-w-0 overflow-hidden', isToday && 'border-primary ring-1 ring-primary')}>
      <div className="flex flex-wrap items-baseline gap-x-2 border-b px-4 py-2.5">
        <h2 className="text-[15px] font-semibold">{date(dd).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</h2>
        {isToday ? <span className="rounded bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">Today</span> : <span className="text-[13px] text-muted-foreground">{countdown(dd, today)}</span>}
        <span className="grow" />
        <span className="text-[13px] text-muted-foreground">{list.length} {list.length === 1 ? 'company' : 'companies'}</span>
      </div>
      <div role="list" className="flex flex-col">
        <div aria-hidden className={cn(DESK, 'px-4 pt-2 pb-1 text-xs font-medium text-muted-foreground max-lg:hidden')}>
          <span>Company</span><span>Time (ET)</span><span>Day</span><span className="text-right">Market cap</span>
          <span className="text-right">EPS est.</span><span className="text-right">Revenue est.</span><span>Result</span><span>Last 4</span><span />
        </div>
        {list.map((e) => <EarnRow key={e.c.ticker} e={e} today={today} />)}
      </div>
    </Card>
  )
}

function EarnRow({ e, today }: { e: Entry; today: string }) {
  const nav = useNavigate()
  const { c, result: r } = e
  const n = c.next
  const time = r ? null : n?.time
  const S = time ? TIME[time] : null
  const unsure = !r && n && (n.expected || !n.confirmed)
  const est = r ? r.eps_est : n?.eps_avg
  const rev = r ? r.revenue_est : n?.revenue_avg
  const to = `/stock/${encodeURIComponent(c.ticker)}/earnings`
  const when = <>{countdown(e.date, today)}{unsure && <span className="text-muted-foreground"> (expected)</span>}</>
  const session = S ? <Hint label={S[1]}><span className="inline-flex items-center" aria-label={S[1]}>{S[0]}</span></Hint> : null
  const resultCell = r ? (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <SurprisePill v={r.surprise} />
      {has(r.eps_act) && <span className="num text-xs text-muted-foreground">EPS {eps(r.eps_act)}</span>}
    </span>
  ) : <span className="text-xs text-muted-foreground">{daysBetween(today, e.date) < 0 ? 'Not in yet' : 'Coming'}</span>
  const tip = r ? `EPS ${eps(r.eps_act)} vs ${eps(r.eps_est)} expected${has(r.revenue_pct) ? ` · revenue ${big(r.revenue)} vs ${big(r.revenue_est)}` : ''}` : n && has(n.eps_low) && has(n.eps_high) ? `${has(n.analysts) ? `${n.analysts} analysts, ` : ''}${eps(n.eps_low)} to ${eps(n.eps_high)}${has(n.year_ago_eps) ? ` · a year ago ${eps(n.year_ago_eps)}` : ''}` : undefined
  // with a mouse the ticker's hover card previews the company; the row's numbers already show the estimates
  const hover = useCanHover()
  return (
    <div role="listitem" className="border-b last:border-b-0">
      <button type="button" onClick={() => nav(to)} title={hover ? undefined : tip} className={cn('w-full px-4 py-1.5 text-left text-[13px] outline-none hover:bg-panel focus-visible:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', DESK_MD)}>
        {/* company (phones: with the day line and the numbers under it) */}
        <span className="flex min-w-0 items-center gap-2">
          <Logo t={c.ticker} size={18} keep />
          <TickerHover t={c.ticker}><span className="w-12 shrink-0 font-semibold">{c.ticker}</span></TickerHover>
          <span className="min-w-0 flex-1 truncate text-muted-foreground max-lg:hidden">{niceName(c.name)}</span>
          <WatchBadge c={c} compact />
          {c.held && <Hint label="In your portfolio"><span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="In your portfolio" /></Hint>}
          <span className="lg:hidden">{session}</span>
          <span className="min-w-0 flex-1 truncate text-xs lg:hidden">{when}</span>
          <span className="num shrink-0 text-xs text-muted-foreground lg:hidden">{e.cap ? big(e.cap) : ''}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-2 pl-[26px] text-xs text-muted-foreground lg:hidden">
          {r ? resultCell : <span className="num">EPS est. {eps(est)} · Rev. est. {has(rev) ? big(rev) : '–'}</span>}
        </span>
        {/* desktop cells */}
        <span className="flex items-center gap-1.5 text-xs whitespace-nowrap max-lg:hidden">{session}{time ? SESSION_WORD[time] : r ? <span className="text-muted-foreground">Reported</span> : <span className="text-muted-foreground">Time n/a</span>}</span>
        <span className="truncate text-xs max-lg:hidden">{when}</span>
        <span className="num text-right text-muted-foreground max-lg:hidden">{e.cap ? big(e.cap) : '–'}</span>
        <span className="num text-right max-lg:hidden">{eps(est)}</span>
        <span className="num text-right max-lg:hidden">{has(rev) ? big(rev) : '–'}</span>
        <span className="max-lg:hidden">{resultCell}</span>
        <span className="max-lg:hidden"><Beats results={c.results} /></span>
        <ArrowRight aria-hidden className="size-3.5 text-muted-foreground max-lg:hidden" />
      </button>
    </div>
  )
}
function Beats({ results, n = 4 }: { results: Result[]; n?: number }) {
  const done = results.filter((r) => has(r.eps_act) && has(r.eps_est)).slice(0, n).reverse()
  if (!done.length) return <span className="text-muted-foreground">–</span>
  return (
    <span className="inline-flex items-center gap-1">
      {done.map((r) => (
        <Hint key={r.date} label={`${day(r.date)}: EPS ${eps(r.eps_act)} vs ${eps(r.eps_est)} expected (${pctSigned(r.surprise, 1)})`}>
          <span className={cn('size-2.5 cursor-help rounded-full', r.eps_act! > r.eps_est! ? 'bg-up' : r.eps_act! < r.eps_est! ? 'bg-down' : 'bg-muted-foreground/50')} />
        </Hint>
      ))}
    </span>
  )
}

/* ------------------------------------------------------------------ past surprises */
type SortKey = 'ticker' | 'beat' | 'avg' | 'last' | 'reaction' | 'date'
const SORTS: Record<SortKey, (c: Co) => number | string | null> = {
  ticker: (c) => c.ticker,
  beat: (c) => (c.counted ? c.beats / c.counted : null),
  avg: (c) => c.avg_surprise ?? null,
  last: (c) => c.results[0]?.surprise ?? null,
  reaction: (c) => c.results.find((r) => has(r.reaction))?.reaction ?? null,
  date: (c) => c.results[0]?.date ?? null,
}

function Past({ d }: { d: Cal }) {
  const { pref, setPref } = useSettings()
  const view = pref<string>('ui2', 'earn_past', 'latest') === 'company' ? 'company' : 'latest'
  return (
    <Card className="p-card">
      <H2 side={<Segmented label="How to show past results" value={view} onChange={(v) => setPref('ui2', 'earn_past', v)} options={[{ value: 'latest', label: 'Latest results' }, { value: 'company', label: 'Per company' }]} />}>
        Past surprises
      </H2>
      {view === 'latest' ? <Latest d={d} /> : <PerCompany d={d} />}
    </Card>
  )
}

function Latest({ d }: { d: Cal }) {
  const nav = useNavigate()
  const since = addDays(d.today, -183)
  const rows = d.companies
    .flatMap((c) => c.results.filter((r) => r.date >= since && has(r.eps_act)).map((r) => ({ c, r })))
    .sort((a, b) => b.r.date.localeCompare(a.r.date) || a.c.ticker.localeCompare(b.c.ticker))
  if (!rows.length) return <Empty>No results reported in the last 6 months.</Empty>
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="tbl sticky-first">
        <thead>
          <tr>
            <th>Company</th><th className="text-left!">Reported</th><th>EPS estimate</th><th>EPS reported</th>
            <th><Hint label="Reported EPS against the average analyst estimate"><span className="cursor-help">EPS surprise</span></Hint></th>
            <th><Hint label="Revenue against the estimate, from the earnings watch (only for results it saw coming in)"><span className="cursor-help">Revenue surprise</span></Hint></th>
            <th><Hint label="Share price from the last close before the results day to the first close after it"><span className="cursor-help">Price reaction</span></Hint></th>
            <th className="text-left!" />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ c, r }) => (
            <tr key={c.ticker + r.date} className="cursor-pointer" onClick={() => nav(href(c.ticker))}>
              <td>
                <span className="flex items-center gap-2">
                  <Logo t={c.ticker} size={18} keep />
                  <TickerHover t={c.ticker}><span className="font-semibold">{c.ticker}</span></TickerHover>
                  <WatchBadge c={c} compact />
                  <span className="max-w-48 truncate text-muted-foreground">{niceName(c.name)}</span>
                </span>
              </td>
              <td className="text-left! whitespace-nowrap">{r.quarter_end ? <Hint label="Yahoo gives the quarter end here, not the day it was reported"><span className="cursor-help">quarter to {day(r.date)}</span></Hint> : day(r.date)}{r.preliminary && <span className="ml-1.5 text-xs text-flag">preliminary</span>}</td>
              <td>{eps(r.eps_est)}</td>
              <td className="font-medium">{eps(r.eps_act)}</td>
              <td><SurprisePill v={r.surprise} /></td>
              <td>{has(r.revenue_pct) ? <Hint label={`Revenue ${big(r.revenue)} vs ${big(r.revenue_est)} expected`}><span className={cn('cursor-help', tone(r.revenue_pct))}>{pctSigned(r.revenue_pct, 1)}</span></Hint> : <span className="text-muted-foreground">–</span>}</td>
              <td className={tone(r.reaction)}>{pctSigned(r.reaction, 1)}</td>
              <td className="text-left!">
                {r.press_url && (
                  <Hint label="The press release">
                    <a href={r.press_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} aria-label="The press release" className="text-muted-foreground hover:text-foreground"><ExternalLink className="size-3.5" /></a>
                  </Hint>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SurprisePill({ v }: { v: N }) {
  if (!has(v)) return <span className="text-muted-foreground">–</span>
  const word = v > 0.005 ? 'beat' : v < -0.005 ? 'miss' : 'in line'
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('rounded px-1.5 py-px text-[11px] font-medium', v > 0.005 ? 'bg-up-bg text-up' : v < -0.005 ? 'bg-down-bg text-down' : 'bg-secondary text-muted-foreground')}>{word}</span>
      <span className={tone(v)}>{pctSigned(v, 1)}</span>
    </span>
  )
}

function PerCompany({ d }: { d: Cal }) {
  const nav = useNavigate()
  const { pref, setPref } = useSettings()
  const raw = pref<string>('ui2', 'earn_sort', 'date:desc')
  const [k0, dir0] = raw.split(':')
  const sk: SortKey = (k0 in SORTS ? k0 : 'date') as SortKey
  const sd = dir0 === 'asc' ? 'asc' : 'desc'
  const cutoff = addDays(d.today, -730)
  const rows = d.companies.filter((c) => c.results.length && (!!c.next || c.results[0].date >= cutoff))
  rows.sort((a, b) => {
    const x = SORTS[sk](a), y = SORTS[sk](b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1      // empty at the bottom either way
    const o = typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)
    return sd === 'asc' ? o : -o
  })
  if (!rows.length) return <Empty>No reported results from Yahoo yet.</Empty>
  const head = (k: SortKey, label: string, tip?: string, left?: boolean) => (
    <th className={cn(left && 'text-left!')}>
      <button
        className="inline-flex items-center gap-1"
        onClick={() => setPref('ui2', 'earn_sort', `${k}:${sk === k && sd === 'desc' ? 'asc' : k === 'ticker' && sk !== k ? 'asc' : 'desc'}`)}
      >
        {tip ? <Hint label={tip}><span className="cursor-help">{label}</span></Hint> : label}
        {k === sk && (sd === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  )
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="tbl sticky-first">
        <thead>
          <tr>
            {head('ticker', 'Company', undefined, true)}
            <th className="text-left!"><Hint label="Beat (green) or missed (red) the EPS estimate, last 8 results, oldest left. Hover a dot for the numbers."><span className="cursor-help">Last 8 results</span></Hint></th>
            {head('beat', 'Beat rate (4Q)', 'How often reported EPS was above the estimate, last 4 results')}
            {head('avg', 'Avg surprise (4Q)', 'Average EPS surprise of the last 4 results')}
            {head('last', 'Last surprise')}
            {head('reaction', 'Last reaction', 'Share price reaction to the last results')}
            {head('date', 'Last reported', undefined, true)}
            <th className="text-left!">Next</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const last = c.results[0]
            const react = c.results.find((r) => has(r.reaction))
            return (
              <tr key={c.ticker} className="cursor-pointer" onClick={() => nav(href(c.ticker))}>
                <td>
                  <span className="flex items-center gap-2">
                    <Logo t={c.ticker} size={18} keep />
                    <TickerHover t={c.ticker}><span className="font-semibold">{c.ticker}</span></TickerHover>
                    <WatchBadge c={c} compact />
                    <span className="max-w-48 truncate text-muted-foreground">{niceName(c.name)}</span>
                  </span>
                </td>
                <td className="text-left!"><Beats results={c.results} n={8} /></td>
                <td>{c.counted ? `${c.beats} of ${c.counted}` : '–'}</td>
                <td className={tone(c.avg_surprise)}>{pctSigned(c.avg_surprise, 1)}</td>
                <td><SurprisePill v={last?.surprise} /></td>
                <td className={tone(react?.reaction)}>{pctSigned(react?.reaction, 1)}</td>
                <td className="text-left! whitespace-nowrap">{last ? day(last.date) : '–'}</td>
                <td className="text-left! whitespace-nowrap text-muted-foreground">{c.next ? `${c.next.expected ? '≈ ' : ''}${short(c.next.date)}` : '–'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/* ---- Map view (?v=map): the range's reporters as tiles per day and session, sized by market cap, coloured by the
 * EPS surprise (or the price reaction) once reported; upcoming reports stay a calm neutral. Tiles open the company's
 * Earnings tab; with a mouse the ticker's hover card previews it. */
const STEPS = [0.02, 0.1] // |surprise| or |reaction| bins: small, medium, large
function tileTone(v: N): { bg: string; fg: string; word: string } {
  if (!has(v)) return { bg: 'var(--secondary)', fg: 'var(--muted-foreground)', word: 'no estimate' }
  if (Math.abs(v) <= 0.005) return { bg: 'color-mix(in srgb, var(--muted-foreground) 18%, var(--card))', fg: 'var(--foreground)', word: 'in line' }
  const k = Math.abs(v) <= STEPS[0] ? 22 : Math.abs(v) <= STEPS[1] ? 42 : 64
  const c = v > 0 ? 'var(--up)' : 'var(--down)'
  return { bg: `color-mix(in srgb, ${c} ${k}%, var(--card))`, fg: k >= 64 ? 'white' : 'var(--foreground)', word: v > 0 ? 'beat' : 'miss' }
}
const tileSize = (cap: number | null) => ((cap ?? 0) >= 2e11 ? 'basis-full h-[68px]' : (cap ?? 0) >= 2e10 ? 'basis-[calc(50%-3px)] h-[56px]' : 'basis-[calc(33.333%-4px)] h-[48px]')
const GROUPS: { key: string; label: string; icon: ReactNode }[] = [
  { key: 'reported', label: 'Reported', icon: null },
  { key: 'before', label: 'Before open', icon: TIME.before[0] },
  { key: 'during', label: 'During the day', icon: TIME.during[0] },
  { key: 'after', label: 'After close', icon: TIME.after[0] },
  { key: 'tbd', label: 'Time not set', icon: null },
]

function EarningsMap({ days, today, by, setBy }: { days: [string, Entry[]][]; today: string; by: 'surprise' | 'reaction'; setBy: (v: 'surprise' | 'reaction') => void }) {
  const anyReported = days.some(([, l]) => l.some((e) => e.result))
  return (
    <Card className="min-w-0 p-card">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <H2 className="mb-0">Earnings map</H2>
        <span className="text-xs text-muted-foreground">Tile size: market cap. {anyReported ? `Colour: ${by === 'surprise' ? 'EPS against the estimate' : 'price reaction after the report'}.` : 'Nothing reported yet in this range.'}</span>
        <div className="grow" />
        {anyReported && <Segmented label="Colour by" value={by} onChange={setBy} options={[{ value: 'surprise', label: 'EPS surprise' }, { value: 'reaction', label: 'Price reaction' }]} />}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
        {days.map(([dd, list]) => (
          <section key={dd} aria-label={wday(dd)} className={cn('min-w-0 rounded-lg border p-2', dd === today && 'border-primary ring-1 ring-primary')}>
            <h3 className="mb-1.5 flex items-baseline justify-between px-0.5 text-[13px] font-semibold">
              {wday(dd)}
              <span className="text-xs font-normal text-muted-foreground">{list.length} {list.length === 1 ? 'report' : 'reports'}</span>
            </h3>
            {GROUPS.map((g) => {
              const items = list.filter((e) => (e.result ? 'reported' : e.c.next?.time ?? 'tbd') === g.key)
              if (!items.length) return null
              return (
                <div key={g.key} className="mt-1.5 first:mt-0">
                  <div className="mb-1 flex items-center gap-1 px-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{g.icon}{g.label}</div>
                  <ul className="flex flex-wrap gap-1.5" role="list">
                    {items.map((e) => <MapTile key={e.c.ticker} e={e} by={by} />)}
                  </ul>
                </div>
              )
            })}
          </section>
        ))}
      </div>
      <MapLegend by={by} show={anyReported} />
    </Card>
  )
}

function MapTile({ e, by }: { e: Entry; by: 'surprise' | 'reaction' }) {
  const r = e.result
  const v = r ? (by === 'surprise' ? r.surprise : r.reaction) : null
  const t = r ? tileTone(v) : { bg: 'var(--panel)', fg: 'var(--foreground)', word: 'coming' }
  const label = r ? `${e.c.ticker}: ${has(r.surprise) ? `EPS ${pctSigned(r.surprise, 1)} against the estimate` : 'no EPS estimate'}${has(r.reaction) ? `, price ${pctSigned(r.reaction, 1)} after the report` : ''}` : `${e.c.ticker}: reports ${e.c.next?.time ? SESSION_WORD[e.c.next.time].toLowerCase() : ''}, EPS estimate ${eps(e.c.next?.eps_avg)}`
  return (
    <li className={cn('min-w-0 grow-0', tileSize(e.cap))}>
      <TickerHover t={e.c.ticker} side="bottom" align="center">
        <Link to={`/stock/${encodeURIComponent(e.c.ticker)}/earnings`} aria-label={label} className="flex size-full min-w-0 flex-col justify-center rounded-md border border-black/5 px-2 leading-tight outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring dark:border-white/5 dark:hover:brightness-110" style={{ background: t.bg, color: t.fg }}>
          <span className="truncate text-[13px] font-semibold">{e.c.ticker}</span>
          <span className="num truncate text-[11px] opacity-90">
            {r ? (has(v) ? `${pctSigned(v, 1)}${by === 'surprise' && has(r.reaction) && (e.cap ?? 0) >= 2e11 ? ` · px ${pctSigned(r.reaction, 1)}` : ''}` : '–') : (e.cap ?? 0) < 2e10 ? eps(e.c.next?.eps_avg) : `est. ${eps(e.c.next?.eps_avg)}`}
          </span>
        </Link>
      </TickerHover>
    </li>
  )
}

function MapLegend({ by, show }: { by: 'surprise' | 'reaction'; show: boolean }) {
  const cells: [N, string][] = [[-0.2, '< −10%'], [-0.05, '−2 to −10%'], [-0.01, '0 to −2%'], [0, 'in line'], [0.01, '0 to +2%'], [0.05, '+2 to +10%'], [0.2, '> +10%']]
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {show && (
        <span className="flex items-center gap-1.5">
          <span>{by === 'surprise' ? 'Miss' : 'Fell'}</span>
          <span className="flex overflow-hidden rounded">
            {cells.map(([v, l]) => <Hint key={l} label={l}><span className="h-3 w-6" style={{ background: tileTone(v).bg }} aria-label={l} /></Hint>)}
          </span>
          <span>{by === 'surprise' ? 'Beat' : 'Rose'}</span>
        </span>
      )}
      <span className="flex items-center gap-1.5"><span className="h-3 w-6 rounded border" style={{ background: 'var(--panel)' }} /> Still to report (EPS estimate)</span>
      <span>Big tiles: $200B+, medium: $20B+. In line: within ±0.5%. px = price reaction.</span>
    </div>
  )
}
