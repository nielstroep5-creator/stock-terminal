import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Hint } from '@/components/ui/tooltip'
import { useSettings } from '@/lib/settings'
import { itemPath, listPosition } from '@/lib/stocklist'

/** "‹ 3 of 30 in Screener ›" above a company opened from a list, with the [ and ] keys (blueprint §2.2). */
export function ListNav({ t }: { t: string }) {
  const pos = listPosition(t)
  const navigate = useNavigate()
  const { settings } = useSettings()
  const single = settings.single_keys
  useEffect(() => {
    if (!pos || !single) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
      if (typing || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('[role="dialog"]')) return
      const to = e.key === '[' ? pos.prev : e.key === ']' ? pos.next : null
      if (to) {
        e.preventDefault()
        navigate(itemPath(to))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pos, single, navigate])
  if (!pos) return null
  const btn = 'inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <nav aria-label={`Companies in ${pos.label}`} className="-mb-2 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      {pos.prev ? (
        <Hint label={single ? 'Previous ( [ )' : 'Previous'}>
          <Link to={itemPath(pos.prev)} className={btn} aria-label={`Previous: ${pos.prev.t}`}>
            <ChevronLeft className="size-3.5" />
            {pos.prev.t}
          </Link>
        </Hint>
      ) : (
        <span className="w-7" />
      )}
      {pos.back ? (
        // "← Back to screen (12 of 90)": the screen's address, so its filters, sort and scroll come back
        <Link to={pos.from} className={btn + ' text-foreground'}>
          <ArrowLeft className="size-3.5" />
          {pos.back} <span className="num font-normal text-muted-foreground">({pos.i + 1} of {pos.n})</span>
        </Link>
      ) : (
        <span className="num px-1">
          {pos.i + 1} of {pos.n} in{' '}
          <Link to={pos.from} className="font-medium text-foreground hover:underline">
            {pos.label}
          </Link>
        </span>
      )}
      {pos.next && (
        <Hint label={single ? 'Next ( ] )' : 'Next'}>
          <Link to={itemPath(pos.next)} className={btn} aria-label={`Next: ${pos.next.t}`}>
            {pos.next.t}
            <ChevronRight className="size-3.5" />
          </Link>
        </Hint>
      )}
    </nav>
  )
}
