import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Clock, Download, Keyboard, Moon, Palette, Rows3, Shapes, SlidersHorizontal, Sun, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import type { SearchHit } from '@/lib/api'
import { isCloudMode, useAbout } from '@/lib/about'
import { ETF_RISK_TIP, etfRisk } from '@/lib/etfrisk'
import { NAV, NAV_FOOT, SEARCH_PAGES } from '@/lib/nav'
import { useSettings } from '@/lib/settings'
import { MOD, cn } from '@/lib/utils'
import { SETTING_INDEX } from '@/pages/Settings'
import { Logo } from '@/components/app/Logo'
import { sectorPath } from '@/components/app/IndustryRank'
import { openShortcuts } from '@/components/app/Sidebar'
import { useRecent } from '@/lib/recent'

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

type Scope = 'all' | 'stocks' | 'etfs' | 'pages' | 'settings' | 'actions'
const SCOPES: [Scope, string][] = [
  ['all', 'All'],
  ['stocks', 'Stocks'],
  ['etfs', 'ETFs'],
  ['pages', 'Pages'],
  ['settings', 'Settings'],
  ['actions', 'Actions'],
]
// a typed prefix narrows one search ("etf: dividend", "> dark")
const PREFIX: [RegExp, Scope][] = [
  [/^etfs?:\s*/i, 'etfs'],
  [/^stocks?:\s*/i, 'stocks'],
  [/^pages?:\s*/i, 'pages'],
  [/^settings?:\s*/i, 'settings'],
  [/^>\s*/, 'actions'],
]

// the pages of a company or a fund (Tab or Shift+Enter on a ticker); the same order as the page's own tab row
const STOCK_TABS: [string, string][] = [
  ['overview', 'Overview'],
  ['financials', 'Financials'],
  ['segments', 'Segments'],
  ['ratios', 'Ratios'],
  ['valuation', 'Valuation'],
  ['estimates', 'Estimates'],
  ['earnings', 'Earnings'],
  ['dividends', 'Dividends'],
  ['ownership', 'Ownership'],
]
const ETF_TABS: [string, string][] = [
  ['overview', 'Overview'],
  ['holdings', 'Holdings'],
]

/** The matched part in bold ("<b>App</b>le"); a typo match ("nvidea") shows the name as it is. */
function Mark({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <b className="font-semibold text-foreground">{text.slice(i, i + q.length)}</b>
      {text.slice(i + q.length)}
    </>
  )
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border bg-card px-1 font-sans text-[11px] text-muted-foreground">{children}</kbd>
}

type Action = { id: string; label: string; icon: LucideIcon; words: string; run: () => void; state?: string }
type Sub = { t: string; name: string; kind: 'stock' | 'etf' }

/**
 * One search for everything (blueprint §2.3): companies and ETFs, pages, settings and quick actions. Opens with
 * Ctrl+K or "/", always on the "All" scope. Tab (or Shift+Enter) on a company lists its pages; Ctrl+Enter opens in a
 * new tab.
 */
export function SearchPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const { settings: st, update } = useSettings()
  const [raw, setRaw] = useState('')
  const [scopePick, setScopePick] = useState<Scope>('all')
  const [sub, setSub] = useState<Sub | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // a typed prefix wins over the chips for this one search
  const pre = PREFIX.find(([re]) => re.test(raw))
  const scope: Scope = pre ? pre[1] : scopePick
  const text = pre ? raw.replace(pre[0], '') : raw
  const q = useDebounced(text.trim(), 120)
  const wantsCompanies = !sub && (scope === 'all' || scope === 'stocks' || scope === 'etfs')
  const { data: allHits = [], isPlaceholderData, isPending, isError } = useQuery({
    queryKey: ['find', q],
    queryFn: () => api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(q)}&limit=${scope === 'all' ? 8 : 16}`),
    enabled: open && wantsCompanies,
    placeholderData: keepPreviousData,
  })
  const hits = !wantsCompanies ? [] : allHits.filter((h) => (scope === 'etfs' ? h.etf : scope === 'stocks' ? !h.etf : true)).slice(0, 8)
  // The results belong to the text in the box only once the (debounced) search for that exact text is back.
  // Until then they are the previous search's, and Enter must never open one of those (typing "coca" + Enter
  // used to open Microsoft from the search before).
  const fresh = !wantsCompanies || (!isPending && !isPlaceholderData && q === text.trim())
  const [selected, setSelected] = useState('')
  const pendingEnter = useRef(false)
  const moved = useRef(false) // the user picked a row with the arrow keys or the mouse

  // A fresh, empty box on the "All" scope every time the search opens (never a scope left over from last time).
  useEffect(() => {
    setRaw('')
    setScopePick('all')
    setSub(null)
    pendingEnter.current = false
    moved.current = false
  }, [open])

  const low = text.trim().toLowerCase()
  const about = useAbout()
  const isCloud = isCloudMode(about.data)
  const allPages = [...NAV, ...NAV_FOOT.filter((n) => !n.admin || !isCloud), ...SEARCH_PAGES]
  const showPages = !sub && (scope === 'all' || scope === 'pages')
  const pages = !showPages ? [] : low ? allPages.filter((n) => `${n.label} ${n.words ?? ''}`.toLowerCase().includes(low)) : scope === 'pages' ? allPages : NAV.filter((n) => !n.sub).slice(0, 6)
  const groupNames = useQuery({ queryKey: ['sector-names'], queryFn: () => api.get<{ sector: string; industry: string | null; n: number }[]>('/api/sectors/names'), enabled: open, staleTime: 600_000, retry: false })
  const groups = showPages && low.length >= 3 ? (Array.isArray(groupNames.data) ? groupNames.data : []).filter((g) => (g.industry ?? g.sector).toLowerCase().includes(low)).slice(0, 4) : []
  const showSettings = !sub && (scope === 'all' || scope === 'settings')
  const settingsHits = !showSettings ? [] : (scope === 'settings' && !low) || low.length >= 2 ? SETTING_INDEX.filter((s) => (!isCloud || !s.localOnly) && (isCloud || !s.cloudOnly) && s.text.toLowerCase().includes(low)).slice(0, scope === 'settings' ? 12 : 5) : []
  const recent = useRecent()
  // a number ("p/e", "dividend yield", "roic"): the Screener sorted by it
  const fieldList = useQuery({ queryKey: ['screener-fields'], queryFn: () => api.get<{ key: string; label: string; group: string; tip: string }[]>('/api/screener/fields'), enabled: open, staleTime: Infinity, retry: false })
  const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9%]/g, '')
  const numbers = showPages && low.length >= 2
    ? (Array.isArray(fieldList.data) ? fieldList.data : [])
        .filter((f) => squash(f.label).includes(squash(low)) || (low.length >= 3 && squash(f.key).includes(squash(low))) || (squash(low).length >= 2 && squash(low.replace(/ ratio$/, '')) === squash(f.label.replace(/ ratio$/i, ''))))
        .sort((a, b) => Number(squash(b.label).startsWith(squash(low))) - Number(squash(a.label).startsWith(squash(low))))
        .slice(0, 3)
    : []

  // quick actions: they change a setting and keep the search open (Enter toggles)
  const dark = st.theme === 'dark' || (st.theme === 'system' && document.documentElement.dataset.theme === 'dark')
  const ACTIONS: Action[] = [
    { id: 'density', label: st.density === 'compact' ? 'Switch to Comfortable density' : 'Switch to Compact density', icon: Rows3, words: 'density compact comfortable rows table size dense', state: st.density === 'compact' ? 'Compact' : 'Comfortable', run: () => update({ density: st.density === 'compact' ? 'comfortable' : 'compact' }) },
    { id: 'theme', label: dark ? 'Switch to light theme' : 'Switch to dark theme', icon: dark ? Sun : Moon, words: 'theme dark light mode night', state: dark ? 'Dark' : 'Light', run: () => update({ theme: dark ? 'light' : 'dark' }) },
    { id: 'palette', label: st.palette === 'colorblind' ? 'Use standard green / red colours' : 'Use colour-blind safe colours (blue / orange)', icon: Palette, words: 'colour color blind colorblind palette green red blue orange', state: st.palette === 'colorblind' ? 'Colour-blind safe' : 'Standard', run: () => update({ palette: st.palette === 'colorblind' ? 'standard' : 'colorblind' }) },
    { id: 'keys', label: 'Keyboard shortcuts', icon: Keyboard, words: 'keys keyboard shortcuts help hotkeys', run: () => { onOpenChange(false); window.setTimeout(openShortcuts, 50) } },
  ]
  const showActions = !sub && (scope === 'all' || scope === 'actions')
  const actions = !showActions ? [] : low ? ACTIONS.filter((a) => `${a.label} ${a.words}`.toLowerCase().includes(low)) : scope === 'actions' ? ACTIONS : []

  // the pages of one company (after Tab / Shift+Enter on it)
  const subTabs = sub ? (sub.kind === 'etf' ? ETF_TABS : STOCK_TABS).filter(([k, l]) => !low || k.startsWith(low) || l.toLowerCase().includes(low)) : []

  const go = (to: string, newTab = false) => {
    pendingEnter.current = false
    if (newTab) return void window.open(to, '_blank', 'noopener')
    onOpenChange(false)
    navigate(to)
  }
  const hitPath = (h: SearchHit) => (h.loaded ? `/${h.etf ? 'etf' : 'stock'}/${h.ticker}` : `/load/${h.ticker}`)
  const openHit = (h: SearchHit, newTab = false) => go(hitPath(h), newTab)
  // A word ("dividend", "dark", "pe ratio") that names a page or a setting shows those first, above companies
  // that merely contain the word and are not even in the app; a loaded company still comes first, and so does a
  // ticker that is not in the app unless it is also a number ("roic": the Screener sorted by ROIC, not an unknown ETF).
  const top = hits[0]
  const wordFirst = low.length >= 3 && pages.length + groups.length + settingsHits.length + numbers.length + actions.length > 0 && !(top && (top.loaded || (top.ticker.toLowerCase() === low && !numbers.length)))
  const firstWord = numbers.length && !pages.length ? `n-${numbers[0].key}` : pages.length ? `p-${pages[0].to}` : groups.length ? `g-${groups[0].sector}|${groups[0].industry ?? ''}` : settingsHits.length ? `s-${settingsHits[0].id}` : actions.length ? `a-${actions[0].id}` : ''
  const showRecent = !sub && !low && (scope === 'all' || scope === 'stocks' || scope === 'etfs')
  const recentRows = showRecent ? recent.filter((r) => scope === 'all' || (scope === 'etfs') === (r.kind === 'etf')).slice(0, 5) : []
  const first = sub ? (subTabs.length ? `x-${subTabs[0][0]}` : '') : recentRows.length ? `r-${recentRows[0].t}` : wordFirst ? firstWord : fresh && hits.length ? `t-${hits[0].ticker}` : firstWord

  // The first result is highlighted as soon as the results are current, so Enter opens it without the arrow keys.
  useEffect(() => {
    setSelected(first)
  }, [first])
  // Enter pressed while the search was still running: act on it as soon as the results arrive.
  useEffect(() => {
    if (fresh && pendingEnter.current) {
      pendingEnter.current = false
      if (hits.length && !wordFirst) openHit(hits[0])
      else if (numbers.length && !pages.length) go(`/screener?sort=${numbers[0].key}`)
      else if (pages.length) go(pages[0].to)
      else if (groups.length) go(sectorPath(groups[0].sector, groups[0].industry))
      else if (settingsHits.length) go(`/settings?find=${settingsHits[0].id}`)
      else if (hits.length) openHit(hits[0])
    }
  })

  /** What the highlighted row is, for Tab / Ctrl+Enter and the key hints. */
  const selectedSub = (): Sub | null => {
    if (selected.startsWith('t-')) {
      const h = hits.find((x) => `t-${x.ticker}` === selected)
      return h && h.loaded ? { t: h.ticker, name: h.name, kind: h.etf ? 'etf' : 'stock' } : null
    }
    if (selected.startsWith('r-')) {
      const r = recentRows.find((x) => `r-${x.t}` === selected)
      return r ? { t: r.t, name: r.name, kind: r.kind } : null
    }
    return null
  }
  const selectedPath = (): string | null => {
    if (sub && selected.startsWith('x-')) return `/${sub.kind}/${sub.t}/${selected.slice(2)}`
    const s = selectedSub()
    if (s) return `/${s.kind}/${s.t}`
    if (selected.startsWith('p-')) return selected.slice(2)
    return null
  }
  const enterSub = (s: Sub) => {
    setSub(s)
    setRaw('')
    moved.current = false
    inputRef.current?.focus()
  }

  const kind = sub ? 'sub' : selected.startsWith('t-') || selected.startsWith('r-') ? 'ticker' : selected.startsWith('a-') ? 'action' : selected ? 'page' : ''
  const hints: [ReactNode, string][] =
    kind === 'ticker'
      ? [[<Kbd key="e">↵</Kbd>, 'Open'], [<Kbd key="t">Tab</Kbd>, 'Pages'], [<Fragment key="n"><Kbd>{MOD}</Kbd><Kbd>↵</Kbd></Fragment>, 'New tab']]
      : kind === 'action'
        ? [[<Kbd key="e">↵</Kbd>, 'Toggle']]
        : kind === 'sub'
          ? [[<Kbd key="e">↵</Kbd>, 'Open'], [<Kbd key="b">⌫</Kbd>, 'Back to results']]
          : kind === 'page'
            ? [[<Kbd key="e">↵</Kbd>, 'Open']]
            : []

  const tickerRow = (key: string, t: string, name: string, etf: boolean | undefined, loaded: boolean, onSelect: () => void, icon?: ReactNode) => {
    const risk = etf ? etfRisk(name) : null
    return (
      <CommandItem key={key} value={key} onSelect={onSelect}>
        {icon ?? (loaded ? <Logo t={t} size={20} keep /> : <span aria-hidden className="size-5 shrink-0" />)}
        <span className="num inline-flex h-6 min-w-12 items-center justify-center rounded bg-secondary px-1.5 text-xs font-semibold text-foreground">
          <Mark text={t} q={low.toUpperCase() === t.slice(0, low.length).toUpperCase() ? low : ''} />
        </span>
        <span className="min-w-0 flex-1 truncate text-foreground/90">
          <Mark text={name} q={low} />
        </span>
        {risk && (
          <span title={ETF_RISK_TIP[risk]} className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[10.5px] font-semibold text-amber-700 dark:text-amber-400">
            {risk}
          </span>
        )}
        {etf ? <span className="rounded bg-secondary px-1.5 py-px text-[10.5px] font-medium text-muted-foreground">ETF</span> : loaded ? <span className="text-[10.5px] text-muted-foreground max-sm:hidden">Stock</span> : null}
        {!loaded && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Download className="size-3.5" />
            Add
          </span>
        )}
        {loaded && selected === key && (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground max-sm:hidden">
            <Kbd>Tab</Kbd> pages
          </span>
        )}
      </CommandItem>
    )
  }

  const companyGroup = hits.length > 0 && (fresh || !text.trim()) && (
    <CommandGroup heading={low ? 'Companies and ETFs' : 'Companies and ETFs in the app'}>
      {hits.map((h) => tickerRow(`t-${h.ticker}`, h.ticker, h.name, h.etf, h.loaded, () => openHit(h)))}
    </CommandGroup>
  )

  const chip = 'inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        overlayClassName="backdrop-blur-[2px]"
        className="flex max-w-2xl flex-col max-sm:top-0 max-sm:h-[100dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">Search companies, ETFs, pages and settings</DialogDescription>
        <Command
          shouldFilter={false}
          loop
          value={selected}
          onValueChange={setSelected}
          className="max-sm:flex-1"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moved.current = true
            // Tab or Shift+Enter on a company: its pages
            if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && e.shiftKey)) {
              const s = !sub && selectedSub()
              if (s) {
                e.preventDefault()
                e.stopPropagation()
                enterSub(s)
                return
              }
              if (e.key === 'Tab') e.preventDefault() // stay in the search box
            }
            // Backspace in an empty box: back from a company's pages to the results
            if (e.key === 'Backspace' && sub && !raw) {
              e.preventDefault()
              setSub(null)
              return
            }
            // Ctrl / Cmd + Enter: a new browser tab
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              const to = selectedPath()
              if (to) {
                e.preventDefault()
                e.stopPropagation()
                go(to, true)
              }
              return
            }
            // Results still being fetched for what was just typed: wait for them instead of opening an old one.
            if (e.key === 'Enter' && !fresh && text.trim() && !moved.current && !sub) {
              e.preventDefault()
              e.stopPropagation()
              pendingEnter.current = true
            }
          }}
        >
          {/* phones have no Esc key: a 44 px close button next to the search box */}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Close search"
            className="absolute top-0 right-0 z-10 flex size-12 items-center justify-center text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
          >
            <X className="size-5" />
          </button>
          <CommandInput
            ref={inputRef}
            className="max-sm:pr-10"
            value={raw}
            onValueChange={(v) => {
              moved.current = false
              setRaw(v)
            }}
            placeholder={sub ? `Pages of ${sub.t}: type to filter (Overview, Financials, Estimates…)` : 'Search companies, ETFs, pages and settings'}
          />
          {/* scope chips (always "All" when the search opens) and the two quick toggles */}
          <div className="flex items-center gap-1.5 overflow-x-auto border-b px-3 py-2 [scrollbar-width:none]">
            {sub ? (
              <button type="button" onClick={() => setSub(null)} className={cn(chip, 'gap-1 border-primary/40 text-primary')}>
                <ChevronLeft className="size-3.5" />
                {sub.t} · {sub.name}
              </button>
            ) : (
              SCOPES.map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={scope === k}
                  onClick={() => {
                    setScopePick(k)
                    if (pre) setRaw(text)
                    inputRef.current?.focus()
                  }}
                  className={cn(chip, scope === k ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground')}
                >
                  {l}
                </button>
              ))
            )}
            <div className="grow" />
            <button
              type="button"
              onClick={() => update({ density: st.density === 'compact' ? 'comfortable' : 'compact' })}
              title="Density (D)"
              className={cn(chip, 'shrink-0 gap-1 text-muted-foreground hover:bg-secondary hover:text-foreground')}
            >
              <Rows3 className="size-3.5" />
              {st.density === 'compact' ? 'Compact' : 'Comfortable'}
            </button>
            <button
              type="button"
              onClick={() => update({ theme: dark ? 'light' : 'dark' })}
              title="Theme (T)"
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              className={cn(chip, 'shrink-0 px-2 text-muted-foreground hover:bg-secondary hover:text-foreground')}
            >
              {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
          </div>
          <CommandList>
            {isError ? (
              <CommandEmpty>Search could not reach the server. Try again.</CommandEmpty>
            ) : fresh ? (
              <CommandEmpty>
                <div className="flex flex-col items-center gap-2 px-4">
                  <span>
                    Nothing found for <b className="text-foreground">"{text.trim()}"</b>
                    {scope !== 'all' ? ` in ${SCOPES.find(([k]) => k === scope)?.[1]}` : ''}.
                  </span>
                  {scope !== 'all' ? (
                    <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => { setScopePick('all'); setRaw(text) }}>
                      Search everything instead
                    </button>
                  ) : (
                    <span className="text-xs">Check the spelling, or try a ticker (NVDA) or a word like "dividend".</span>
                  )}
                </div>
              </CommandEmpty>
            ) : (
              <CommandEmpty>Searching…</CommandEmpty>
            )}
            {sub && subTabs.length > 0 && (
              <CommandGroup heading={`${sub.t} · ${sub.name}`}>
                {subTabs.map(([k, l]) => (
                  <CommandItem key={k} value={`x-${k}`} onSelect={() => go(`/${sub.kind}/${sub.t}/${k}`)}>
                    <ChevronRight />
                    <span className="flex-1">
                      <Mark text={l} q={low} />
                    </span>
                    <span className="text-xs text-muted-foreground">{sub.t}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {recentRows.length > 0 && (
              <CommandGroup heading="Recently viewed">
                {recentRows.map((r) => tickerRow(`r-${r.t}`, r.t, r.name, r.kind === 'etf', true, () => go(`/${r.kind}/${r.t}`), <Logo t={r.t} size={20} keep fallback={<Clock />} />))}
              </CommandGroup>
            )}
            {!wordFirst && companyGroup}
            {numbers.length > 0 && (
              <CommandGroup heading="Numbers">
                {numbers.map((f) => (
                  <CommandItem key={f.key} value={`n-${f.key}`} onSelect={() => go(`/screener?sort=${f.key}`)}>
                    <ArrowDownWideNarrow />
                    <span className="min-w-0 flex-1 truncate">
                      <Mark text={f.label} q={low} />: every company, sorted
                    </span>
                    <span className="text-xs text-muted-foreground">Screener · {f.group}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {pages.length > 0 && (
              <CommandGroup heading="Pages">
                {pages.map((p) => (
                  <CommandItem key={p.to} value={`p-${p.to}`} onSelect={() => go(p.to)}>
                    <p.icon />
                    <span className="flex-1">
                      <Mark text={p.label} q={low} />
                    </span>
                    <span className="text-[10.5px] text-muted-foreground">Page</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {groups.length > 0 && (
              <CommandGroup heading="Sectors and industries">
                {groups.map((g) => (
                  <CommandItem key={`${g.sector}|${g.industry ?? ''}`} value={`g-${g.sector}|${g.industry ?? ''}`} onSelect={() => go(sectorPath(g.sector, g.industry))}>
                    <Shapes />
                    <span className="min-w-0 flex-1 truncate">
                      <Mark text={g.industry ?? g.sector} q={low} />
                    </span>
                    <span className="text-xs text-muted-foreground">{g.industry ? `Industry in ${g.sector}` : 'Sector'} · {g.n}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {settingsHits.length > 0 && (
              <CommandGroup heading="Settings">
                {settingsHits.map((s) => (
                  <CommandItem key={s.id} value={`s-${s.id}`} onSelect={() => go(`/settings?find=${s.id}`)}>
                    <SlidersHorizontal />
                    <span className="flex-1">
                      <Mark text={s.name} q={low} />
                    </span>
                    <span className="text-xs text-muted-foreground">{s.section}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {actions.length > 0 && (
              <CommandGroup heading="Actions">
                {actions.map((a) => (
                  <CommandItem key={a.id} value={`a-${a.id}`} onSelect={a.run}>
                    <a.icon />
                    <span className="flex-1">
                      <Mark text={a.label} q={low} />
                    </span>
                    {a.state && <span className="text-xs text-muted-foreground">Now: {a.state}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {wordFirst && companyGroup}
          </CommandList>
          {/* key hints that follow the highlighted row */}
          <div className="flex h-9 shrink-0 items-center gap-3 border-t bg-panel px-3 text-[11px] text-muted-foreground max-md:hidden" aria-hidden>
            {hints.map(([k, l]) => (
              <span key={l} className="inline-flex items-center gap-1">
                {k}
                {l}
              </span>
            ))}
            <span className="inline-flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              Move
            </span>
            <div className="grow" />
            <span className="inline-flex items-center gap-1 max-sm:hidden">
              <Kbd>etf:</Kbd>
              <Kbd>&gt;</Kbd>
              narrow
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Esc</Kbd>
              Close
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
