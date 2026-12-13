import { useQuery } from '@tanstack/react-query'
import { ChartLine } from 'lucide-react'
import { HoverCard } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import type * as React from 'react'
import type { ReactElement } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '@/components/app/Logo'
import { WatchStar } from '@/components/app/WatchStar'
import { Button } from '@/components/ui/button'
import { ChangePill } from '@/components/ui/pill'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, fmt, pctSigned, shownZero, tone } from '@/lib/format'
import { cn } from '@/lib/utils'
import { compareHref } from '@/pages/compare/state'

export type QuoteCard = {
  ticker: string
  etf: boolean
  loaded: boolean
  name: string
  exchange: string | null
  sector: string | null
  industry: string | null
  category: string | null
  price: number | null
  change: number | null
  live: boolean
  extended: { price?: number; change_pct?: number; session?: string } | null
  spark: number[]
  spark_from: string | null
  spark_to: string | null
  stats: { key: string; label: string; value: number; fmt: 'big' | 'x' | 'pct' | 'pct2' | 'signed' }[]
}

/** The card's data: one small request per ticker, kept for an hour in memory, so hovering the same ticker again
 *  (or another table showing it) asks nothing. Shared data only, never personal. */
export function useQuoteCard(t: string, enabled = true) {
  return useQuery({
    queryKey: ['quote-card', t.toUpperCase()],
    queryFn: () => api.get<QuoteCard>(`/api/quote-card/${encodeURIComponent(t)}`),
    enabled: enabled && !!t,
    staleTime: 60 * 60e3,
    gcTime: 60 * 60e3,
    retry: false,
  })
}

/** True where a mouse (or pen) can hover; false on touch screens, where a tap simply opens the page. */
export function useCanHover() {
  const q = '(hover: hover) and (pointer: fine)'
  const [m, setM] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const f = () => setM(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return m
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation()
const OPEN_MS = 250
const CLOSE_MS = 150

/**
 * A preview card for a ticker link, cell or tile (blueprint §4.5): opens after a short hover or on keyboard focus,
 * closes on pointer leave, Esc or scroll. On touch screens it does nothing: the child works as before.
 * The child must be one element that takes a ref (a Link, a button, a tr ...).
 */
export function TickerHover({ t, children, side = 'bottom', align = 'start' }: {
  t: string | null | undefined
  children: ReactElement
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
}) {
  const hover = useCanHover()
  const [open, setOpen] = useState(false)
  // a menu opened from inside the card (the watchlist picker) keeps it open until that menu closes
  const [pinned, setPinned] = useState(false)
  // keyboard: when the row or button around the ticker gets the keyboard focus, the card opens too (after the
  // same short delay), so ↑/↓ through a table previews each row; a mouse click (no focus ring) opens nothing
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = ref.current
    const row = el?.parentElement?.closest<HTMLElement>('[role="row"], tr, button, a[href]')
    // rows with a roving tab stop (tabindex 0 / -1) count too: ↑/↓ moves the focus between them
    if (!el || !row || !hover || (!row.hasAttribute('tabindex') && !row.matches('button, a[href]'))) return
    let timer = 0
    const on = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { if (row.matches(':focus-visible')) setOpen(true) }, OPEN_MS) }
    const off = () => { window.clearTimeout(timer); setOpen(false) }
    row.addEventListener('focus', on)
    row.addEventListener('blur', off)
    return () => { window.clearTimeout(timer); row.removeEventListener('focus', on); row.removeEventListener('blur', off) }
  }, [hover, t])
  useEffect(() => {
    if (!open || pinned) return
    const close = () => setOpen(false)
    window.addEventListener('scroll', close, { capture: true, passive: true })
    window.addEventListener('wheel', close, { passive: true })
    return () => {
      window.removeEventListener('scroll', close, { capture: true })
      window.removeEventListener('wheel', close)
    }
  }, [open, pinned])
  if (!t || !hover) return children
  return (
    <HoverCard.Root openDelay={OPEN_MS} closeDelay={CLOSE_MS} open={open || pinned} onOpenChange={(o) => { if (!o) setPinned(false); setOpen(o) }}>
      <HoverCard.Trigger asChild ref={ref as React.Ref<HTMLAnchorElement>}>{children}</HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          onEscapeKeyDown={() => { setPinned(false); setOpen(false) }}
          // React passes events from a portal up to the row around the ticker: keep clicks and keys in the card
          // (a click on the star must not also open the row's page; Enter / arrows must not move the table)
          onClick={stop} onAuxClick={stop} onMouseDown={stop} onKeyDown={stop} onDoubleClick={stop}
          className="z-50 w-[320px] max-w-[calc(100vw-16px)] rounded-xl border bg-popover p-3.5 text-popover-foreground shadow-lg outline-none animate-in fade-in-0 zoom-in-95"
        >
          <CardBody t={t} onMenu={setPinned} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  )
}

function statText(s: QuoteCard['stats'][number]) {
  if (s.fmt === 'big') return big(s.value)
  if (s.fmt === 'signed') return pctSigned(s.value, 1)
  return fmt(s.value, s.fmt)
}

function CardBody({ t, onMenu }: { t: string; onMenu: (open: boolean) => void }) {
  const { data: d, isError } = useQuoteCard(t)
  if (isError) return <p className="py-2 text-[13px] text-muted-foreground">No preview for {t.toUpperCase()}.</p>
  if (!d) {
    return (
      <div className="animate-pulse space-y-2.5" aria-label="Loading preview">
        <div className="flex items-center gap-2.5"><div className="size-8 rounded-md bg-secondary" /><div className="h-4 w-32 rounded bg-secondary" /></div>
        <div className="h-3 w-44 rounded bg-secondary" />
        <div className="h-14 rounded bg-secondary" />
        <div className="grid grid-cols-2 gap-2"><div className="h-8 rounded bg-secondary" /><div className="h-8 rounded bg-secondary" /><div className="h-8 rounded bg-secondary" /><div className="h-8 rounded bg-secondary" /></div>
      </div>
    )
  }
  const href = d.etf ? `/etf/${d.ticker}` : d.loaded ? `/stock/${d.ticker}` : `/load/${d.ticker}`
  const r3m = d.spark.length > 1 ? d.spark[d.spark.length - 1] / d.spark[0] - 1 : null
  const where = d.etf ? d.category : [d.sector, d.industry].filter(Boolean).join(' › ')
  return (
    <div className="space-y-2.5 text-[13px]">
      <div className="flex items-start gap-2.5">
        <Logo t={d.ticker} size={32} keep />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Link to={href} className="font-semibold hover:underline">{d.ticker}</Link>
            {(d.etf || d.exchange) && <span className="rounded bg-secondary px-1 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{d.etf ? 'ETF' : d.exchange}</span>}
          </div>
          <div className="truncate text-muted-foreground" title={d.name}>{d.name}</div>
        </div>
        <div className="shrink-0 text-right">
          <div className="num font-semibold">{d.price != null ? fmt(d.price, 'usdps') : '–'}</div>
          {d.change != null && (shownZero(pctSigned(d.change)) ? <span className="num text-xs text-muted-foreground">{pctSigned(d.change)}</span> : <ChangePill value={d.change} className="mt-0.5 h-5">{pctSigned(d.change)}</ChangePill>)}
        </div>
      </div>
      {where && <div className="truncate text-xs text-muted-foreground">{where}</div>}
      {d.spark.length > 1 && (
        <div>
          <Spark values={d.spark} />
          <div className="mt-0.5 flex justify-between text-[11px] text-muted-foreground">
            <span>3 months</span>
            {r3m != null && <span className={cn('num font-medium', tone(r3m))}>{pctSigned(r3m, 1)}</span>}
          </div>
        </div>
      )}
      {!!d.stats.length && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-2.5">
          {d.stats.map((s) => (
            <div key={s.key} className="flex items-baseline justify-between gap-2">
              <dt className="text-xs text-muted-foreground">{s.label}</dt>
              <dd className={cn('num font-medium', s.fmt === 'signed' && tone(s.value))}>{statText(s)}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex items-center gap-1 border-t pt-2.5">
        <WatchStar t={d.ticker} onMenu={onMenu} />
        <Hint label={`Compare ${d.ticker} with others`}>
          <Button asChild size="icon" className="size-8"><Link to={compareHref([d.ticker], { v: 'price' })} aria-label={`Compare ${d.ticker}`}><ChartLine /></Link></Button>
        </Hint>
        <div className="grow" />
        <Link to={href} className="text-xs font-medium text-primary hover:underline">Open {d.etf ? 'ETF' : 'company'} page</Link>
      </div>
    </div>
  )
}

/** The 3-month line, coloured by its direction (follows the colour-blind palette through the up/down tokens). */
function Spark({ values }: { values: number[] }) {
  const w = 292
  const h = 52
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - lo) / span) * (h - 6)).toFixed(1)}`)
  const up = values[values.length - 1] >= values[0]
  const col = up ? 'var(--up)' : 'var(--down)'
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="block h-[52px] w-full" preserveAspectRatio="none" aria-hidden>
      <polygon points={`0,${h} ${pts.join(' ')} ${w},${h}`} fill={col} opacity={0.08} />
      <polyline points={pts.join(' ')} fill="none" stroke={col} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
