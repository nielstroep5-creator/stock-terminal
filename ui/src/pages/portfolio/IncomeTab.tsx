import { Download, HandCoins, ImageDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Logo } from '@/components/app/Logo'
import { Card } from '@/components/app/Page'
import { useSortPref } from '@/components/app/SortTh'
import { Empty, H2, HowToRead, Stat } from '@/components/app/bits'
import { BAR_FIT, BAR_TIP, EChart, FOCUS_SELF, baseOption, useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { useCsvExport } from '@/lib/csv'
import { day, fmt } from '@/lib/format'
import { useMoney, usePortfolio, useStoredThenFresh } from './common'

type MonthItem = { t212_ticker: string; ticker?: string | null; name: string; amount: number }
type MonthBucket = { ym: string; label: string; total: number; items: MonthItem[] }
type IncomeHolding = {
  t212_ticker: string
  ticker?: string | null
  name: string
  shares: number
  frequency: string
  per_year: number
  annual_per_share: number
  div_currency: string
  annual_income: number
  share_of_income: number
  yield_now?: number | null
  yield_on_cost?: number | null
  pay_months: number[]
  next_ex?: string | null
  next_pay?: string | null
  source: string
}
type IncomeData = {
  empty: boolean
  account_currency: string
  annual_total?: number
  monthly_avg?: number
  portfolio_yield?: number | null
  yield_on_cost?: number | null
  received_12m?: number
  paying_count?: number
  total_count?: number
  months?: MonthBucket[]
  holdings?: IncomeHolding[]
  notes?: string[]
}

const href = (t212: string) => `/portfolio/${encodeURIComponent(t212)}`
const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function IncomeTab() {
  const nav = useNavigate()
  const c = useChartColors()
  const csvExport = useCsvExport()
  const sort = useSortPref('pf_inc_sort', 'annual_income:desc', ['name', 'frequency'])
  const { data: pf } = usePortfolio()
  const { m, cur, rate } = useMoney(pf?.account_currency, pf?.other_currency, pf?.fx?.rate)
  const { data: d, loading } = useStoredThenFresh<IncomeData>('income', '/api/portfolio/income')
  const [exp, setExp] = useState<ExportSpec | null>(null)

  const months = useMemo(() => d?.months ?? [], [d])
  const holdings = useMemo(() => d?.holdings ?? [], [d])

  const barOption = useMemo(() => {
    if (!months.length) return null
    const o = baseOption(c)
    const vals = months.map((b) => +(b.total * rate).toFixed(2))
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)
    return {
      ...o,
      grid: { ...o.grid, top: 22 },
      xAxis: { ...o.xAxis, type: 'category', data: months.map((b) => b.label) },
      yAxis: { ...o.yAxis, scale: false, min: 0, axisLabel: { ...o.yAxis.axisLabel, formatter: (x: number) => m(x / (rate || 1), 0) } },
      tooltip: {
        ...o.tooltip,
        ...BAR_TIP,
        formatter: (ps: { dataIndex: number }[]) => {
          const b = months[ps[0].dataIndex]
          if (!b) return ''
          const top = b.items.slice(0, 6)
          const more = b.items.length - top.length
          const lines = top.map((it) => `<div style="display:flex;justify-content:space-between;gap:12px"><span>${it.ticker || it.name}</span><b>${m(it.amount, 2)}</b></div>`).join('')
          return `<b>${b.label}</b><div style="margin-top:2px">Total: <b>${m(b.total, 2)}</b></div>${lines ? `<div style="margin-top:4px;border-top:1px solid ${c.border};padding-top:4px;font-size:11.5px">${lines}${more > 0 ? `<div style="opacity:.7">and ${more} more</div>` : ''}</div>` : ''}`
        },
      },
      series: [
        {
          type: 'bar',
          name: 'Projected income',
          data: vals,
          itemStyle: { color: c.series[0], borderRadius: [4, 4, 0, 0] },
          ...BAR_FIT,
          ...FOCUS_SELF,
          markLine: avg > 0
            ? {
                symbol: 'none',
                silent: true,
                lineStyle: { type: 'dashed', color: c.muted },
                data: [{ yAxis: avg }],
                label: {
                  formatter: `avg ${m(avg / (rate || 1), 0)}`,
                  position: 'insideEndTop',
                  color: c.muted,
                  fontSize: 11,
                  backgroundColor: c.card,
                  borderColor: c.border,
                  borderWidth: 1,
                  borderRadius: 4,
                  padding: [2, 6],
                },
              }
            : undefined,
        },
      ],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [months, c, rate, cur])

  if (loading || !d) {
    return (
      <Card>
        <Empty>Estimating your projected dividend income…</Empty>
      </Card>
    )
  }
  if (d.empty || !holdings.length) {
    return (
      <Card>
        <Empty className="min-h-48">
          <span className="mb-1 flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground">
            <HandCoins className="size-5" />
          </span>
          <span className="text-[15px] font-semibold text-foreground">No dividend-paying holdings found</span>
          <span className="max-w-md">Once you hold stocks or ETFs with a regular dividend history, this tab forecasts your monthly payouts for the next 12 months.</span>
        </Empty>
      </Card>
    )
  }

  const sorted = sort.sort(holdings, (h, k) => {
    if (k === 'name') return h.name
    if (k === 'frequency') return h.frequency
    if (k === 'shares') return h.shares
    if (k === 'annual_per_share') return h.annual_per_share
    if (k === 'share_of_income') return h.share_of_income
    if (k === 'yield_now') return h.yield_now
    if (k === 'yield_on_cost') return h.yield_on_cost
    if (k === 'next_ex') return h.next_ex
    return h.annual_income
  })

  const saveCsv = async () => {
    await csvExport(
      `Portfolio projected income`,
      ['Holding', 'Ticker', 'Shares', 'Frequency', 'Annual / share', 'Div. currency', `Annual income (${cur})`, 'Share %', 'Yield %', 'Yield on cost %', 'Next ex-date'],
      sorted.map((h) => [
        h.name,
        h.ticker ?? h.t212_ticker,
        h.shares,
        h.frequency,
        h.annual_per_share,
        h.div_currency,
        +(h.annual_income * rate).toFixed(2),
        +(h.share_of_income * 100).toFixed(2),
        has(h.yield_now) ? +(h.yield_now * 100).toFixed(2) : '',
        has(h.yield_on_cost) ? +(h.yield_on_cost * 100).toFixed(2) : '',
        h.next_ex ?? '',
      ]),
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <Card className="grid grid-cols-2 gap-x-6 gap-y-4 p-card md:grid-cols-4">
        <Stat
          label="Projected annual income"
          tip="Gross estimate for the next 12 months based on current shares and each holding's latest regular dividend."
          value={m(d.annual_total, 2)}
          sub={`${d.paying_count ?? 0} of ${d.total_count ?? 0} holdings pay dividends`}
        />
        <Stat
          label="Monthly average"
          tip="Projected annual income divided by 12."
          value={m(d.monthly_avg, 2)}
          sub={has(d.received_12m) && d.received_12m > 0 ? `${m(d.received_12m, 0)} received last 12M` : 'gross, before tax'}
        />
        <Stat
          label="Portfolio yield"
          tip="Projected annual income divided by the current value of all open holdings."
          value={has(d.portfolio_yield) ? fmt(d.portfolio_yield, 'pct2') : '–'}
          sub="on current value"
        />
        <Stat
          label="Yield on cost"
          tip="Projected annual income divided by what you paid for your open holdings."
          value={has(d.yield_on_cost) ? fmt(d.yield_on_cost, 'pct2') : '–'}
          sub="on invested cost"
        />
      </Card>

      <Card className="min-w-0 p-card">
        <H2
          side={
            <Hint label="Export chart as PNG or CSV">
              <Button
                size="icon"
                variant="ghost"
                aria-label="Export chart"
                disabled={!barOption}
                onClick={() =>
                  setExp({
                    title: 'Projected monthly dividend income',
                    subtitle: `Next 12 months · gross estimates in ${cur}`,
                    name: 'Portfolio projected dividend income',
                    legend: [{ name: 'Projected income', color: c.series[0] }],
                    echarts: () => barOption,
                    source: 'Data: current holdings, Yahoo Finance dividends',
                    csv: () => [['Month', `Projected (${cur})`], ...months.map((b) => [b.label, (b.total * rate).toFixed(2)])].map((r) => r.join(',')).join('\r\n'),
                  })
                }
              >
                <ImageDown />
              </Button>
            </Hint>
          }
        >
          Projected monthly income (next 12 months)
        </H2>
        {barOption && <EChart focusPeriod option={barOption} className="h-[260px]" />}
      </Card>

      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <h2 className="text-[15px] font-semibold">Income by holding</h2>
          <Button size="sm" onClick={() => void saveCsv()}>
            <Download /> CSV
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="tbl tight sticky-first edge">
            <thead>
              <tr>
                {sort.th('name', 'Holding', { left: true })}
                {sort.th('shares', 'Shares', { className: 'max-sm:hidden' })}
                {sort.th('frequency', 'Schedule', { left: true, className: 'max-md:hidden' })}
                {sort.th('annual_per_share', 'Annual / sh', { className: 'max-md:hidden' })}
                {sort.th('annual_income', 'Annual income')}
                {sort.th('share_of_income', 'Share', { className: 'max-sm:hidden' })}
                {sort.th('yield_now', 'Yield')}
                {sort.th('yield_on_cost', 'YoC', { tip: 'Yield on cost: projected annual dividend divided by what you paid.', className: 'max-lg:hidden' })}
                {sort.th('next_ex', 'Next ex-date', { className: 'max-lg:hidden' })}
              </tr>
            </thead>
            <tbody>
              {sorted.map((h) => (
                <tr key={h.t212_ticker} className="cursor-pointer" onClick={() => nav(href(h.t212_ticker))}>
                  <td>
                    <div className="flex items-center gap-2">
                      <Logo t={h.ticker || h.t212_ticker} size={18} keep />
                      <div className="min-w-0">
                        <div className="max-w-52 truncate font-medium">{h.name}</div>
                        {h.ticker && <div className="text-[11px] text-muted-foreground">{h.ticker}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="max-sm:hidden">{h.shares.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
                  <td className="text-left! text-muted-foreground max-md:hidden">{h.frequency}</td>
                  <td className="max-md:hidden">{h.annual_per_share.toFixed(h.annual_per_share < 1 ? 4 : 2)} <span className="text-[11px] text-muted-foreground">{h.div_currency}</span></td>
                  <td className="font-semibold">{m(h.annual_income, 2)}</td>
                  <td className="text-muted-foreground max-sm:hidden">{fmt(h.share_of_income, 'pct')}</td>
                  <td>{has(h.yield_now) ? fmt(h.yield_now, 'pct2') : '–'}</td>
                  <td className="text-muted-foreground max-lg:hidden">{has(h.yield_on_cost) ? fmt(h.yield_on_cost, 'pct2') : '–'}</td>
                  <td className="text-muted-foreground max-lg:hidden">{h.next_ex ? day(h.next_ex, false) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-3">
          <HowToRead>
            Projections are gross estimates (before dividend withholding tax) using your current share counts, each holding&apos;s latest regular dividend rate, and its historical payout months. Special dividends are left out.
            {!!d.notes?.length && <span className="mt-1 block text-flag">{d.notes.join(' · ')}</span>}
          </HowToRead>
        </div>
      </Card>
    </div>
  )
}
