import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

/** Loading that looks like the page: grey blocks in the shape of what comes, so nothing jumps when it arrives.
    The words stay for screen readers ("Loading AAPL"). Motion stops for people who asked for less of it. */
export function Bone({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div aria-hidden style={style} className={cn('animate-pulse rounded-md bg-muted motion-reduce:animate-none', className)} />
}

function Shell({ label, children }: { label: string; children: React.ReactNode }) {
  const { settings } = useSettings()
  return (
    <main role="status" aria-busy="true" className={cn('flex flex-col gap-5 p-6', settings.page_width === 'centered' && 'mx-auto w-full max-w-[1180px]')}>
      <span className="sr-only">{label}</span>
      {children}
    </main>
  )
}

/** A stock or ETF page: logo, name, price, tabs, a chart with cards beside it. */
export function StockSkeleton({ label }: { label: string }) {
  return (
    <Shell label={label}>
      <div className="flex items-start gap-4">
        <Bone className="size-11 rounded-xl" />
        <div className="flex flex-col gap-2">
          <Bone className="h-6 w-64 max-w-[60vw]" />
          <Bone className="h-8 w-44" />
        </div>
      </div>
      <div className="flex gap-2 border-b pb-2">
        {[80, 84, 70, 92, 76].map((w, i) => <Bone key={i} className="h-7" style={{ width: w }} />)}
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Bone className="h-[360px] rounded-xl" />
        <div className="flex flex-col gap-5">
          <Bone className="h-[170px] rounded-xl" />
          <Bone className="h-[170px] rounded-xl" />
        </div>
      </div>
    </Shell>
  )
}

/** A list page (Screener, Watchlist, Portfolio, ...): a title, a toolbar and table rows. */
export function TableSkeleton({ label, rows = 10, title }: { label: string; rows?: number; title?: string }) {
  return (
    <Shell label={label}>
      {title ? <h1 className="text-[22px] font-bold tracking-tight">{title}</h1> : <Bone className="h-7 w-48" />}
      <div className="flex gap-2">
        <Bone className="h-8 w-56" />
        <Bone className="h-8 w-24" />
      </div>
      <TableBones rows={rows} />
    </Shell>
  )
}

/** Only the table part, inside a page that already shows its title. */
export function TableBones({ rows = 8, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn('flex flex-col gap-0 overflow-hidden rounded-xl border bg-card', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 border-b px-4 py-2.5 last:border-b-0">
          <Bone className="h-4 w-40" />
          <div className="grow" />
          <Bone className="h-4 w-16" />
          <Bone className="h-4 w-16" />
          <Bone className="hidden h-4 w-16 sm:block" />
        </div>
      ))}
    </div>
  )
}

/** A chart-shaped placeholder matching the chart container height while prices or series load. */
export function ChartSkeleton({ label = 'Loading chart…', className }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-busy="true" className={cn('relative flex w-full flex-col justify-between overflow-hidden rounded-lg bg-muted/40 p-4', className)}>
      <span className="sr-only">{label}</span>
      <div className="flex flex-1 flex-col justify-between py-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-px w-full bg-border/60" />
        ))}
      </div>
      <div className="mt-3 flex justify-between gap-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Bone key={i} className="h-3 w-10" />
        ))}
      </div>
    </div>
  )
}
