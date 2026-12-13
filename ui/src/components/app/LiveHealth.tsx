import { useEffect, useState } from 'react'
import { nySession } from '@/components/app/ExtendedPrice'

/** The quiet live-data indicator by the price (blueprint §9.5): during market hours (pre-market to overnight) a grey
 *  dot with "Delayed" when the newest quote is more than 2 minutes old, "Reconnecting…" while the refresh fails,
 *  and nothing when fresh or when the market is closed. No banner, no blinking; the last good price stays. */
export function LiveHealth({ regTime, extTime, failing }: { regTime?: number | null; extTime?: number | null; failing: boolean }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const session = nySession(new Date(now))
  if (session === 'closed') return null
  // in the session the regular quote counts; outside it only an extended-hours quote (many stocks have none overnight)
  const quoteTime = session === 'open' ? regTime : extTime
  const age = quoteTime ? now / 1000 - quoteTime : null
  const text = failing ? 'Reconnecting…' : age !== null && age > 120 ? 'Delayed' : null
  if (!text) return null
  const mins = age !== null ? Math.round(age / 60) : null
  return (
    <span
      className="inline-flex items-center gap-1 text-xs text-muted-foreground"
      role="status"
      title={failing ? 'The live price could not be refreshed; trying again every minute. The last price stays shown.' : `The newest quote is ${mins} minutes old.`}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/70" />
      {text}
    </span>
  )
}
