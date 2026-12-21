import { Keyboard, Lock, LogOut, PanelLeftClose, PanelLeftOpen, Search, SlidersHorizontal, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { GROUP_LABEL, isActive, NAV, NAV_FOOT } from '@/lib/nav'
import type { NavGroup, NavItem } from '@/lib/nav'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

/** Opens the keyboard shortcut sheet (it lives in the top bar). */
export const openShortcuts = () => window.dispatchEvent(new Event('tenkra:shortcuts'))

const ROW = 'flex items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

function Item({ to, label, icon: Icon, active, collapsed, sub, locked, big, onNavigate }: { to: string; label: string; icon: LucideIcon; active: boolean; collapsed: boolean; sub?: boolean; locked?: boolean; big?: boolean; onNavigate?: () => void }) {
  const link = (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label + (locked ? ' (sign in)' : '') : undefined}
      className={cn(
        ROW,
        big ? 'h-11 text-[15px]' : 'h-9',
        active && 'bg-accent font-semibold text-accent-foreground hover:bg-accent hover:text-accent-foreground',
        collapsed && 'justify-center px-0',
        sub && !collapsed && (big ? 'pl-9' : 'h-8 pl-8 text-[13px]'),
      )}
    >
      <Icon className={cn('size-4 shrink-0', sub && !collapsed && 'size-3.5')} />
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!collapsed && locked && (
        <span className="inline-flex items-center gap-1 rounded border px-1 py-px text-[10px] font-medium text-muted-foreground" title="Sign in to use this">
          <Lock className="size-2.5" />
          Sign in
        </span>
      )}
    </Link>
  )
  return collapsed ? (
    <Hint label={label + (locked ? ' (sign in)' : '')} side="right">
      {link}
    </Hint>
  ) : (
    link
  )
}

function useWidth() {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

/** The pages grouped as in blueprint §2.1: Home, Markets, Research, My Tenkra. */
function Groups({ pathname, collapsed, big, onNavigate }: { pathname: string; collapsed: boolean; big?: boolean; onNavigate?: () => void }) {
  const { isCloud, user } = useAuth()
  const groups: NavGroup[] = ['home', 'markets', 'research', 'mine']
  return (
    <>
      {groups.map((g) => {
        const items = NAV.filter((n) => n.group === g)
        return (
          <Fragment key={g}>
            {GROUP_LABEL[g] &&
              (collapsed ? (
                <div aria-hidden className="mx-2 my-1.5 border-t" />
              ) : (
                <div className={cn('px-2.5 pt-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase', big && 'text-xs')}>{GROUP_LABEL[g]}</div>
              ))}
            {items.map((n) => (
              <Item key={n.to} {...n} big={big} active={isActive(n, pathname)} collapsed={collapsed} locked={!!n.personal && isCloud && !user} onNavigate={onNavigate} />
            ))}
          </Fragment>
        )
      })}
    </>
  )
}

function FootItems({ pathname, collapsed, big, onNavigate }: { pathname: string; collapsed: boolean; big?: boolean; onNavigate?: () => void }) {
  const { isCloud, isAdmin } = useAuth()
  const items: NavItem[] = NAV_FOOT.filter((n) => !n.admin || !isCloud || isAdmin)
  return (
    <>
      <Item to="/settings" label="Settings" icon={SlidersHorizontal} big={big} active={pathname === '/settings'} collapsed={collapsed} onNavigate={onNavigate} />
      {items.map((n) => (
        <Item key={n.to} {...n} big={big} active={isActive(n, pathname)} collapsed={collapsed} onNavigate={onNavigate} />
      ))}
    </>
  )
}

function ShortcutsButton({ collapsed }: { collapsed: boolean }) {
  const btn = (
    <button type="button" aria-label={collapsed ? 'Keyboard shortcuts' : undefined} onClick={openShortcuts} className={cn(ROW, 'h-9', collapsed && 'justify-center px-0')}>
      <Keyboard className="size-4 shrink-0" />
      {!collapsed && <span className="flex-1 text-left">Keyboard shortcuts</span>}
      {!collapsed && <kbd className="rounded border bg-card px-1.5 font-sans text-[11px]">?</kbd>}
    </button>
  )
  return collapsed ? (
    <Hint label="Keyboard shortcuts (?)" side="right">
      {btn}
    </Hint>
  ) : (
    btn
  )
}

/**
 * Left navigation (blueprint §2.1):
 * - 1280 px and wider: labelled sidebar, which you can fold to a 56 px icon rail (remembered);
 * - 1024 to 1279 px: the icon rail (a button unfolds it for the moment);
 * - below 1024 px: hidden; the top bar's menu button opens a full-screen drawer (the page behind is inert).
 */
export function Sidebar({ mobileOpen = false, onMobileClose, onSearch }: { mobileOpen?: boolean; onMobileClose?: () => void; onSearch?: () => void }) {
  const { pathname } = useLocation()
  const { pref, setPref } = useSettings()
  const { isCloud, user, logout } = useAuth()
  const width = useWidth()
  const wide = width >= 1280
  const choice = pref('ui2', 'sidebar_choice', pref('ui2', 'sidebar_collapsed', false) ? 'closed' : '')
  // the medium width (icon rail) can be unfolded for the moment; it folds again on the next page
  const [peek, setPeek] = useState(false)
  useEffect(() => setPeek(false), [pathname, wide])
  const collapsed = wide ? choice === 'closed' : !peek
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose
  const toggle = () => (wide ? setPref('ui2', 'sidebar_choice', collapsed ? 'open' : 'closed') : setPeek((p) => !p))

  useEffect(() => {
    if (mobileOpen && onMobileClose) onMobileClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  // the drawer closes on Escape, and the drawer is closed when the window gets wide enough for the sidebar
  useEffect(() => {
    if (!mobileOpen || !onMobileClose) return
    if (width >= 1024) onMobileClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onMobileClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mobileOpen, onMobileClose, width])

  // focus moves into the drawer when it opens
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (mobileOpen) closeRef.current?.focus()
  }, [mobileOpen])

  const about = useQuery({ queryKey: ['about-data'], queryFn: () => api.get<{ kind: string }>('/api/about'), enabled: !isCloud, staleTime: Infinity })
  const testCopy = about.data?.kind === 'test copy'
  // a stock or ETF page: the drawer says which one you are in
  const here = pathname.match(/^\/(stock|etf)\/([^/]+)/)
  return (
    <>
      <aside
        className={cn(
          'sticky top-0 z-40 flex h-screen shrink-0 flex-col gap-0.5 overflow-hidden border-r bg-panel p-2 transition-[width] duration-150 max-lg:hidden',
          collapsed ? 'w-14' : 'w-56',
          !wide && !collapsed && 'shadow-xl',
        )}
      >
        <Link to="/" aria-label="Tenkra, Home" className={cn('mb-2 flex h-10 items-center gap-2 whitespace-nowrap px-2 text-[15px] font-bold', collapsed && 'justify-center px-0')}>
          <img src="/static/logo.svg" alt="" className="size-6 shrink-0" />
          {!collapsed && 'Tenkra'}
          {!collapsed && testCopy && (
            <Hint label="This is the test copy (code folder), not the installed app. Its data is separate: see Settings, Data folder.">
              <span className="rounded border border-flag/50 bg-flag/10 px-1 py-px text-[10px] font-semibold text-flag">TEST</span>
            </Hint>
          )}
        </Link>
        <nav aria-label="Main" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
          <Groups pathname={pathname} collapsed={collapsed} />
        </nav>
        <div className="grow" />
        <div className="flex flex-col gap-0.5 overflow-hidden border-t pt-2">
          <FootItems pathname={pathname} collapsed={collapsed} />
          <ShortcutsButton collapsed={collapsed} />
          <Hint label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} side="right">
            <button type="button" aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} aria-expanded={!collapsed} onClick={toggle} className={cn(ROW, 'h-9', collapsed && 'justify-center px-0')}>
              <Toggle className="size-4 shrink-0" />
              {!collapsed && 'Collapse'}
            </button>
          </Hint>
        </div>
      </aside>

      {/* Phone and tablet: a full-screen drawer. When it is closed it is not in the page at all (no hidden focus). */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-panel lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
            <Link to="/" onClick={onMobileClose} aria-label="Tenkra, Home" className="flex items-center gap-2 text-[16px] font-bold">
              <img src="/static/logo.svg" alt="" className="size-6 shrink-0" />
              Tenkra
            </Link>
            <div className="grow" />
            <button
              ref={closeRef}
              type="button"
              aria-label="Close navigation menu"
              onClick={onMobileClose}
              className="flex size-11 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-5" />
            </button>
          </div>
          {/* account at the top, away from the thumb (Sign out must not be one stray tap) */}
          {isCloud && user && (
            <div className="flex items-center gap-3 border-b px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{user.name || user.email}</span>
              <button type="button" onClick={() => { onMobileClose?.(); void logout() }} className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[13px] text-down outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring">
                <LogOut className="size-4" />
                Sign out
              </button>
            </div>
          )}
          <div className="flex flex-col gap-2 overflow-y-auto px-3 pt-3 pb-8">
            {onSearch && (
              <button
                type="button"
                onClick={() => {
                  onMobileClose?.()
                  onSearch()
                }}
                className="flex h-11 items-center gap-2.5 rounded-lg border bg-card px-3.5 text-left text-[15px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Search className="size-4" />
                Search companies, ETFs, pages
              </button>
            )}
            {here && (
              <Link to={pathname} onClick={onMobileClose} className="flex h-11 items-center rounded-md bg-accent px-3 text-[15px] font-semibold text-accent-foreground">
                {here[1] === 'etf' ? 'ETF' : 'Analysis'} ({decodeURIComponent(here[2]).toUpperCase()})
              </Link>
            )}
            <nav aria-label="Mobile navigation" className="flex flex-col gap-0.5">
              <Groups pathname={pathname} collapsed={false} big onNavigate={onMobileClose} />
              <div aria-hidden className="my-2 border-t" />
              <FootItems pathname={pathname} collapsed={false} big onNavigate={onMobileClose} />
            </nav>
          </div>
        </div>
      )}
    </>
  )
}
