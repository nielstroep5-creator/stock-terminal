import { useQuery } from '@tanstack/react-query'
import { Calculator, Landmark, Minus, Plus, RotateCcw } from 'lucide-react'
import { Bone } from '@/components/app/Skeleton'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Card } from '@/components/app/Page'
import { Empty, H2, Kv, Stat } from '@/components/app/bits'
import { BAR_FIT, BAR_TIP, EChart, FOCUS_SELF, STRIPES, baseOption, useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, day, fmt, money, pctSigned, tone } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type N = number | null | undefined
type Year = { fy: number; end: string; fcf?: N; revenue?: N; sbc?: N; credit_loss_provision?: N; net_income?: N; d_and_a?: N; capex?: N }
/** A company that lends to its customers with the new loans under investing (MercadoLibre): see /api/dcf. */
type Lender = { provision: number; earnings?: N; loans: number; debt_share?: N; lent_fy: { fy: number; lent: number; investing: number } }
export type DcfData = {
  ok: boolean
  reason?: string
  kind?: 'bank' | 'insurer' | null
  price?: N
  beta?: N
  price_date?: string | null
  market_cap?: N
  shares?: N
  debt: number
  cash: number
  minority: number
  net_debt: number
  ttm: { fcf?: N; revenue?: N; sbc?: N; from_fy?: number }
  history: Year[]
  cagr: { revenue?: N; fcf?: N }
  revenue_est: { fy: number; growth: number }[]
  ltg?: N
  lender?: Lender | null
}

/** earn (lenders only): net income + depreciation − capex, what it makes without growing its balance sheet */
type Start = 'ttm' | 'avg3' | 'own' | 'earn'
/** What one stock remembers (group "dcf", key = ticker): only what was changed, the rest follows the defaults. */
type Saved = { start?: Start; own?: number; sbc?: boolean; g1?: number; g2?: number; lender?: boolean; lenderDebt?: boolean }
/** loans / loanShare: a lender's loan book, and the part of its growth that costs the shareholders cash (0 = not counted). */
type Inputs = { base: number; g1: number; g2: number; gt: number; r: number; loans: number; loanShare: number }

const YEARS = 10
const STAGE1 = 5
const RATE = 0.09
const TERMINAL = 0.025
const r1 = (x: number) => Math.round(x * 1000) / 1000
const usd = (v: N) => (typeof v === 'number' && Number.isFinite(v) ? (v < 0 ? '−$' : '$') + big(Math.abs(v)) : '–')

/** Growth of year i (1-based): stage 1, then stage 2. */
const growthOf = (x: Inputs, i: number) => (i <= STAGE1 ? x.g1 : x.g2)

/** The whole model: free cash flow per year, its value today, the terminal value and the value per share. */
function run(x: Inputs, netDebt: number, shares: number) {
  const flows: { fcf: number; pv: number; loans: number }[] = []
  let f = x.base
  let book = x.loans
  let pv = 0
  for (let i = 1; i <= YEARS; i++) {
    const g = growthOf(x, i)
    f *= 1 + g
    // a lender's loan book grows with the business; the new loans are cash the shareholders put in
    const lent = book * g * x.loanShare
    book *= 1 + g
    const p = (f - lent) / (1 + x.r) ** i
    flows.push({ fcf: f - lent, pv: p, loans: lent })
    pv += p
  }
  const tv = (f * (1 + x.gt) - book * x.gt * x.loanShare) / (x.r - x.gt)
  const pvTv = tv / (1 + x.r) ** YEARS
  const ev = pv + pvTv
  const equity = ev - netDebt
  return { flows, pv, tv, pvTv, ev, equity, perShare: equity / shares }
}

/** Reverse DCF: the one growth rate for all 10 years at which the model gives today's price. */
function impliedGrowth(x: Inputs, netDebt: number, shares: number, price: number): { g: number; edge?: 'low' | 'high' } | null {
  if (x.base <= 0 || x.r <= x.gt) return null
  const at = (g: number) => run({ ...x, g1: g, g2: g }, netDebt, shares).perShare
  let lo = -0.5
  let hi = 1
  if (at(hi) < price) return { g: hi, edge: 'high' }
  if (at(lo) > price) return { g: lo, edge: 'low' }
  for (let k = 0; k < 60; k++) {
    const m = (lo + hi) / 2
    if (at(m) < price) lo = m
    else hi = m
  }
  return { g: (lo + hi) / 2 }
}

/** A percentage box with − and + buttons (steps of half a percent). Typing is kept until you leave the box. */
function PctField({ label, tip, value, onChange, min = -0.5, max = 1, note }: { label: string; tip: string; value: number; onChange: (v: number) => void; min?: number; max?: number; note?: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null)
  const set = (v: number) => onChange(r1(Math.min(max, Math.max(min, v))))
  const commit = () => {
    if (draft === null) return
    const v = parseFloat(draft.replace(',', '.').replace('%', ''))
    if (Number.isFinite(v)) set(v / 100)
    setDraft(null)
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Hint label={tip}>
          <span tabIndex={0} className="cursor-help text-[13px] text-muted-foreground underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">{label}</span>
        </Hint>
        <div className="grow" />
        <Button size="icon" variant="ghost" className="size-7" aria-label={`${label}: half a percent lower`} onClick={() => set(value - 0.005)}>
          <Minus />
        </Button>
        <div className="relative w-[76px]">
          <Input
            aria-label={label}
            inputMode="decimal"
            className="num h-7 pr-6 text-right"
            value={draft ?? (value * 100).toFixed(1)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />
          <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
        </div>
        <Button size="icon" variant="ghost" className="size-7" aria-label={`${label}: half a percent higher`} onClick={() => set(value + 0.005)}>
          <Plus />
        </Button>
      </div>
      {note && <div className="text-xs text-muted-foreground">{note}</div>}
    </div>
  )
}

/** An amount in dollars, typed in millions or billions (whichever fits the company). */
function MoneyField({ value, unit, onChange }: { value: number; unit: 1e6 | 1e9; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const v = parseFloat(draft.replace(',', '.'))
    if (Number.isFinite(v)) onChange(v * unit)
    setDraft(null)
  }
  return (
    <div className="relative w-[120px]">
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">$</span>
      <Input
        aria-label="Your own starting free cash flow"
        inputMode="decimal"
        className="num h-7 pr-7 pl-5 text-right"
        value={draft ?? String(Math.round((value / unit) * 100) / 100)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">{unit === 1e9 ? 'B' : 'M'}</span>
    </div>
  )
}

/** The growth the stage-1 box starts at, and where it comes from. */
function suggested(d: DcfData): { g: number; why: string } {
  const clamp = (x: number) => Math.round(Math.min(0.25, Math.max(-0.05, x)) * 200) / 200
  const est = d.revenue_est.slice(0, 2)
  if (est.length) {
    const g = est.reduce((a, b) => a + b.growth, 0) / est.length
    return { g: clamp(g), why: `analysts expect revenue ${pctSigned(g, 1)} a year (FY${est[0].fy}${est.length > 1 ? `–FY${est[est.length - 1].fy}` : ''})` }
  }
  if (typeof d.cagr.revenue === 'number') return { g: clamp(d.cagr.revenue), why: `revenue grew ${pctSigned(d.cagr.revenue, 1)} a year over the last 5 years` }
  if (typeof d.cagr.fcf === 'number') return { g: clamp(d.cagr.fcf), why: `free cash flow grew ${pctSigned(d.cagr.fcf, 1)} a year over the last 5 years` }
  return { g: 0.05, why: 'no growth history or estimates, so 5%' }
}

/** Discounted cash flow: what the company is worth if free cash flow grows the way you expect, and the growth today's price assumes. */
export function Dcf({ t, switcher }: { t: string; switcher: ReactNode }) {
  const { pref, setPref } = useSettings()
  const c = useChartColors()
  const q = useQuery({ queryKey: ['company', t, 'dcf'], queryFn: () => api.get<DcfData>(`/api/dcf/${t}?live=1`) })
  const d = q.data

  // discount rate and long-term growth are your own yardsticks: the same for every stock
  const r = pref<number>('ui2', 'dcf_rate', RATE)
  const gt = pref<number>('ui2', 'dcf_terminal', TERMINAL)
  const savedText = pref<string>('dcf', t, '')
  const saved = useMemo<Saved>(() => {
    try {
      return savedText ? (JSON.parse(savedText) as Saved) : {}
    } catch {
      return {}
    }
  }, [savedText])
  const save = (ch: Partial<Saved>) => setPref('dcf', t, JSON.stringify({ ...saved, ...ch }))

  const sug = useMemo(() => (d?.ok ? suggested(d) : null), [d])
  const g1 = saved.g1 ?? sug?.g ?? 0.05
  const g2 = saved.g2 ?? r1(Math.round(((g1 + gt) / 2) * 200) / 200)
  const ld = d?.lender ?? null
  const canEarn = typeof ld?.earnings === 'number'
  const start: Start = saved.start === 'earn' && !canEarn ? 'ttm' : (saved.start ?? (canEarn ? 'earn' : 'ttm'))
  const sbc = saved.sbc ?? false

  const hist = d?.history ?? []
  const last3 = hist.slice(-3)
  const avg = (k: 'fcf' | 'sbc' | 'credit_loss_provision') => (last3.length ? last3.reduce((a, y) => a + (y[k] ?? 0), 0) / last3.length : null)
  const ttmFcf = d?.ttm.fcf ?? null
  const startFcf = start === 'avg3' ? avg('fcf') : start === 'own' ? (saved.own ?? ttmFcf) : start === 'earn' ? (ld?.earnings ?? 0) : ttmFcf
  const sbcAmt = start === 'avg3' ? avg('sbc') : start === 'own' || start === 'earn' ? 0 : (d?.ttm.sbc ?? null)
  // a lender (MercadoLibre): free cash flow minus its credit losses (or its earnings), and every year pays for the
  // growth of its loan book
  const lender = !!ld && (saved.lender ?? true)
  const lenderDebt = lender && !!ld?.debt_share && (saved.lenderDebt ?? false)
  const lossAmt = !lender || start === 'own' || start === 'earn' ? 0 : start === 'avg3' ? (avg('credit_loss_provision') ?? 0) : (ld?.provision ?? 0)
  const base = (startFcf ?? 0) - (sbc && sbcAmt ? sbcAmt : 0) - lossAmt
  const unit: 1e6 | 1e9 = Math.abs(ttmFcf ?? 0) >= 1e9 ? 1e9 : 1e6

  const shares = d?.shares ?? 0
  const netDebt = d?.net_debt ?? 0
  const price = d?.price ?? null
  const x: Inputs = { base, g1, g2, gt, r, loans: lender ? (ld?.loans ?? 0) : 0, loanShare: lender ? 1 - (lenderDebt ? (ld?.debt_share ?? 0) : 0) : 0 }
  const valid = !!d?.ok && shares > 0 && r > gt
  const m = useMemo(() => (valid ? run(x, netDebt, shares) : null), [valid, base, g1, g2, gt, r, netDebt, shares, x.loans, x.loanShare]) // eslint-disable-line react-hooks/exhaustive-deps
  const implied = useMemo(() => (valid && price ? impliedGrowth(x, netDebt, shares, price) : null), [valid, base, gt, r, netDebt, shares, price, x.loans, x.loanShare]) // eslint-disable-line react-hooks/exhaustive-deps

  const option = useMemo(() => {
    if (!m) return null
    const labels = [...hist.map((y) => `FY${String(y.fy).slice(2)}`), d?.ttm.from_fy ? 'Start' : 'TTM', ...m.flows.map((_, i) => `Yr ${i + 1}`)]
    const past = [
      ...hist.map((y) =>
        start === 'earn'
          ? (y.net_income ?? 0) + (y.d_and_a ?? 0) - (y.capex ?? 0)
          : (y.fcf ?? 0) - (sbc ? (y.sbc ?? 0) : 0) - (lender ? (y.credit_loss_provision ?? 0) : 0),
      ),
      base,
    ]
    const o = baseOption(c)
    const nPast = past.length
    return {
      ...o,
      grid: { left: 4, right: 8, top: 14, bottom: 0, containLabel: true },
      xAxis: { ...o.xAxis, type: 'category', data: labels, axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
      yAxis: { ...o.yAxis, scale: false, axisLabel: { ...o.yAxis.axisLabel, formatter: (v: number) => usd(v) } },
      tooltip: {
        ...o.tooltip, ...BAR_TIP,
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0].dataIndex
          if (i < nPast) return `<b>${i < hist.length ? `FY${hist[i].fy}` : 'Starting point'}</b><br>${start === 'earn' ? 'Net income + depreciation − capex' : `Free cash flow${sbc ? ' after stock pay' : ''}${lender ? ' after credit losses' : ''}`}: <b>${usd(past[i])}</b>`
          const f = m.flows[i - nPast]
          const g = growthOf(x, i - nPast + 1)
          const lent = f.loans ? `<br>of which growth of the loan book: <b>${usd(-f.loans)}</b>` : ''
          return `<b>Year ${i - nPast + 1} (projected)</b><br>Free cash flow: <b>${usd(f.fcf)}</b> (${pctSigned(g, 1)})${lent}<br>Worth today: <b>${usd(f.pv)}</b>`
        },
      },
      series: [
        { name: 'Reported', type: 'bar', ...BAR_FIT, ...FOCUS_SELF, itemStyle: { color: c.primary, borderRadius: [3, 3, 0, 0] }, data: [...past, ...m.flows.map(() => null)] },
        // nothing positive to grow: projecting a loss 10 years forward (a deeper loss every year) says nothing
        { name: 'Projected', type: 'bar', ...BAR_FIT, ...FOCUS_SELF, barGap: '-100%', itemStyle: { color: c.primary + 'b3', decal: STRIPES, borderRadius: [3, 3, 0, 0] }, data: [...past.map(() => null), ...m.flows.map((f) => (base > 0 ? f.fcf : null))] },
        { name: 'Worth today', type: 'line', symbol: 'circle', symbolSize: 5, silent: true, lineStyle: { width: 1.5, type: 'dashed', color: c.muted }, itemStyle: { color: c.muted }, data: [...past.map(() => null), ...m.flows.map((f) => (base > 0 ? f.pv : null))] },
      ],
    }
  }, [m, hist, base, sbc, lender, start, c, d]) // eslint-disable-line react-hooks/exhaustive-deps

  const head = <div className="flex flex-wrap items-center gap-2">{switcher}</div>
  if (!d)
    return (
      <>
        {head}
        {q.isError ? (
          <Card><Empty>Could not load the numbers for the DCF.</Empty></Card>
        ) : (
          <div aria-busy className="flex flex-col gap-5">
            <Bone className="h-[92px] rounded-xl" />
            <div className="grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]"><Bone className="h-[420px] rounded-xl" /><Bone className="h-[420px] rounded-xl" /></div>
          </div>
        )}
      </>
    )
  if (!d.ok) return <>{head}<Card><Empty>No financial statements for {t}, so there is nothing to value.</Empty></Card></>
  if (d.kind)
    return (
      <>
        {head}
        <Card>
          <Empty>
            <b className="text-foreground">A DCF on free cash flow does not fit {d.kind === 'bank' ? 'a bank' : 'an insurer'}.</b>
            {d.kind === 'bank' ? 'For a bank, deposits and loans are the business, so its cash flow says little about what it earns.' : "An insurer's cash flow moves with the premiums it holds until claims are paid, not with what it earns."} Price to book and P/E on the Multiples view fit better.
          </Empty>
        </Card>
      </>
    )

  const upside = m && price ? m.perShare / price - 1 : null
  const changed = Object.keys(saved).length > 0
  const tvShare = m && m.ev > 0 ? m.pvTv / m.ev : null
  const sens = m
    ? [-0.02, -0.01, 0, 0.01, 0.02].map((dr) => ({
        r: r + dr,
        cells: [-0.04, -0.02, 0, 0.02, 0.04].map((dg) => (r + dr > gt ? run({ ...x, r: r + dr, g1: g1 + dg, g2: g2 + dg }, netDebt, shares).perShare : null)),
      }))
    : []

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {switcher}
        <div className="grow" />
        {changed && (
          <Button size="sm" variant="ghost" onClick={() => setPref('dcf', t, '')}>
            <RotateCcw /> Back to the suggested numbers
          </Button>
        )}
      </div>

      {ld && (
        <Card className="flex items-start gap-3 p-card text-[13px]">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"><Landmark className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{t} lends money to its customers, so this DCF works a little differently</div>
            <p className="mt-0.5 text-muted-foreground">
              It has a loan book of {usd(ld.loans)}. The money it lends out is not in its free cash flow, while the customer money flowing in is, so free
              cash flow makes a lender look much cheaper than it is. That is why the model starts from earnings{canEarn ? '' : ' (here: free cash flow minus its credit losses)'} and
              every projected year pays for the growth of the loan book. Free cash flow is one click away under "Starting point"; the switches below turn the loan book off or let
              loan-backed debt pay for part of it.
            </p>
          </div>
        </Card>
      )}

      <Card className="grid grid-cols-2 gap-x-6 gap-y-4 p-card md:grid-cols-4">
        <Stat label="Fair value per share" tip="What one share is worth if free cash flow grows the way you set it, valued at your discount rate." value={m && base > 0 ? money(m.perShare) : '–'} sub={m && base > 0 ? `equity ${usd(m.equity)}` : 'needs positive cash flow'} />
        <Stat label="Price" value={money(price)} sub={d.price_date ? day(d.price_date) : undefined} />
        <Stat
          label={upside !== null && base > 0 && upside < 0 ? 'Downside to fair value' : 'Upside to fair value'}
          tip="Fair value against today's price. Positive: the model says the stock is cheap; negative: expensive."
          value={<span className={base > 0 ? tone(upside) : undefined}>{base > 0 ? pctSigned(upside, 1) : '–'}</span>}
          sub={upside !== null && base > 0 ? (upside >= 0 ? 'cheaper than your model' : 'dearer than your model') : undefined}
        />
        <Stat
          label="Growth the price assumes"
          tip="Reverse DCF: the one yearly growth of free cash flow, for 10 years, at which the model gives today's price. Same discount rate, long-term growth and starting cash flow."
          value={implied ? (implied.edge === 'high' ? '> 100%' : implied.edge === 'low' ? '< −50%' : pctSigned(implied.g, 1)) : '–'}
          sub={implied ? 'a year for 10 years' : base <= 0 ? 'needs positive cash flow' : undefined}
        />
      </Card>

      <div className="grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <Card className="flex flex-col gap-3 p-card">
          <H2 className="mb-0">Your assumptions</H2>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
            <Hint label={`The free cash flow year 1 grows from. Last 12 months, the average of the last 3 fiscal years (smooths out a lumpy year), or your own number.${canEarn ? ` Earnings (for a lender like ${t}): net income + depreciation − capex. Its cash flow also holds the customer money and loans flowing in and out, which grow with the business and are not profit.` : ''}`}>
              <span tabIndex={0} className="w-fit cursor-help text-[13px] text-muted-foreground underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">{start === 'earn' ? 'Starting point: earnings' : 'Starting free cash flow'}</span>
            </Hint>
            <div className="grow" />
            {start === 'own' ? <MoneyField value={saved.own ?? ttmFcf ?? 0} unit={unit} onChange={(v) => save({ own: v })} /> : <span className="num text-[13px] font-semibold">{usd(startFcf)}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Starting point"
                value={start}
                onChange={(v) => save({ start: v, own: v === 'own' ? (saved.own ?? ttmFcf ?? 0) : saved.own })}
                options={[
                  ...(canEarn ? [{ value: 'earn' as const, label: 'Earnings' }] : []),
                  { value: 'ttm', label: d.ttm.from_fy ? `FY${d.ttm.from_fy}` : 'Last 12m' },
                  ...(last3.length === 3 ? [{ value: 'avg3' as const, label: '3Y avg' }] : []),
                  { value: 'own', label: 'Own' },
                ]}
              />
            </div>
            {start === 'earn' && <p className="text-xs text-muted-foreground">Net income already counts stock-based pay and credit losses as costs.</p>}
            {start !== 'own' && start !== 'earn' && (
              <label className="flex items-center gap-2 text-[13px]">
                <Switch checked={sbc} onCheckedChange={(v) => save({ sbc: v })} aria-label="Count stock-based pay as a cost" />
                <Hint label="Free cash flow does not count shares handed to employees as a cost, but they dilute you. On: stock-based pay is taken off the starting cash flow.">
                  <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">Count stock-based pay as a cost</span>
                </Hint>
                <div className="grow" />
                {sbc && sbcAmt ? <span className="num text-xs text-muted-foreground">−{usd(sbcAmt)}</span> : null}
              </label>
            )}
            {ld && (
              <>
                <label className="flex items-center gap-2 text-[13px]">
                  <Switch checked={lender} onCheckedChange={(v) => save({ lender: v })} aria-label="Pay for the loan book" />
                  <Hint label={`${t} lends money to its customers. Its operating cash flow adds back the expected loan losses as "non-cash", and the money it lends out sits under investing, so free cash flow never pays for the loans. On: the credit losses come off the starting free cash flow (Earnings already has them as a cost), and every projected year also pays for the growth of the loan book (loan book × that year's growth). At 0% growth that costs nothing extra.`}>
                    <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">Pay for the loan book</span>
                  </Hint>
                  <div className="grow" />
                  {lender && lossAmt ? <span className="num text-xs text-muted-foreground">−{usd(lossAmt)}</span> : null}
                </label>
                {lender && ld.debt_share ? (
                  <label className="flex items-center gap-2 text-[13px]">
                    <Switch checked={lenderDebt} onCheckedChange={(v) => save({ lenderDebt: v })} aria-label="Part of new loans paid with loan-backed debt" />
                    <Hint label={`Lenders borrow against their loans (securitizations, warehouse lines). On: the part of the loan book's growth that such debt pays for today (${fmt(ld.debt_share, 'pct')} for ${t}) is not counted as a cost to the shareholders.`}>
                      <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">Part paid with loan-backed debt</span>
                    </Hint>
                    <div className="grow" />
                    <span className="num text-xs text-muted-foreground">{fmt(ld.debt_share, 'pct')}</span>
                  </label>
                ) : null}
                {lender && (
                  <p className="text-xs text-muted-foreground">
                    {start === 'earn' && <>Net income + depreciation − capex = {usd(base)}. </>}
                    {start !== 'own' && start !== 'earn' && <>Free cash flow {usd(startFcf)} − credit losses {usd(lossAmt)}{sbc && sbcAmt ? <> − stock pay {usd(sbcAmt)}</> : null} = {usd(base)}. </>}
                    Each year also pays for {lenderDebt ? `${fmt(1 - (ld.debt_share ?? 0), 'pct')} of ` : ''}the growth of the {usd(ld.loans)} loan book.
                  </p>
                )}
              </>
            )}
            {base <= 0 && <p className="text-xs text-flag">The starting free cash flow is not positive, so the model has nothing to grow. Choose Own and type what you expect the company to make.</p>}
          </div>
          <div className="border-t" />
          <PctField
            label="Growth, years 1–5"
            tip="How fast free cash flow grows each year for the first five years."
            value={g1}
            onChange={(v) => save({ g1: v })}
            note={saved.g1 === undefined && sug ? <>Suggested: {sug.why}</> : sug ? <>Suggested {fmt(sug.g, 'pct')}: {sug.why}</> : undefined}
          />
          <PctField label="Growth, years 6–10" tip="Growth usually slows as a company gets bigger. Starts halfway between years 1–5 and the long-term growth." value={g2} onChange={(v) => save({ g2: v })} />
          <div className="border-t" />
          <PctField
            label="Long-term growth"
            tip="Growth every year after year 10, forever. Keep it at or below the economy's long-run growth (2–3%). The same for every stock."
            value={gt}
            min={-0.02}
            max={0.06}
            onChange={(v) => setPref('ui2', 'dcf_terminal', v)}
          />
          <PctField
            label="Discount rate"
            tip="The yearly return you want for the risk. Higher = future cash is worth less today. 8–10% is common for a large company. The same for every stock."
            value={r}
            min={0.03}
            max={0.25}
            onChange={(v) => setPref('ui2', 'dcf_rate', v)}
            note={<WaccHelper beta={d.beta} debt={d.debt} mcap={d.market_cap} onApply={(v) => setPref('ui2', 'dcf_rate', Math.min(0.25, Math.max(0.03, Math.round(v * 200) / 200)))} />}
          />
          {r <= gt && <p className="text-xs text-flag">The discount rate has to be above the long-term growth.</p>}
        </Card>

        <Card className="min-w-0 p-card">
          <H2 side={<span className="text-xs text-muted-foreground">{start === 'earn' ? `Net income + depreciation − capex${lender ? ', after loan growth' : ''}` : [sbc ? 'Free cash flow after stock-based pay' : 'Free cash flow', lender ? 'after credit losses and loan growth' : ''].filter(Boolean).join(' ')} · dashed: worth today</span>}>Free cash flow, past and projected</H2>
          {option ? <EChart option={option} className="h-[300px]" focusPeriod /> : <Empty>Set a discount rate above the long-term growth.</Empty>}
          <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
            <Kv label="Past 5 years, free cash flow" tip="Yearly growth over the last five fiscal years.">{d.cagr.fcf != null ? `${pctSigned(d.cagr.fcf, 1)} a year` : '–'}</Kv>
            <Kv label="Past 5 years, revenue">{d.cagr.revenue != null ? `${pctSigned(d.cagr.revenue, 1)} a year` : '–'}</Kv>
            <Kv label="Analysts, revenue" tip="Revenue growth the analysts expect for the coming fiscal years.">
              {d.revenue_est.length ? d.revenue_est.map((e) => `FY${String(e.fy).slice(2)} ${pctSigned(e.growth, 1)}`).join(' · ') : '–'}
            </Kv>
            <Kv label="Analysts, EPS next 5 years" tip="Earnings per share growth a year the analysts expect over the next five years (Yahoo).">{d.ltg != null ? `${pctSigned(d.ltg, 1)} a year` : '–'}</Kv>
          </div>
        </Card>
      </div>

      {m && base > 0 && (
        <ScenariosCard
          x={x}
          netDebt={netDebt}
          shares={shares}
          price={price}
          onApply={(s) => {
            save({ g1: r1(s.g1), g2: r1(s.g2) })
            setPref('ui2', 'dcf_rate', r1(s.r))
            setPref('ui2', 'dcf_terminal', r1(s.gt))
          }}
        />
      )}

      {m && base > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="min-w-0 p-card">
            <H2>How the value adds up</H2>
            <Kv label="Free cash flow, years 1–10" tip="Each year's projected free cash flow, discounted back to today and added up.">{usd(m.pv)}</Kv>
            <Kv label="After year 10" tip="All free cash flow after year 10 (growing at the long-term rate), worth today. Its share of the total says how much rests on the far future.">
              {usd(m.pvTv)} <span className="text-muted-foreground">({fmt(tvShare, 'pct')} of the total)</span>
            </Kv>
            <Kv label="= Value of the business" tip="Enterprise value: what the whole company is worth, before debt and cash.">{usd(m.ev)}</Kv>
            <Kv label="− Debt" tip="Borrowings and finance leases on the latest balance sheet.">{usd(d.debt)}</Kv>
            <Kv label="+ Cash and investments">{usd(d.cash)}</Kv>
            {d.minority ? <Kv label="− Minority interests" tip="The part of subsidiaries that other shareholders own.">{usd(d.minority)}</Kv> : null}
            <Kv label="= Value of the shares">{usd(m.equity)}</Kv>
            <Kv label="÷ Shares" tip="The share count behind the market cap shown in the app.">{big(shares)}</Kv>
            <Kv label="= Fair value per share"><b>{money(m.perShare)}</b></Kv>
          </Card>
          <Card className="min-w-0 overflow-x-auto">
            <div className="px-4 pt-4">
              <H2 side={<span className="text-xs text-muted-foreground">fair value per share</span>}>If you are a bit off</H2>
            </div>
            <table className="tbl">
              <thead>
                <tr>
                  <th>
                    <Hint label="Rows: discount rate. Columns: growth in years 1–5 and 6–10, both moved by the same amount. Green: above today's price.">
                      <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-border underline-offset-4 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">Rate \ growth</span>
                    </Hint>
                  </th>
                  {[-0.04, -0.02, 0, 0.02, 0.04].map((dg) => (
                    <th key={dg} className={cn(dg === 0 && 'text-foreground!')}>{fmt(g1 + dg, 'pct')}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sens.map((row, i) => (
                  <tr key={row.r}>
                    <td className={cn(i === 2 && 'font-semibold')}>{fmt(row.r, 'pct')}</td>
                    {row.cells.map((v, j) => (
                      <td key={j} className={cn(price && v !== null && (v >= price ? 'text-up' : 'text-down'), i === 2 && j === 2 && 'bg-accent/60 font-semibold')}>
                        {v === null ? '–' : money(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        A simple two-stage discounted cash flow: free cash flow grows at your rates for 10 years and at the long-term rate after that, and every year is
        discounted back to today at your discount rate. Debt, cash and shares come from the latest filing. The numbers you change are remembered for {t};
        discount rate and long-term growth are the same for every stock. A model, not advice: small changes in the assumptions move the result a lot.
      </p>
    </>
  )
}

function WaccHelper({ beta, debt, mcap, onApply }: { beta?: N; debt: number; mcap?: N; onApply: (v: number) => void }) {
  const [rf, setRf] = useState(4.2)
  const [b, setB] = useState(typeof beta === 'number' && Number.isFinite(beta) && beta > 0 ? +beta.toFixed(2) : 1.0)
  const [erp, setErp] = useState(5.0)
  const [kd, setKd] = useState(5.5)
  const [tax, setTax] = useState(21)
  const [open, setOpen] = useState(false)
  const ke = (rf + b * erp) / 100
  const hasCap = typeof mcap === 'number' && mcap > 0 && debt > 0
  const totalCap = hasCap ? (mcap as number) + debt : 1
  const wE = hasCap ? (mcap as number) / totalCap : 1
  const wD = hasCap ? debt / totalCap : 0
  const wacc = wE * ke + wD * (kd / 100) * (1 - tax / 100)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          <Calculator className="size-3" /> Estimate WACC ({(wacc * 100).toFixed(1)}%)
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-2.5 p-3 text-xs">
        <div className="text-[13px] font-semibold">WACC builder</div>
        <p className="text-muted-foreground">Cost of equity = Risk-free + Beta × ERP{hasCap ? ', weighted with after-tax cost of debt.' : '.'}</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-0.5 text-muted-foreground">
            Risk-free (%)
            <Input type="number" step={0.1} value={rf} onChange={(e) => setRf(Number(e.target.value) || 0)} className="h-7 num text-foreground" />
          </label>
          <label className="flex flex-col gap-0.5 text-muted-foreground">
            Beta
            <Input type="number" step={0.05} value={b} onChange={(e) => setB(Number(e.target.value) || 0)} className="h-7 num text-foreground" />
          </label>
          <label className="flex flex-col gap-0.5 text-muted-foreground">
            Equity risk prem. (%)
            <Input type="number" step={0.1} value={erp} onChange={(e) => setErp(Number(e.target.value) || 0)} className="h-7 num text-foreground" />
          </label>
          {hasCap && (
            <>
              <label className="flex flex-col gap-0.5 text-muted-foreground">
                Cost of debt (%)
                <Input type="number" step={0.1} value={kd} onChange={(e) => setKd(Number(e.target.value) || 0)} className="h-7 num text-foreground" />
              </label>
              <label className="flex flex-col gap-0.5 text-muted-foreground">
                Tax rate (%)
                <Input type="number" step={1} value={tax} onChange={(e) => setTax(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} className="h-7 num text-foreground" />
              </label>
            </>
          )}
        </div>
        <div className="flex items-center justify-between border-t pt-2">
          <div>
            <div className="text-muted-foreground">Ke {(ke * 100).toFixed(2)}%{hasCap ? ` · E/V ${(wE * 100).toFixed(0)}%` : ''}</div>
            <div className="num text-[14px] font-bold">WACC {(wacc * 100).toFixed(2)}%</div>
          </div>
          <Button size="sm" variant="default" onClick={() => { onApply(wacc); setOpen(false) }}>Use rate</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ScenariosCard({ x, netDebt, shares, price, onApply }: { x: Inputs; netDebt: number; shares: number; price: N; onApply: (s: { g1: number; g2: number; r: number; gt: number }) => void }) {
  const list = [
    { id: 'bear', label: 'Bear', desc: '−3% / −2% growth, +1% discount rate', g1: Math.max(-0.2, x.g1 - 0.03), g2: Math.max(-0.1, x.g2 - 0.02), r: Math.min(0.25, x.r + 0.01), gt: Math.max(0.01, x.gt - 0.005) },
    { id: 'base', label: 'Base', desc: 'Your current assumptions', g1: x.g1, g2: x.g2, r: x.r, gt: x.gt },
    { id: 'bull', label: 'Bull', desc: '+3% / +2% growth, −1% discount rate', g1: Math.min(0.5, x.g1 + 0.03), g2: Math.min(0.3, x.g2 + 0.02), r: Math.max(Math.min(0.04, x.gt + 0.005) + 0.01, x.r - 0.01), gt: Math.min(0.04, x.gt + 0.005) },
  ]
  return (
    <Card className="p-card">
      <H2 side={<span className="text-xs text-muted-foreground">side-by-side sensitivity presets</span>}>Bull / Base / Bear scenarios</H2>
      <div className="grid gap-3 md:grid-cols-3">
        {list.map((s) => {
          const valid = s.r > s.gt
          const fv = valid ? run({ ...x, g1: s.g1, g2: s.g2, r: s.r, gt: s.gt }, netDebt, shares).perShare : null
          const up = fv !== null && price ? fv / price - 1 : null
          const isBase = s.id === 'base'
          return (
            <div key={s.id} className={cn('flex flex-col gap-1.5 rounded-xl border p-3.5', isBase && 'border-primary bg-panel/60')}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">{s.label}</span>
                {!isBase && (
                  <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onApply(s)}>Apply</Button>
                )}
              </div>
              <div className="num text-[20px] font-bold tracking-tight">{fv !== null ? money(fv) : '–'}</div>
              <div className={cn('num text-xs font-medium', tone(up))}>{up !== null ? `${pctSigned(up, 1)} vs price` : '–'}</div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Y1–5 {fmt(s.g1, 'pct')} · Y6–10 {fmt(s.g2, 'pct')} · r {fmt(s.r, 'pct')} · g∞ {fmt(s.gt, 'pct')}
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}
