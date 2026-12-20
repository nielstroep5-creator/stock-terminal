import { Bell, Briefcase, CalendarDays, ChartLine, HandCoins, HeartPulse, Home, LayoutGrid, Layers, ListFilter, Receipt, Shapes, Star } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export type NavGroup = 'home' | 'markets' | 'research' | 'mine'
export type NavItem = {
  to: string
  label: string
  icon: LucideIcon
  /** other paths that light up this item */
  also?: string[]
  /** shown indented under the item above */
  sub?: boolean
  /** more words the search finds it by */
  words?: string
  /** the sidebar group it is shown in (blueprint §2.1) */
  group?: NavGroup
  /** a personal page: needs sign-in on the website */
  personal?: boolean
  /** only for admins on the website (always shown in local mode) */
  admin?: boolean
}

export const GROUP_LABEL: Record<NavGroup, string> = { home: '', markets: 'Markets', research: 'Research', mine: 'My Tenkra' }

// The main pages, in the order of the sidebar (grouped). Also offered in the search palette.
export const NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: Home, group: 'home', words: 'markets overview indexes movers' },
  { to: '/heatmap', label: 'Heatmap', icon: LayoutGrid, group: 'markets', words: 'heat map treemap market map s&p 500 nasdaq 100 sectors movers today performance' },
  { to: '/sectors', label: 'Sectors & industries', icon: Shapes, group: 'markets', words: 'sector industry industries median margins valuation rank peers groups' },
  { to: '/earnings', label: 'Earnings calendar', icon: CalendarDays, group: 'markets', words: 'earnings calendar results dates surprises beat miss estimates reporting' },
  { to: '/dividends', label: 'Dividend calendar', icon: HandCoins, group: 'markets', words: 'dividend calendar ex-dividend pay date yield income payout upcoming' },
  // the Screener is also the list of all companies (the old Companies page)
  { to: '/screener', label: 'Screener', icon: ListFilter, group: 'research', also: ['/load', '/companies'], words: 'find filter screen all companies p/e pe ratio valuation cheap dividend yield growth margin roic return export' },
  { to: '/compare', label: 'Compare', icon: ChartLine, group: 'research', words: 'chart side by side companies metrics revenue growth versus vs' },
  { to: '/etfs', label: 'ETFs', icon: Layers, group: 'research', also: ['/etf'], words: 'funds index trackers etf holdings expense ratio' },
  { to: '/watchlist', label: 'Watchlist', icon: Star, group: 'mine', personal: true, words: 'favourites favorites lists follow' },
  { to: '/portfolio', label: 'Portfolio', icon: Briefcase, group: 'mine', personal: true, words: 'holdings positions trades buys sells broker import csv degiro trading 212 dividends received allocation' },
  { to: '/tax', label: 'Tax', icon: Receipt, group: 'mine', sub: true, personal: true, words: 'box 3 tax return 1 january wealth' },
  { to: '/alerts/list', label: 'Alerts', icon: Bell, group: 'mine', personal: true, also: ['/alerts'], words: 'notifications bell' },
]

// Shown at the bottom of the sidebar, under Settings.
export const NAV_FOOT: NavItem[] = [
  { to: '/data-health', label: 'Data health', icon: HeartPulse, admin: true, words: 'data quality checks warnings missing numbers' },
]

// Pages that are not in the sidebar but that the search palette finds.
export const SEARCH_PAGES: NavItem[] = [
  { to: '/alerts/rules', label: 'Alert rules and price limits', icon: Bell, words: 'price limit quiet hours phone ntfy daily move' },
]

export function isActive(item: NavItem, pathname: string) {
  if (item.to === '/') return pathname === '/'
  return [item.to, ...(item.also ?? [])].some((p) => pathname === p || pathname.startsWith(p + '/'))
}
