import { NavLink } from 'react-router-dom'
import { cn } from '@/lib/utils'

/** Tabs that are real addresses, so back / forward and links from other pages land on the right tab. */
export function TabLinks({ tabs, label }: { tabs: { to: string; label: string }[]; label: string }) {
  return (
    <nav aria-label={label} data-tabs="" className="flex gap-0.5 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
  )
}
