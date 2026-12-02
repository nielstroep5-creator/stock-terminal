import { Popover as PopoverPrimitive } from 'radix-ui'
import type * as React from 'react'
import { cn } from '@/lib/utils'

const Popover = PopoverPrimitive.Root
const PopoverTrigger = PopoverPrimitive.Trigger
const PopoverAnchor = PopoverPrimitive.Anchor

function PopoverContent({ className, align = 'end', sideOffset = 6, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        className={cn('z-50 max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg outline-none animate-in fade-in-0 zoom-in-95', className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

/** For onOpenAutoFocus: put the keyboard focus on the panel itself (so Tab moves through it), without
 *  jumping into its first text box (which opened the on-screen keyboard / selected text on a click). */
function focusPanel(e: Event) {
  e.preventDefault()
  const el = e.target as HTMLElement | null
  el?.focus?.({ preventScroll: true })
}

export { focusPanel, Popover, PopoverAnchor, PopoverContent, PopoverTrigger }
