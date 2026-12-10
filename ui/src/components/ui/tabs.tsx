import { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { cn } from '@/lib/utils'

/** Tabs that are real addresses, so back / forward and links from other pages land on the right tab. */
export function TabLinks({ tabs, label }: { tabs: { to: string; label: string }[]; label: string }) {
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
    active?.scrollIntoView({ inline: 'center', block: 'nearest' })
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

  return (
    <div className="relative min-w-0">
      <nav ref={navRef} aria-label={label} data-tabs="" className="flex gap-0.5 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            replace={false}
            className={({ isActive }) =>
              cn(
                '-mb-px shrink-0 border-b-2 border-transparent px-2.5 py-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                isActive && 'border-primary text-foreground',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      {fade.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-7 bg-gradient-to-r from-background to-transparent" />}
      {fade.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent" />}
    </div>
  )
}
