import { compareHref } from '@/pages/compare/state'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, ChartLine, ChevronDown, Copy, Download, Link2, RotateCcw, SlidersHorizontal, Star, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Card, Page } from '@/components/app/Page'
import { TableSkeleton } from '@/components/app/Skeleton'
import { useWatchlists } from '@/components/app/WatchStar'
import type { WatchList } from '@/components/app/WatchStar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Hint } from '@/components/ui/tooltip'
import { api, downloadExport } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { day, niceName } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { fromList } from '@/lib/stocklist'
import { useToast } from '@/lib/toast'
import { cn, copyRows, MOD } from '@/lib/utils'
import { ChartsView } from './screener/Charts'
import { ScreenerMapView } from './screener/MapView'
import { ColumnPicker } from './screener/ColumnPicker'
import { AddFilter, FilterRow, FilterSearch, groupLabel, itemCls, UniverseChips } from './screener/Filters'
import { active, EMPTY, filterRows, has, LOW_FIRST, PRESETS, presetScreen, short, sortRows, VIEW_COLS, VIEWS } from './screener/model'
import type { Cond, Field, Row, Saved, Screen, View } from './screener/model'
import { ResultsTable } from './screener/Results'
import { useScreenState } from './screener/state'

// Every loaded company with about 75 numbers (stockterminal/screener.py). Filtering, sorting and ranking happen here:
// the rows are instant. The screen lives in the address (screener/state.ts) and is remembered as your last screen.

function usePhone() {
  const q = '(max-width: 639px)'
  const [m, setM] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const f = () => setM(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return m
}

/** The value after it stopped changing for `ms` (the live count waits 150 ms after a keystroke). */
function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = window.setTimeout(() => setD(v), ms)
    return () => window.clearTimeout(t)
  }, [v, ms])
  return d
}

function Ago({ at, live, asOf }: { at: number; live: boolean; asOf?: string | null }) {
  const [, tick] = useState(0)
  useEffect(() => { const i = window.setInterval(() => tick((x) => x + 1), 15000); return () => window.clearInterval(i) }, [])
  if (!live) return asOf ? <span className="text-xs text-muted-foreground">Prices of the {day(asOf, false)} close</span> : null
  if (!at) return null
  const m = Math.floor((Date.now() - at) / 60000)
  return <span className="text-xs text-muted-foreground">{m < 1 ? 'Prices updated just now' : `Prices updated ${m}m ago`}</span>
}

export function ScreenerPage() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const phone = usePhone()
  const { canUsePersonal, openSignInPrompt } = useAuth()
  const { pref, setPref } = useSettings()
  const { data: lists } = useWatchlists()
  const stored = useQuery({ queryKey: ['screener', 'stored'], queryFn: () => api.get<{ rows: Row[]; fields: Field[] }>('/api/screener') })
  const live = useQuery({ queryKey: ['screener', 'live'], queryFn: () => api.get<{ rows: Row[]; fields: Field[] }>('/api/screener?live=1'), enabled: !!stored.data?.rows.length, refetchInterval: 120_000, retry: false })
  const data = live.data ?? stored.data
  const rows = useMemo(() => data?.rows ?? [], [data])
  const fields = useMemo(() => data?.fields ?? [], [data])
  const byKey = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f])), [fields])

  const st = useScreenState()
  const { screen, view, sortKey, sortDir, name, set, savedCols, params } = st
  const saved = useMemo(() => {
    try { return JSON.parse(pref<string>('state', 'scrSaved', '[]')) as Saved[] } catch { return [] }
  }, [pref])

  // the live count: computed 150 ms after the last change (no Run button); the address updates at once
  const capOutliers = pref<boolean>('ui2', 'scr_cap_outliers', false)
  const [selected, setSelected] = useState<string[]>([])
  const toggleSelect = useCallback((t: string) => {
    setSelected((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : prev.length < 5 ? [...prev, t] : prev))
  }, [])
  const counted = useDebounced(screen, 150)
  const hits = useMemo(() => sortRows(filterRows(rows, counted), sortKey, sortDir, byKey, capOutliers), [rows, counted, sortKey, sortDir, byKey, capOutliers])
  const filtered = screen.f.length > 0 || screen.sec.length > 0 || !!screen.ind?.length || !!screen.q
  const activeCount = screen.f.filter(active).length + (screen.sec.length ? 1 : 0) + (screen.ind?.length ? 1 : 0)

  // the columns: the view's (or yours), the filtered-on view = one per filter, and the sorted number always shown
  const cols = useMemo(() => {
    let keys: string[]
    if (view === 'filtered') keys = [...new Set(screen.f.map((c) => c.k))]
    else if (view === 'charts' || view === 'map') keys = []
    else keys = st.customCols ?? VIEW_COLS[view]
    keys = keys.filter((k) => byKey[k])
    if (view !== 'charts' && view !== 'map' && byKey[sortKey] && !keys.includes(sortKey)) keys = [...keys, sortKey]
    // phones: the first filtered number and today's move come right after the ticker (blueprint §6.5)
    if (phone && view !== 'filtered' && view !== 'charts' && view !== 'map') {
      const first = screen.f.find((c) => byKey[c.k])?.k
      keys = [...new Set([...(first ? [first] : []), ...(byKey.change ? ['change'] : []), ...keys])]
    }
    return keys.map((k) => byKey[k])
  }, [view, screen.f, st.customCols, byKey, sortKey, phone])

  /* ---------------- changing the screen */
  const [focusNew, setFocusNew] = useState(-1)
  const label = name || (filtered ? 'Custom screen' : 'All US stocks')
  const writeScreen = (s: Screen, push = false) => set({ screen: s, name: '' }, push) // any edit makes it a custom screen
  const addFilter = (c: Cond) => {
    writeScreen({ ...screen, f: [...screen.f, c] }, true) // new filters go at the end
    setFocusNew(screen.f.length)
    if (view === 'charts') return
  }
  const undoTo = (before: URLSearchParams, what: string) => {
    toast(<>{what} <button type="button" onClick={() => { nav({ search: before.toString() }, { replace: true, preventScrollReset: true }); toast(null) }}>Undo</button></>, 7000)
  }
  const removeFilter = (i: number) => {
    const before = new URLSearchParams(params)
    const fl = byKey[screen.f[i].k]
    writeScreen({ ...screen, f: screen.f.filter((_, j) => j !== i) }, true)
    undoTo(before, `Removed the filter on ${fl?.label ?? screen.f[i].k}.`)
  }
  const reset = () => {
    const before = new URLSearchParams(params)
    set({ screen: EMPTY, name: '', sortKey: 'market_cap', sortDir: 'desc', customCols: null, view: 'general' }, true)
    setPref('state', 'scrCols', '')
    undoTo(before, 'Screen reset: no filters, sorted by market cap.')
  }
  const sortBy = (k: string) => {
    if (k === sortKey) set({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' })
    else set({ sortKey: k, sortDir: k === 'ticker' || k === 'name' || LOW_FIRST(k, byKey[k]) ? 'asc' : 'desc' })
  }
  const setView = (v: View) => set({ view: v, customCols: v === 'filtered' || v === 'charts' || v === 'map' ? null : savedCols(v) }, true)
  const applyPreset = (p: (typeof PRESETS)[number]) => set({ screen: presetScreen(p), name: p[0] }, true)

  // /screener?sort=pe (from search: "p/e"): sorted by that number, cheapest first for a multiple
  useEffect(() => {
    const wanted = params.get('sort')
    if (!wanted || !byKey[wanted]) return
    const p = new URLSearchParams(params)
    p.delete('sort')
    p.set('s', `${wanted}-${LOW_FIRST(wanted, byKey[wanted]) ? 'asc' : 'desc'}`)
    nav({ search: p.toString() }, { replace: true })
  }, [params, byKey, nav])

  /* ---------------- title, scroll restoration */
  const titleText = `Screener${screen.f.filter(active).length ? ' · ' + screen.f.filter((c) => active(c) && byKey[c.k]).slice(0, 3).map((c) => short(c, byKey[c.k])).join(', ') + (screen.f.length > 3 ? ', …' : '') : name ? ' · ' + name : ''}`
  useEffect(() => { document.title = `${titleText} · Tenkra` }, [titleText])
  // Back and reload come back to the same spot: the scroll position rides along in this history entry
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (restored.current || !rows.length) return
    restored.current = true
    const y = (window.history.state as { scrY?: number } | null)?.scrY
    if (y) requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)))
  }, [rows.length])
  useEffect(() => {
    let t = 0
    const on = () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => window.history.replaceState({ ...(window.history.state ?? {}), scrY: window.scrollY }, ''), 120)
    }
    window.addEventListener('scroll', on, { passive: true })
    return () => { window.clearTimeout(t); window.removeEventListener('scroll', on) }
  }, [])

  /* ---------------- open a stock, share, export */
  const open = useCallback((r: Row, _i: number, e: React.MouseEvent | React.KeyboardEvent) => {
    const newTab = 'button' in e ? e.ctrlKey || e.metaKey || e.button === 1 : e.ctrlKey || e.metaKey
    if (newTab) return void window.open(`/stock/${r.ticker}`, '_blank', 'noopener')
    fromList(hits.map((h) => h.ticker), 'Screener', 'Back to screen')
    nav(`/stock/${r.ticker}`)
  }, [hits, nav])
  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      toast('Link copied: it opens this screen with the same filters, columns and sort.')
    } catch {
      toast('Could not copy the link. Copy it from the address bar.')
    }
  }
  const tableCols = view === 'charts' || view === 'map' ? [byKey.change, ...(byKey[sortKey] && sortKey !== 'change' ? [byKey[sortKey]] : [])].filter(Boolean) as Field[] : cols
  const cell = (f: Field, v: unknown) => (f.fmt === 'text' ? String(v ?? '') : !has(v) ? '' : f.fmt === 'pct' ? +(v * 100).toFixed(4) : +v.toFixed(4))
  const head = () => ['Ticker', 'Company', ...tableCols.map((c) => c.label + (c.fmt === 'pct' ? ' (%)' : ''))]
  const copyTable = async () => {
    const ok = await copyRows([head(), ...hits.map((r) => [r.ticker, niceName(r.name), ...tableCols.map((c) => cell(c, r[c.key]))])])
    toast(ok ? `Copied ${hits.length} rows: paste them into a spreadsheet` : 'Could not copy to the clipboard')
  }
  const exportCsv = async () => {
    const q = (v: unknown) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
    const text = [head().map(q).join(','), ...hits.map((r) => [r.ticker, niceName(r.name), ...tableCols.map((c) => cell(c, r[c.key]))].map(q).join(','))].join('\r\n')
    try {
      const fileName = `Screener ${label} ${new Date().toISOString().slice(0, 10)}`
      const j = await downloadExport('/api/export', { kind: 'csv', name: fileName, data: text }, `${fileName}.csv`)
      if (j.downloaded) toast(`Downloaded ${hits.length} rows (${j.filename})`)
      else if (j.path) toast(<>Saved {hits.length} rows: {j.path} <button type="button" onClick={() => void api.post('/api/reveal', { path: j.path }).catch(() => {})}>Show in folder</button></>)
    } catch (e) {
      toast('Could not save: ' + (e instanceof Error ? e.message : 'unknown error'))
    }
  }

  /* ---------------- watchlist, saved screens */
  const [toList, setToList] = useState(false)
  const [newList, setNewList] = useState('')
  const addTo = async (l: Pick<WatchList, 'id' | 'name'>) => {
    setToList(false)
    try {
      const j = await api.post<{ added: number; found: number; lists: WatchList[] }>(`/api/watchlists/${l.id}/import`, { text: hits.slice(0, 100).map((r) => r.ticker).join('\n') })
      qc.setQueryData(['watchlists'], j.lists)
      void qc.invalidateQueries({ queryKey: ['watchlist-rows'] })
      toast(<>{j.added} added to <Link to={`/watchlist/${l.id}`}>{l.name}</Link>{j.found - j.added ? ` (${j.found - j.added} were already on it)` : ''}.</>)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not add them')
    }
  }
  const makeList = async () => {
    const n = newList.trim()
    if (!n) return
    try {
      const j = await api.post<{ id: number }>('/api/watchlists', { name: n })
      await addTo({ id: j.id, name: n })
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not make the list')
    }
  }
  const [saveName, setSaveName] = useState('')
  const saveScreen = () => {
    const n = saveName.trim()
    if (!n) return
    const text = JSON.stringify([...saved.filter((p) => p.name !== n), { name: n, s: screen }])
    if (text.length > 2000) return toast('There is no room for another saved screen. Delete one first.')
    setPref('state', 'scrSaved', text)
    set({ name: n })
    toast(`Saved “${n}”.`)
  }

  /* ---------------- sticky offsets: top bar 56 px, then the results bar, then the table header */
  const barRef = useRef<HTMLDivElement>(null)
  const [barH, setBarH] = useState(48)
  useLayoutEffect(() => {
    const el = barRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBarH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  })
  const [sheet, setSheet] = useState(false)
  const [filtersOpen, setFiltersOpen] = [pref<boolean>('ui2', 'scr_filters_open', true), (v: boolean) => setPref('ui2', 'scr_filters_open', v)]

  if (stored.isLoading) return <TableSkeleton title="Screener" label="Loading companies…" rows={14} />
  if (!rows.length)
    return (
      <Page title="Screener">
        <Card className="p-card text-muted-foreground">{stored.isError ? `Could not load the companies: ${stored.error.message}` : <>No companies in your database yet. Add one with the search box ({MOD} K), or load a first set from <Link to="/" className="font-medium text-primary hover:underline">Home, Get started</Link>.</>}</Card>
      </Page>
    )

  const sectors = [...new Set(rows.map((r) => r.sector || 'Other'))].sort()
  const filterRowsList = (
    <div className="flex flex-col gap-2">
      {screen.f.map((c, i) => byKey[c.k] && (
        <FilterRow key={`${i}-${c.k}`} c={c} fl={byKey[c.k]} rows={rows} screen={screen} index={i} focus={focusNew === i} onRemove={() => removeFilter(i)} onChange={(next) => writeScreen({ ...screen, f: screen.f.map((x, j) => (j === i ? next : x)) })} />
      ))}
      {!screen.f.length && !screen.sec.length && !screen.ind?.length && <p className="text-[13px] text-muted-foreground">No filters yet: every US company is shown. Search above, pick a preset, or try “cheap”, “safe” or “pays dividends”.</p>}
    </div>
  )
  const count = (
    <span className="text-[13px]" role="status" aria-live="polite" aria-atomic="true">
      <b className="num text-[15px]">{hits.length.toLocaleString('en-US')}</b> <span className="text-muted-foreground">of {rows.length.toLocaleString('en-US')} {filtered ? 'match' : 'companies'}</span>
    </span>
  )
  const presetsMenu = <PresetsMenu byKey={byKey} current={name} onPick={applyPreset} />
  const savedMenu = (
    <Popover onOpenChange={(o) => o && setSaveName(name && !PRESETS.some((p) => p[0] === name) ? name : '')}>
      <PopoverTrigger asChild><Button><Bookmark /> <span className="max-sm:sr-only">Saved</span> <ChevronDown className="size-3.5" /></Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1">
        <div className={groupLabel}>Your screens</div>
        {saved.map((p) => (
          <div key={p.name} className="flex items-center">
            <button type="button" className={cn(itemCls, 'flex-1', name === p.name && 'font-semibold')} onClick={() => set({ screen: p.s, name: p.name }, true)}>{p.name}</button>
            <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} onClick={() => { setPref('state', 'scrSaved', JSON.stringify(saved.filter((x) => x.name !== p.name))); if (name === p.name) set({ name: '' }) }}><X /></Button>
          </div>
        ))}
        {!saved.length && <div className="px-2 pb-2 text-[13px] text-muted-foreground">None yet.</div>}
        {filtered && (
          <div className="mt-1 flex gap-1.5 border-t p-1 pt-2">
            <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveScreen()} maxLength={40} placeholder="Save this screen as…" spellCheck={false} className="h-8" />
            <Button disabled={!saveName.trim()} onClick={saveScreen}>Save</Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
  const actions = (
    <div className="flex flex-wrap items-center gap-1.5">
      {presetsMenu}
      {savedMenu}
      <Hint label="Copy a link to this exact screen (filters, view, columns and sort)"><Button onClick={() => void share()}><Link2 /> <span className="max-sm:sr-only">Share link</span></Button></Hint>
      <Hint label="Clear the filters, the sort and the columns (you can undo it)"><Button disabled={!filtered && sortKey === 'market_cap' && sortDir === 'desc' && !st.customCols} onClick={reset}><RotateCcw /> <span className="max-sm:sr-only">Reset</span></Button></Hint>
    </div>
  )

  return (
    <Page title="Screener" actions={<Ago at={live.dataUpdatedAt} live={rows.some((r) => r.live)} asOf={rows.reduce<string | null>((m, r) => (typeof r.as_of === 'string' && (!m || r.as_of > m) ? r.as_of : m), null)} />}>
      <div className="-mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted-foreground">Screen: <b className="text-foreground">{label}</b></span>
        <div className="grow" />
        {actions}
      </div>

      {phone ? (
        /* phones: a summary chip bar + "Edit filters" (full-screen sheet); the count stays pinned under the top bar */
        <div className="sticky top-14 z-20 -mx-4 flex items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur">
          <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <span className="inline-flex h-7 shrink-0 items-center rounded-full border px-2.5 text-xs text-muted-foreground">US stocks</span>
            {screen.sec.length > 0 && <span className="inline-flex h-7 shrink-0 items-center rounded-full border px-2.5 text-xs">{screen.sec.length === 1 ? screen.sec[0] : `${screen.sec.length} sectors`}</span>}
            {!!screen.ind?.length && <button type="button" aria-label={`Remove the industry filter ${screen.ind.join(', ')}`} onClick={() => writeScreen({ ...screen, ind: [] })} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium">{screen.ind.length === 1 ? screen.ind[0] : `${screen.ind.length} industries`} <X className="size-3" /></button>}
            {screen.f.filter((c) => byKey[c.k]).map((c, i) => (
              <button key={i} type="button" onClick={() => setSheet(true)} className={cn('inline-flex h-7 shrink-0 items-center rounded-full border bg-card px-2.5 text-xs font-medium', !active(c) && 'border-dashed text-muted-foreground')}>{short(c, byKey[c.k])}</button>
            ))}
          </div>
          <Button variant="default" className="shrink-0" onClick={() => setSheet(true)}><SlidersHorizontal /> Filters{activeCount ? ` (${activeCount})` : ''}</Button>
        </div>
      ) : (
        <Card className="flex flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)} className="inline-flex items-center gap-1 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronDown className={cn('size-4 transition-transform', !filtersOpen && '-rotate-90')} /> Filters{activeCount ? ` (${activeCount})` : ''}
            </button>
            <FilterSearch fields={fields} onAdd={addFilter} />
            <AddFilter fields={fields} onAdd={addFilter} />
          </div>
          {filtersOpen ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <UniverseChips rows={rows} screen={screen} sectors={sectors} onSectors={(s) => writeScreen({ ...screen, sec: s })} onIndustries={(x) => writeScreen({ ...screen, ind: x })} />
                <Input value={screen.q} onChange={(e) => writeScreen({ ...screen, q: e.target.value })} placeholder="Name, ticker or industry" spellCheck={false} aria-label="Search in the results" className="h-8 w-56" />
              </div>
              {filterRowsList}
            </>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {screen.sec.length > 0 && (
                <button
                  type="button"
                  aria-label={`Remove sector filter ${screen.sec.join(', ')}`}
                  onClick={() => writeScreen({ ...screen, sec: [] })}
                  className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium hover:bg-secondary"
                >
                  {screen.sec.length === 1 ? screen.sec[0] : `${screen.sec.join(', ')}`} <X className="size-3 text-muted-foreground" />
                </button>
              )}
              {!!screen.ind?.length && (
                <button
                  type="button"
                  aria-label={`Remove industry filter ${screen.ind.join(', ')}`}
                  onClick={() => writeScreen({ ...screen, ind: [] })}
                  className="inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs font-medium hover:bg-secondary"
                >
                  {screen.ind.length === 1 ? screen.ind[0] : `${screen.ind.length} industries`} <X className="size-3 text-muted-foreground" />
                </button>
              )}
              {screen.f.filter((c) => byKey[c.k]).map((c, i) => <span key={i} className="inline-flex h-7 items-center rounded-full border bg-card px-2.5 text-xs font-medium">{short(c, byKey[c.k])}</span>)}
            </div>
          )}
        </Card>
      )}

      <Dialog open={sheet} onOpenChange={setSheet}>
        <DialogContent className="top-0 flex h-[100dvh] max-w-none translate-y-0 flex-col gap-3 rounded-none border-0 p-4 sm:top-0" overlayClassName="bg-black/60">
          <div className="flex items-center gap-2">
            <DialogTitle className="text-[17px] font-semibold">Filters</DialogTitle>
            <DialogDescription className="sr-only">Add, change or remove filters; the count updates as you type.</DialogDescription>
            <div className="grow" />
            {count}
            <Button variant="ghost" size="icon" aria-label="Close" onClick={() => setSheet(false)}><X /></Button>
          </div>
          <div className="flex shrink-0"><FilterSearch fields={fields} onAdd={addFilter} autoFocus /></div>
          <div className="flex flex-wrap items-center gap-2">
            <UniverseChips rows={rows} screen={screen} sectors={sectors} onSectors={(s) => writeScreen({ ...screen, sec: s })} onIndustries={(x) => writeScreen({ ...screen, ind: x })} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{filterRowsList}</div>
          <Button variant="default" className="h-11" onClick={() => setSheet(false)}>Show {hits.length.toLocaleString('en-US')} results</Button>
        </DialogContent>
      </Dialog>

      <Card className="min-w-0">
        <div ref={barRef} className={cn('sticky z-20 flex flex-wrap items-center gap-1.5 rounded-t-xl border-b bg-card/95 px-3 py-2 backdrop-blur', phone ? 'top-[104px]' : 'top-14')}>
          {!phone && count}
          <div role="tablist" aria-label="Views" className="flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none] max-sm:order-last max-sm:w-full [&::-webkit-scrollbar]:hidden">
            {VIEWS.map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} className={cn('h-8 shrink-0 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', view === k && 'bg-secondary text-foreground')}>
                {l}{k === 'filtered' ? ` (${new Set(screen.f.map((c) => c.k)).size})` : ''}
              </button>
            ))}
          </div>
          {phone && count}
          <div className="grow" />
          {view !== 'charts' && view !== 'filtered' && view !== 'map' && (
            <>
              <Hint label="Mark negative or extreme valuation multiples (>150x, PEG >15) as NM and sort them last">
                <Button size="sm" variant={capOutliers ? 'default' : 'outline'} aria-pressed={capOutliers} onClick={() => setPref('ui2', 'scr_cap_outliers', !capOutliers)} className="max-sm:hidden">
                  NM cap
                </Button>
              </Hint>
              <ColumnPicker fields={fields} cols={st.customCols ?? VIEW_COLS[view]} viewLabel={VIEWS.find(([k]) => k === view)![1]} custom={!!st.customCols} onChange={(c) => set({ customCols: c })} onReset={() => set({ customCols: null })} />
            </>
          )}
          <Hint label="Copy the results to paste into a spreadsheet"><Button size="icon" aria-label="Copy" disabled={!hits.length} onClick={() => void copyTable()}><Copy /></Button></Hint>
          <Hint label="Download the results as a spreadsheet (CSV)"><Button size="icon" aria-label="Download CSV" disabled={!hits.length} onClick={() => void exportCsv()}><Download /></Button></Hint>
          {!phone && <Hint label="Open Compare with the first 10 results, in the order shown"><Button aria-label="Compare" disabled={!hits.length} onClick={() => nav(compareHref(hits.slice(0, 10).map((r) => r.ticker)))}><ChartLine /> <span className="max-2xl:hidden">Compare</span></Button></Hint>}
          <Popover open={toList} onOpenChange={(o) => { if (o && !canUsePersonal) { openSignInPrompt('Sign in with Google to add screener results to your watchlists.'); return } setToList(o); if (o) setNewList(name) }}>
            <Hint label="Put the results on one of your watchlists"><PopoverAnchor asChild><Button size={phone ? 'icon' : 'default'} aria-label="Add to watchlist" disabled={!hits.length} onClick={() => (canUsePersonal ? setToList(true) : openSignInPrompt('Sign in with Google to add screener results to your watchlists.'))}><Star /> {!phone && <span className="max-2xl:hidden">Watchlist</span>}</Button></PopoverAnchor></Hint>
            <PopoverContent align="end" className="w-72 p-1">
              <div className={groupLabel}>Add {hits.length > 100 ? 'the first 100' : `all ${hits.length}`} results to</div>
              {(lists ?? []).map((l) => (
                <button key={l.id} type="button" className={itemCls} onClick={() => void addTo(l)}><span className="flex-1 truncate">{l.name}</span><span className="num text-xs text-muted-foreground">{l.tickers.length}</span></button>
              ))}
              <div className="mt-1 flex gap-1.5 border-t p-1 pt-2">
                <Input value={newList} onChange={(e) => setNewList(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void makeList()} maxLength={60} placeholder="Or a new list: name" spellCheck={false} className="h-8" />
                <Button disabled={!newList.trim()} onClick={() => void makeList()}>Make</Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        {selected.length > 0 && view !== 'charts' && view !== 'map' && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-panel/70 px-3 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">{selected.length}/5 selected:</span>
            {selected.map((tk) => (
              <span key={tk} className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 font-semibold">
                {tk}
                <button type="button" aria-label={`Remove ${tk}`} onClick={() => toggleSelect(tk)} className="text-muted-foreground hover:text-foreground">
                  <X className="size-3" />
                </button>
              </span>
            ))}
            <div className="grow" />
            <Button size="sm" variant="default" className="h-7" onClick={() => nav(compareHref(selected))}>
              <ChartLine className="size-3.5" /> Compare selected ({selected.length})
            </Button>
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setSelected([])}>Clear</Button>
          </div>
        )}
        <h2 className="sr-only">Companies that pass the filters</h2>
        {!hits.length ? (
          <div className="px-4 py-10 text-center text-[13px] text-muted-foreground">No company matches all filters. Loosen or remove one of them, or <button type="button" className="font-medium text-primary hover:underline" onClick={reset}>reset the screen</button>.</div>
        ) : view === 'charts' ? (
          <ChartsView rows={hits} sortField={byKey[sortKey]} onOpen={open} />
        ) : view === 'map' ? (
          <ScreenerMapView rows={hits} phone={phone} onOpen={(ticker) => { fromList(hits.map((h) => h.ticker), 'Screener', 'Back to screen'); nav(`/stock/${ticker}`) }} />
        ) : view === 'filtered' && !cols.length ? (
          <div className="px-4 py-10 text-center text-[13px] text-muted-foreground">Add a filter: this view shows one column for each.</div>
        ) : (
          <ResultsTable rows={hits} cols={cols} sortKey={sortKey} sortDir={sortDir} onSort={sortBy} onOpen={open} phone={phone} stickTop={(phone ? 104 : 56) + barH} capOutliers={capOutliers} selected={selected} onToggleSelect={toggleSelect} />
        )}
      </Card>
      <p className="text-xs text-muted-foreground">A company without a value for a filtered number (for example free cash flow for a bank) is left out by that filter. P/E is empty when earnings are negative. ⚠ marks numbers that cannot be right (they are left out and sort last). Prices are live during market hours, otherwise the last close; growth and margins use the last 12 months.</p>
    </Page>
  )
}

/** Presets, searchable ("divid" finds the dividend ones), each with a one-line "?" explainer. */
function PresetsMenu({ byKey, current, onPick }: { byKey: Record<string, Field>; current: string; onPick: (p: (typeof PRESETS)[number]) => void }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = PRESETS.filter((p) => words.every((w) => `${p[0]} ${p[1]} ${p[2].map((c) => byKey[c[0]]?.label ?? c[0]).join(' ')}`.toLowerCase().includes(w)))
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
      <PopoverTrigger asChild><Button>Presets <ChevronDown className="size-3.5" /></Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && shown[0] && (onPick(shown[0]), setOpen(false))} placeholder="Search presets (“divid”, “growth”)" spellCheck={false} aria-label="Search presets" className="mb-1 h-8" />
        <div className="max-h-[380px] overflow-y-auto">
          {shown.map((p) => (
            <div key={p[0]} className="flex items-center">
              <button type="button" className={cn(itemCls, 'flex-1', current === p[0] && 'font-semibold')} onClick={() => { onPick(p); setOpen(false) }}>
                {p[0]}
              </button>
              <Hint label={<span className="block max-w-64">{p[1]} <span className="opacity-70">({p[2].map((c) => (byKey[c[0]] ? short({ k: c[0], op: c[1], a: c[2], b: c[3] ?? null }, byKey[c[0]]) : c[0])).join(', ')})</span></span>}>
                <button type="button" aria-label={`What “${p[0]}” means: ${p[1]}`} className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">?</button>
              </Hint>
            </div>
          ))}
          {!shown.length && <div className="px-2 py-4 text-center text-[13px] text-muted-foreground">No preset with that name</div>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
