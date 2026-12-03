import { useCallback, useMemo } from 'react'
import { useSettings } from '@/lib/settings'

// Home is a list of blocks you choose, in your order and size. Kept as one text in the settings file
// (pref ui2.home_layout); empty = the standard Home, so nothing changes until you customize it.
export type Size = 's' | 'm' | 'l' | 'xl'
export type Block =
  | { id: string; kind: 'recent' | 'markets' | 'week' | 'movers' | 'links' | 'portfolio' | 'coming' | 'alerts'; size: Size }
  | { id: string; kind: 'watchlist'; size: Size; list?: number }
  | { id: string; kind: 'ticker'; size: Size; t: string; name?: string; etf?: boolean; r?: '1D' | '5D' | '1M' | '6M' | 'YTD' | '1Y' | '5Y' }
  | { id: string; kind: 'chart'; size: Size; name: string; q: string }
export type Kind = Block['kind']

export const SIZES: { value: Size; label: string; hint: string }[] = [
  { value: 's', label: 'S', hint: 'A third of the width' },
  { value: 'm', label: 'M', hint: 'Half the width' },
  { value: 'l', label: 'L', hint: 'Two thirds of the width' },
  { value: 'xl', label: 'Full', hint: 'The whole width' },
]
/** Wide window: the chosen size on a 12-column grid. Narrow window: a third and a half become half, then everything full. */
export const SIZE_CLS: Record<Size, string> = {
  s: 'lg:col-span-6 xl:col-span-4',
  m: 'lg:col-span-6',
  l: 'lg:col-span-12 xl:col-span-8',
  xl: 'lg:col-span-12',
}

/** The blocks you can add from the list (the ones that need a choice, a watchlist, a stock or a chart, come with it). */
export const FIXED: { kind: Exclude<Kind, 'watchlist' | 'ticker' | 'chart'>; title: string; text: string; size: Size }[] = [
  { kind: 'markets', title: 'Markets', text: 'S&P 500, Nasdaq 100 and Dow today', size: 'xl' },
  { kind: 'recent', title: 'Recently viewed', text: 'The stocks and ETFs you opened last', size: 'xl' },
  { kind: 'week', title: 'Your week', text: 'Portfolio, coming dates and alerts in one column', size: 's' },
  { kind: 'portfolio', title: 'Portfolio', text: 'Total value, today and in total', size: 's' },
  { kind: 'coming', title: 'Coming up', text: 'Earnings and dividend dates, the coming 30 days', size: 's' },
  { kind: 'alerts', title: 'Alerts', text: 'The latest alerts', size: 's' },
  { kind: 'movers', title: 'Biggest moves', text: 'Top gainers and losers of all companies', size: 'xl' },
  { kind: 'links', title: 'Shortcuts', text: 'Screener, ETFs, Watchlist and Compare', size: 'xl' },
]
export const TITLE: Record<Kind, string> = { ...Object.fromEntries(FIXED.map((f) => [f.kind, f.title])), watchlist: 'Watchlist', ticker: 'Stock or ETF', chart: 'Compare chart' } as Record<Kind, string>

let seq = 0
export const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`

/** The standard Home: what everybody had before Home could be changed. */
export const DEFAULT_LAYOUT: Block[] = [
  { id: 'recent', kind: 'recent', size: 'xl' },
  { id: 'markets', kind: 'markets', size: 'xl' },
  { id: 'watchlist', kind: 'watchlist', size: 'l' },
  { id: 'week', kind: 'week', size: 's' },
  { id: 'movers', kind: 'movers', size: 'xl' },
  { id: 'links', kind: 'links', size: 'xl' },
]

const SIZE_OK = new Set<string>(['s', 'm', 'l', 'xl'])
const KIND_OK = new Set<string>([...FIXED.map((f) => f.kind), 'watchlist', 'ticker', 'chart'])
/** Read the saved text; anything that doesn't look like a block is skipped (an older or newer app may have written it). */
export function parseLayout(text: string): Block[] | null {
  if (!text) return null
  try {
    const raw = JSON.parse(text)
    if (!Array.isArray(raw)) return null
    const seen = new Set<string>()
    return raw.filter((b) => {
      const ok = b && typeof b.id === 'string' && !seen.has(b.id) && KIND_OK.has(b.kind) && SIZE_OK.has(b.size)
        && (b.kind !== 'ticker' || typeof b.t === 'string') && (b.kind !== 'chart' || (typeof b.name === 'string' && typeof b.q === 'string'))
      if (ok) seen.add(b.id) // two blocks with one id (a file edited by hand) would mix up moving and removing
      return ok
    }) as Block[]
  } catch {
    return null
  }
}

/** The Home layout and the ways to change it. */
export function useHomeLayout() {
  const { pref, setPref } = useSettings()
  const text = pref('ui2', 'home_layout', '')
  const custom = useMemo(() => parseLayout(text), [text])
  const blocks = custom ?? DEFAULT_LAYOUT
  const save = useCallback((next: Block[]) => setPref('ui2', 'home_layout', JSON.stringify(next)), [setPref])
  return {
    blocks,
    custom: !!custom,
    save,
    reset: () => setPref('ui2', 'home_layout', ''),
    add: (b: Block) => save([...blocks, b]),
    remove: (id: string) => save(blocks.filter((b) => b.id !== id)),
    patch: (id: string, changes: Partial<Block>) => save(blocks.map((b) => (b.id === id ? ({ ...b, ...changes } as Block) : b))),
    move: (from: number, to: number) => {
      if (to < 0 || to >= blocks.length || from === to) return
      const next = [...blocks]
      const [b] = next.splice(from, 1)
      next.splice(to, 0, b)
      save(next)
    },
    hasTicker: (t: string) => blocks.some((b) => b.kind === 'ticker' && b.t === t),
    hasChart: (name: string) => blocks.some((b) => b.kind === 'chart' && b.name === name),
  }
}
