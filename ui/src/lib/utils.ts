import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Keyboard on clickable table rows (Screener, Watchlist): put `tabIndex={0}` on each row and this on the
 *  <tbody>. Up / down move between rows, Enter opens the row (its click). */
/** onFocus of a <tbody> with focusable rows: the table is one Tab stop (the row last used), arrows move inside.
 *  Without it every row was a Tab stop (100 in the Screener). */
export function rowFocus(e: React.FocusEvent<HTMLTableSectionElement>) {
  const row = (e.target as HTMLElement).closest('tr')
  if (!row || row.parentElement !== e.currentTarget) return
  for (const r of Array.from(e.currentTarget.children) as HTMLElement[]) if (r.hasAttribute('tabindex')) r.tabIndex = r === row ? 0 : -1
}

export function rowKeys(e: React.KeyboardEvent<HTMLTableSectionElement>, open?: (row: HTMLTableRowElement) => void) {
  const row = (e.target as HTMLElement).closest('tr')
  if (!row || row.parentElement !== e.currentTarget) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    // skip rows that are not stops (the growth / margin lines under a Financials row)
    let next = (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null
    while (next && !next.hasAttribute('tabindex')) next = (e.key === 'ArrowDown' ? next.nextElementSibling : next.previousElementSibling) as HTMLElement | null
    if (next) {
      e.preventDefault()
      next.focus()
    }
  } else if (e.key === 'Enter' && e.target === row) {
    e.preventDefault()
    if (open) open(row)
    else row.click()
  }
}

/** A Mac (keyboard shortcuts read ⌘ and ⌥ there instead of Ctrl and Alt). */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
export const MOD = isMac ? '⌘' : 'Ctrl'
export const ALT = isMac ? '⌥' : 'Alt'

/** Copy a table to the clipboard as tab-separated text, which pastes into Excel, Numbers or Google Sheets as cells.
 *  Falls back to the old copy command where the window does not allow the clipboard API. */
export async function copyRows(rows: (string | number | null | undefined)[][]): Promise<boolean> {
  const text = rows.map((r) => r.map((v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}
