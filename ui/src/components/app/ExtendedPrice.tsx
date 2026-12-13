import { Moon, MoonStar, Sunrise } from 'lucide-react'
import { Hint } from '@/components/ui/tooltip'
import { ChangePill } from '@/components/ui/pill'
import { money, pctSigned, tone } from '@/lib/format'
import { cn } from '@/lib/utils'

export type Ext = { session: 'pre' | 'post' | 'overnight'; price: number; change?: number | null; change_pct: number | null; time?: number | null; live?: boolean }

export const EXT_LABEL = { pre: 'Pre-market', post: 'After hours', overnight: 'Overnight' } as const
// sunrise only before the open; after the close it is a moon (a sunset glyph read as a sunrise), overnight a moon with a star
export const EXT_ICON = { pre: Sunrise, post: Moon, overnight: MoonStar } as const
export const EXT_TINT = { pre: 'text-amber-500 dark:text-amber-400', post: 'text-indigo-500 dark:text-indigo-300', overnight: 'text-indigo-500 dark:text-indigo-300' } as const
export const etTime = (s: number) => new Date(s * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }) + ' ET'
export const etDay = (s: number) => new Date(s * 1000).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' })

/**
 * Pre-market, after-hours or overnight price with a sunrise / moon / moon-and-star icon. Used under the big price on the
 * stock and ETF pages, and (compact: no dollar change, no time) on the Home market cards.
 */
export function ExtendedPrice({ ext, compact = false, plain = false, block = false }: { ext: Ext; compact?: boolean; plain?: boolean; block?: boolean }) {
  const Icon = EXT_ICON[ext.session]
  const abs = ext.change ?? (ext.change_pct !== null && ext.change_pct !== undefined ? ext.price - ext.price / (1 + ext.change_pct) : null)
  const when = ext.time ? (ext.live ? etTime(ext.time) : `${etDay(ext.time)}, ${etTime(ext.time)}`) : ''
  if (block) {
    // the stock / ETF header: its own block with its own time, never folded into the day's change (blueprint §2.2)
    return (
      <Hint label={`${EXT_LABEL[ext.session]} price${ext.time ? `, last trade ${etDay(ext.time)} ${etTime(ext.time)}` : ''}. For information only: the day's change and statistics use the regular price.`}>
        <div className="flex w-fit flex-col gap-0.5" data-ext-block="">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <Icon aria-hidden className={cn('size-3.5', EXT_TINT[ext.session])} />
            {EXT_LABEL[ext.session]}
          </span>
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="num text-lg leading-7 font-semibold">{money(ext.price)}</span>
            {/* the same pill and arrow as the day's change next to it */}
            <ChangePill value={ext.change_pct}>{abs !== null ? `${abs >= 0 ? '+' : '−'}${Math.abs(abs).toFixed(2)} (${pctSigned(ext.change_pct)})` : pctSigned(ext.change_pct)}</ChangePill>
          </span>
          {when && <span className="text-xs text-muted-foreground">{when}</span>}
        </div>
      </Hint>
    )
  }
  const line = (
    <div className={cn('flex w-fit flex-wrap items-center gap-y-0.5', compact ? 'mt-1.5 gap-x-1.5 text-xs' : 'mt-1 gap-x-2 text-sm')}>
      <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <Icon aria-hidden className={cn(compact ? 'size-3.5' : 'size-4', EXT_TINT[ext.session])} />
        {EXT_LABEL[ext.session]}
      </span>
      <span className="num font-semibold">{plain ? ext.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : money(ext.price)}</span>
      <span className={cn('num', tone(ext.change_pct))}>
        {!compact && abs !== null ? `${abs >= 0 ? '+' : '−'}${Math.abs(abs).toFixed(2)} (${pctSigned(ext.change_pct)})` : pctSigned(ext.change_pct)}
      </span>
      {!compact && when && <span className="text-xs text-muted-foreground">{when}</span>}
    </div>
  )
  return (
    <Hint label={`${EXT_LABEL[ext.session]} price${ext.time ? `, last trade ${etDay(ext.time)} ${etTime(ext.time)}` : ''}. For information only: the day's change and statistics use the regular price.`}>
      {line}
    </Hint>
  )
}

/** New York is outside the regular session (9:30 to 16:00 on weekdays): a before / after hours price may come. */
export function outsideRegularHours() {
  const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const m = ny.getHours() * 60 + ny.getMinutes()
  return ny.getDay() === 0 || ny.getDay() === 6 || m < 570 || m >= 960
}

/**
 * The US trading session by the clock in New York: pre-market 4:00-9:30, regular 9:30-16:00, after hours 16:00-20:00,
 * overnight 20:00-4:00 (Sunday night to Friday morning). Friday 20:00 to Sunday 20:00 nothing trades: 'closed'.
 * Holidays are not known here (Yahoo's market state covers those).
 */
export function nySession(now = new Date()): 'pre' | 'open' | 'post' | 'overnight' | 'closed' {
  const ny = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const d = ny.getDay()
  const m = ny.getHours() * 60 + ny.getMinutes()
  if (d === 6 || (d === 0 && m < 1200) || (d === 5 && m >= 1200)) return 'closed'
  if (m < 240 || m >= 1200) return d === 0 && m < 240 ? 'closed' : 'overnight'
  if (m < 570) return 'pre'
  if (m < 960) return 'open'
  return 'post'
}
