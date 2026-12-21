import { ChevronDown, ImageDown, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { Stat } from '@/components/app/bits'
import { BAR_FIT, BAR_TIP, EChart, FOCUS, axisTip, baseOption, useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { money, pctSigned } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

const YEAR_OPTIONS = [5, 10, 15, 20, 30]
const QUICK_AMOUNTS = [1000, 10000, 25000, 100000]

type SimRow = {
  year: number
  sharesDrip: number
  sharesNoDrip: number
  divPerShare: number
  price: number
  incomeDrip: number
  incomeNoDrip: number
  valueDrip: number
  valueNoDrip: number
  costBasis: number
  yocDrip: number
  yocNoDrip: number
  yocDripGross: number
  yocNoDripGross: number
  cumDivDrip: number
  cumDivNoDrip: number
}

function simulate(opts: {
  startAmount: number
  price0: number
  annualDiv0: number
  years: number
  annualContrib: number
  timing: 'start' | 'end'
  divGrowth: number
  priceGrowth: number
  taxRate: number
}): SimRow[] {
  const { startAmount, price0, annualDiv0, years, annualContrib, timing, divGrowth, priceGrowth, taxRate } = opts
  const afterTax = Math.max(0, 1 - taxRate)
  let sharesDrip = price0 > 0 ? startAmount / price0 : 0
  let sharesNoDrip = sharesDrip
  let costBasis = startAmount
  let cumDivDrip = 0
  let cumDivNoDrip = 0
  const rows: SimRow[] = []

  for (let y = 1; y <= years; y++) {
    const divPerShare = annualDiv0 * (1 + divGrowth) ** (y - 1)
    const startPrice = price0 * (1 + priceGrowth) ** (y - 1)
    const price = price0 * (1 + priceGrowth) ** y
    if (annualContrib > 0 && timing === 'start' && startPrice > 0) {
      sharesDrip += annualContrib / startPrice
      sharesNoDrip += annualContrib / startPrice
      costBasis += annualContrib
    }
    const grossDrip = sharesDrip * divPerShare
    const netDrip = grossDrip * afterTax
    const grossNoDrip = sharesNoDrip * divPerShare
    const netNoDrip = grossNoDrip * afterTax
    cumDivDrip += netDrip
    cumDivNoDrip += netNoDrip
    if (price > 0) {
      sharesDrip += netDrip / price
    }
    if (annualContrib > 0 && timing === 'end' && price > 0) {
      sharesDrip += annualContrib / price
      sharesNoDrip += annualContrib / price
      costBasis += annualContrib
    }
    const valueDrip = sharesDrip * price
    const valueNoDrip = sharesNoDrip * price + cumDivNoDrip
    rows.push({
      year: y,
      sharesDrip,
      sharesNoDrip,
      divPerShare,
      price,
      incomeDrip: netDrip,
      incomeNoDrip: netNoDrip,
      valueDrip,
      valueNoDrip,
      costBasis,
      yocDrip: costBasis > 0 ? netDrip / costBasis : 0,
      yocNoDrip: costBasis > 0 ? netNoDrip / costBasis : 0,
      yocDripGross: costBasis > 0 ? grossDrip / costBasis : 0,
      yocNoDripGross: costBasis > 0 ? grossNoDrip / costBasis : 0,
      cumDivDrip,
      cumDivNoDrip,
    })
  }
  return rows
}

export function DripCalc({ t, price, annualDiv, defaultDivGrowth }: { t: string; price: number; annualDiv: number; defaultDivGrowth?: number | null }) {
  const { pref, setPref } = useSettings()
  const c = useChartColors()
  const clampedGrowth = useMemo(() => {
    if (defaultDivGrowth == null || !Number.isFinite(defaultDivGrowth)) return 5
    return Math.round(Math.max(0, Math.min(15, defaultDivGrowth * 100)) * 10) / 10
  }, [defaultDivGrowth])

  const startAmount = Math.max(0, Number(pref<number>('ui2', 'drip_amount', 10000)) || 0)
  const years = YEAR_OPTIONS.includes(pref<number>('ui2', 'drip_years', 10)) ? pref<number>('ui2', 'drip_years', 10) : 10
  const contribInput = Math.max(0, Number(pref<number>('ui2', 'drip_contrib', 0)) || 0)
  const contribFreq = pref<'annual' | 'monthly'>('ui2', 'drip_freq', 'annual')
  const contribTiming = pref<'start' | 'end'>('ui2', 'drip_timing', 'start')
  const annualContrib = contribFreq === 'monthly' ? contribInput * 12 : contribInput
  const taxPct = Math.max(0, Math.min(60, Number(pref<number>('ui2', 'drip_tax', 15)) || 0))
  const dripOn = pref<boolean>('ui2', 'drip_on', true)
  const chartMode = pref<'income' | 'value'>('ui2', 'drip_chart', 'income')

  const [divGrowthPct, setDivGrowthPct] = useState(clampedGrowth)
  const [priceGrowthPct, setPriceGrowthPct] = useState(6)
  const [showTable, setShowTable] = useState(false)
  const [exp, setExp] = useState<ExportSpec | null>(null)

  useEffect(() => {
    setDivGrowthPct(clampedGrowth)
    setPriceGrowthPct(6)
  }, [t, clampedGrowth])

  const rows = useMemo(
    () =>
      simulate({
        startAmount,
        price0: price,
        annualDiv0: annualDiv,
        years,
        annualContrib,
        timing: contribTiming,
        divGrowth: divGrowthPct / 100,
        priceGrowth: priceGrowthPct / 100,
        taxRate: taxPct / 100,
      }),
    [startAmount, price, annualDiv, years, annualContrib, contribTiming, divGrowthPct, priceGrowthPct, taxPct],
  )
  const last = rows[rows.length - 1]

  const chartOption = useMemo(() => {
    if (!rows.length) return null
    const o = baseOption(c)
    const labels = rows.map((r) => `Yr ${r.year}`)
    const isIncome = chartMode === 'income'
    const sDrip = rows.map((r) => +(isIncome ? r.incomeDrip : r.valueDrip).toFixed(2))
    const sNo = rows.map((r) => +(isIncome ? r.incomeNoDrip : r.valueNoDrip).toFixed(2))
    return {
      ...o,
      grid: { ...o.grid, top: 20 },
      xAxis: { ...o.xAxis, type: 'category', data: labels },
      yAxis: {
        ...o.yAxis,
        scale: false,
        min: 0,
        axisLabel: { ...o.yAxis.axisLabel, formatter: (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${v}`) },
      },
      tooltip: {
        ...o.tooltip,
        ...BAR_TIP,
        formatter: axisTip(c, (_i, x) => money(x)),
      },
      series: dripOn
        ? [
            { type: 'bar', name: 'With DRIP', data: sDrip, itemStyle: { color: c.series[0], borderRadius: [3, 3, 0, 0] }, ...BAR_FIT, ...FOCUS },
            { type: 'bar', name: 'Without DRIP', data: sNo, itemStyle: { color: c.series[2], borderRadius: [3, 3, 0, 0] }, ...BAR_FIT, ...FOCUS },
          ]
        : [{ type: 'bar', name: 'Without DRIP', data: sNo, itemStyle: { color: c.series[2], borderRadius: [3, 3, 0, 0] }, ...BAR_FIT, ...FOCUS }],
    }
  }, [rows, chartMode, dripOn, c])

  const reset = () => {
    setPref('ui2', 'drip_amount', 10000)
    setPref('ui2', 'drip_years', 10)
    setPref('ui2', 'drip_contrib', 0)
    setPref('ui2', 'drip_freq', 'annual')
    setPref('ui2', 'drip_timing', 'start')
    setPref('ui2', 'drip_tax', 15)
    setPref('ui2', 'drip_on', true)
    setDivGrowthPct(clampedGrowth)
    setPriceGrowthPct(6)
  }

  const endIncome = last ? (dripOn ? last.incomeDrip : last.incomeNoDrip) : 0
  const endYoc = last ? (dripOn ? last.yocDrip : last.yocNoDrip) : 0
  const endYocGross = last ? (dripOn ? last.yocDripGross : last.yocNoDripGross) : 0
  const endVal = last ? (dripOn ? last.valueDrip : last.valueNoDrip) : 0
  const endCum = last ? (dripOn ? last.cumDivDrip : last.cumDivNoDrip) : 0
  const dripBonus = last ? last.valueDrip - last.valueNoDrip : 0
  const curYield = price > 0 ? annualDiv / price : 0
  const curYieldNet = curYield * Math.max(0, 1 - taxPct / 100)

  return (
    <Card className="min-w-0 p-card">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold">Dividend &amp; DRIP calculator</h2>
          <p className="text-xs text-muted-foreground">
            Pre-filled with {t} at {money(price)} · {money(annualDiv)}/share ({(curYield * 100).toFixed(2)}% yield) · after {taxPct}% dividend tax
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-[13px]">
            Reinvest (DRIP)
            <Switch checked={dripOn} onCheckedChange={(v) => setPref('ui2', 'drip_on', v)} aria-label="Reinvest dividends (DRIP)" />
          </label>
          <Hint label="Reset assumptions to defaults">
            <Button size="icon" variant="ghost" aria-label="Reset calculator" onClick={reset}>
              <RotateCcw />
            </Button>
          </Hint>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-6">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Starting investment ($)
          <Input
            type="number"
            min={0}
            step={500}
            value={startAmount}
            onChange={(e) => setPref('ui2', 'drip_amount', Math.max(0, Number(e.target.value) || 0))}
            className="h-8 num text-foreground"
          />
          <span className="flex flex-wrap gap-1 pt-0.5">
            {QUICK_AMOUNTS.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => setPref('ui2', 'drip_amount', a)}
                className={cn('rounded border px-1.5 py-0.5 text-[10.5px] hover:bg-secondary', startAmount === a && 'border-primary bg-secondary font-semibold text-foreground')}
              >
                ${a >= 1000 ? `${a / 1000}k` : a}
              </button>
            ))}
          </span>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="flex items-center justify-between gap-1">
            <span>{contribFreq === 'monthly' ? 'Monthly contrib. ($)' : 'Annual contrib. ($)'}</span>
            <Segmented
              label="Contribution frequency"
              value={contribFreq}
              onChange={(v) => setPref('ui2', 'drip_freq', v)}
              options={[{ value: 'annual', label: 'Yr' }, { value: 'monthly', label: 'Mo' }]}
              itemClassName="h-5 px-1.5 text-[10.5px]"
            />
          </span>
          <Input
            type="number"
            min={0}
            step={contribFreq === 'monthly' ? 50 : 250}
            value={contribInput}
            onChange={(e) => setPref('ui2', 'drip_contrib', Math.max(0, Number(e.target.value) || 0))}
            className="h-8 num text-foreground"
          />
          <span className="flex items-center justify-between gap-1 pt-0.5 text-[10.5px]">
            <span>Timing:</span>
            <button
              type="button"
              onClick={() => setPref('ui2', 'drip_timing', contribTiming === 'start' ? 'end' : 'start')}
              className="rounded border px-1.5 py-0.5 font-medium text-foreground hover:bg-secondary"
            >
              {contribTiming === 'start' ? 'Start of yr' : 'End of yr'}
            </button>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Horizon (years)
          <Segmented
            label="Horizon in years"
            value={String(years)}
            onChange={(v) => setPref('ui2', 'drip_years', Number(v))}
            options={YEAR_OPTIONS.map((y) => ({ value: String(y), label: `${y}Y` }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Dividend growth / yr (%)
          <Input
            type="number"
            min={-20}
            max={40}
            step={0.5}
            value={divGrowthPct}
            onChange={(e) => setDivGrowthPct(Number(e.target.value) || 0)}
            className="h-8 num text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Price growth / yr (%)
          <Input
            type="number"
            min={-20}
            max={40}
            step={0.5}
            value={priceGrowthPct}
            onChange={(e) => setPriceGrowthPct(Number(e.target.value) || 0)}
            className="h-8 num text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Dividend tax (%)
          <Input
            type="number"
            min={0}
            max={60}
            step={1}
            value={taxPct}
            onChange={(e) => setPref('ui2', 'drip_tax', Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
            className="h-8 num text-foreground"
          />
        </label>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-4 rounded-xl border bg-panel/50 p-4 md:grid-cols-4">
        <Stat label={`Year ${years} annual income`} value={money(endIncome)} sub={`${money(endIncome / 12)} / month`} />
        <Stat
          label={`Year ${years} yield on cost`}
          tip="After-tax and pre-tax annual dividend divided by total cost basis, compared to today's yield."
          value={`${(endYoc * 100).toFixed(2)}%`}
          sub={`Pre-tax ${(endYocGross * 100).toFixed(2)}% · vs ${(curYield * 100).toFixed(2)}%${taxPct > 0 ? ` (${(curYieldNet * 100).toFixed(2)}% net)` : ''} today`}
        />
        <Stat
          label={`Year ${years} ending value`}
          value={money(endVal)}
          sub={dripOn && dripBonus > 0 ? `${money(dripBonus)} extra from DRIP` : `cost basis ${money(last?.costBasis ?? startAmount)}`}
        />
        <Stat label="Total dividends earned" value={money(endCum)} sub={dripOn ? 'reinvested automatically' : 'taken as cash'} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Segmented
          label="Chart view"
          value={chartMode}
          onChange={(v) => setPref('ui2', 'drip_chart', v)}
          options={[{ value: 'income', label: 'Annual income' }, { value: 'value', label: 'Portfolio value' }]}
        />
        <div className="flex items-center gap-3 pl-2 text-xs text-muted-foreground">
          {dripOn && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px]" style={{ background: c.series[0] }} /> With DRIP
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: c.series[2] }} /> Without DRIP
          </span>
        </div>
        <div className="grow" />
        <Hint label="Export projection chart as PNG or CSV">
          <Button
            size="icon"
            variant="ghost"
            aria-label="Export chart"
            disabled={!chartOption}
            onClick={() =>
              setExp({
                title: `${t} · DRIP ${chartMode === 'income' ? 'annual income' : 'portfolio value'}`,
                subtitle: `${money(startAmount)} start · ${years}Y · ${pctSigned(divGrowthPct / 100, 1)} div growth`,
                name: `${t} DRIP projection`,
                legend: [
                  ...(dripOn ? [{ name: 'With DRIP', color: c.series[0] }] : []),
                  { name: 'Without DRIP', color: c.series[2] },
                ],
                echarts: () => chartOption,
                source: `Simulation from ${t} current price & dividend`,
                csv: () =>
                  [
                    ['Year', 'Shares (DRIP)', 'Div/share', 'Annual income (DRIP)', 'Annual income (no DRIP)', 'Value (DRIP)', 'Value (no DRIP)', 'YoC after-tax (DRIP) %', 'YoC pre-tax (DRIP) %'],
                    ...rows.map((r) => [
                      r.year,
                      r.sharesDrip.toFixed(4),
                      r.divPerShare.toFixed(4),
                      r.incomeDrip.toFixed(2),
                      r.incomeNoDrip.toFixed(2),
                      r.valueDrip.toFixed(2),
                      r.valueNoDrip.toFixed(2),
                      (r.yocDrip * 100).toFixed(2),
                      (r.yocDripGross * 100).toFixed(2),
                    ]),
                  ]
                    .map((row) => row.join(','))
                    .join('\r\n'),
              })
            }
          >
            <ImageDown />
          </Button>
        </Hint>
      </div>
      <div className="mt-2">{chartOption && <EChart hoverTip option={chartOption} className="h-[240px]" />}</div>

      <button
        type="button"
        onClick={() => setShowTable((s) => !s)}
        className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
      >
        <ChevronDown className={cn('size-4 transition-transform', showTable && 'rotate-180')} />
        {showTable ? 'Hide year-by-year schedule' : 'Show year-by-year schedule'}
      </button>
      {showTable && (
        <div className="mt-2 overflow-x-auto rounded-lg border">
          <table className="tbl tight">
            <thead>
              <tr>
                <th>Year</th>
                <th>Shares</th>
                <th>Div / share</th>
                <th>Annual income</th>
                <th>YoC (after tax)</th>
                <th>YoC (pre-tax)</th>
                <th>Ending value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.year}>
                  <td>Year {r.year}</td>
                  <td>{(dripOn ? r.sharesDrip : r.sharesNoDrip).toFixed(2)}</td>
                  <td>${r.divPerShare.toFixed(4)}</td>
                  <td className="font-semibold">{money(dripOn ? r.incomeDrip : r.incomeNoDrip)}</td>
                  <td>{((dripOn ? r.yocDrip : r.yocNoDrip) * 100).toFixed(2)}%</td>
                  <td className="text-muted-foreground">{((dripOn ? r.yocDripGross : r.yocNoDripGross) * 100).toFixed(2)}%</td>
                  <td>{money(dripOn ? r.valueDrip : r.valueNoDrip)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
