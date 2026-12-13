import { describe, expect, it } from 'vitest'
import { buildFlow } from '@/pages/stock/IncomeFlow'
import { rsi, sma } from '@/pages/stock/Overview'
import { stats } from '@/pages/stock/Valuation'
import type { ValuationData } from '@/pages/stock/Valuation'
import { filterRows, inputText, parseValue, sortRows } from '@/pages/screener/model'
import type { Field as ScrField, Row as ScrRow } from '@/pages/screener/model'
import { applyOp, readBoard, readFormula, readOpt, splitEntry, writeBoard, writeFormula, writeOpt } from '@/pages/compare/state'

describe('IncomeFlow buildFlow', () => {
  const from = (m: Record<string, number | null>) => (k: string) => m[k] ?? null

  it('reconciles a standard profitable income statement', () => {
    const f = buildFlow(from({ revenue: 1000, cost_of_revenue: 400, gross_profit: 600, rnd: 150, sga: 150, operating_income: 300, income_tax: 60, net_income: 220 }), null)
    expect(f).not.toBeNull()
    const links = f!.links
    // Operating income (300) -> tax (60) + nonop (20) + net (220) = 300
    const opOut = links.filter((l) => l.source === 'op').reduce((s, l) => s + l.value, 0)
    expect(opOut).toBeCloseTo(300)
    const netIn = links.filter((l) => l.target === 'net').reduce((s, l) => s + l.value, 0)
    expect(netIn).toBeCloseTo(220)
  })

  it('handles a negative income_tax (tax benefit) without inventing non-operating income', () => {
    // op 100 + tax benefit 20 (income_tax = -20) -> net_income 120, zero interest/other
    const f = buildFlow(from({ revenue: 500, cost_of_revenue: 200, gross_profit: 300, operating_income: 100, income_tax: -20, net_income: 120 }), null)
    expect(f).not.toBeNull()
    expect(f!.nodes.find((n) => n.id === 'nonop_gain')).toBeUndefined()
    expect(f!.nodes.find((n) => n.id === 'nonop')).toBeUndefined()
    expect(f!.nodes.find((n) => n.id === 'tax_gain')?.value).toBe(20)
    expect(f!.links.find((l) => l.source === 'op' && l.target === 'net')?.value).toBe(100)
    expect(f!.links.find((l) => l.source === 'tax_gain' && l.target === 'net')?.value).toBe(20)
    const taxLine = f!.lines.find((l) => l.label === 'Tax benefit')
    expect(taxLine).toMatchObject({ value: 20, kind: 'gain' })
  })

  it('omits the tax row from the accessible table when income_tax is missing', () => {
    const f = buildFlow(from({ revenue: 500, cost_of_revenue: 200, gross_profit: 300, operating_income: 100, income_tax: null, net_income: 85 }), null)
    expect(f).not.toBeNull()
    expect(f!.lines.some((l) => l.label === 'Income tax' || l.label === 'Tax benefit')).toBe(false)
    expect(f!.nodes.find((n) => n.id === 'nonop')?.value).toBe(15)
  })

  it('renders an operating loss band without negative link values', () => {
    const f = buildFlow(from({ revenue: 100, cost_of_revenue: 40, gross_profit: 60, rnd: 50, sga: 40, operating_income: -30, net_income: -35 }), null)
    expect(f).not.toBeNull()
    expect(f!.nodes.find((n) => n.id === 'op_loss')?.value).toBe(30)
    expect(f!.links.every((l) => l.value > 0)).toBe(true)
    expect(f!.notes.length).toBeGreaterThan(0)
  })

  it('includes revenue segments when provided', () => {
    const f = buildFlow(from({ revenue: 100, cost_of_revenue: 30, gross_profit: 70, operating_income: 40, income_tax: 8, net_income: 32 }), [
      { label: 'Cloud', value: 60 },
      { label: 'Ads', value: 40 },
    ])
    expect(f).not.toBeNull()
    expect(f!.nodes.filter((n) => n.kind === 'seg')).toHaveLength(2)
    expect(f!.links.filter((l) => l.target === 'revenue').reduce((s, l) => s + l.value, 0)).toBe(100)
  })
})

describe('Valuation stats', () => {
  const sample: ValuationData = {
    dates: ['2020-01-01', '2024-01-01', '2024-06-01', '2025-01-01'],
    fields: [
      { key: 'pe_ttm', label: 'P/E', fmt: 'x' },
      { key: 'dividend_yield', label: 'Dividend yield', fmt: 'pct' },
    ],
    series: {
      pe_ttm: [50, -12, 20, 30],
      dividend_yield: [0.04, 0, 0.02, 0.04],
    },
  }

  it('excludes non-positive multiples and respects the lookback window', () => {
    const st = stats(sample, 'pe_ttm', 2)
    expect(st).not.toBeNull()
    // 2020-01-01 (50) is outside 2Y; 2024-01-01 (-12) is non-positive -> only [20, 30] remain
    expect(st!.min).toBe(20)
    expect(st!.max).toBe(30)
    expect(st!.avg).toBe(25)
  })

  it('keeps zero values for percentage yield fields', () => {
    const st = stats(sample, 'dividend_yield', 2)
    expect(st).not.toBeNull()
    expect(st!.min).toBe(0)
    expect(st!.max).toBe(0.04)
    expect(st!.avg).toBeCloseTo(0.02)
  })
})

describe('Screener model', () => {
  it('parses and round-trips values with units', () => {
    expect(parseValue('2B', 'usd')).toBe(2e9)
    expect(parseValue('500M', 'usd')).toBe(5e8)
    expect(parseValue('1.5T', 'usd')).toBe(1.5e12)
    expect(parseValue('$20', 'usd')).toBe(20e9)
    expect(parseValue('15%', 'pct')).toBeCloseTo(0.15)
    expect(parseValue('−5%', 'pct')).toBeCloseTo(-0.05)
    expect(parseValue('abc', 'usd')).toBeNull()
    expect(inputText('usd', 2.5e9)).toBe('2.5B')
    expect(inputText('pct', 0.125)).toBe('12.5')
  })

  it('filters rows by conditions, sector, and text query', () => {
    const rows: ScrRow[] = [
      { ticker: 'AAPL', name: 'Apple Inc.', sector: 'Technology', industry: 'Consumer Electronics', market_cap: 3e12, pe: 28 },
      { ticker: 'JPM', name: 'JPMorgan Chase', sector: 'Financials', industry: 'Banks', market_cap: 6e11, pe: 12 },
      { ticker: 'LOSS', name: 'Loss Corp', sector: 'Technology', industry: 'Software', market_cap: 1e10, pe: -5 },
    ]
    const out = filterRows(rows, { f: [{ k: 'pe', op: 'between', a: 10, b: 30 }], sec: ['Technology'], q: 'apple' })
    expect(out.map((r) => r.ticker)).toEqual(['AAPL'])
  })

  it('pushes nulls, hidden_keys, and negative valuation multiples to the bottom when sorting ascending', () => {
    const byKey: Record<string, ScrField> = {
      pe: { key: 'pe', label: 'P/E', group: 'Valuation', fmt: 'x', tip: '' },
    }
    const rows: ScrRow[] = [
      { ticker: 'NEG', name: 'Neg', market_cap: 500, pe: -8 },
      { ticker: 'HID', name: 'Hidden', market_cap: 400, pe: 5, hidden_keys: ['pe'] },
      { ticker: 'LOW', name: 'Low', market_cap: 100, pe: 10 },
      { ticker: 'HIGH', name: 'High', market_cap: 200, pe: 25 },
      { ticker: 'NONE', name: 'None', market_cap: 300, pe: null },
    ]
    const sorted = sortRows(rows, 'pe', 'asc', byKey)
    expect(sorted.map((r) => r.ticker)).toEqual(['LOW', 'HIGH', 'NEG', 'HID', 'NONE'])
  })
})

describe('Compare state & formulas', () => {
  it('round-trips custom formulas and handles divide-by-zero', () => {
    const fx = { op: 'div' as const, a: 'item:sbc', b: 'item:fcf', fmt: 'pct' as const, name: 'SBC % of FCF' }
    const encoded = writeFormula(fx)
    expect(readFormula(encoded)).toEqual(fx)
    expect(applyOp('add', 10, 5)).toBe(15)
    expect(applyOp('sub', 10, 5)).toBe(5)
    expect(applyOp('mul', 10, 5)).toBe(50)
    expect(applyOp('div', 10, 5)).toBe(2)
    expect(applyOp('div', 10, 0)).toBeNull()
  })

  it('round-trips series options, board charts, and ticker-scoped entries', () => {
    const opt = { axis: 'R' as const, color: '#2563eb', ref: 'med' as const, hidden: true }
    expect(readOpt(writeOpt(opt))).toEqual(opt)
    const board = { f: ['item:revenue', 'item:fcf'], c: ['bar' as const, 'line' as const], m: 'growth' as const, so: ['', 'R'], ti: 'Cash' }
    expect(readBoard(writeBoard(board))).toEqual(board)
    expect(splitEntry('NVDA@seg:dc:revenue')).toEqual({ only: 'NVDA', key: 'seg:dc:revenue' })
    expect(splitEntry('item:revenue')).toEqual({ key: 'item:revenue' })
  })
})

describe('Overview technical indicators', () => {
  it('computes simple moving average accurately', () => {
    expect(sma([10, 20, 30, 40, 50], 3)).toEqual([null, null, 20, 30, 40])
  })

  it('computes RSI (14) bounded between 0 and 100', () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i)
    const r = rsi(up, 14)
    expect(r.slice(0, 14).every((v) => v === null)).toBe(true)
    expect(r[14]).toBe(100)
  })
})
