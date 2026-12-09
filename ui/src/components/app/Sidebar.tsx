import { PanelLeftClose, PanelLeftOpen, SlidersHorizontal, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { isActive, NAV } from '@/lib/nav'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

function Item({ to, label, icon: Icon, active, collapsed, sub, onNavigate }: { to: string; label: string; icon: LucideIcon; active: boolean; collapsed: boolean; sub?: boolean; onNavigate?: () => void }) {
  const link = (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      className={cn(
        'flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        active && 'bg-accent font-semibold text-accent-foreground hover:bg-accent hover:text-accent-foreground',
        collapsed && 'justify-center px-0',
        sub && !collapsed && 'h-8 pl-8 text-[13px]',
      )}
    >
      <Icon className={cn('size-4 shrink-0', sub && !collapsed && 'size-3.5')} />
      {!collapsed && label}
    </Link>
  )
  return collapsed ? (
    <Hint label={label} side="right">
      {link}
    </Hint>
  ) : (
    link
  )
}

function useNarrow(px: number) {
  const [narrow, setNarrow] = useState(() => window.innerWidth < px)
  useEffect(() => {
    const m = window.matchMedia(`(max-width: ${px - 1}px)`)
    const on = () => setNarrow(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [px])
  return narrow
}

export function Sidebar({ mobileOpen = false, onMobileClose }: { mobileOpen?: boolean; onMobileClose?: () => void }) {
  const { pathname } = useLocation()
  const { pref, setPref } = useSettings()
  // Your own choice wins; without one the sidebar folds to icons on a narrow window (below 1200 px).
  const choice = pref('ui2', 'sidebar_choice', pref('ui2', 'sidebar_collapsed', false) ? 'closed' : '')
  const narrow = useNarrow(1200)
  const collapsed = choice ? choice === 'closed' : narrow
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose

  useEffect(() => {
    if (mobileOpen && onMobileClose) onMobileClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  useEffect(() => {
    if (!mobileOpen || !onMobileClose) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onMobileClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mobileOpen, onMobileClose])

  const about = useQuery({ queryKey: ['about-data'], queryFn: () => api.get<{ kind: string }>('/api/about'), staleTime: Infinity })
  const testCopy = about.data?.kind === 'test copy'
  return (
    <>
      <aside
        className={cn(
          'sticky top-0 flex h-screen shrink-0 flex-col gap-1 border-r bg-panel p-2.5 transition-[width] duration-150 max-md:hidden',
          collapsed ? 'w-[57px]' : 'w-52',
        )}
      >
        <Link to="/" aria-label="Stock Terminal, Home" className={cn('mb-3 flex h-9 items-center gap-2 whitespace-nowrap px-2 text-[15px] font-bold', collapsed && 'justify-center px-0')}>
          <img src="/static/logo.svg" alt="" className="size-6 shrink-0" />
          {!collapsed && 'Stock Terminal'}
          {!collapsed && testCopy && (
            <Hint label="This is the test copy (code folder), not the installed app. Its data is separate: see Settings, Data folder.">
              <span className="rounded border border-flag/50 bg-flag/10 px-1 py-px text-[10px] font-semibold text-flag">TEST</span>
            </Hint>
          )}
        </Link>
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          {NAV.map((n) => (
            <Item key={n.to} {...n} active={isActive(n, pathname)} collapsed={collapsed} />
          ))}
        </nav>
        <div className="grow" />
        <Item to="/settings" label="Settings" icon={SlidersHorizontal} active={pathname === '/settings'} collapsed={collapsed} />
        <Hint label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} side="right">
          <button
            type="button"
            aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
            onClick={() => setPref('ui2', 'sidebar_choice', collapsed ? 'open' : 'closed')}
            className={cn(
              'flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
              collapsed && 'justify-center px-0',
            )}
          >
            <Toggle className="size-4 shrink-0" />
            {!collapsed && 'Collapse'}
          </button>
        </Hint>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button type="button" aria-label="Close navigation menu" onClick={onMobileClose} className="fixed inset-0 bg-black/40 backdrop-blur-[1px]" />
          <aside className="relative z-10 flex h-full w-64 max-w-[82vw] flex-col gap-1 border-r bg-panel p-3 shadow-xl">
            <div className="mb-2 flex h-9 items-center justify-between px-1">
              <Link to="/" onClick={onMobileClose} aria-label="Stock Terminal, Home" className="flex items-center gap-2 text-[15px] font-bold">
                <img src="/static/logo.svg" alt="" className="size-6 shrink-0" />
                Stock Terminal
              </Link>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={onMobileClose}
                className="flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-4" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
              {NAV.map((n) => (
                <Item key={n.to} {...n} active={isActive(n, pathname)} collapsed={false} onNavigate={onMobileClose} />
              ))}
            </nav>
            <div className="border-t pt-2">
              <Item to="/settings" label="Settings" icon={SlidersHorizontal} active={pathname === '/settings'} collapsed={false} onNavigate={onMobileClose} />
            </div>
          </aside>
        </div>
      )}
    </>
  )
}
