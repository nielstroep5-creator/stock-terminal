import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDownWideNarrow, Clock, Download, Layers, Shapes, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import type { SearchHit } from '@/lib/api'
import { isCloudMode, useAbout } from '@/lib/about'
import { NAV, SEARCH_PAGES } from '@/lib/nav'
import { SETTING_INDEX } from '@/pages/Settings'
import { Logo } from '@/components/app/Logo'
import { sectorPath } from '@/components/app/IndustryRank'
import { useRecent } from '@/lib/recent'

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

/** One search for everything: companies and ETFs, pages, and settings. Opens with Ctrl+K or "/". */
export function SearchPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 120)
  const { data: hits = [], isPlaceholderData, isPending, isError } = useQuery({
    queryKey: ['find', q],
    queryFn: () => api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(q)}&limit=8`),
    enabled: open,
    placeholderData: keepPreviousData,
  })
  // The results belong to the text in the box only once the (debounced) search for that exact text is back.
  // Until then they are the previous search's, and Enter must never open one of those (typing "coca" + Enter
  // used to open Microsoft from the search before).
  const fresh = !isPending && !isPlaceholderData && q === text.trim()
  const [selected, setSelected] = useState('')
  const pendingEnter = useRef(false)
  const moved = useRef(false) // the user picked a row with the arrow keys or the mouse

  // A fresh, empty box every time the search opens.
  useEffect(() => {
    setText('')
    pendingEnter.current = false
    moved.current = false
  }, [open])

  const low = text.trim().toLowerCase()
  const pages = low ? [...NAV, ...SEARCH_PAGES].filter((n) => `${n.label} ${n.words ?? ''}`.toLowerCase().includes(low)) : NAV
  const groupNames = useQuery({ queryKey: ['sector-names'], queryFn: () => api.get<{ sector: string; industry: string | null; n: number }[]>('/api/sectors/names'), enabled: open, staleTime: 600_000, retry: false })
  const groups = low.length >= 3 ? (groupNames.data ?? []).filter((g) => (g.industry ?? g.sector).toLowerCase().includes(low)).slice(0, 4) : []
  const about = useAbout()
  const isCloud = isCloudMode(about.data)
  const settings = low.length >= 2 ? SETTING_INDEX.filter((s) => (!isCloud || !s.localOnly) && (isCloud || !s.cloudOnly) && s.text.toLowerCase().includes(low)).slice(0, 5) : []
  const recent = useRecent()
  // a number ("p/e", "dividend yield", "roic"): the Screener sorted by it
  const fieldList = useQuery({ queryKey: ['screener-fields'], queryFn: () => api.get<{ key: string; label: string; group: string; tip: string }[]>('/api/screener/fields'), enabled: open, staleTime: Infinity, retry: false })
  const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9%]/g, '')
  const numbers = low.length >= 2
    ? (fieldList.data ?? [])
        .filter((f) => squash(f.label).includes(squash(low)) || (low.length >= 3 && squash(f.key).includes(squash(low))) || (squash(low).length >= 2 && squash(low.replace(/ ratio$/, '')) === squash(f.label.replace(/ ratio$/i, ''))))
        .sort((a, b) => Number(squash(b.label).startsWith(squash(low))) - Number(squash(a.label).startsWith(squash(low))))
        .slice(0, 3)
    : []
  const go = (to: string) => {
    pendingEnter.current = false
    onOpenChange(false)
    navigate(to)
  }
  const openHit = (h: SearchHit) => go(h.loaded ? `/${h.etf ? 'etf' : 'stock'}/${h.ticker}` : `/load/${h.ticker}`)
  // A word ("dividend", "dark", "pe ratio") that names a page or a setting shows those first, above companies
  // that merely contain the word and are not even in the app; a loaded company still comes first, and so does a
  // ticker that is not in the app unless it is also a number ("roic": the Screener sorted by ROIC, not an unknown ETF).
  const top = hits[0]
  const wordFirst = low.length >= 3 && pages.length + groups.length + settings.length + numbers.length > 0 && !(top && (top.loaded || (top.ticker.toLowerCase() === low && !numbers.length)))
  const firstWord = numbers.length && !pages.length ? `n-${numbers[0].key}` : pages.length ? `p-${pages[0].to}` : groups.length ? `g-${groups[0].sector}|${groups[0].industry ?? ''}` : settings.length ? `s-${settings[0].id}` : ''
  const first = !low && recent.length ? `r-${recent[0].t}` : wordFirst ? firstWord : fresh && hits.length ? `t-${hits[0].ticker}` : firstWord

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
      else if (settings.length) go(`/settings?find=${settings[0].id}`)
      else if (hits.length) openHit(hits[0])
    }
  })

  const companyGroup = hits.length > 0 && (fresh || !text.trim()) && (
              <CommandGroup heading={low ? 'Companies and ETFs' : 'Companies and ETFs in the app'}>
                {hits.map((h) => (
                  <CommandItem
                    key={h.ticker}
                    value={`t-${h.ticker}`}
                    onSelect={() => openHit(h)}
                  >
                    {h.loaded ? <Logo t={h.ticker} size={20} keep /> : <span aria-hidden className="size-5 shrink-0" />}
                    <span className="num inline-flex h-6 min-w-12 items-center justify-center rounded bg-secondary px-1.5 text-xs font-semibold">
                      {h.ticker}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{h.name}</span>
                    {h.etf && <Layers aria-label="ETF" />}
                    {!h.loaded && (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <Download className="size-3.5" />
                        Add
                      </span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">Search companies, ETFs, pages and settings</DialogDescription>
        <Command
          shouldFilter={false}
          loop
          value={selected}
          onValueChange={setSelected}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moved.current = true
            // Results still being fetched for what was just typed: wait for them instead of opening an old one.
            if (e.key === 'Enter' && !fresh && text.trim() && !moved.current) {
              e.preventDefault()
              e.stopPropagation()
              pendingEnter.current = true
            }
          }}
        >
          <CommandInput
            value={text}
            onValueChange={(v) => {
              moved.current = false
              setText(v)
            }} placeholder="Search companies, ETFs, pages and settings" />
          <CommandList>
            {isError ? (
              <CommandEmpty>Search could not reach the server — try again.</CommandEmpty>
            ) : fresh ? (
              <CommandEmpty>Nothing found for "{text}".</CommandEmpty>
            ) : (
              <CommandEmpty>Searching…</CommandEmpty>
            )}
            {!low && recent.length > 0 && (
              <CommandGroup heading="Recently viewed">
                {recent.slice(0, 5).map((r) => (
                  <CommandItem key={r.t} value={`r-${r.t}`} onSelect={() => go(`/${r.kind}/${r.t}`)}>
                    <Logo t={r.t} size={20} keep fallback={<Clock />} />
                    <span className="num inline-flex h-6 min-w-12 items-center justify-center rounded bg-secondary px-1.5 text-xs font-semibold">{r.t}</span>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    {r.kind === 'etf' && <Layers aria-label="ETF" />}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {!wordFirst && companyGroup}
            {numbers.length > 0 && (
              <CommandGroup heading="Numbers">
                {numbers.map((f) => (
                  <CommandItem key={f.key} value={`n-${f.key}`} onSelect={() => go(`/screener?sort=${f.key}`)}>
                    <ArrowDownWideNarrow />
                    <span className="min-w-0 flex-1 truncate">{f.label}: every company, sorted</span>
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
                    {p.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {groups.length > 0 && (
              <CommandGroup heading="Sectors and industries">
                {groups.map((g) => (
                  <CommandItem key={`${g.sector}|${g.industry ?? ''}`} value={`g-${g.sector}|${g.industry ?? ''}`} onSelect={() => go(sectorPath(g.sector, g.industry))}>
                    <Shapes />
                    <span className="min-w-0 flex-1 truncate">{g.industry ?? g.sector}</span>
                    <span className="text-xs text-muted-foreground">{g.industry ? `industry in ${g.sector}` : 'sector'} · {g.n}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {settings.length > 0 && (
              <CommandGroup heading="Settings">
                {settings.map((s) => (
                  <CommandItem key={s.id} value={`s-${s.id}`} onSelect={() => go(`/settings?find=${s.id}`)}>
                    <SlidersHorizontal />
                    {s.name}
                    <span className="text-xs text-muted-foreground">{s.section}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {wordFirst && companyGroup}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
