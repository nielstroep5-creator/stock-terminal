import { useEffect, useState } from 'react'
import { Hint } from '@/components/ui/tooltip'
import { nySession } from '@/components/app/ExtendedPrice'
import { cn } from '@/lib/utils'

const nyClock = (d: Date) => d.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) + ' ET'

/** The last regular close: "Fri close" on a weekend. */
function lastClose(d: Date) {
  const ny = new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const back = ny.getDay() === 0 ? 2 : ny.getDay() === 6 ? 1 : 0
  ny.setDate(ny.getDate() - back)
  return ny.toLocaleDateString('en-US', { weekday: 'short' })
}

/** Top bar: is the US market open, and in which session are we (blueprint §2.1). Holidays are not known here. */
export function MarketStatus() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const s = nySession(now)
  const text =
    s === 'open' ? 'Market open' : s === 'pre' ? `Pre-market · ${nyClock(now)}` : s === 'post' ? `After hours · ${nyClock(now)}` : s === 'overnight' ? `Overnight · ${nyClock(now)}` : `Market closed · ${lastClose(now)} close`
  const tip =
    s === 'open'
      ? 'The US stock market is open (9:30 AM to 4:00 PM New York time). Prices at the top of each page are live.'
      : s === 'closed'
        ? 'The US stock market is closed for the weekend. Prices are the last close.'
        : 'The regular US session (9:30 AM to 4:00 PM New York time) is closed. Stock pages show the before / after hours price separately.'
  return (
    <Hint label={tip}>
      <span className="hidden h-7 cursor-help items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground sm:inline-flex" role="status">
        <span aria-hidden className={cn('size-1.5 rounded-full', s === 'open' ? 'bg-up' : s === 'closed' ? 'bg-muted-foreground/50' : 'bg-amber-500')} />
        {text}
      </span>
    </Hint>
  )
}
