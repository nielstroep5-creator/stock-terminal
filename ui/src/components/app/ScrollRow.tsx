import { useEffect, useRef, useState } from 'react'
import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

/** A row of controls that wraps on wider screens and, on phones (< 640px), stays one row that scrolls sideways.
 *  While more sits to the right, the row's right edge fades out, so you can tell it scrolls. */
export function ScrollRow({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4)
    check()
    el.addEventListener('scroll', check, { passive: true })
    const ro = new ResizeObserver(check)
    ro.observe(el)
    for (const ch of Array.from(el.children)) ro.observe(ch)
    return () => { el.removeEventListener('scroll', check); ro.disconnect() }
  }, [children])
  return (
    <div
      ref={ref}
      {...rest}
      className={cn(
        'relative flex flex-wrap items-center max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:pb-1 [scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden max-sm:[&>*]:shrink-0',
        more && 'max-sm:[mask-image:linear-gradient(to_right,#000_calc(100%-36px),transparent)]',
        className,
      )}
    >
      {children}
    </div>
  )
}
