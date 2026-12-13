// The list a company was opened from (Screener, Watchlist, a sector), so its page can offer previous / next
// (arrows and the [ ] keys, blueprint §2.2). Kept in memory for this visit only: it is where you came from, not a
// setting, so it is not saved anywhere.
export type ListItem = { t: string; kind: 'stock' | 'etf' }
type List = { items: ListItem[]; label: string; from: string; back?: string }

let current: List | null = null

/** Call when a row of a list opens a company. back: wording for the way back ("Back to screen"); the list's
 *  address (with the screen in it) is where that link goes. */
export function fromList(items: (ListItem | string)[], label: string, back?: string) {
  current = {
    back,
    items: items.map((x) => (typeof x === 'string' ? { t: x, kind: 'stock' as const } : x)),
    label,
    from: window.location.pathname + window.location.search,
  }
}

export const itemPath = (x: ListItem) => `/${x.kind}/${x.t}`

/** Where this company sits in the list it was opened from, or null when it was not opened from one. */
export function listPosition(t: string) {
  if (!current) return null
  const i = current.items.findIndex((x) => x.t === t)
  if (i < 0) return null
  const items = current.items
  return { i, n: items.length, label: current.label, from: current.from, back: current.back, prev: i > 0 ? items[i - 1] : null, next: i < items.length - 1 ? items[i + 1] : null }
}
