import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Card } from '@/components/app/Page'
import { Empty } from '@/components/app/bits'
import { Logo } from '@/components/app/Logo'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { api } from '@/lib/api'
import { day, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn, rowFocus, rowKeys } from '@/lib/utils'
import { cash, cashSigned, qty, sharePrice, t212Symbol } from './common'
import { TableBones } from '@/components/app/Skeleton'

// Every trade of the synced Trading 212 account (the "My trades" tab is for a portfolio without Trading 212).
type Row = {
  t212_ticker: string; name: string | null; side: 'BUY' | 'SELL'; fill_type: string | null; quantity: number; price: number | null
  instrument_currency: string | null; filled_at: string; account_currency: string | null; net_value: number | null
  realised_pl: number | null; fees: number | null; hidden: boolean
}
const KIND: Record<string, string> = { STOCK_SPLIT: 'Split', SPIN_OFF: 'Spin-off', MERGER: 'Merger' }

export function TradesTab() {
  const { pref, setPref } = useSettings()
  const q = useQuery({ queryKey: ['pf', 'trades'], queryFn: () => api.get<{ trades: Row[] }>('/api/portfolio/trades') })
  const year = pref<string>('ui2', 'pf_trades_year', 'all')
  const find = pref<string>('ui2', 'pf_trades_find', '')
  if (q.isLoading) return <TableBones />
  const all = q.data?.trades ?? []
  if (!all.length) return <Card><Empty className="min-h-40">No trades synced yet. Refresh from Trading 212 above.</Empty></Card>
  const years = [...new Set(all.map((t) => t.filled_at.slice(0, 4)))].sort().reverse()
  const y = year === 'all' || years.includes(year) ? year : 'all'
  const f = find.trim().toLowerCase()
  const rows = all.filter((t) => (y === 'all' || t.filled_at.startsWith(y)) && (!f || `${t.name} ${t212Symbol(t.t212_ticker)}`.toLowerCase().includes(f)))
  const acc = all[0].account_currency
  const sum = (k: 'net_value' | 'fees' | 'realised_pl', side?: string) => rows.filter((t) => !side || t.side === side).reduce((a, t) => a + (t[k] || 0), 0)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Year" value={y} onChange={(v) => setPref('ui2', 'pf_trades_year', v)} options={[{ value: 'all', label: 'All' }, ...years.slice(0, 6).map((v) => ({ value: v, label: v }))]} />
        <Input value={find} onChange={(e) => setPref('ui2', 'pf_trades_find', e.target.value)} placeholder="Find a holding" aria-label="Find a holding" className="h-8 w-48" />
        <div className="grow" />
        <span className="text-xs text-muted-foreground">
          {rows.length} {rows.length === 1 ? 'trade' : 'trades'} · bought {cash(sum('net_value', 'BUY'), acc)} · sold {cash(sum('net_value', 'SELL'), acc)} · fees {cash(sum('fees'), acc)} ·{' '}
          realised <span className={tone(sum('realised_pl'))}>{cashSigned(sum('realised_pl'), acc)}</span>
        </span>
      </div>
      <Card className="min-w-0 overflow-x-auto">
        {rows.length ? (
          <table className="tbl sticky-first">
            <thead>
              <tr><th>Holding</th><th>Date</th><th>Side</th><th>Shares</th><th>Price</th><th>Value ({acc})</th><th>Fees</th><th>Realised</th></tr>
            </thead>
            <tbody onFocus={rowFocus} onKeyDown={rowKeys}>
              {rows.slice(0, 1000).map((t, i) => (
                <tr key={`${t.filled_at}${t.t212_ticker}${i}`} tabIndex={i === 0 ? 0 : -1}>
                  <td className="max-w-72">
                    {t.hidden ? <span className="text-muted-foreground">Hidden holding</span> : (
                      <Link to={`/portfolio/${encodeURIComponent(t.t212_ticker)}`} className="flex items-center gap-2.5 hover:underline">
                        <Logo t={t212Symbol(t.t212_ticker)} size={24} keep />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{t.name || t212Symbol(t.t212_ticker)}</span>
                          <span className="block text-xs text-muted-foreground">{t212Symbol(t.t212_ticker)}</span>
                        </span>
                      </Link>
                    )}
                  </td>
                  <td>{day(t.filled_at.slice(0, 10))}</td>
                  <td className={cn('font-medium', t.fill_type && t.fill_type !== 'TRADE' ? 'text-muted-foreground' : t.side === 'BUY' ? 'text-up' : 'text-down')}>
                    {t.fill_type && t.fill_type !== 'TRADE' ? KIND[t.fill_type] ?? t.fill_type.toLowerCase() : t.side === 'BUY' ? 'Buy' : 'Sell'}
                  </td>
                  <td>{qty(Math.abs(t.quantity))}</td>
                  <td>{t.price ? sharePrice(t.price, t.instrument_currency) : '–'}</td>
                  <td>{t.net_value != null ? cash(Math.abs(t.net_value), acc) : '–'}</td>
                  <td>{t.fees ? cash(Math.abs(t.fees), acc) : '–'}</td>
                  <td className={tone(t.realised_pl)}>{t.realised_pl ? cashSigned(t.realised_pl, acc) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty className="min-h-32">No trades match.</Empty>
        )}
      </Card>
      {rows.length > 1000 && <p className="text-xs text-muted-foreground">The newest 1,000 trades are shown; choose a year to see the others.</p>}
    </div>
  )
}
