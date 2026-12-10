import { LayoutDashboard } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { useToast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { newId, useHomeLayout } from '@/pages/dashboard/layout'

/** "Add to Home" next to the star on a stock or ETF page: puts a price card of it on Home, or takes it off again. */
export function HomePin({ t, name, etf }: { t: string; name?: string; etf?: boolean }) {
  const layout = useHomeLayout()
  const toast = useToast()
  const on = layout.hasTicker(t)
  const label = on ? `${t} is on Home. Click to take it off.` : `Show ${t} on Home`
  const click = () => {
    if (on) {
      layout.save(layout.blocks.filter((b) => !(b.kind === 'ticker' && b.t === t)))
      toast(`${t} taken off Home`)
    } else {
      layout.add({ id: newId(), kind: 'ticker', size: 's', t, name, etf })
      toast(<>{t} added to <Link to="/">Home</Link></>)
    }
  }
  return (
    <Hint label={label}>
      <Button size="icon" className="size-10 md:size-8" aria-label={label} aria-pressed={on} onClick={click}>
        <LayoutDashboard className={cn(on && 'fill-primary/20 text-primary')} />
      </Button>
    </Hint>
  )
}
