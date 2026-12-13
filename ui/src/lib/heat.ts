// Colours, periods and numbers of the Markets heatmap (blueprint §4.7, §4.8, §6.6), shared by the Heatmap page,
// the mini heatmap on Home and the Sectors bars. Stepped (not continuous) so the legend reads exactly: −3% … +3%.
// Light pages get a light grey for "no change" (no dark island on a light page); Colour-blind safe is
// orange ← grey → blue. Valuation colours (P/E, dividend yield) are one calm hue: never good / bad colours.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { HeatRow } from '@/components/app/Treemap'
import { api } from '@/lib/api'
import { fmt, pctSigned } from '@/lib/format'

export type Period = '1D' | '1W' | '1M' | '3M' | 'YTD' | '1Y' | '5Y'
export const PERIODS: { value: Period; key: string; long: string; step: number }[] = [
  // step: one swatch of the legend (1D: 1% per step, so −3% … +3%); longer periods move more
  { value: '1D', key: 'change', long: '1-day price change', step: 0.01 },
  { value: '1W', key: 'r_1w', long: '1-week price change', step: 0.02 },
  { value: '1M', key: 'r_1m', long: '1-month price change', step: 0.03 },
  { value: '3M', key: 'r_3m', long: '3-month price change', step: 0.05 },
  { value: 'YTD', key: 'r_ytd', long: 'price change this year', step: 0.07 },
  { value: '1Y', key: 'r_1y', long: '1-year price change', step: 0.1 },
  { value: '5Y', key: 'r_5y', long: '5-year price change', step: 0.3 },
]
export const periodOf = (p: string | null | undefined): Period => (PERIODS.some((x) => x.value === p) ? (p as Period) : '1D')
export const periodInfo = (p: Period) => PERIODS.find((x) => x.value === p)!

export type ColourBy = 'change' | 'pe' | 'div_yield'
export const COLOUR_BY: { value: ColourBy; label: string }[] = [
  { value: 'change', label: 'Price change' },
  { value: 'pe', label: 'P/E' },
  { value: 'div_yield', label: 'Dividend yield' },
]
export const colourOf = (c: string | null | undefined): ColourBy => (COLOUR_BY.some((x) => x.value === c) ? (c as ColourBy) : 'change')

type Look = { dark: boolean; cb: boolean }
/** The page's theme and palette (they change without a reload). */
export function useLook(): Look {
  const read = () => ({ dark: document.documentElement.dataset.theme === 'dark', cb: document.documentElement.dataset.palette === 'colorblind' })
  const [look, setLook] = useState(read)
  useEffect(() => {
    const o = new MutationObserver(() => setLook(read()))
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] })
    return () => o.disconnect()
  }, [])
  return look
}

// seven steps, most negative first; index 3 = no change
const DIVERGING = {
  light: ['#b42318', '#d64a3f', '#f0a39c', '#e3e6eb', '#8fd1a6', '#2f9e5c', '#12703a'],
  dark: ['#d0453b', '#97312b', '#5c2420', '#30343c', '#1f4d31', '#24783f', '#2fa85c'],
  lightCb: ['#b4400a', '#e0731f', '#f7bd8e', '#e3e6eb', '#9dbcf5', '#3b74e0', '#1d4ed8'],
  darkCb: ['#d2601a', '#924214', '#52301a', '#30343c', '#1d3563', '#2a56ad', '#3d7ff0'],
}
// six steps from low to high, one hue (the app's accent family): a valuation is not good or bad by its colour
const SEQUENTIAL = {
  light: ['#eef0f7', '#d5daf1', '#b3bce8', '#8c96dc', '#646dcc', '#4247ad'],
  dark: ['#272a33', '#2d3456', '#36427e', '#4052a6', '#5465cb', '#7a82ff'],
}
const NONE = { light: '#f3f4f6', dark: '#24262c' }

/** Readable text on a tile colour (white on deep colours, near-black on pale ones). */
function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.36 ? '#111318' : '#ffffff'
}

export type Scale = {
  /** the fill and text colour for a value */
  paint: (v: number | null | undefined) => { bg: string; ink: string }
  /** the legend: swatches with their labels */
  legend: { bg: string; label: string }[]
  /** "Size = market cap · colour = 1-day price change" */
  caption: string
  /** the value as written on a tile */
  text: (v: number | null | undefined) => string
  /** which number of a row is coloured */
  key: string
}

const PE_EDGES = [10, 15, 20, 30, 50]
const DY_EDGES = [0.005, 0.01, 0.02, 0.03, 0.05]

export function makeScale(look: Look, period: Period, by: ColourBy): Scale {
  const mode = look.dark ? 'dark' : 'light'
  const none = NONE[mode]
  const blank = { bg: none, ink: inkOn(none) }
  if (by === 'change') {
    const pal = DIVERGING[(mode + (look.cb ? 'Cb' : '')) as keyof typeof DIVERGING]
    const { step, key, long } = periodInfo(period)
    const idx = (v: number) => Math.max(-3, Math.min(3, Math.round(v / step))) + 3
    return {
      key,
      paint: (v) => (typeof v === 'number' && Number.isFinite(v) ? { bg: pal[idx(v)], ink: inkOn(pal[idx(v)]) } : blank),
      legend: pal.map((bg, i) => ({ bg, label: i === 3 ? '0%' : `${i < 3 ? '−' : '+'}${fmt(Math.abs(i - 3) * step, 'pct').replace('.0%', '%')}` })),
      caption: `Size = market cap · colour = ${long}`,
      text: (v) => pctSigned(v, period === '5Y' || period === '1Y' ? 0 : period === '1D' ? 2 : 1),
    }
  }
  const pal = SEQUENTIAL[mode]
  const edges = by === 'pe' ? PE_EDGES : DY_EDGES
  const idx = (v: number) => edges.filter((e) => v >= e).length
  const label = (e: number) => (by === 'pe' ? `${e}x` : fmt(e, 'pct').replace('.0%', '%'))
  return {
    key: by,
    paint: (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || (by === 'pe' && v <= 0)) return blank
      const bg = pal[idx(v)]
      return { bg, ink: inkOn(bg) }
    },
    legend: [
      { bg: none, label: by === 'pe' ? 'n/a' : 'none' },
      ...pal.map((bg, i) => ({ bg, label: i === 0 ? `<${label(edges[0])}` : i === pal.length - 1 ? `${label(edges[edges.length - 1])}+` : label(edges[i - 1]) })),
    ],
    caption:
      by === 'pe'
        ? 'Size = market cap · colour = P/E, last 12 months (grey = a loss or no earnings)'
        : 'Size = market cap · colour = forward dividend yield (grey = no dividend)',
    text: (v) => (by === 'pe' ? (typeof v === 'number' && v > 0 ? fmt(v, 'x') : 'n/a') : typeof v === 'number' && v > 0 ? fmt(v, 'pct') : '–'),
  }
}

export function useScale(period: Period, by: ColourBy) {
  const look = useLook()
  return useMemo(() => makeScale(look, period, by), [look, period, by])
}

/** The return of a group held as one basket by market cap (like an index): the same rule as the server's Sectors. */
export function basket<T extends { market_cap?: number | null }>(rows: T[], get: (r: T) => number | null | undefined): number | null {
  let end = 0
  let start = 0
  for (const r of rows) {
    const v = get(r)
    const mc = r.market_cap
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= -1 || !mc || mc <= 0) continue
    end += mc
    start += mc / (1 + v)
  }
  return start > 0 ? end / start - 1 : null
}

export type HeatData = { universe: string; asked: string; universes: { key: string; label: string; count: number }[]; rows: HeatRow[] }

/** The heatmap rows of one universe: stored closes at once, then live prices (every 2 minutes). */
export function useHeat(universe: string) {
  const stored = useQuery({ queryKey: ['heatmap', universe, 'stored'], queryFn: () => api.get<HeatData>(`/api/heatmap?universe=${universe}`) })
  const live = useQuery({
    queryKey: ['heatmap', universe, 'live'],
    queryFn: () => api.get<HeatData>(`/api/heatmap?universe=${universe}&live=1`),
    enabled: !!stored.data?.rows.length,
    refetchInterval: 120_000,
    retry: false,
  })
  const data = live.data ?? stored.data
  const asOf = useMemo(() => (data?.rows ?? []).reduce<string | null>((m, r) => (typeof r.as_of === 'string' && (!m || r.as_of > m) ? r.as_of : m), null), [data])
  return { data, stored, live, asOf, isLive: !!data?.rows.some((r) => r.live), at: live.dataUpdatedAt }
}

