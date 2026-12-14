import { useCallback, useEffect, useMemo } from 'react'
import { useSettings } from '@/lib/settings'

// Home is a list of blocks you choose, in your order and size. Kept as one text in the settings file
// (pref ui2.home_layout); empty = the standard Home, so nothing changes until you customize it.
export type Size = 's' | 'm' | 'l' | 'xl'
export type Block =
  | { id: string; kind: 'recent' | 'markets' | 'week' | 'movers' | 'links' | 'portfolio' | 'coming' | 'alerts' | 'heatmap' | 'sectors' | 'earnings'; size: Size }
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
  { kind: 'markets', title: 'Markets', text: 'S&P 500, Nasdaq 100, Dow and Russell 2000 today', size: 'xl' },
  { kind: 'heatmap', title: 'Heatmap', text: 'The S&P 500 as a map: today, this week or this month', size: 'l' },
  { kind: 'sectors', title: 'Sectors', text: 'Every sector over 1 day, 1 week and 1 month', size: 's' },
  { kind: 'earnings', title: 'Earnings this week', text: 'Companies reporting in the coming 7 days', size: 's' },
  { kind: 'recent', title: 'Recently viewed', text: 'The stocks and ETFs you opened last', size: 'xl' },
  { kind: 'week', title: 'Your week', text: 'Portfolio, coming dates and alerts in one column', size: 's' },
  { kind: 'portfolio', title: 'Portfolio', text: 'Total value, today and in total', size: 's' },
  { kind: 'coming', title: 'Coming up', text: 'Earnings and dividend dates, the coming 30 days', size: 's' },
  { kind: 'alerts', title: 'Alerts', text: 'The latest alerts', size: 's' },
  { kind: 'movers', title: 'Biggest moves', text: 'Top gainers and losers (large and mid caps by default)', size: 'xl' },
  { kind: 'links', title: 'Shortcuts', text: 'Screener, ETFs, Watchlist and Compare', size: 'xl' },
]
export const TITLE: Record<Kind, string> = { ...Object.fromEntries(FIXED.map((f) => [f.kind, f.title])), watchlist: 'Watchlist', ticker: 'Stock or ETF', chart: 'Compare chart' } as Record<Kind, string>

let seq = 0
export const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`

/** The standard Home (blueprint §6.1): indexes first, then the market map, sectors, your list, the week's earnings and movers.
 *  A Home you customized keeps its own blocks; the new ones are in "Add". */
export const DEFAULT_LAYOUT: Block[] = [
  { id: 'recent', kind: 'recent', size: 'xl' },
  { id: 'markets', kind: 'markets', size: 'xl' },
  { id: 'heatmap', kind: 'heatmap', size: 'l' },
  { id: 'sectors', kind: 'sectors', size: 's' },
  { id: 'watchlist', kind: 'watchlist', size: 'l' },
  { id: 'earnings', kind: 'earnings', size: 's' },
  { id: 'movers', kind: 'movers', size: 'l' },
  { id: 'week', kind: 'week', size: 's' },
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

/** Version 2 (Wave 2 markets) added the heatmap, sectors and earnings blocks to the standard Home. */
const LAYOUT_VERSION = 2

/** A Home customized before version 2 gets the new blocks once, right after the Markets block (or first),
 *  keeping everything else as it was; removing them later sticks (the version is remembered in ui2.home_layout_v). */
export function migrateLayout(blocks: Block[]): Block[] {
  const add: Block[] = (['heatmap', 'sectors', 'earnings'] as const)
    .filter((k) => !blocks.some((b) => b.kind === k))
    .map((k) => ({ id: blocks.some((b) => b.id === k) ? newId() : k, kind: k, size: k === 'heatmap' ? 'l' : 's' }))
  if (!add.length) return blocks
  const at = blocks.findIndex((b) => b.kind === 'markets') + 1
  return [...blocks.slice(0, at), ...add, ...blocks.slice(at)]
}

/** The Home layout and the ways to change it. */
export function useHomeLayout() {
  const { pref, setPref } = useSettings()
  const text = pref('ui2', 'home_layout', '')
  const custom = useMemo(() => parseLayout(text), [text])
  const blocks = custom ?? DEFAULT_LAYOUT
  const save = useCallback((next: Block[]) => setPref('ui2', 'home_layout', JSON.stringify(next)), [setPref])
  const version = pref('ui2', 'home_layout_v', 1)
  useEffect(() => {
    if (version >= LAYOUT_VERSION) return
    if (custom) {
      const next = migrateLayout(custom)
      if (next !== custom) save(next)
    }
    setPref('ui2', 'home_layout_v', LAYOUT_VERSION)
  }, [version, custom, save, setPref])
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
