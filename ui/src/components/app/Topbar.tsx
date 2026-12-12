import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, LogOut, Menu, Monitor, Moon, Search, SlidersHorizontal, Sparkles, Sun, X } from 'lucide-react'
import { ALT, MOD, cn } from '@/lib/utils'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { AlertMenu } from '@/components/app/AlertMenu'
import { Freshness } from '@/components/app/Freshness'
import { MarketStatus } from '@/components/app/MarketStatus'
import { GoogleMark } from '@/components/app/SignInCard'

// [keys, what, one-key shortcut (off with Settings > Display > One-key shortcuts)]
const KEYS: [string[], string, boolean?][] = [
  [[MOD, 'K'], 'Search companies, ETFs, pages and settings'],
  [['/'], 'Search too', true],
  [['Tab'], 'In search: the pages of the highlighted company (Shift+Enter too)'],
  [[MOD, 'Enter'], 'In search: open in a new tab'],
  [[ALT, '←'], 'Back (the mouse back button works too)'],
  [[ALT, '→'], 'Forward'],
  [['1', '…', '9'], 'Open the first, second, … tab of a page (a stock\'s Overview, Financials, …)', true],
  [['[', ']'], 'Previous / next company of the list you opened it from', true],
  [['J', 'K'], 'Next and previous row of a table (Enter opens it)', true],
  [['G', 'H'], 'Go Home (G then S: Screener, G then W: Watchlist)', true],
  [['T'], 'Switch light / dark theme', true],
  [['D'], 'Switch Comfortable / Compact density', true],
  [['F'], 'Full-screen chart (Compare)', true],
  [['Esc'], 'Close a menu, a dialog or full screen'],
  [['?'], 'Show this list', true],
]

const NEXT_THEME: Record<Settings['theme'], Settings['theme']> = { light: 'dark', dark: 'system', system: 'light' }
const THEME_LABEL: Record<Settings['theme'], string> = {
  light: 'Light theme. Click for dark',
  dark: 'Dark theme. Click to follow your computer',
  system: 'Theme follows your computer. Click for light',
}

/** Where we are in this window's history, so Back and Forward can be greyed out at the ends. */
function useHistoryEnds() {
  const location = useLocation()
  const type = useNavigationType()
  const idx = (window.history.state?.idx as number | undefined) ?? 0
  const max = useRef(idx)
  if (type === 'PUSH' || idx > max.current) max.current = idx
  void location
  return { canBack: idx > 0, canForward: idx < max.current }
}

function AccountMenu() {
  const { isCloud, user, aiQuota, oauthEnabled, signIn, logout, openSignInPrompt } = useAuth()
  const [open, setOpen] = useState(false)
  const aiStatus = useQuery({
    queryKey: ['ai', 'status'],
    queryFn: () => api.get<{ connected?: boolean }>('/api/ai/status'),
    enabled: isCloud && !!user && !!aiQuota,
    staleTime: 60_000,
    retry: false,
  })
  const aiEnabled = !!aiStatus.data?.connected
  if (!isCloud) return null
  if (!user) {
    return (
      <Button
        type="button"
        size="sm"
        variant="default"
        onClick={() => (oauthEnabled ? signIn() : openSignInPrompt())}
        className="ml-1 h-10 gap-1.5 px-3 text-[13px] md:h-7 md:px-2.5 md:text-xs"
      >
        <GoogleMark className="size-3.5 rounded-full bg-white p-0.5" />
        <span>Sign in</span>
      </Button>
    )
  }
  const initials = (user.name || user.email || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || '?'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Account menu (${user.name})`}
          className="ml-1 flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-accent text-xs font-semibold text-accent-foreground outline-none transition-colors hover:border-ring focus-visible:ring-2 focus-visible:ring-ring md:size-8"
        >
          {user.avatar_url ? (
            <img src={user.avatar_url} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
          ) : (
            initials
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <div className="border-b px-3.5 py-3">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13.5px] font-semibold">{user.name}</span>
            {user.role === 'admin' && (
              <span className="rounded bg-accent px-1.5 py-px text-[10.5px] font-semibold text-accent-foreground">Admin</span>
            )}
          </div>
          <div className="truncate text-xs text-muted-foreground">{user.email}</div>
          {aiQuota && aiEnabled && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Sparkles className="size-3.5 text-primary" />
              <span className="num">{aiQuota.remaining} of {aiQuota.limit} AI overviews left today</span>
            </div>
          )}
        </div>
        <div className="flex flex-col p-1.5">
          <Link
            to="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary"
          >
            <SlidersHorizontal className="size-4 text-muted-foreground" />
            Settings
          </Link>
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              void logout()
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-down outline-none hover:bg-secondary focus-visible:bg-secondary"
          >
            <LogOut className="size-4" />
            Sign out
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function Topbar({ onSearch, onMenu }: { onSearch: () => void; onMenu?: () => void }) {
  const navigate = useNavigate()
  const { settings, update } = useSettings()
  const { canBack, canForward } = useHistoryEnds()
  const ThemeIcon = settings.theme === 'light' ? Sun : settings.theme === 'dark' ? Moon : Monitor

  const [keysOpen, setKeysOpen] = useState(false)
  const ends = useRef({ canBack, canForward })
  ends.current = { canBack, canForward }
  // the latest settings for the key handler (it is added once)
  const live = useRef({ settings, update })
  live.current = { settings, update }
  const gPressed = useRef(0)

  useEffect(() => {
    const open = () => setKeysOpen(true)
    window.addEventListener('tenkra:shortcuts', open)
    return () => window.removeEventListener('tenkra:shortcuts', open)
  }, [])

  useEffect(() => {
    const back = () => ends.current.canBack && navigate(-1)
    const fwd = () => ends.current.canForward && navigate(1)
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
      const { settings: st, update: up } = live.current
      // one-key shortcuts: never while typing, never with Ctrl / Alt / Cmd, never with a dialog open, and off
      // altogether when the setting says so (WCAG 2.1.4, speech input)
      const oneKey = st.single_keys && !typing && !e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector('[role="dialog"]')
      if (oneKey && gPressed.current && Date.now() - gPressed.current < 1200 && /^[hsw]$/i.test(e.key)) {
        gPressed.current = 0
        e.preventDefault()
        navigate({ h: '/', s: '/screener', w: '/watchlist' }[e.key.toLowerCase() as 'h' | 's' | 'w'])
        return
      }
      gPressed.current = 0
      if (oneKey && (e.key === 'g' || e.key === 'G') && !e.shiftKey) {
        gPressed.current = Date.now()
        return
      }
      if (oneKey && (e.key === 't' || e.key === 'T') && !e.shiftKey) {
        e.preventDefault()
        const dark = st.theme === 'dark' || (st.theme === 'system' && document.documentElement.dataset.theme === 'dark')
        up({ theme: dark ? 'light' : 'dark' })
        return
      }
      if (oneKey && (e.key === 'd' || e.key === 'D') && !e.shiftKey) {
        e.preventDefault()
        up({ density: st.density === 'compact' ? 'comfortable' : 'compact' })
        return
      }
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing && st.single_keys)) {
        e.preventDefault()
        onSearch()
      } else if (e.key === '?' && !typing && st.single_keys) {
        e.preventDefault()
        setKeysOpen((o) => !o)
      } else if (oneKey && /^[1-9]$/.test(e.key)) {
        // the n-th tab of the page's tab row (a stock: 1 Overview, 2 Financials, ...)
        // only a real tab row (TabLinks): Home's recently viewed and the Sectors path are lists of links too
        const tab = document.querySelector('main nav[data-tabs]')?.querySelectorAll<HTMLAnchorElement>('a[href]')[+e.key - 1]
        if (tab) {
          e.preventDefault()
          tab.click()
        }
      } else if (oneKey && (e.key === 'j' || e.key === 'k')) {
        // the next / previous row of the page's table; Enter opens it
        const here = el?.closest('tr')
        const rows = [...document.querySelectorAll<HTMLElement>('main tbody tr[tabindex]')]
        const i = here ? rows.indexOf(here) : -1
        const next = i < 0 ? rows[0] : rows[e.key === 'j' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1)]
        if (next) {
          e.preventDefault()
          next.focus()
          next.scrollIntoView({ block: 'nearest' })
        }
      } else if (e.altKey && !typing && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        // not while typing: on a Mac, Option+arrow moves the cursor one word (it used to leave the page)
        e.preventDefault()
        if (e.key === 'ArrowLeft') back()
        else fwd()
      }
    }
    // mouse side buttons (3 = back, 4 = forward); the browser's own handling is blocked so a click never moves twice
    const onUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      if (e.button === 3) back()
      else fwd()
    }
    const onDown = (e: MouseEvent) => (e.button === 3 || e.button === 4) && e.preventDefault()
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('mousedown', onDown)
    }
  }, [onSearch, navigate])

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b bg-background/90 px-3 backdrop-blur sm:px-6">
      {onMenu && (
        <Button variant="ghost" size="icon" aria-label="Open navigation menu" className="size-10 lg:hidden" onClick={onMenu}>
          <Menu />
        </Button>
      )}
      <Hint label="Back (Alt + ←)">
        <Button variant="ghost" size="icon" aria-label="Back" className="max-sm:hidden" disabled={!canBack} onClick={() => navigate(-1)}>
          <ChevronLeft />
        </Button>
      </Hint>
      <Hint label="Forward (Alt + →)">
        <Button variant="ghost" size="icon" aria-label="Forward" className="max-sm:hidden" disabled={!canForward} onClick={() => navigate(1)}>
          <ChevronRight />
        </Button>
      </Hint>
      <button
        type="button"
        onClick={onSearch}
        aria-label="Search companies, ETFs, pages and settings"
        className="flex h-control w-full min-w-9 max-w-[520px] shrink items-center gap-2 rounded-lg border bg-panel px-3 text-left text-muted-foreground transition-colors outline-none hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring sm:ml-1.5"
      >
        <Search className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[13px] sm:hidden">Search…</span>
        <span className="min-w-0 flex-1 truncate max-sm:hidden">Search companies, ETFs, pages and settings</span>
        <kbd className="rounded border bg-card px-1.5 py-px font-sans text-[11px] whitespace-nowrap max-sm:hidden">{MOD} K</kbd>
      </button>
      <div className="grow" />
      <MarketStatus />
      <Freshness />
      <AlertMenu />
      <Hint label={THEME_LABEL[settings.theme]}>
        <Button variant="ghost" size="icon" aria-label={THEME_LABEL[settings.theme]} className="size-10 md:size-8" onClick={() => update({ theme: NEXT_THEME[settings.theme] })}>
          <ThemeIcon />
        </Button>
      </Hint>
      <AccountMenu />
      <Dialog open={keysOpen} onOpenChange={setKeysOpen}>
        <DialogContent className="max-w-md p-5" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className="mb-3 flex items-center">
            <DialogTitle className="text-[15px] font-semibold">Keyboard shortcuts</DialogTitle>
            <div className="grow" />
            <Button variant="ghost" size="icon" aria-label="Close" onClick={() => setKeysOpen(false)}><X /></Button>
          </div>
          <DialogDescription className="sr-only">The keys that work everywhere in the app.</DialogDescription>
          <div className="flex flex-col">
            {KEYS.map(([keys, what, one]) => (
              <div key={what} className={cn('flex items-center justify-between gap-4 border-b py-2 text-[13px] last:border-0', one && !settings.single_keys && 'opacity-45')}>
                <span>{what}{one && !settings.single_keys ? ' (one-key shortcuts are off)' : ''}</span>
                <span className="flex shrink-0 gap-1">{keys.map((k) => <kbd key={k} className="min-w-6 rounded border bg-panel px-1.5 py-0.5 text-center font-sans text-xs">{k}</kbd>)}</span>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </header>
  )
}
