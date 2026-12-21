import { useQuery } from '@tanstack/react-query'
import { ImageDown, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ChartExportDialog } from '@/components/app/ChartExport'
import type { ExportSpec } from '@/components/app/ChartExport'
import { Card } from '@/components/app/Page'
import { EChart } from '@/components/chart/EChart'
import type { ChartColors, ChartOption } from '@/components/chart/EChart'
import { useChartColors } from '@/components/chart/EChart'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { big, fmt } from '@/lib/format'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import type { Period, Statements } from '@/pages/stock/types'

/* Income flow (Sankey): how revenue becomes net income for one period, from the same SEC income statement as the
 * table. Every band is a real amount; a loss is never drawn as a negative band. When the costs of a step are larger
 * than what flows into it, the shortfall comes in as its own "loss" source on the left of those costs (red / orange),
 * and a note above the chart says it in words. */

type Kind = 'seg' | 'rev' | 'cost' | 'profit' | 'loss' | 'gain'
export type FlowNode = { id: string; label: string; kind: Kind; value: number; depth: number }
export type FlowLink = { source: string; target: string; value: number; loss?: boolean }
export type Flow = { nodes: FlowNode[]; links: FlowLink[]; revenue: number; notes: string[]; lines: { label: string; value: number | null; kind: Kind; indent?: boolean }[] }

type Seg = { label: string; value: number }

/** Builds the flow for one period. `get` reads one income statement line (null when the company has none). */
export function buildFlow(get: (k: string) => number | null, segs: Seg[] | null): Flow | null {
  const rev = get('revenue')
  if (rev === null || rev <= 0) return null
  const tiny = rev * 0.004
  const nii = get('net_interest_income')
  const nonintInc = get('noninterest_income')
  const bankRevSplit = !segs?.length && nii !== null && nonintInc !== null && nii > tiny && nonintInc > tiny && Math.abs((nii + nonintInc) / rev - 1) < 0.03
  const d0 = segs?.length || bankRevSplit ? 1 : 0
  const nodes: FlowNode[] = []
  const links: FlowLink[] = []
  const notes: string[] = []
  const lines: Flow['lines'] = []
  const node = (id: string, label: string, kind: Kind, value: number, depth: number) => { nodes.push({ id, label, kind, value, depth: depth + d0 }); return id }
  const link = (source: string, target: string, value: number, loss = false) => { if (value > 0) links.push({ source, target, value, loss }) }
  /** parent (value v) splits into costs; when they are more than v, a loss source covers the rest, in proportion */
  const split = (parent: string, v: number, kids: { id: string; value: number }[], lossId?: string) => {
    const sum = kids.reduce((s, k) => s + k.value, 0)
    if (!lossId || sum <= v) { for (const k of kids) link(parent, k.id, k.value); return }
    for (const k of kids) { link(parent, k.id, (v * k.value) / sum); link(lossId, k.id, k.value - (v * k.value) / sum, true) }
  }

  const R = node('revenue', 'Revenue', 'rev', rev, 0)
  lines.push({ label: 'Revenue', value: rev, kind: 'rev' })
  if (segs?.length) for (const [i, s] of segs.entries()) { node(`seg${i}`, s.label, 'seg', s.value, -1); link(`seg${i}`, R, s.value) }
  else if (bankRevSplit) {
    node('seg_nii', 'Net interest income', 'seg', nii as number, -1)
    link('seg_nii', R, nii as number)
    node('seg_nonint', 'Noninterest income', 'seg', nonintInc as number, -1)
    link('seg_nonint', R, nonintInc as number)
    lines.push({ label: 'Net interest income', value: nii, kind: 'seg', indent: true })
    lines.push({ label: 'Noninterest income', value: nonintInc, kind: 'seg', indent: true })
  }

  // 1. gross profit
  let cor = get('cost_of_revenue')
  let gp = get('gross_profit')
  if (gp === null && cor !== null) gp = rev - cor
  if (cor === null && gp !== null) cor = rev - gp
  let top = R
  let topV = rev
  let col = 1
  if (gp !== null && cor !== null && cor > tiny) {
    const C = node('cor', 'Cost of revenue', 'cost', cor, 1)
    lines.push({ label: 'Cost of revenue', value: cor, kind: 'cost', indent: true })
    if (gp <= 0) {
      const L = node('gross_loss', 'Gross loss', 'loss', -gp, 0)
      split(R, rev, [{ id: C, value: cor }], L)
      lines.push({ label: 'Gross loss', value: gp, kind: 'loss' })
      notes.push(`Gross loss: the cost of revenue (${big(cor)}) is more than the revenue. The flow stops here.`)
      return { nodes, links, revenue: rev, notes, lines }
    }
    top = node('gross', 'Gross profit', 'profit', gp, 1)
    link(R, C, cor)
    link(R, top, gp)
    lines.push({ label: 'Gross profit', value: gp, kind: 'profit' })
    topV = gp
    col = 2
  }

  // 2. operating income (or bank / generic pretax flow when no operating_income line exists)
  const op = get('operating_income')
  if (op === null) {
    const nonintExp = get('noninterest_expense')
    const prov = get('provision_credit_losses')
    const pretax = get('pretax_income')
    const ni = get('net_income')
    const rawTax = get('income_tax')
    const isBank = nonintExp !== null || get('pre_provision_profit') !== null || prov !== null
    const pbt = pretax ?? (ni !== null ? ni + (rawTax ?? 0) : null)
    if (pbt === null) {
      notes.push(`No operating or net income line in this filing, so the flow cannot continue past ${col === 2 ? 'gross profit' : 'revenue'}.`)
      return { nodes, links, revenue: rev, notes, lines }
    }
    const costKids: { id: string; label: string; value: number }[] = []
    const gainKids: { id: string; label: string; value: number }[] = []
    if (isBank) {
      if ((nonintExp ?? 0) > tiny) costKids.push({ id: 'nonint_exp', label: 'Noninterest expense', value: nonintExp as number })
      if ((prov ?? 0) > tiny) costKids.push({ id: 'prov', label: 'Credit loss provision', value: prov as number })
      else if ((prov ?? 0) < -tiny) gainKids.push({ id: 'prov_rel', label: 'Credit loss release', value: -(prov as number) })
      const accounted = costKids.reduce((s, k) => s + k.value, 0) - gainKids.reduce((s, k) => s + k.value, 0)
      const gap = topV - pbt - accounted
      if (gap > tiny) costKids.push({ id: 'other_bank', label: 'Other expenses', value: gap })
      else if (gap < -tiny) gainKids.push({ id: 'other_bank_inc', label: 'Other income', value: -gap })
    } else {
      const gap = topV - pbt
      if (gap > tiny) costKids.push({ id: 'exp_other', label: 'Expenses & other', value: gap })
      else if (gap < -tiny) gainKids.push({ id: 'other_inc', label: 'Other income', value: -gap })
    }
    for (const k of costKids) {
      node(k.id, k.label, 'cost', k.value, col)
      lines.push({ label: k.label, value: k.value, kind: 'cost', indent: true })
    }
    for (const g of gainKids) {
      lines.push({ label: g.label, value: g.value, kind: 'gain', indent: true })
    }
    if (pbt <= 0) {
      const L = node('pretax_loss', 'Pretax loss', 'loss', -pbt, col - 1)
      split(top, topV, costKids.filter((k) => k.value > 0), L)
      lines.push({ label: 'Pretax loss', value: pbt, kind: 'loss' })
      notes.push(`Pretax loss of ${big(-pbt)} (${fmt(-pbt / rev, 'pct')} of revenue).${ni !== null ? (ni < 0 ? ` Net loss: ${big(-ni)}.` : ` Net income: ${big(ni)}.`) : ''}`)
      if (ni !== null) lines.push({ label: ni < 0 ? 'Net loss' : 'Net income', value: ni, kind: ni < 0 ? 'loss' : 'profit' })
      return { nodes, links, revenue: rev, notes, lines }
    }
    const P = node('pretax', 'Pretax income', 'profit', pbt, col)
    const totalGains = gainKids.reduce((s, g) => s + g.value, 0)
    const revToPretax = Math.max(pbt - totalGains, 0)
    const usedFromTop = costKids.reduce((s, k) => s + k.value, 0) + revToPretax
    for (const k of costKids) link(top, k.id, k.value)
    for (const g of gainKids) { node(g.id, g.label, 'gain', g.value, col - 1); link(g.id, P, g.value) }
    link(top, P, revToPretax > 0 ? revToPretax : Math.max(topV - (usedFromTop - revToPretax), 0))
    lines.push({ label: 'Pretax income', value: pbt, kind: 'profit' })
    if (ni === null) {
      notes.push('No net income line for this period, so the flow stops at pretax income.')
      return { nodes, links, revenue: rev, notes, lines }
    }
    const tax = rawTax ?? 0
    const taxCost = Math.max(tax, 0)
    const rest = pbt - tax - ni
    const kids: { id: string; value: number }[] = []
    if (taxCost > tiny) { node('tax', 'Income tax', 'cost', taxCost, col + 1); kids.push({ id: 'tax', value: taxCost }) }
    if (rest > tiny) { node('nonop', 'Minority & other', 'cost', rest, col + 1); kids.push({ id: 'nonop', value: rest }) }
    if (rawTax !== null) lines.push({ label: rawTax < 0 ? 'Tax benefit' : 'Income tax', value: Math.abs(rawTax), kind: rawTax < 0 ? 'gain' : 'cost', indent: true })
    if (Math.abs(rest) > tiny) lines.push({ label: rest >= 0 ? 'Minority & other' : 'Other after-tax income', value: Math.abs(rest), kind: rest >= 0 ? 'cost' : 'gain', indent: true })
    if (ni <= 0) {
      const L = node('net_loss', 'Net loss', 'loss', -ni, col)
      split(P, pbt, kids, L)
      lines.push({ label: 'Net loss', value: ni, kind: 'loss' })
      notes.push(`Net loss of ${big(-ni)} (${fmt(-ni / rev, 'pct')} of revenue).`)
      return { nodes, links, revenue: rev, notes, lines }
    }
    const N = node('net', 'Net income', 'profit', ni, col + 1)
    for (const k of kids) link(P, k.id, k.value)
    const afterGains = (rest < -tiny ? -rest : 0) + (tax < 0 ? -tax : 0)
    if (rest < -tiny) { const G = node('nonop_gain', 'Other after-tax income', 'gain', -rest, col); link(G, N, -rest) }
    if (tax < -tiny) { const G = node('tax_gain', 'Tax benefit', 'gain', -tax, col); link(G, N, -tax) }
    link(P, N, Math.max(ni - afterGains, 0))
    lines.push({ label: 'Net income', value: ni, kind: 'profit' })
    return { nodes, links, revenue: rev, notes, lines }
  }
  const rnd = get('rnd')
  const sm = get('sales_marketing')
  const ga = get('general_admin')
  const sga = get('sga') ?? (sm !== null || ga !== null ? (sm ?? 0) + (ga ?? 0) : null)
  const costs: { id: string; label: string; value: number }[] = []
  const known = (rnd ?? 0) + (sga ?? 0)
  let other = topV - op - known
  if ((rnd ?? 0) > tiny) costs.push({ id: 'rnd', label: 'R&D', value: rnd as number })
  if ((sga ?? 0) > tiny) costs.push({ id: 'sga', label: 'SG&A', value: sga as number })
  if (!costs.length) { costs.push({ id: 'opex', label: col === 2 ? 'Operating expenses' : 'Operating costs', value: topV - op }); other = 0 }
  else if (other > tiny) costs.push({ id: 'other_opex', label: 'Other operating expenses', value: other })
  const gain = other < -tiny ? -other : 0
  for (const k of costs) {
    if (k.value > 0) node(k.id, k.label, 'cost', k.value, col)
    lines.push({ label: k.label, value: k.value, kind: 'cost', indent: true })
  }
  if (op <= 0) {
    const L = node('op_loss', 'Operating loss', 'loss', -op, col - 1)
    split(top, topV, costs.filter((k) => k.value > 0), L)
    lines.push({ label: 'Operating loss', value: op, kind: 'loss' })
    const ni = get('net_income')
    notes.push(`Operating loss of ${big(-op)} (${fmt(-op / rev, 'pct')} of revenue): the operating costs are more than ${col === 2 ? 'the gross profit' : 'the revenue'}. The "Operating loss" band on the left is the part they did not cover.${ni !== null ? (ni < 0 ? ` Net loss: ${big(-ni)}.` : ` Net income: ${big(ni)}.`) : ''}`)
    if (ni !== null) lines.push({ label: ni < 0 ? 'Net loss' : 'Net income', value: ni, kind: ni < 0 ? 'loss' : 'profit' })
    return { nodes, links, revenue: rev, notes, lines }
  }
  const O = node('op', 'Operating income', 'profit', op, col)
  for (const k of costs) link(top, k.id, k.value)
  if (gain > 0) { const G = node('op_gain', 'Other operating income', 'gain', gain, col - 1); link(G, O, gain); lines.push({ label: 'Other operating income', value: gain, kind: 'gain', indent: true }) }
  link(top, O, op - gain)
  lines.push({ label: 'Operating income', value: op, kind: 'profit' })

  // 3. net income
  const ni = get('net_income')
  if (ni === null) {
    notes.push('No net income line for this period, so the flow stops at operating income.')
    return { nodes, links, revenue: rev, notes, lines }
  }
  const rawTax = get('income_tax')
  const tax = rawTax ?? 0
  const taxCost = Math.max(tax, 0)
  const rest = op - tax - ni // interest and other non-operating items, net (cost when positive)
  const kids: { id: string; value: number }[] = []
  if (taxCost > tiny) { node('tax', 'Income tax', 'cost', taxCost, col + 1); kids.push({ id: 'tax', value: taxCost }) }
  if (rest > tiny) { node('nonop', 'Interest & other', 'cost', rest, col + 1); kids.push({ id: 'nonop', value: rest }) }
  if (rawTax !== null) {
    lines.push({ label: rawTax < 0 ? 'Tax benefit' : 'Income tax', value: Math.abs(rawTax), kind: rawTax < 0 ? 'gain' : 'cost', indent: true })
  }
  lines.push({ label: rest >= 0 ? 'Interest & other (net cost)' : 'Interest & other (net income)', value: Math.abs(rest), kind: rest >= 0 ? 'cost' : 'gain', indent: true })
  if (ni <= 0) {
    const L = node('net_loss', 'Net loss', 'loss', -ni, col)
    split(O, op, kids, L)
    lines.push({ label: 'Net loss', value: ni, kind: 'loss' })
    notes.push(`Net loss of ${big(-ni)} (${fmt(-ni / rev, 'pct')} of revenue): tax, interest and other items are more than the operating income.`)
    return { nodes, links, revenue: rev, notes, lines }
  }
  const N = node('net', 'Net income', 'profit', ni, col + 1)
  for (const k of kids) link(O, k.id, k.value)
  const gains = (rest < -tiny ? -rest : 0) + (tax < 0 ? -tax : 0)
  if (rest < -tiny) { const G = node('nonop_gain', 'Interest & other income', 'gain', -rest, col); link(G, N, -rest) }
  if (tax < -tiny) { const G = node('tax_gain', 'Tax benefit', 'gain', -tax, col); link(G, N, -tax) }
  link(O, N, Math.max(ni - gains, 0))
  lines.push({ label: 'Net income', value: ni, kind: 'profit' })
  return { nodes, links, revenue: rev, notes, lines }
}

const colorOf = (c: ChartColors, k: Kind) => (k === 'rev' || k === 'seg' ? c.primary : k === 'cost' ? c.muted : k === 'loss' ? c.down : c.up)

/** phones: shorter names, so four columns of labels fit in 390 px */
const SHORT: Record<string, string> = { 'Cost of revenue': 'Cost of rev.', 'Gross profit': 'Gross profit', 'Operating income': 'Op. income', 'Operating loss': 'Op. loss', 'Operating expenses': 'Op. costs', 'Other operating expenses': 'Other op. costs', 'Other operating income': 'Other op. inc.', 'Income tax': 'Tax', 'Interest & other': 'Interest, other', 'Interest & other income': 'Interest, other', 'Tax benefit': 'Tax benefit', 'Net interest income': 'Net int. inc.', 'Noninterest income': 'Nonint. inc.', 'Noninterest expense': 'Nonint. exp.', 'Credit loss provision': 'Provisions', 'Credit loss release': 'Loss release', 'Pretax income': 'Pretax', 'Pretax loss': 'Pretax loss', 'Minority & other': 'Min. & other', 'Expenses & other': 'Expenses' }

export function flowOption(f0: Flow, c: ChartColors, compact: boolean): ChartOption {
  // phones leave the segments out (the revenue band starts the flow), so every column keeps room for its label
  const f = compact && f0.nodes.some((n) => n.kind === 'seg') ? { ...f0, nodes: f0.nodes.filter((n) => n.kind !== 'seg').map((n) => ({ ...n, depth: n.depth - 1 })), links: f0.links.filter((l) => !l.source.startsWith('seg')) } : f0
  const pct = (v: number) => fmt(v / f.revenue, 'pct')
  const byId = Object.fromEntries(f.nodes.map((n) => [n.id, n]))
  return {
    animation: false,
    aria: { enabled: true, decal: { show: false } },
    tooltip: {
      trigger: 'item', confine: true, backgroundColor: c.card, borderColor: c.border, textStyle: { color: c.text, fontSize: 12 },
      formatter: (p: { dataType: string; data: { name?: string; source?: string; target?: string; value: number } }) => {
        const d = p.data
        const v = d.value
        if (p.dataType === 'edge') return `${byId[d.source as string]?.label} → ${byId[d.target as string]?.label}<br/><b>${big(v)}</b> · ${pct(v)} of revenue`
        const n = byId[d.name as string]
        return `${n?.label}<br/><b>${n?.kind === 'loss' ? '−' : ''}${big(v)}</b> · ${pct(v)} of revenue`
      },
    },
    series: [{
      type: 'sankey',
      left: compact ? 4 : 12,
      right: compact ? 70 : 170,
      top: 12,
      bottom: 12,
      nodeWidth: compact ? 10 : 14,
      nodeGap: compact ? 10 : 14,
      nodeAlign: 'justify',
      layoutIterations: 0,
      draggable: false,
      emphasis: { focus: 'adjacency' },
      data: f.nodes.map((n) => ({
        name: n.id, value: n.value, depth: n.depth,
        itemStyle: { color: colorOf(c, n.kind), borderWidth: 0 },
        label: {
          position: 'right',
          show: n.value >= f.revenue * (compact ? 0.03 : 0.008),
          textBorderColor: c.card, textBorderWidth: 2,
          formatter: () => (compact ? `{n|${SHORT[n.label] ?? n.label}}\n{v|${n.kind === 'loss' ? '−' : ''}${big(n.value)}}` : `{n|${n.label}}\n{v|${n.kind === 'loss' ? '−' : ''}${big(n.value)}} {p|${pct(n.value)}}`),
          rich: {
            n: { textBorderColor: c.card, textBorderWidth: 2, color: c.text, fontSize: compact ? 10 : 12, fontWeight: 600, lineHeight: compact ? 13 : 16 },
            v: { textBorderColor: c.card, textBorderWidth: 2, color: n.kind === 'loss' ? c.down : c.text, fontSize: compact ? 10 : 12, lineHeight: compact ? 13 : 16 },
            p: { textBorderColor: c.card, textBorderWidth: 2, color: c.muted, fontSize: compact ? 10 : 11 },
          },
        },
      })),
      links: f.links.map((l) => ({ source: l.source, target: l.target, value: l.value, lineStyle: { color: l.loss ? c.down : colorOf(c, byId[l.target]?.kind ?? 'cost'), opacity: 0.28, curveness: 0.5 } })),
    }],
  } as ChartOption
}

const LINE_TONE: Record<Kind, string> = { rev: 'font-semibold', seg: '', cost: 'text-muted-foreground', profit: 'font-semibold', loss: 'font-semibold text-down', gain: 'text-muted-foreground' }

/** The Financials tab's "Income flow" view. */
export function IncomeFlow({ t, name }: { t: string; name: string }) {
  const { pref, setPref, settings } = useSettings()
  const c = useChartColors()
  const period = pref('ui2', 'flow_period', settings.default_period === 'Q' ? 'Q' : settings.default_period === 'TTM' ? 'TTM' : 'FY') as 'FY' | 'Q' | 'TTM'
  const [at, setAt] = useState<string | null>(null)
  const [exp, setExp] = useState<ExportSpec | null>(null)
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const m = window.matchMedia('(max-width: 639px)')
    const on = () => setCompact(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])

  const q = useQuery({ queryKey: ['company', t, 'statements', period], queryFn: () => api.get<Statements>(`/api/statements/${t}?period=${period}`), placeholderData: (prev) => prev })
  const seg = useQuery({
    queryKey: ['company', t, 'segments', period, '', 'revenue'],
    queryFn: () => api.get<{ members: { key: string; label: string; values: Record<string, { v: number | null } | undefined> }[]; periods: Period[]; totals?: Record<string, number | null> }>(`/api/segments/${t}?period=${period}&item=revenue`),
    enabled: period !== 'TTM', retry: false,
  })
  const data = q.data
  const periods = useMemo(() => (data?.periods ?? []).filter((p) => data?.rows.some((r) => r.key === 'revenue' && (r.values[p.key]?.v ?? null) !== null)), [data])
  const shown = periods.slice(-(period === 'FY' ? 6 : 8))
  const p = shown.find((x) => x.key === at) ?? shown[shown.length - 1]

  const flow = useMemo(() => {
    if (!data || !p) return null
    const get = (k: string) => { const r = data.rows.find((x) => x.key === k); const v = r?.values[p.key]?.v; return v === null || v === undefined ? null : v }
    // revenue split by segment, only when the segments add up to the revenue line (within 1%) and none is negative
    let segs: Seg[] | null = null
    const rev = get('revenue')
    const sp = seg.data?.periods.find((x) => x.end === p.end)
    if (rev && sp && seg.data) {
      const parts = seg.data.members.map((m) => ({ label: m.label, value: m.values[sp.key]?.v ?? null })).filter((m): m is Seg => m.value !== null && m.value !== 0)
      const sum = parts.reduce((s, x) => s + x.value, 0)
      if (parts.length >= 2 && parts.length <= 12 && parts.every((x) => x.value > 0) && Math.abs(sum / rev - 1) < 0.01) {
        // small segments (under 5% of revenue) share one band, so their labels never pile up
        const sorted = parts.sort((a, b) => b.value - a.value)
        const bigOnes = sorted.filter((x) => x.value >= rev * 0.05)
        const small = sorted.filter((x) => x.value < rev * 0.05)
        segs = small.length >= 2 && bigOnes.length ? [...bigOnes, { label: `Other (${small.length} segments)`, value: small.reduce((s, x) => s + x.value, 0) }] : sorted
      }
    }
    return buildFlow(get, segs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, p?.key, seg.data])
  const option = useMemo(() => (flow ? flowOption(flow, c, compact) : null), [flow, c, compact])

  if (!data) return <div className="text-muted-foreground">{q.isError ? 'Could not load the income statement.' : 'Loading…'}</div>
  const label = p ? `${p.label}${period === 'TTM' ? ' (12 months)' : ''}` : ''
  const sub = ['USD', period === 'TTM' ? 'Trailing 12 months' : period === 'Q' ? 'Fiscal quarter' : 'Fiscal year', p?.end && `Period ending ${p.end}`].filter(Boolean).join(' · ')
  const csv = () => [['Line', 'Amount (USD)', '% of revenue'], ...(flow?.lines ?? []).map((l) => [l.label, l.value ?? '', l.value !== null && flow ? (l.value / flow.revenue * 100).toFixed(1) : ''])].map((r) => r.map((x) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x))).join(',')).join('\r\n')

  return (
    <Card className="min-w-0">
      <ChartExportDialog spec={exp} onClose={() => setExp(null)} />
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <h2 className="text-[15px] font-semibold">Income flow</h2>
        <span className="text-xs text-muted-foreground">How {name || t}'s revenue became {flow?.lines.some((l) => l.label === 'Net loss') ? 'a net loss' : 'net income'}</span>
        <div className="grow" />
        <Segmented label="Period" value={period} onChange={(v) => { setPref('ui2', 'flow_period', v); setAt(null) }} options={[{ value: 'FY', label: 'Annual' }, { value: 'Q', label: 'Quarterly' }, { value: 'TTM', label: 'TTM' }]} />
        <Hint label="Export the income flow as a picture (preview, title, theme, size)">
          <Button size="icon" variant="ghost" aria-label="Export income flow" disabled={!option} onClick={() => setExp({ title: `${t} · Income flow · ${label}`, subtitle: sub, name: `${t} Income flow ${p?.label ?? ''}`, echarts: () => (flow ? flowOption(flow, c, false) : null), csv, source: 'Data: SEC filings' })}>
            <ImageDown />
          </Button>
        </Hint>
      </div>
      {shown.length > 1 && (
        <div className="px-4 pt-2">
          <Segmented label={period === 'FY' ? 'Fiscal year' : 'Period'} value={p?.key ?? ''} onChange={setAt} options={shown.map((x) => ({ value: x.key, label: x.label }))} className="max-w-full" />
        </div>
      )}
      <div className="px-4 pt-2 text-xs text-muted-foreground">{sub}</div>
      {flow?.notes.map((n) => (
        <div key={n} className={cn('mx-4 mt-2 flex items-start gap-2 rounded-md border px-3 py-2 text-[13px]', /loss/i.test(n.split(':')[0]) && 'border-down/30 bg-down/5')} role="note">
          <TriangleAlert className={cn('mt-0.5 size-4 shrink-0', /loss/i.test(n.split(':')[0]) ? 'text-down' : 'text-muted-foreground')} />
          <span>{n}</span>
        </div>
      ))}
      <div className="px-2 pt-2 pb-1 sm:px-4">
        {option && flow && flow.links.length > 0 ? (
          <EChart option={option} label={`Income flow for ${label}: ${flow.lines.map((l) => `${l.label} ${big(l.value)}`).join(', ')}`} className={cn(flow.nodes.some((n) => n.kind === 'seg') ? 'h-[420px] sm:h-[460px]' : 'h-[420px] sm:h-[400px]')} />
        ) : (
          <div className="flex h-40 items-center justify-center px-4 text-center text-muted-foreground">Not enough income statement breakdown for this period to draw a flow. The statement table has every line that was reported.</div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-2 text-xs text-muted-foreground">
        {(['rev', 'cost', 'profit', 'loss'] as Kind[]).filter((k) => k !== 'loss' || flow?.nodes.some((n) => n.kind === 'loss')).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-[3px]" style={{ background: colorOf(c, k) }} />{{ rev: 'Revenue', cost: 'Costs', profit: 'Profit', loss: 'Loss (not covered)', seg: '', gain: '' }[k]}</span>
        ))}
        <span>Band width = amount; % = share of revenue. Hover or tap a band for the exact number.</span>
      </div>
      {flow && (
        <details className="border-t px-4 py-2 text-[13px]">
          <summary className="cursor-pointer rounded font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring">Show as a table</summary>
          <table className="tbl mt-2 w-full max-w-md">
            <thead><tr><th>{label}</th><th className="text-right">Amount</th><th className="text-right">% of revenue</th></tr></thead>
            <tbody>
              {flow.lines.map((l) => (
                <tr key={l.label} className={LINE_TONE[l.kind]}>
                  <td className={cn(l.indent && 'pl-6!')}>{l.label}</td>
                  <td className="num text-right">{big(l.value)}</td>
                  <td className="num text-right">{l.value === null ? '–' : fmt(l.value / flow.revenue, 'pct')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </Card>
  )
}
