import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import type * as React from 'react'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type SegmentedOption<T extends string> = {
  value: T
  /** Text shown in the button. Leave out for an icon-only option. */
  label?: string
  icon?: React.ReactNode
  /** Words for an icon-only option (tooltip and screen readers). */
  hint?: string
}

// Styled on aria-checked, not data-state: a tooltip around an icon option overwrites data-state.
/** One choice out of a few, shown as a row of buttons: periods, ranges, line or bars. */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  itemClassName,
}: {
  value: T
  onChange: (value: T) => void
  options: SegmentedOption<T>[]
  label: string
  className?: string
  itemClassName?: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ left: false, right: false })

  const updateFade = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const left = el.scrollLeft > 4
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateFade()
    el.addEventListener('scroll', updateFade, { passive: true })
    const ro = new ResizeObserver(updateFade)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', updateFade)
      ro.disconnect()
    }
  }, [updateFade, options.length])

  // the chosen option stays in view when the row scrolls (a phone shows 1D…YTD of the price ranges; 1Y was hidden)
  useEffect(() => {
    const el = scrollRef.current
    const on = el?.querySelector<HTMLElement>('[data-state="on"]')
    if (!el || !on || el.scrollWidth <= el.clientWidth) return
    if (on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = on.offsetLeft + on.offsetWidth - el.clientWidth + 16
    else if (on.offsetLeft < el.scrollLeft) el.scrollLeft = Math.max(0, on.offsetLeft - 16)
  }, [value])

  return (
    <div className="relative inline-flex max-w-full min-w-0 overflow-hidden rounded-lg">
      <ToggleGroupPrimitive.Root
        ref={scrollRef}
        type="single"
        value={value}
        onValueChange={(v) => v && onChange(v as T)}
        aria-label={label}
        className={cn('inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-secondary p-[3px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}
      >
        {options.map((o) => {
          const item = (
            <ToggleGroupPrimitive.Item
              key={o.value}
              value={o.value}
              aria-label={o.label ? undefined : o.hint}
              className={cn(
                'inline-flex h-7 min-w-[30px] shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-card aria-checked:font-semibold aria-checked:text-foreground aria-checked:shadow-sm [&_svg]:size-4',
                !o.label && 'px-0',
                itemClassName,
              )}
            >
              {o.icon}
              {o.label}
            </ToggleGroupPrimitive.Item>
          )
          return o.hint ? (
            <Hint key={o.value} label={o.hint}>
              {item}
            </Hint>
          ) : (
            item
          )
        })}
      </ToggleGroupPrimitive.Root>
      {fade.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-secondary to-transparent" />}
      {fade.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-secondary to-transparent" />}
    </div>
  )
}

export { Segmented }
