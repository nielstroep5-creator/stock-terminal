import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { GLOSSARY } from '@/lib/glossary'
import { cn } from '@/lib/utils'

/** A metric label with a dotted underline that opens the glossary card (blueprint §4.6): what it is and the formula,
 *  nothing more (no industry numbers). Opens on hover (after a short pause), keyboard focus and tap; Esc or moving
 *  away closes it. */

/** The metric label. k: a GLOSSARY key; children: the label shown (default: the glossary label). */
export function Term({ k, children, className }: { k: string; children?: ReactNode; className?: string }) {
  const g = GLOSSARY[k]
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  if (!g) return <>{children}</>
  const later = (v: boolean, ms: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(v), ms)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <span
          tabIndex={0}
          role="button"
          aria-expanded={open}
          aria-label={`${typeof children === 'string' ? children : g.label}: what it means`}
          className={cn('cursor-help rounded-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-[3px] outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
          onMouseEnter={() => later(true, 300)}
          onMouseLeave={() => later(false, 120)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onClick={(e) => {
            e.preventDefault()
            window.clearTimeout(timer.current)
            setOpen((o) => !o)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false)
          }}
        >
          {children ?? g.label}
        </span>
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="start"
        // phones show the value under the label: open below the value, so the number being read stays visible
        sideOffset={typeof window !== 'undefined' && window.innerWidth < 640 ? 30 : 6}
        collisionPadding={{ top: 120, left: 8, right: 8, bottom: 8 }}
        className="w-80 max-w-[calc(100vw-1.5rem)] space-y-1.5 p-3 text-xs"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseEnter={() => window.clearTimeout(timer.current)}
        onMouseLeave={() => later(false, 120)}
      >
        <div className="text-[13px] font-semibold">{g.label}</div>
        <p className="leading-snug">{g.def}</p>
        {g.formula && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">Formula:</span> {g.formula}
          </p>
        )}
        {g.note && <p className="text-muted-foreground italic">{g.note}</p>}
      </PopoverContent>
    </Popover>
  )
}
