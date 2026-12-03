import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Bookmark, Check, LayoutGrid, Plus, Search, Star } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { useWatchlists } from '@/components/app/WatchStar'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import type { SearchHit } from '@/lib/api'
import { niceName } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { FIXED, newId } from './layout'
import type { Block } from './layout'

const head = 'flex items-center gap-1.5 px-1 pt-3 pb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'
const row = 'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary disabled:pointer-events-none'

function Item({ title, text, on, onClick, icon }: { title: React.ReactNode; text?: string; on?: boolean; onClick: () => void; icon?: React.ReactNode }) {
  return (
    <button type="button" className={row} onClick={onClick} disabled={on} aria-disabled={on}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        {text && <span className="block truncate text-xs text-muted-foreground">{text}</span>}
      </span>
      {on ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5" /> On Home</span> : <Plus className="size-4 text-muted-foreground" />}
    </button>
  )
}

/** Everything you can put on Home: the standard blocks, any watchlist, any stock or ETF, any saved Compare chart. */
export function AddBlock({ open, onClose, blocks, onAdd }: { open: boolean; onClose: () => void; blocks: Block[]; onAdd: (b: Block) => void }) {
  const { settings } = useSettings()
  const { data: lists } = useWatchlists()
  const [q, setQ] = useState('')
  const hits = useQuery({ queryKey: ['find', q], queryFn: () => api.get<SearchHit[]>(`/api/find?q=${encodeURIComponent(q)}&limit=6`), enabled: q.trim().length > 0, placeholderData: keepPreviousData })
  const charts = settings.prefs.charts && typeof settings.prefs.charts === 'object' ? (settings.prefs.charts as Record<string, string>) : {}
  const has = (f: (b: Block) => boolean) => blocks.some(f)
  const add = (b: Block) => onAdd(b)
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { onClose(); setQ('') } }}>
      <DialogContent className="top-[8vh] flex max-h-[84vh] max-w-lg flex-col p-0">
        <div className="border-b px-5 pt-4 pb-3">
          <DialogTitle className="text-base font-semibold">Add to Home</DialogTitle>
          <DialogDescription className="text-[13px] text-muted-foreground">Pick as many as you like: each goes to the end of Home. You can move and resize them afterwards.</DialogDescription>
        </div>
        <div className="overflow-y-auto px-4 pb-4">
          <div className={head}><Search className="size-3.5" /> A stock or ETF</div>
          <div className="relative px-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ticker or name, e.g. NVDA or SPY" aria-label="Find a stock or ETF" spellCheck={false} autoComplete="off" className="pl-8" />
          </div>
          {q.trim() && (hits.data ?? []).filter((h) => h.loaded).map((h) => (
            <Item
              key={h.ticker} icon={<Logo t={h.ticker} size={18} keep />} title={<><b>{h.ticker}</b> <span className="font-normal text-muted-foreground">{niceName(h.name)}</span></>}
              text={h.etf ? 'ETF' : undefined}
              on={has((b) => b.kind === 'ticker' && b.t === h.ticker)}
              onClick={() => add({ id: newId(), kind: 'ticker', size: 's', t: h.ticker, name: h.name, etf: !!h.etf })}
            />
          ))}
          {q.trim() && hits.data && !hits.data.some((h) => h.loaded) && <p className="px-2 py-1 text-[13px] text-muted-foreground">Nothing in the app with that name. Load a company or ETF first with the search at the top.</p>}

          <div className={head}><Star className="size-3.5" /> Watchlists</div>
          {!lists?.length && <p className="px-2 py-1 text-[13px] text-muted-foreground">No watchlists yet. Star a stock (☆) to start one.</p>}
          {(lists ?? []).map((l) => (
            <Item key={l.id} title={l.name} text={`${l.tickers.length} ${l.tickers.length === 1 ? 'stock' : 'stocks'}`} on={has((b) => b.kind === 'watchlist' && b.list === l.id)} onClick={() => add({ id: newId(), kind: 'watchlist', size: 'l', list: l.id })} />
          ))}

          <div className={head}><Bookmark className="size-3.5" /> Saved Compare charts</div>
          {!Object.keys(charts).length && <p className="px-2 py-1 text-[13px] text-muted-foreground">No saved charts yet. Make one in <Link to="/compare" className="font-medium text-primary hover:underline" onClick={onClose}>Compare</Link> and use "Save chart".</p>}
          {Object.keys(charts).sort((a, b) => a.localeCompare(b)).map((n) => (
            <Item key={n} title={n} on={has((b) => b.kind === 'chart' && b.name === n)} onClick={() => add({ id: newId(), kind: 'chart', size: 'm', name: n, q: charts[n] })} />
          ))}

          <div className={head}><LayoutGrid className="size-3.5" /> Standard blocks</div>
          {FIXED.map((f) => (
            <Item key={f.kind} title={f.title} text={f.text} on={has((b) => b.kind === f.kind)} onClick={() => add({ id: newId(), kind: f.kind, size: f.size })} />
          ))}
          <div className={cn('px-2 pt-2 text-xs text-muted-foreground')}>Tip: "Add to Home" on a stock or ETF page, and the pin in Compare's saved charts, do the same.</div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-3">
          <span className="mr-auto text-xs text-muted-foreground">{blocks.length} {blocks.length === 1 ? 'block' : 'blocks'} on Home</span>
          <Button variant="default" onClick={() => { onClose(); setQ('') }}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
