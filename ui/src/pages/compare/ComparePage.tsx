import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Bookmark, BookmarkPlus, Link2, Table as TableIcon, Pin, ChartColumn, ChartLine, Check, ChevronDown, Eye, EyeOff, FileSpreadsheet, Hash, ImageDown, Maximize2, Minimize2, Pencil, Plus, Search, Telescope, Trash2, TrendingUp, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Card, Page } from '@/components/app/Page'
import { useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { IconToggle } from '@/components/ui/toggle'
import { Hint } from '@/components/ui/tooltip'
import { api, downloadExport } from '@/lib/api'
import type { SearchHit } from '@/lib/api'
import { niceName } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { useToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { FinChart, Shape, hasEstimates } from './FinChart'
import { ABOUT, matchNumbers } from './numbers'
import type { Exporter } from './FinChart'
import { PriceChart } from './PriceChart'
import { SideBySide } from './SideBySide'
import { EXTRA_COLORS, MAX_NUMBERS, PRICE_RANGES, chartColors, colorMap, fromUrl, readChart, toUrl, writeChart } from './state'
import type { Chart, ChartType, Field, FieldGroup, Mode, Period } from './state'
import { Logo } from '@/components/app/Logo'
import { useCombo } from '@/lib/combo'
import { newId, useHomeLayout } from '@/pages/dashboard/layout'

const label11 = 'text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'
const itemCls = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none'
const chip = 'inline-flex h-8 items-center gap-1.5 rounded-md border bg-card pr-1 pl-2 text-[13px]'
const chipBtn = 'rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

/** Every number you can chart, by group, best match first for what you type, each with a line on what it is.
    Arrow keys and Enter work from the input above it; the list itself is not a row of Tab stops. */
function NumberList({ shown, at, current, onPick, onHover, option }: { shown: ReturnType<typeof matchNumbers>; at: number; current?: string; onPick: (key: string) => void; onHover: (i: number) => void; option: (i: number) => object }) {
  let group = ''
  if (!shown.length) return <div className="px-2 py-4 text-center text-[13px] text-muted-foreground">No number with that name. Try another word, like "sales", "profit" or "yield".</div>
  return (
    <>
      {shown.map((f, i) => {
        const head = f.group !== group ? ((group = f.group), <div aria-hidden className={cn(label11, 'px-2 pt-2 pb-1')}>{f.group}</div>) : null
        return (
          <div key={`${f.group}:${f.key}:${f.label}`}>
            {head}
            <button type="button" {...option(i)} ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(f.key)} onMouseMove={() => i !== at && onHover(i)} className={cn(itemCls, 'items-start', i === at && 'bg-secondary')}>
              <span className="min-w-0 flex-1">
                <span className="block">{f.label}</span>
                {ABOUT[f.key] && <span className="block truncate text-xs text-muted-foreground">{ABOUT[f.key]}</span>}
              </span>
              {f.key === current && <Check className="mt-0.5 size-3.5 text-primary" />}
            </button>
          </div>
        )
      })}
    </>
  )
}
/** An input with the list of numbers under it (typed words like "sales", "fcf" or "pe" work too). */
function NumberSearch({ groups, current, onPick, placeholder, autoFocus, floating }: { groups: FieldGroup[]; current?: string; onPick: (key: string) => void; placeholder: string; autoFocus?: boolean; floating?: boolean }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const [open, setOpen] = useState(!floating)
  const shown = useMemo(() => matchNumbers(groups, q), [groups, q])
  const combo = useCombo(open, at, shown.length)
  const pick = (k: string) => { onPick(k); setQ(''); setAt(0); if (floating) setOpen(false) }
  return (
    <div className={cn('relative', floating && 'w-full min-w-0 flex-1 max-sm:basis-full sm:min-w-64')}>
      <Search className="pointer-events-none absolute top-[17px] left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={q} autoFocus={autoFocus} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-label={placeholder} className="pl-8" {...combo.input}
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true) }} onFocus={() => setOpen(true)} onBlur={() => floating && window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, shown.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter' && shown[at]) { e.preventDefault(); pick(shown[at].key) }
          else if (e.key === 'Escape' && floating) setOpen(false)
          else if (e.key === 'Tab' && floating) setOpen(false)
        }}
      />
      {open && <div {...combo.list} aria-label="Numbers" className={cn('max-h-[360px] overflow-y-auto p-1', floating && 'absolute top-full left-0 z-40 mt-1 w-full rounded-lg border bg-popover shadow-lg sm:min-w-80')}><NumberList shown={shown} at={at} current={current} onPick={pick} onHover={setAt} option={combo.option} /></div>}
    </div>
  )
}

/** The box that adds a company or ETF: type, pick a result. */
function TickerSearch({ have, onPick, bare, onBackspace }: { have: string[]; onPick: (hit: SearchHit) => void; /** inside the chip box: no border of its own */ bare?: boolean; /** Backspace in an empty box: remove the last chip */ onBackspace?: () => void }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const { data: hits = [], isPlaceholderData, isFetching } = useQuery({ queryKey: ['find', q], queryFn: () => api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(q)}&limit=8`), enabled: q.trim().length > 0, placeholderData: keepPreviousData })
  const shown = q.trim() ? hits : []
  const combo = useCombo(open, at, shown.length)
  const pick = (h: SearchHit) => { onPick(h); setQ(''); setOpen(false) }
  // Enter before the suggestions are there: look the ticker up and add it when it is an exact match
  const quick = async () => {
    const want = q.trim().toUpperCase()
    if (!want) return
    const got = await api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(want)}&limit=8`).catch(() => [] as SearchHit[])
    const hit = got.find((h) => h.ticker.toUpperCase() === want) ?? got[0]
    if (hit) pick(hit)
  }
  return (
    <div className={cn('relative min-w-0 flex-1', bare ? 'min-w-44' : 'w-full sm:min-w-64')}>
      <Plus className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={q} placeholder={bare ? (have.length ? 'Add a ticker: type, then Enter' : 'Type a ticker or name, then Enter') : 'Add a company or ETF'} spellCheck={false} autoComplete="off" {...combo.input} aria-label="Add a company or ETF" className={cn('pl-8', bare && 'h-8 border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent')}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0) }} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, shown.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter') { if (shown[at] && !isPlaceholderData && !isFetching) pick(shown[at]); else void quick() }
          else if (e.key === 'Escape') setOpen(false)
          else if (e.key === 'Backspace' && !q && onBackspace) onBackspace()
        }}
      />
      {open && shown.length > 0 && (
        <div {...combo.list} className="absolute top-full left-0 z-40 mt-1 w-full rounded-lg border bg-popover p-1 shadow-lg">
          {shown.map((h, i) => (
            <button key={h.ticker} type="button" {...combo.option(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)} onMouseEnter={() => setAt(i)} className={cn(itemCls, i === at && 'bg-secondary')}>
              <Logo t={h.ticker} size={16} keep />
              <span className="w-14 shrink-0 font-semibold">{h.ticker}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{niceName(h.name)}</span>
              {have.includes(h.ticker) ? <span className="text-xs text-muted-foreground">In the chart</span> : !h.loaded ? <span className="text-xs text-muted-foreground">Not loaded yet</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** What a saved chart holds, in a few words: "AAPL, MSFT · Revenue + Gross margin · annual". */
function describe(q: string, labelOf: (k: string) => string) {
  const ch = readChart(new URLSearchParams(q))
  const ts = ch.t.length > 4 ? `${ch.t.slice(0, 4).join(', ')} +${ch.t.length - 4}` : ch.t.join(', ')
  const what = ch.v === 'price' ? `${ch.pm === 'total' ? 'total return' : 'price'} · ${ch.r}` : `${ch.f.map(labelOf).join(' + ')} · ${{ FY: 'annual', Q: 'quarterly', TTM: 'TTM' }[ch.p]}`
  return `${ts || 'no companies'} · ${what}`
}

function SavedCharts({ charts, onOpen, onChange, labelOf }: { charts: Record<string, string>; onOpen: (query: string) => void; onChange: (charts: Record<string, string>) => void; labelOf: (k: string) => string }) {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState('')
  const [name, setName] = useState('')
  const [find, setFind] = useState('')
  const all = Object.keys(charts).sort((a, b) => a.localeCompare(b))
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const names = all.filter((n) => { const text = `${n} ${describe(charts[n], labelOf)}`.toLowerCase(); return words.every((w) => text.includes(w)) })
  const home = useHomeLayout()
  const toast = useToast()
  // a chart on Home follows its saved chart: renamed with it, taken off Home when it is deleted
  const rename = (n: string) => {
    const nn = name.trim()
    if (nn && nn !== n) {
      const next = { ...charts, [nn]: charts[n] }; delete next[n]; onChange(next)
      if (home.hasChart(n)) home.save(home.blocks.map((b) => (b.kind === 'chart' && b.name === n ? { ...b, name: nn } : b)))
    }
    setRenaming('')
  }
  const remove = (n: string) => {
    const next = { ...charts }; delete next[n]; onChange(next)
    if (home.hasChart(n)) home.save(home.blocks.filter((b) => !(b.kind === 'chart' && b.name === n)))
  }
  const pin = (n: string) => {
    if (home.hasChart(n)) { home.save(home.blocks.filter((b) => !(b.kind === 'chart' && b.name === n))); toast(`"${n}" taken off Home`) }
    else { home.add({ id: newId(), kind: 'chart', size: 'm', name: n, q: charts[n] }); toast(`"${n}" is now on Home`) }
  }
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setRenaming(''); setFind('') }}>
      <PopoverTrigger asChild><Button><Bookmark /> Saved charts{all.length ? <span className="num rounded bg-secondary px-1.5 text-[11px] text-muted-foreground">{all.length}</span> : null}</Button></PopoverTrigger>
      <PopoverContent className="max-h-[460px] w-96 overflow-y-auto p-1">
        <div className={cn(label11, 'px-2 pt-1 pb-1.5')}>Saved charts</div>
        {all.length > 6 && <Input autoFocus value={find} placeholder="Find a chart: name, ticker or number" aria-label="Find a saved chart" spellCheck={false} className="mx-1 mb-1 h-8 w-[calc(100%-0.5rem)]" onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && names[0]) { setOpen(false); onOpen(charts[names[0]]) } }} />}
        {!all.length && <div className="px-2 py-3 text-[13px] text-muted-foreground">No saved charts yet. Use "Save chart" to keep the current one.</div>}
        {all.length > 0 && !names.length && <div className="px-2 py-3 text-[13px] text-muted-foreground">No saved chart matches "{find}".</div>}
        {names.map((n) => (
          <div key={n} className="group flex items-center gap-0.5 rounded-md hover:bg-secondary">
            {renaming === n ? (
              <Input autoFocus value={name} maxLength={60} className="m-0.5 h-7" onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => rename(n)} onKeyDown={(e) => { if (e.key === 'Enter') rename(n); if (e.key === 'Escape') setRenaming('') }} />
            ) : (
              <>
                <button type="button" className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-[13px] outline-none focus-visible:bg-secondary" onClick={() => { setOpen(false); onOpen(charts[n]) }}>
                  <span className="block truncate">{n}</span>
                  <span className="block truncate text-xs text-muted-foreground">{describe(charts[n], labelOf)}</span>
                </button>
                <Hint label={home.hasChart(n) ? 'On Home. Click to take it off.' : 'Show on Home'}><button type="button" aria-label={home.hasChart(n) ? `Take ${n} off Home` : `Show ${n} on Home`} aria-pressed={home.hasChart(n)} className={cn(chipBtn, home.hasChart(n) ? 'text-primary' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} onClick={() => pin(n)}><Pin className={cn("size-3.5", home.hasChart(n) && "fill-current")} /></button></Hint>
                <Hint label="Rename"><button type="button" aria-label={`Rename ${n}`} className={cn(chipBtn, 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} onClick={() => { setRenaming(n); setName(n) }}><Pencil className="size-3.5" /></button></Hint>
                <Hint label="Delete"><button type="button" aria-label={`Delete ${n}`} className={cn(chipBtn, 'mr-1 opacity-0 group-hover:opacity-100 hover:text-down focus-visible:opacity-100')} onClick={() => remove(n)}><Trash2 className="size-3.5" /></button></Hint>
              </>
            )}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )
}

export function ComparePage() {
  const [params] = useSearchParams()
  const { list } = useParams()
  const loc = useLocation()
  const nav = useNavigate()
  const toast = useToast()
  const c = useChartColors()
  const { settings, pref, setPref, setPrefGroup } = useSettings()
  const exporter = useRef<Exporter | null>(null)
  const [full, setFull] = useState(false)
  const asTable = pref<boolean>('ui2', 'cmp_as_table', false)
  const [changing, setChanging] = useState(-1)
  const [saving, setSaving] = useState(false)
  const [saveName, setSaveName] = useState('')

  // "Compare" in the menu, without an address: open where you left it; the very first time: your two largest companies
  const empty = list === undefined && [...params.keys()].length === 0
  const last = typeof settings.prefs.compare === 'string' ? settings.prefs.compare : ''
  const top = useQuery({ queryKey: ['companies'], queryFn: () => api.get<{ ticker: string; name: string; in_screener?: number }[]>('/api/companies') })
  useEffect(() => {
    if (!empty) return
    if (last) nav(toUrl(readChart(new URLSearchParams(last))), { replace: true })
    else if (top.data) nav(toUrl({ ...readChart(new URLSearchParams()), t: top.data.slice(0, 2).map((r) => r.ticker) }), { replace: true })
  }, [empty, last, top.data]) // eslint-disable-line react-hooks/exhaustive-deps

  // the readable address /compare/nvda,amd?metric=...; an old ?t=AAPL,MSFT link opens the same chart on it
  const chart = useMemo(() => (list !== undefined ? fromUrl(list, params) : readChart(params)), [list, params])
  const query = writeChart(chart)
  const href = toUrl(chart)
  useEffect(() => { if (!empty) setPrefGroup('compare', query) }, [empty, query, setPrefGroup])
  useEffect(() => {
    if (!empty && decodeURIComponent(loc.pathname + loc.search) !== decodeURIComponent(href)) nav(href + loc.hash, { replace: true, preventScrollReset: true })
  }, [empty, href, loc.pathname, loc.search]) // eslint-disable-line react-hooks/exhaustive-deps
  // a readable tab title: "Compare NVDA, AMD, AVGO · Tenkra"
  useEffect(() => { if (chart.t.length) document.title = `Compare ${chart.t.slice(0, 6).join(', ')}${chart.t.length > 6 ? ` +${chart.t.length - 6}` : ''} · Tenkra` }, [chart.t])
  const go = (changes: Partial<Chart>, replace = false) => nav(toUrl({ ...chart, ...changes }), { replace, preventScrollReset: true })
  const share = async () => {
    const url = window.location.origin + href
    try { await navigator.clipboard.writeText(url); toast('Link copied: it opens this exact chart') } catch { toast('Could not copy the link') }
  }

  const tk = chart.t.join(',')
  const { data: groups } = useQuery({ queryKey: ['compare-fields', tk], queryFn: () => api.get<FieldGroup[]>(`/api/fields?tickers=${tk}`), placeholderData: keepPreviousData, enabled: !empty })
  // only ETFs (no financial statements): open on the price comparison
  const view = chart.v || (chart.t.length && groups && !groups.length ? 'price' : 'fin')
  const all = useMemo(() => (groups ?? []).flatMap((g) => g.fields), [groups])
  // a number these companies don't have (an old link): named in plain words and marked, so the chart can say so
  const fields = useMemo<Field[]>(() => chart.f.map((k) => all.find((f) => f.key === k) ?? { key: k, label: (k.split(':').pop() || k).replace(/_/g, ' '), fmt: 'num', unknown: !!groups }), [chart.f, all, groups])
  const labelOf = (k: string) => all.find((f) => f.key === k)?.label ?? (k.split(':').pop() || k).replace(/_/g, ' ')
  const nameOf = useMemo(() => Object.fromEntries((top.data ?? []).map((r) => [r.ticker, niceName(r.name)])), [top.data])
  // ETFs and funds have no financial statements: the chart says why they have no line (the same answer the
  // side-by-side table asks for, so no extra request)
  const kinds = useQuery({ queryKey: ['compare-table', tk], queryFn: () => api.get<Record<string, { is_etf?: boolean } | null>>(`/api/compare_table?tickers=${tk}&live=1`), enabled: chart.t.length > 0, staleTime: 60_000 })
  const noFin = useMemo(() => new Set(chart.t.filter((t) => kinds.data?.[t]?.is_etf)), [chart.t, kinds.data])
  // an old link or a habit: BRK.B is BRK-B in this app
  useEffect(() => {
    if (!top.data) return
    const known = new Set(top.data.map((r) => r.ticker))
    const fixed = chart.t.map((t) => (!known.has(t) && t.includes('.') && known.has(t.replace(/\./g, '-')) ? t.replace(/\./g, '-') : t))
    if (fixed.some((t, i) => t !== chart.t[i])) go({ t: [...new Set(fixed)], h: chart.h.map((t) => t.replace(/\./g, '-')) }, true)
  }, [top.data, tk]) // eslint-disable-line react-hooks/exhaustive-deps
  // "Add peers": the largest companies of the same industry
  const peers = useQuery({ queryKey: ['compare-peers', tk], queryFn: () => api.get<{ ticker: string; name: string }[]>(`/api/peers?tickers=${encodeURIComponent(tk)}`), enabled: !!tk && chart.t.length < 10, staleTime: 600_000 })
  // Peers not yet in the chip box (the row hides when none remain)
  const newPeers = (peers.data ?? []).filter((p) => !chart.t.includes(p.ticker) && !chart.t.includes(p.ticker.replace(/-/g, '.')))

  const cmap = colorMap(pref<string>('state', 'cmpColors', ''))
  const palette = [...c.series, ...EXTRA_COLORS]
  const auto = chartColors(chart.t, cmap, palette)
  const colorOf = (t: string) => auto[t] ?? palette[0]
  const shownTickers = useMemo(() => chart.t.filter((t) => !chart.h.includes(t)), [chart.t, chart.h])
  const colorKey = shownTickers.map(colorOf).join()
  const shownColors = useMemo(() => colorKey.split(',').filter(Boolean), [colorKey])
  const setColor = (t: string, col: string) => {
    const m = { ...cmap }
    if (col) m[t] = col
    else delete m[t]
    setPref('state', 'cmpColors', Object.entries(m).map(([k, v]) => `${k}:${v}`).join(','))
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = document.activeElement
      const typing = el instanceof HTMLElement && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable)
      if (e.key === 'Escape') setFull(false)
      else if ((e.key === 'f' || e.key === 'F') && !typing && !e.ctrlKey && !e.altKey && !e.metaKey) setFull((v) => !v)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  const charts = settings.prefs.charts && typeof settings.prefs.charts === 'object' ? (settings.prefs.charts as Record<string, string>) : {}
  const home = useHomeLayout()
  const saveChart = () => {
    const n = saveName.trim()
    if (!n) return
    setPrefGroup('charts', { ...charts, [n]: query })
    setSaving(false)
    const onHome = home.hasChart(n)
    toast(<>Saved as "{n}"{onHome ? ' (also on Home)' : <> · <button type="button" className="font-semibold underline" onClick={() => home.add({ id: newId(), kind: 'chart', size: 'm', name: n, q: query })}>Show on Home</button></>}</>)
  }
  const doExport = async (kind: 'png' | 'csv') => {
    const ex = exporter.current
    const data = kind === 'png' ? await ex?.png() : ex?.csv()
    if (!ex || !data) return
    try {
      const name = `Compare ${ex.title.replace(/[·]/g, '-')} ${new Date().toISOString().slice(0, 10)}`
      const j = await downloadExport('/api/export', { kind, name, data }, `${name}.${kind}`)
      if (j.downloaded) toast(`Downloaded: ${j.filename}`)
      else if (j.path) toast(<>Saved: {j.path} <button type="button" className="font-semibold underline" onClick={() => void api.post('/api/reveal', { path: j.path }).catch(() => {})}>Show in folder</button></>)
    } catch (e) {
      toast('Could not save: ' + (e instanceof Error ? e.message : 'unknown error'))
    }
  }
  const addCompany = (h: SearchHit) => {
    if (!h.loaded) return nav(`/load/${h.ticker}`)
    if (!chart.t.includes(h.ticker)) go({ t: [...chart.t, h.ticker] })
  }
  const setType = (i: number, v: ChartType) => go({ c: chart.c.map((x, j) => (j === i ? v : x)) })
  const toggleHidden = (t: string) => go({ h: chart.h.includes(t) ? chart.h.filter((x) => x !== t) : [...chart.h, t] })
  const estPossible = hasEstimates(chart.f, chart.p, chart.p === 'FY' && (chart.y || settings.compare_years) === 'cal')

  if (empty) return <Page title="Compare"><Card className="p-card text-muted-foreground">Loading…</Card></Page>
  return (
    <Page
      title="Compare"
      actions={
        <>
          <Segmented label="What to compare" value={view} onChange={(v) => go({ v })} options={[{ value: 'fin', label: 'Financials' }, { value: 'price', label: 'Price & return' }]} />
          <div className="grow" />
          <Hint label="Copy a link to this exact chart"><Button onClick={() => void share()}><Link2 /> <span className="max-sm:sr-only">Share link</span></Button></Hint>
          <SavedCharts charts={charts} labelOf={labelOf} onOpen={(q) => nav(toUrl(readChart(new URLSearchParams(q))))} onChange={(next) => setPrefGroup('charts', next)} />
          <Popover open={saving} onOpenChange={(o) => { setSaving(o); if (o) setSaveName(`${chart.t.join(', ')}: ${view === 'price' ? 'price & return' : fields.map((f) => f.label).join(' + ')}`.slice(0, 60)) }}>
            <PopoverTrigger asChild><Button variant="default"><BookmarkPlus /> Save chart</Button></PopoverTrigger>
            <PopoverContent className="w-[min(20rem,calc(100vw-2rem))]">
              <div className="px-1 pb-2 text-[13px] font-semibold">Save this chart as</div>
              <div className="flex gap-1.5">
                <Input autoFocus value={saveName} maxLength={60} spellCheck={false} className="h-8" aria-describedby="cmp-save-note" onChange={(e) => setSaveName(e.target.value)} onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === 'Enter' && saveChart()} />
                <Button variant="default" disabled={!saveName.trim()} onClick={saveChart}>{charts[saveName.trim()] !== undefined ? 'Replace' : 'Save'}</Button>
              </div>
              {charts[saveName.trim()] !== undefined && <p id="cmp-save-note" className="px-1 pt-2 text-xs text-flag">A saved chart already has this name. Saving replaces it{home.hasChart(saveName.trim()) ? ', also on Home' : ''}.</p>}
            </PopoverContent>
          </Popover>
        </>
      }
    >
      <Card className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-start gap-2">
          <span className={cn(label11, 'w-20 pt-3 max-sm:hidden')}>Companies</span>
          {/* the chip input: a chip per company (colour, show / hide, remove), typing adds one, Backspace removes the last */}
          <div role="group" aria-label="Companies in the chart" className="flex min-h-10 min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded-md border bg-card px-1.5 py-1 focus-within:ring-2 focus-within:ring-ring">
          {chart.t.map((t) => {
            const hidden = chart.h.includes(t)
            return (
              <span key={t} className={cn(chip, hidden && 'opacity-55')}>
                <Popover>
                  <Hint label="Choose a colour"><PopoverTrigger asChild><button type="button" aria-label={`Colour of ${t}`} className="size-3.5 rounded-full outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring" style={{ background: colorOf(t) }} /></PopoverTrigger></Hint>
                  <PopoverContent align="start" className="w-56">
                    <div className={cn(label11, 'px-1 pb-2')}>Colour for {t}</div>
                    <div className="grid grid-cols-7 gap-1.5 px-1">
                      {palette.map((col) => <button key={col} type="button" aria-label={col} className={cn('size-6 rounded-full outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-ring', colorOf(t) === col && 'ring-2 ring-foreground')} style={{ background: col }} onClick={() => setColor(t, col)} />)}
                    </div>
                    <Button size="sm" className="mt-3 w-full" onClick={() => setColor(t, '')}>Automatic colour</Button>
                  </PopoverContent>
                </Popover>
                <Logo t={t} size={16} />
                <span className="font-semibold">{t}</span>
                {nameOf[t] && <span className="max-w-40 truncate text-muted-foreground">{nameOf[t]}</span>}
                <Hint label={hidden ? 'Show in the chart' : 'Hide from the chart'}><button type="button" aria-label={`${hidden ? 'Show' : 'Hide'} ${t}`} aria-pressed={!hidden} className={chipBtn} onClick={() => toggleHidden(t)}>{hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button></Hint>
                <Hint label="Remove"><button type="button" aria-label={`Remove ${t}`} className={cn(chipBtn, 'hover:text-down')} onClick={() => go({ t: chart.t.filter((x) => x !== t), h: chart.h.filter((x) => x !== t) })}><X className="size-3.5" /></button></Hint>
              </span>
            )
          })}
            <TickerSearch bare have={chart.t} onPick={addCompany} onBackspace={() => { const t = chart.t[chart.t.length - 1]; if (t) go({ t: chart.t.slice(0, -1), h: chart.h.filter((x) => x !== t) }) }} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {newPeers.length > 0 && chart.t.length < 10 && (
            <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground sm:ml-[5.5rem]">
              <Hint label="The largest companies of the same industry"><span>Add peers:</span></Hint>
              {newPeers.map((p) => (
                <Hint key={p.ticker} label={`Add ${niceName(p.name)}`}><button type="button" className="inline-flex h-6 items-center gap-1 rounded-full border bg-card px-2 font-medium text-foreground outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring" onClick={() => go({ t: [...chart.t, p.ticker] })}><Plus className="size-3" />{p.ticker}</button></Hint>
              ))}
            </span>
          )}
        </div>
        {view === 'fin' && (
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn(label11, 'w-20 max-sm:hidden')}>Numbers</span>
            {(chart.f.length < MAX_NUMBERS ? <NumberSearch floating groups={(groups ?? []).map((g) => ({ ...g, fields: g.fields.filter((f) => !chart.f.includes(f.key)) }))} placeholder="Add a number: revenue, margin, ROIC, P/E" onPick={(k) => go({ f: [...chart.f, k], c: [...chart.c, 'line'] })} /> : <div className="flex w-full min-w-0 flex-1 items-center rounded-md border border-dashed px-3 text-[13px] text-muted-foreground sm:min-w-64 sm:max-w-sm">Four numbers is the most one chart can hold. Remove one to add another.</div>)}

            {fields.map((f, i) => (
              <span key={f.key} className={chip}>
                <Shape i={i} color={shownTickers.length === 1 ? [shownColors[0], ...c.series.filter((x) => x !== shownColors[0])][i % c.series.length] : c.muted} />
                <Popover open={changing === i} onOpenChange={(o) => setChanging(o ? i : -1)}>
                  <Hint label="Change this number"><PopoverTrigger asChild><button type="button" className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">{f.label}<ChevronDown className="size-3.5 text-muted-foreground" /></button></PopoverTrigger></Hint>
                  <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-1"><NumberSearch autoFocus groups={groups ?? []} current={f.key} placeholder="Search a number" onPick={(k) => { setChanging(-1); if (!chart.f.includes(k)) go({ f: chart.f.map((x, j) => (j === i ? k : x)) }) }} /></PopoverContent>
                </Popover>
                <Segmented label="Draw as" className="scale-90" value={chart.c[i]} onChange={(v) => setType(i, v)} options={[{ value: 'line', icon: <ChartLine />, hint: 'Line' }, { value: 'bar', icon: <ChartColumn />, hint: 'Bars' }]} />
                {fields.length > 1 && <Hint label="Remove this number"><button type="button" aria-label={`Remove ${f.label}`} className={cn(chipBtn, 'hover:text-down')} onClick={() => go({ f: chart.f.filter((_, j) => j !== i), c: chart.c.filter((_, j) => j !== i) })}><X className="size-3.5" /></button></Hint>}
              </span>
            ))}
          </div>
        )}
      </Card>

      <Card className={cn('min-w-0 p-4', full && 'fixed inset-0 z-40 overflow-auto rounded-none border-0')}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {view === 'fin' ? (
            <>
              <Segmented label="Period" value={chart.p} onChange={(v: Period) => go({ p: v })} options={[{ value: 'FY', label: 'Annual' }, { value: 'Q', label: 'Quarterly' }, { value: 'TTM', label: 'TTM' }]} />
              <Segmented label="Show as" value={chart.m} onChange={(v: Mode) => go({ m: v })} options={[{ value: 'value', label: 'Value' }, { value: 'growth', label: 'Growth %' }, { value: 'index', label: 'Indexed' }]} />
            </>
          ) : (
            <>
              <Segmented label="Price or total return" value={chart.pm} onChange={(v) => go({ pm: v })} options={[{ value: 'price', label: 'Price change' }, { value: 'total', label: 'Total return' }]} />
              <Segmented label="Range" value={chart.r} onChange={(v) => go({ r: v })} options={PRICE_RANGES.map((k) => ({ value: k, label: k === 'Max' ? 'Max' : k === 'All' ? 'All' : k, hint: k === 'Max' ? 'From the first day every company has prices, so all lines start together' : k === 'All' ? "Each line from its own first day (different starting points)" : undefined }))} />
              <Segmented label="Scale" value={chart.sc} onChange={(v) => go({ sc: v })} options={[{ value: 'lin', label: 'Linear' }, { value: 'log', label: 'Log' }]} />
            </>
          )}
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {view === 'fin' && (
            <>
              <IconToggle on={chart.vl !== 'off'} onChange={(on) => go({ vl: on ? 'auto' : 'off' })} label="Numbers on the chart" text="Labels"><Hash /></IconToggle>
              <IconToggle on={chart.e} disabled={!estPossible} onChange={(on) => go({ e: on })} label={estPossible ? 'Analyst estimates for the coming years (annual revenue and EPS)' : 'Analyst estimates exist only for annual revenue, EPS and their growth: pick Annual and one of those numbers'} text="Estimates"><Telescope /></IconToggle>
              <IconToggle on={chart.ls} onChange={(on) => go({ ls: on })} label="Log scale: the same % change looks the same size, so a small company next to a big one stays readable" text="Log"><TrendingUp /></IconToggle>
              <span className="mx-1 h-5 w-px bg-border" />
            </>
          )}
          <Hint label={view === 'fin' ? 'The numbers of this chart as a table (under the chart)' : asTable ? 'Hide the table' : 'Show the numbers of this chart as a table, under it'}>
            <Button aria-expanded={view === 'fin' ? undefined : asTable} aria-controls={view === 'fin' ? 'cmp-numbers' : undefined} onClick={() => {
              if (view !== 'fin') return setPref('ui2', 'cmp_as_table', !asTable)
              if (full) setFull(false)
              window.setTimeout(() => { const el = document.getElementById('cmp-numbers'); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); el?.focus({ preventScroll: true }) }, 50)
            }}><TableIcon /> <span className="max-sm:sr-only">View as table</span></Button>
          </Hint>
          <Hint label="Save the chart as a picture"><Button size="icon" aria-label="Save the chart as a picture" onClick={() => void doExport('png')}><ImageDown /></Button></Hint>
          <Hint label="Save the numbers as a spreadsheet"><Button size="icon" aria-label="Save the numbers as a spreadsheet" onClick={() => void doExport('csv')}><FileSpreadsheet /></Button></Hint>
          <Hint label={full ? 'Leave full screen (Esc)' : 'Full screen (F)'}><Button size="icon" aria-label="Full screen" aria-pressed={full} onClick={() => setFull(!full)}>{full ? <Minimize2 /> : <Maximize2 />}</Button></Hint>
          </div>
        </div>
        {view === 'fin' ? (
          <FinChart chart={chart} tickers={shownTickers} colors={shownColors} fields={fields} full={full} exporter={exporter} onChange={(ch, replace) => go(ch, replace)} legend={chart.t.map((t) => ({ t, color: colorOf(t), hidden: chart.h.includes(t) }))} onToggle={toggleHidden} noFin={noFin} />
        ) : (
          <PriceChart chart={chart} tickers={shownTickers} colors={shownColors} full={full} exporter={exporter} table={asTable} />
        )}
      </Card>

      <SideBySide tickers={chart.t} colors={chart.t.map(colorOf)} />
    </Page>
  )
}
