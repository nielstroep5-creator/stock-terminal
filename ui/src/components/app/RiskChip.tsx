import { Hint } from '@/components/ui/tooltip'
import { ETF_RISK_TIP, etfRisk } from '@/lib/etfrisk'
import { cn } from '@/lib/utils'

/** The amber Leveraged / Inverse / Single-stock chip (the same as in Ctrl+K search and on the ETF page). */
export function RiskChip({ name, className }: { name: string | null | undefined; className?: string }) {
  const risk = etfRisk(name)
  if (!risk) return null
  return (
    <Hint label={ETF_RISK_TIP[risk]}>
      <span className={cn('inline-flex shrink-0 cursor-help items-center rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] leading-none font-semibold text-amber-700 dark:text-amber-400', className)}>{risk}</span>
    </Hint>
  )
}
