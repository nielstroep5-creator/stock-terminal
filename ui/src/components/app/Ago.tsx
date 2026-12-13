import { useEffect, useState } from 'react'
import { day } from '@/lib/format'
import { cn } from '@/lib/utils'

/** How fresh the prices are: "Updated 3 min ago" (live) or "Prices of the Dec 12 close" (stored daily closes). */
export function Ago({ at, live, asOf, className }: { at: number; live: boolean; asOf?: string | null; className?: string }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const i = window.setInterval(() => tick((x) => x + 1), 15000)
    return () => window.clearInterval(i)
  }, [])
  const cls = cn('text-xs text-muted-foreground', className)
  if (!live) return asOf ? <span className={cls}>Prices of the {day(asOf, false)} close</span> : null
  if (!at) return null
  const m = Math.floor((Date.now() - at) / 60000)
  return <span className={cls}>{m < 1 ? 'Updated just now' : `Updated ${m} min ago`}</span>
}
