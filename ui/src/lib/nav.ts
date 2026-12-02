import { Bell, Briefcase, CalendarDays, ChartLine, HeartPulse, Home, Layers, ListFilter, Receipt, Shapes, Star } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export type NavItem = { to: string; label: string; icon: LucideIcon; /** other paths that light up this item */ also?: string[]; /** shown indented under the item above */ sub?: boolean; /** more words the search finds it by */ words?: string }

// The main pages, in the order of the sidebar. Also offered in the search palette.
export const NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/portfolio', label: 'Portfolio', icon: Briefcase, words: 'holdings positions trades buys sells broker import csv degiro trading 212 dividends received allocation' },
  { to: '/tax', label: 'Tax', icon: Receipt, sub: true, words: 'box 3 tax return 1 january wealth' },
  { to: '/watchlist', label: 'Watchlist', icon: Star, words: 'favourites favorites lists follow' },
  { to: '/earnings', label: 'Earnings', icon: CalendarDays, sub: true, words: 'earnings calendar results dates surprises beat miss estimates reporting' },
  // the Screener is also the list of all companies (the old Companies page)
  { to: '/screener', label: 'Screener', icon: ListFilter, also: ['/stock', '/load', '/companies'], words: 'find filter screen all companies p/e pe ratio valuation cheap dividend yield growth margin roic return export' },
  { to: '/sectors', label: 'Sectors', icon: Shapes, sub: true, words: 'sector industry industries median margins valuation rank peers groups' },
  { to: '/data-health', label: 'Data health', icon: HeartPulse, sub: true, words: 'data quality checks warnings missing numbers' },
  { to: '/etfs', label: 'ETFs', icon: Layers, also: ['/etf'], words: 'funds index trackers etf holdings expense ratio' },
  { to: '/compare', label: 'Compare', icon: ChartLine, words: 'chart side by side companies metrics revenue growth versus vs' },
]

// Pages that are not in the sidebar but that the search palette finds (the bell in the top bar opens Alerts).
export const SEARCH_PAGES: NavItem[] = [
  { to: '/alerts/list', label: 'Alerts', icon: Bell, words: 'notifications bell' },
  { to: '/alerts/rules', label: 'Alert rules and price limits', icon: Bell, words: 'price limit quiet hours phone ntfy daily move' },
]

export function isActive(item: NavItem, pathname: string) {
  if (item.to === '/') return pathname === '/'
  return [item.to, ...(item.also ?? [])].some((p) => pathname === p || pathname.startsWith(p + '/'))
}
