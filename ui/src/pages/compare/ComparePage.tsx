import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Bookmark, BookmarkPlus, Ellipsis, Link2, LayoutGrid, Table as TableIcon, PanelLeft, Pin, Eye, EyeOff, FileSpreadsheet, Hash, ImageDown, Maximize2, Minimize2, Pencil, Plus, Rows3, Square, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Switch } from '@/components/ui/switch'
import { ScrollRow } from '@/components/app/ScrollRow'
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
import { FinChart, hasEstimates } from './FinChart'
import { Board, MetricBrowser, SeriesPill, label11, readOpt, writeOpt } from './Studio'
import type { Exporter } from './FinChart'
import { PriceChart } from './PriceChart'
import { SideBySide } from './SideBySide'
import { BOARD_TEMPLATES, EXTRA_COLORS, MAX_NUMBERS, PRICE_RANGES, chartColors, colorMap, fromUrl, keyLabel, readChart, resolveFields, seriesName, splitEntry, toUrl, writeChart } from './state'
import type { Chart, ChartType, Field, FieldGroup, Mode, Period, SeriesOpt } from './state'
import { Logo } from '@/components/app/Logo'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { exportSpec } from './FinChart'
import { useCombo } from '@/lib/combo'
import { newId, useHomeLayout } from '@/pages/dashboard/layout'

const itemCls = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none'
const chip = 'inline-flex h-8 items-center gap-1.5 rounded-md border bg-card pr-1 pl-2 text-[13px]'
const chipBtn = 'rounded p-1 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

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
  const what = ch.v === 'price' ? `${ch.pm === 'total' ? 'total return' : 'price'} · ${ch.r}` : ch.bm ? `board of ${ch.b.length} ${ch.b.length === 1 ? 'chart' : 'charts'} · ${{ FY: 'annual', Q: 'quarterly', TTM: 'TTM' }[ch.p]}` : `${ch.ti || ch.f.map(labelOf).join(' + ')} · ${{ FY: 'annual', Q: 'quarterly', TTM: 'TTM' }[ch.p]}`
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
  const fields = useMemo<Field[]>(() => resolveFields(chart.f, all, !!groups), [chart.f, all, groups])
  const labelOf = (e: string) => { const { only, key } = splitEntry(e); const n = keyLabel(key, all); return only ? `${only} · ${n}` : n }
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
  const [exp, setExp] = useState<ExportSpec | null>(null)
  const openExport = () => {
    const ex = exporter.current
    if (ex) setExp(exportSpec(ex, shownTickers, view === 'price' ? 'Prices: Yahoo Finance' : undefined))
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
  const toggleHidden = (t: string) => go({ h: chart.h.includes(t) ? chart.h.filter((x) => x !== t) : [...chart.h, t] })
  const estPossible = hasEstimates(fields.map((f) => f.key), chart.p, chart.p === 'FY' && (chart.y || settings.compare_years) === 'cal')
  // series (f entries) and their options, kept in step
  const opts = chart.f.map((_, i) => readOpt(chart.so[i]))
  const setOpt = (i: number, o: SeriesOpt) => {
    go({ so: chart.f.map((_, j) => (j === i ? writeOpt(o) : chart.so[j] ?? '')) }, true)
    // a series put on the left or right axis: everything in one chart
    if (o.axis !== 'auto' && layout === 'stack') setPref('ui2', 'cmp_layout', 'one')
  }
  const setType = (i: number, v: ChartType) => go({ c: chart.c.map((x, j) => (j === i ? v : x)) }, true)
  const removeSeries = (i: number) => go({ f: chart.f.filter((_, j) => j !== i), c: chart.c.filter((_, j) => j !== i), so: chart.so.filter((_, j) => j !== i) })
  const toggleEntry = (e: string) => {
    if (chart.bm) return go({ b: [...chart.b, `${e}`] })
    const i = chart.f.indexOf(e)
    if (i >= 0) { if (chart.f.length > 1) removeSeries(i); return }
    if (chart.f.length >= MAX_NUMBERS) return toast(`${MAX_NUMBERS} series is the most one chart holds`)
    go({ f: [...chart.f, e], c: [...chart.c, 'line'], so: [...chart.f.map((_, j) => chart.so[j] ?? ''), ''] })
  }
  const layout = pref('ui2', 'cmp_layout', 'stack') as 'stack' | 'one'
  // the drawer next to the chart (remembered) on wide screens; on phones and tablets a bottom sheet that opens only on a tap
  const deskDrawer = pref<boolean>('ui2', 'cmp_drawer', false)
  const [sheet, setSheet] = useState(false)
  const wide = () => window.matchMedia('(min-width: 1024px)').matches
  const drawer = typeof window !== 'undefined' && wide() ? deskDrawer : sheet
  const setDrawer = (v: boolean) => (wide() ? setPref('ui2', 'cmp_drawer', v) : setSheet(v))
  const newest = pref('ui2', 'cmp_newest_first', false)
  const finRange = chart.to ? '' : /^\d+y$/.test(chart.from) ? chart.from.toUpperCase() : !chart.from ? 'Max' : ''
  const swatchOf = (i: number, f: Field) => opts[i].color && (f.only || shownTickers.length === 1) ? opts[i].color! : f.only ? colorOf(f.only) : shownTickers.length === 1 ? [shownColors[0], ...c.series.filter((x) => x !== shownColors[0])][i % c.series.length] : c.muted
  // Side by side: a column's chart button plots that number here
  const studio = useRef<HTMLDivElement>(null)
  const plot = (k: string, type: ChartType) => {
    if (k.startsWith('price:')) go({ v: 'price', r: k.slice(6) })
    else go({ v: '', bm: false, f: [k], c: [type], so: [''], ti: '' })
    window.setTimeout(() => studio.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60)
  }

  if (empty) return <Page title="Compare"><Card className="p-card text-muted-foreground">Loading…</Card></Page>
  const browser = (
    <MetricBrowser groups={groups ?? []} entries={chart.f} tickers={shownTickers} board={chart.bm} onToggle={toggleEntry} onClose={() => setDrawer(false)} />
  )
  return (
    <Page
      title="Compare"
      actions={
        <>
          <Segmented label="What to compare" value={view} onChange={(v) => go({ v })} options={[{ value: 'fin', label: 'Financials' }, { value: 'price', label: 'Price & return' }]} />
          <div className="grow" />
          <Hint label="Copy a link to this exact chart"><Button onClick={() => void share()}><Link2 /> <span className="max-sm:sr-only">Share link</span></Button></Hint>
          <SavedCharts charts={charts} labelOf={labelOf} onOpen={(q) => nav(toUrl(readChart(new URLSearchParams(q))))} onChange={(next) => setPrefGroup('charts', next)} />
          <Popover open={saving} onOpenChange={(o) => { setSaving(o); if (o) setSaveName(`${chart.t.join(', ')}: ${view === 'price' ? 'price & return' : chart.bm ? 'board' : chart.ti || fields.map(seriesName).join(' + ')}`.slice(0, 60)) }}>
            <PopoverTrigger asChild><Button variant="default"><BookmarkPlus /> <span className="max-sm:sr-only">Save {chart.bm && view === 'fin' ? 'board' : 'chart'}</span></Button></PopoverTrigger>
            <PopoverContent className="w-[min(20rem,calc(100vw-2rem))]">
              <div className="px-1 pb-2 text-[13px] font-semibold">Save this {chart.bm && view === 'fin' ? 'board' : 'chart'} as</div>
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
      {/* the company chip bar: one compact row (colour, logo, ticker, show / hide, remove), typing adds, Backspace removes */}
      <Card className="p-2">
        <div role="group" aria-label="Companies in the chart" className="flex min-h-9 min-w-0 flex-wrap items-center gap-1.5">
          <span className={cn(label11, 'px-1.5 max-sm:hidden')}>Companies</span>
          {chart.t.map((t) => {
            const hidden = chart.h.includes(t)
            return (
              <span key={t} className={cn(chip, 'h-7 rounded-full pl-1.5', hidden && 'opacity-55')} title={nameOf[t]}>
                <Popover>
                  <Hint label="Choose a colour"><PopoverTrigger asChild><button type="button" aria-label={`Colour of ${t}`} className="size-3 rounded-full outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring" style={{ background: colorOf(t) }} /></PopoverTrigger></Hint>
                  <PopoverContent align="start" className="w-56">
                    <div className={cn(label11, 'px-1 pb-2')}>Colour for {t}</div>
                    <div className="grid grid-cols-7 gap-1.5 px-1">
                      {palette.map((col) => <button key={col} type="button" aria-label={col} className={cn('size-6 rounded-full outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-ring', colorOf(t) === col && 'ring-2 ring-foreground')} style={{ background: col }} onClick={() => setColor(t, col)} />)}
                    </div>
                    <Button size="sm" className="mt-3 w-full" onClick={() => setColor(t, '')}>Automatic colour</Button>
                  </PopoverContent>
                </Popover>
                <Logo t={t} size={14} />
                <span className="font-semibold">{t}</span>
                <Hint label={hidden ? 'Show in the chart' : 'Hide from the chart'}><button type="button" aria-label={`${hidden ? 'Show' : 'Hide'} ${t}`} aria-pressed={!hidden} className={chipBtn} onClick={() => toggleHidden(t)}>{hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button></Hint>
                <Hint label="Remove"><button type="button" aria-label={`Remove ${t}`} className={cn(chipBtn, 'hover:text-down')} onClick={() => go({ t: chart.t.filter((x) => x !== t), h: chart.h.filter((x) => x !== t) })}><X className="size-3.5" /></button></Hint>
              </span>
            )
          })}
          <div className="min-w-40 flex-1 sm:max-w-64"><TickerSearch bare have={chart.t} onPick={addCompany} onBackspace={() => { const t = chart.t[chart.t.length - 1]; if (t) go({ t: chart.t.slice(0, -1), h: chart.h.filter((x) => x !== t) }) }} /></div>
        </div>
      </Card>

      <div ref={studio} className="scroll-mt-20">
      <Card className={cn('min-w-0 overflow-hidden', full && 'fixed inset-0 z-40 overflow-auto rounded-none border-0')}>
        <div className="flex min-w-0">
          {view === 'fin' && deskDrawer && <aside aria-label="Metric browser" className="hidden w-[380px] shrink-0 border-r bg-panel/40 lg:block"><div className="sticky top-0 h-[min(760px,calc(100vh-120px))]">{browser}</div></aside>}
          <div className="min-w-0 flex-1 p-4">
            {/* the chart header: mode, cadence, range, how to show it, and the rest under "Display" */}
            <ScrollRow className="mb-3 gap-2">
              {view === 'fin' ? (
                <>
                  <Segmented label="Single chart or a board of charts" value={chart.bm ? 'board' : 'single'} onChange={(v) => go({ bm: v === 'board', ...(v === 'board' && !chart.b.length ? { b: BOARD_TEMPLATES[0].charts } : {}) })} options={[{ value: 'single', icon: <Square />, label: 'Single', hint: 'One chart' }, { value: 'board', icon: <LayoutGrid />, label: 'Board', hint: 'Multi-Chart Board: several charts of the same companies and years' }]} />
                  <span className="mx-0.5 h-5 w-px bg-border max-sm:hidden" />
                  <Segmented label="Cadence" value={chart.p} onChange={(v: Period) => go({ p: v })} options={[{ value: 'FY', label: 'Annual' }, { value: 'Q', label: 'Quarterly' }, { value: 'TTM', label: 'TTM' }]} />
                  <Segmented label="Range" value={finRange} onChange={(k: string) => go(k === 'Max' ? { from: '', to: '' } : { from: k.toLowerCase(), to: '' }, true)} options={['1Y', '3Y', '5Y', '10Y', 'Max'].map((k) => ({ value: k, label: k, hint: k === 'Max' ? 'Every year all companies have' : `The last ${k.slice(0, -1)} reported ${k === '1Y' ? 'year' : 'years'}` }))} />
                  {!chart.bm && <Segmented label="Show as" value={chart.m} onChange={(v: Mode) => go({ m: v })} options={[{ value: 'value', label: 'Actuals' }, { value: 'growth', label: 'YoY Growth %' }, { value: 'index', label: 'Indexed', hint: 'First year = 100' }]} />}
                </>
              ) : (
                <>
                  <Segmented label="Price or total return" value={chart.pm} onChange={(v) => go({ pm: v })} options={[{ value: 'price', label: 'Price change' }, { value: 'total', label: 'Total return' }]} />
                  <Segmented label="Range" value={chart.r} onChange={(v) => go({ r: v })} options={PRICE_RANGES.map((k) => ({ value: k, label: k === 'Max' ? 'Max' : k === 'All' ? 'All' : k, hint: k === 'Max' ? 'From the first day every company has prices, so all lines start together' : k === 'All' ? "Each line from its own first day (different starting points)" : undefined }))} />
                  <Segmented label="Scale" value={chart.sc} onChange={(v) => go({ sc: v })} options={[{ value: 'lin', label: 'Linear' }, { value: 'log', label: 'Log' }]} />
                </>
              )}
              <div className="flex flex-wrap items-center gap-1.5 max-sm:flex-nowrap sm:ml-auto">
                {view === 'fin' && (
                  <>
                    <Segmented label="Scale" value={chart.ls ? 'log' : 'lin'} onChange={(v) => go({ ls: v === 'log' })} options={[{ value: 'lin', label: 'Linear' }, { value: 'log', label: 'Log', hint: 'Log scale: the same % change looks the same size' }]} />
                    <IconToggle on={chart.vl !== 'off'} onChange={(on) => go({ vl: on ? 'auto' : 'off' })} label="Numbers on the chart" text="Labels"><Hash /></IconToggle>
                    <Popover>
                      <Hint label="Display options"><PopoverTrigger asChild><Button aria-label="Display options"><Ellipsis /> <span className="max-sm:sr-only">Display</span></Button></PopoverTrigger></Hint>
                      <PopoverContent align="end" className="w-72 space-y-1 p-2">
                        <div className={cn(label11, 'px-1 pb-1')}>Display</div>
                        <DisplayRow label="Analyst estimates" hint={estPossible ? 'Dashed lines and hatched bars in an Estimates zone (annual revenue and EPS)' : 'Only for Annual and revenue, EPS or their growth'}><Switch checked={chart.e && estPossible} disabled={!estPossible} onCheckedChange={(on) => go({ e: on })} aria-label="Analyst estimates" /></DisplayRow>
                        <DisplayRow label="Several numbers" hint="A chart per number, or all in one chart (an own axis per unit)"><Segmented label="Several numbers" value={layout} onChange={(v) => setPref('ui2', 'cmp_layout', v)} options={[{ value: 'stack', icon: <Rows3 />, hint: 'A chart per number' }, { value: 'one', icon: <Square />, hint: 'All in one chart' }]} /></DisplayRow>
                        <DisplayRow label="Numbers on the chart" hint="Auto: where they fit"><Segmented label="Numbers on the chart" value={chart.vl} onChange={(v) => go({ vl: v })} options={[{ value: 'auto', label: 'Auto' }, { value: 'on', label: 'All' }, { value: 'off', label: 'Off' }]} /></DisplayRow>
                        <DisplayRow label="Years" hint="Fiscal years, or calendar years (Jan–Dec)"><Segmented label="Years" value={(chart.y || settings.compare_years) === 'cal' ? 'cal' : 'fy'} onChange={(v) => go({ y: v === (settings.compare_years || 'fy') ? '' : v })} options={[{ value: 'fy', label: 'Fiscal' }, { value: 'cal', label: 'Calendar' }]} /></DisplayRow>
                        <DisplayRow label="Trim outliers" hint="Cap extreme historical spikes on the y-axis (p10–p90) so normal years stay readable; hover shows exact values"><Switch checked={chart.trim} onCheckedChange={(on) => go({ trim: on })} aria-label="Trim outliers" /></DisplayRow>
                        <DisplayRow label="Table order" hint="Numbers under the chart"><Segmented label="Table order" value={newest ? 'new' : 'old'} onChange={(v) => setPref('ui2', 'cmp_newest_first', v === 'new')} options={[{ value: 'old', label: 'Oldest first' }, { value: 'new', label: 'Newest first' }]} /></DisplayRow>
                      </PopoverContent>
                    </Popover>
                    <span className="mx-0.5 h-5 w-px bg-border max-sm:hidden" />
                  </>
                )}
                <Hint label={view === 'fin' ? 'The numbers of this chart as a table (under the chart)' : asTable ? 'Hide the table' : 'Show the numbers of this chart as a table, under it'}>
                  <Button size="icon" aria-label="View as table" aria-expanded={view === 'fin' ? undefined : asTable} aria-controls={view === 'fin' ? 'cmp-numbers' : undefined} disabled={view === 'fin' && chart.bm} onClick={() => {
                    if (view !== 'fin') return setPref('ui2', 'cmp_as_table', !asTable)
                    if (full) setFull(false)
                    window.setTimeout(() => { const el = document.getElementById('cmp-numbers'); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); el?.focus({ preventScroll: true }) }, 50)
                  }}><TableIcon /></Button>
                </Hint>
                <Hint label="Export the chart as a picture (preview, title, theme, size)"><Button size="icon" aria-label="Export chart" disabled={view === 'fin' && chart.bm} onClick={openExport}><ImageDown /></Button></Hint>
                <Hint label="Save the numbers as a spreadsheet"><Button size="icon" aria-label="Save the numbers as a spreadsheet" disabled={view === 'fin' && chart.bm} onClick={() => void doExport('csv')}><FileSpreadsheet /></Button></Hint>
                <Hint label={full ? 'Leave full screen (Esc)' : 'Full screen (F)'}><Button size="icon" aria-label="Full screen" aria-pressed={full} onClick={() => setFull(!full)}>{full ? <Minimize2 /> : <Maximize2 />}</Button></Hint>
              </div>
            </ScrollRow>
            {view === 'fin' && !chart.bm && (
              <ScrollRow className="mb-3 gap-1.5" role="group" aria-label="Series in the chart: click one for its options">
                {fields.map((f, i) => (
                  <SeriesPill key={`${i}:${f.entry ?? f.key}`} field={f} i={i} type={chart.c[i] ?? 'line'} opt={opts[i]} swatch={swatchOf(i, f)} oneCompany={!!f.only || shownTickers.length === 1} groups={groups ?? []} canRemove={fields.length > 1}
                    onType={(t) => setType(i, t)} onOpt={(o) => setOpt(i, o)} onRemove={() => removeSeries(i)}
                    onReplace={(k) => { const e = f.only ? `${f.only}@${k}` : k; if (!chart.f.includes(e)) go({ f: chart.f.map((x, j) => (j === i ? e : x)) }) }} />
                ))}
                {chart.f.length < MAX_NUMBERS && <Button size="sm" className="h-8 rounded-full border-dashed" aria-expanded={drawer} onClick={() => setDrawer(!drawer)}><Plus /> Add metric</Button>}
                <Hint label={drawer ? 'Close the metric browser' : 'Open the metric browser: every number by category, segments and your own formulas'}>
                  <Button size="sm" className="h-8" aria-pressed={drawer} onClick={() => setDrawer(!drawer)}><PanelLeft /> <span className="max-sm:sr-only">Metrics</span></Button>
                </Hint>
              </ScrollRow>
            )}
            {view === 'fin' ? (
              chart.bm ? (
                <Board chart={chart} tickers={shownTickers} colors={shownColors} all={all} groups={groups ?? []} go={go} legend={chart.t.map((t) => ({ t, color: colorOf(t), hidden: chart.h.includes(t) }))} extra={<Button size="sm" aria-pressed={drawer} onClick={() => setDrawer(!drawer)}><PanelLeft /> Metrics</Button>} />
              ) : (
                <FinChart chart={chart} tickers={shownTickers} colors={shownColors} fields={fields} full={full} exporter={exporter} onChange={(ch, replace) => go(ch, replace)} legend={chart.t.map((t) => ({ t, color: colorOf(t), hidden: chart.h.includes(t) }))} onToggle={toggleHidden} noFin={noFin} />
              )
            ) : (
              <PriceChart chart={chart} tickers={shownTickers} colors={shownColors} full={full} exporter={exporter} table={asTable} />
            )}
          </div>
        </div>
      </Card>
      </div>
      {/* phones and tablets: the metric browser as a bottom sheet */}
      {view === 'fin' && sheet && createPortal(
        <div className="lg:hidden">
          <div aria-hidden className="fixed inset-0 z-50 bg-black/40" onClick={() => setDrawer(false)} />
          <div role="dialog" aria-modal="true" aria-label="Metric browser" className="fixed inset-x-0 bottom-0 z-50 flex h-[78dvh] flex-col overflow-hidden rounded-t-2xl border-t bg-card shadow-2xl">
            <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border" />
            <div className="min-h-0 flex-1">{browser}</div>
          </div>
        </div>,
        document.body,
      )}

      <SideBySide tickers={chart.t} colors={chart.t.map(colorOf)} onPlot={plot} />
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
    </Page>
  )
}

function DisplayRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 rounded-md px-1 py-1.5">
      <div className="min-w-0 flex-1"><div className="text-[13px]">{label}</div><div className="text-[11px] leading-tight text-muted-foreground">{hint}</div></div>
      {children}
    </div>
  )
}
