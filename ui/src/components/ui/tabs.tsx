import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { cn } from '@/lib/utils'

export type TabMenuItem = { label: string; onSelect: () => void; current?: boolean }
export type Tab = { to: string; label: string; /** a sub-menu next to the tab (opens on click, Enter, Space or Down arrow; never on hover only) */ menu?: TabMenuItem[] }

const TAB = '-mb-px shrink-0 border-b-2 border-transparent py-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

function TabMenu({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`${tab.label}: more`}
        className={cn(TAB, 'flex items-center rounded-sm px-1 data-[state=open]:text-foreground', active && 'text-foreground')}
      >
        <ChevronDown className="size-3.5" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} className="z-50 min-w-44 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
          {tab.menu!.map((m) => (
            <DropdownMenu.Item
              key={m.label}
              onSelect={m.onSelect}
              className={cn(
                'flex cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
                m.current ? 'bg-primary/10 font-semibold text-primary' : 'text-muted-foreground',
              )}
            >
              <span>{m.label}</span>
              {m.current && <Check className="size-3.5 shrink-0 text-primary" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** Tabs that are real addresses, so back / forward and links from other pages land on the right tab.
 *  An overflowing row fades at its edges and gets chevron buttons that scroll it (blueprint §2.2). */
export function TabLinks({ tabs, label, compact = false }: { tabs: Tab[]; label: string; compact?: boolean }) {
  const navRef = useRef<HTMLElement>(null)
  const { pathname } = useLocation()
  const [fade, setFade] = useState({ left: false, right: false })

  const updateFade = useCallback(() => {
    const el = navRef.current
    if (!el) return
    const left = el.scrollLeft > 4
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    const el = navRef.current
    if (!el) return
    const active = el.querySelector<HTMLElement>('a[aria-current="page"]')
    if (active) el.scrollLeft = Math.max(0, active.offsetLeft - el.clientWidth / 2 + active.offsetWidth / 2)
    const raf = requestAnimationFrame(updateFade)
    return () => cancelAnimationFrame(raf)
  }, [pathname, tabs.length, updateFade])

  useEffect(() => {
    const el = navRef.current
    if (!el) return
    updateFade()
    el.addEventListener('scroll', updateFade, { passive: true })
    const ro = new ResizeObserver(updateFade)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', updateFade)
      ro.disconnect()
    }
  }, [updateFade])

  const scroll = (dir: number) => navRef.current?.scrollBy({ left: dir * Math.max(160, (navRef.current?.clientWidth ?? 300) * 0.6), behavior: 'smooth' })

  return (
    <div className="relative min-w-0">
      <nav ref={navRef} aria-label={label} data-tabs={compact ? undefined : ''} className={cn('flex gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', !compact && 'border-b')}>
        {tabs.map((t) => {
          const active = pathname === t.to || pathname.startsWith(t.to + '/')
          return (
            <span key={t.to} className="flex shrink-0 items-stretch">
              <NavLink
                to={t.to}
                replace={false}
                tabIndex={compact ? -1 : undefined}
                className={({ isActive }) => cn(TAB, t.menu ? 'pr-1 pl-2.5' : 'px-2.5', compact && 'py-1.5 text-xs', isActive && 'border-primary text-foreground')}
              >
                {t.label}
              </NavLink>
              {t.menu && !compact && <TabMenu tab={t} active={active} />}
            </span>
          )
        })}
      </nav>
      {fade.left && (
        <>
          {/* an opaque button with a fade beside it, so scrolled labels slide under it instead of colliding */}
          <div className="absolute inset-y-0 left-0 flex" style={{ bottom: 1 }}>
            <button type="button" tabIndex={-1} aria-hidden onClick={() => scroll(-1)} className="flex w-7 items-center justify-center bg-background text-muted-foreground hover:text-foreground">
              <ChevronLeft className="size-4" />
            </button>
            <div aria-hidden className="pointer-events-none w-8 bg-gradient-to-r from-background to-transparent" />
          </div>
        </>
      )}
      {fade.right && (
        <>
          <div className="absolute inset-y-0 right-0 flex" style={{ bottom: 1 }}>
            <div aria-hidden className="pointer-events-none w-8 bg-gradient-to-l from-background to-transparent" />
            <button type="button" tabIndex={-1} aria-hidden onClick={() => scroll(1)} className="flex w-7 items-center justify-center bg-background text-muted-foreground hover:text-foreground">
              <ChevronRight className="size-4" />
            </button>
          </div>
        </>
      )}
    </div>
  )
}
