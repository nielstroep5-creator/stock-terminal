// The heatmap's map (blueprint §4.7): companies sized by market cap in sector boxes (and industry boxes when zoomed),
// laid out with the squarified treemap method so tiles stay close to square. Plain positioned elements (no canvas):
// every tile is a button (Enter opens the stock), arrow keys move to the neighbouring tile, a sector header zooms in.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { arrow, big, fmt, niceName, pctSigned, shownZero, tone } from '@/lib/format'
import { basket } from '@/lib/heat'
import type { Scale } from '@/lib/heat'
import { cn } from '@/lib/utils'
import { Logo } from '@/components/app/Logo'
import { TickerHover, useCanHover } from '@/components/app/TickerHover'

export type HeatRow = {
  ticker: string; name: string; sector?: string | null; industry?: string | null; market_cap?: number | null; price?: number | null
} & Record<string, unknown>

type Rect = { x: number; y: number; w: number; h: number }
type Box<T> = T & Rect

/** Squarified treemap (Bruls, Huizing, van Wijk): rows of items laid along the short side, keeping aspect ratios low. */
export function squarify<T extends { value: number }>(items: T[], r: Rect): Box<T>[] {
  const list = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value)
  const total = list.reduce((a, i) => a + i.value, 0)
  const out: Box<T>[] = []
  if (!total || r.w <= 0 || r.h <= 0) return out
  const k = (r.w * r.h) / total
  let { x, y, w, h } = r
  let i = 0
  const worst = (sum: number, min: number, max: number, side: number) => Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min))
  while (i < list.length) {
    const side = Math.min(w, h)
    let j = i
    let sum = 0
    let min = Infinity
    let max = 0
    let best = Infinity
    while (j < list.length) {
      const a = list[j].value * k
      const s2 = sum + a
      const ratio = worst(s2, Math.min(min, a), Math.max(max, a), side)
      if (ratio > best) break
      best = ratio
      sum = s2
      min = Math.min(min, a)
      max = Math.max(max, a)
      j++
    }
    const row = list.slice(i, j)
    if (w >= h) {
      // a column on the left
      const cw = sum / h
      let yy = y
      for (const it of row) {
        const ih = (it.value * k) / cw
        out.push({ ...it, x, y: yy, w: cw, h: ih })
        yy += ih
      }
      x += cw
      w -= cw
    } else {
      // a row on top
      const rh = sum / w
      let xx = x
      for (const it of row) {
        const iw = (it.value * k) / rh
        out.push({ ...it, x: xx, y, w: iw, h: rh })
        xx += iw
      }
      y += rh
      h -= rh
    }
    i = j
  }
  return out
}

const group = <R,>(rows: R[], key: (r: R) => string) => {
  const m = new Map<string, R[]>()
  for (const r of rows) {
    const k = key(r)
    m.set(k, [...(m.get(k) ?? []), r])
  }
  return [...m.entries()]
}
const sectorOf = (r: HeatRow) => r.sector || 'Other'
const industryOf = (r: HeatRow) => r.industry || 'Other'
const cap = (rs: HeatRow[]) => rs.reduce((a, r) => a + (r.market_cap || 0), 0)

type Tile = Box<{ value: number; row: HeatRow }>
type Head = Rect & { label: string; change: number | null; sector: string; industry?: string; small: boolean }

/** One level of the map: sector boxes with headers (whole market), industry boxes with headers (one sector), or tiles only (one industry). */
function layout(rows: HeatRow[], W: number, H: number, zoom: { sector?: string; industry?: string }, changeKey: string, compact: boolean) {
  const tiles: Tile[] = []
  const heads: Head[] = []
  const headH = compact ? 15 : 18
  const leafs = (rs: HeatRow[], r: Rect) => {
    for (const b of squarify(rs.map((row) => ({ value: row.market_cap || 0, row })), r)) tiles.push(b)
  }
  const boxes = (rs: HeatRow[], r: Rect, key: (x: HeatRow) => string, level: 'sector' | 'industry', withHead: boolean, gap: number) => {
    for (const b of squarify(group(rs, key).map(([label, x]) => ({ value: cap(x), label, rows: x })), r)) {
      const inner = { x: b.x + gap, y: b.y + gap, w: b.w - 2 * gap, h: b.h - 2 * gap }
      const head = withHead && inner.h > headH * 2 && inner.w > 44
      if (head)
        heads.push({
          x: inner.x, y: inner.y, w: inner.w, h: headH, label: b.label, small: inner.w < 120,
          change: basket(b.rows, (x) => x[changeKey] as number | null),
          sector: level === 'sector' ? b.label : zoom.sector!, industry: level === 'industry' ? b.label : undefined,
        })
      const body = head ? { ...inner, y: inner.y + headH, h: inner.h - headH } : inner
      if (level === 'sector') boxes(b.rows, body, industryOf, 'industry', false, 0.5)
      else leafs(b.rows, body)
    }
  }
  const all = { x: 0, y: 0, w: W, h: H }
  if (zoom.industry) leafs(rows, all)
  else if (zoom.sector) boxes(rows, all, industryOf, 'industry', true, 1)
  else boxes(rows, all, sectorOf, 'sector', true, 1.5)
  return { tiles, heads }
}

export function Treemap({ rows, zoom = {}, scale, changeKey, height, compact = false, showLogos = false, onZoom, onOpen, label }: {
  rows: HeatRow[]
  zoom?: { sector?: string; industry?: string }
  scale: Scale
  /** the number the sector / industry headers add up (the period's price change) */
  changeKey: string
  height: number
  compact?: boolean
  showLogos?: boolean
  onZoom?: (sector: string, industry?: string) => void
  onOpen: (ticker: string) => void
  label: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  const { tiles, heads } = useMemo(() => (W ? layout(rows, W, height, zoom, changeKey, compact) : { tiles: [], heads: [] }), [rows, W, height, zoom, changeKey, compact])
  // the tile with the keyboard (roving tab stop) and the one whose details show
  const [cur, setCur] = useState(0)
  const [tip, setTip] = useState<number | null>(null)
  useEffect(() => setCur(0), [tiles.length])
  const btns = useRef<(HTMLButtonElement | null)[]>([])

  const move = useCallback((e: KeyboardEvent, i: number) => {
    const dirs: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const d = dirs[e.key]
    if (!d) return
    e.preventDefault()
    const a = tiles[i]
    const ax = a.x + a.w / 2
    const ay = a.y + a.h / 2
    let best = -1
    let score = Infinity
    tiles.forEach((b, j) => {
      if (j === i) return
      const bx = b.x + b.w / 2
      const by = b.y + b.h / 2
      const along = (bx - ax) * d[0] + (by - ay) * d[1]
      if (along <= 1) return
      const across = Math.abs(d[0] ? by - ay : bx - ax)
      const s = along + across * 2
      if (s < score) {
        score = s
        best = j
      }
    })
    if (best >= 0) {
      setCur(best)
      setTip(best)
      btns.current[best]?.focus()
    }
  }, [tiles])

  const t = tip !== null ? tiles[tip] : null
  const hover = useCanHover()
  return (
    <div ref={ref} role="group" aria-label={label} className="relative w-full overflow-hidden rounded-lg bg-background select-none" style={{ height }} onMouseLeave={() => setTip(null)}>
      {heads.map((h) => (
        <button
          key={`${h.sector}|${h.industry ?? ''}`}
          type="button"
          disabled={!onZoom}
          onClick={() => onZoom?.(h.sector, h.industry)}
          title={onZoom ? `Zoom into ${h.label}` : h.label}
          aria-label={`${onZoom ? 'Zoom into ' : ''}${h.label}${h.change !== null ? `, ${pctSigned(h.change, 1)}` : ''}`}
          className="absolute flex items-center gap-1.5 overflow-hidden rounded-t-[3px] bg-card px-1.5 text-left text-[11px] font-semibold whitespace-nowrap text-foreground outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default"
          style={{ left: h.x, top: h.y, width: h.w, height: h.h }}
        >
          <span className="min-w-0 truncate uppercase tracking-wide">{h.label}</span>
          {!h.small && h.change !== null && (shownZero(pctSigned(h.change, 1))
            ? <span className="num shrink-0 font-semibold text-muted-foreground">{pctSigned(h.change, 1)}</span>
            : <span className={cn('num shrink-0 font-semibold', tone(h.change))}>{arrow(h.change)} {pctSigned(h.change, 1)}</span>)}
        </button>
      ))}
      {tiles.map((b, i) => {
        const v = b.row[scale.key] as number | null | undefined
        const { bg, ink } = scale.paint(v)
        const show = b.w >= 40 && b.h >= 28
        const bigTile = b.w >= 110 && b.h >= 70
        return (
          <TickerHover key={b.row.ticker} t={b.row.ticker} side="bottom" align="center">
          <button
            ref={(el) => { btns.current[i] = el }}
            type="button"
            tabIndex={i === cur ? 0 : -1}
            aria-label={`${b.row.ticker}, ${niceName(b.row.name)}: ${scale.text(v)}`}
            onClick={() => onOpen(b.row.ticker)}
            onKeyDown={(e) => move(e, i)}
            onFocus={() => { setCur(i); setTip(i) }}
            onBlur={() => setTip(null)}
            onMouseEnter={() => setTip(i)}
            className="absolute flex flex-col items-center justify-center overflow-hidden text-center leading-tight outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            style={{ left: b.x + 0.5, top: b.y + 0.5, width: Math.max(0, b.w - 1), height: Math.max(0, b.h - 1), background: bg, color: ink }}
          >
            {show && (
              <>
                {showLogos && b.w >= 68 && b.h >= 56 && (
                  <Logo t={b.row.ticker} size={bigTile ? 22 : 16} fallback={<span className="hidden" />} className="mb-0.5 shadow-xs" />
                )}
                <span className={cn('font-semibold', bigTile ? 'text-[15px]' : b.w >= 64 ? 'text-[12px]' : 'text-[10.5px]')}>{b.row.ticker}</span>
                <span className={cn('num', bigTile ? 'text-[13px]' : 'text-[10.5px]', 'opacity-90')}>{scale.kind !== 'diverging' || shownZero(scale.text(v)) ? scale.text(v) : b.w < 60 ? pctSigned(v as number, 1) : `${arrow(v)}${scale.text(v)}`}</span>
              </>
            )}
          </button>
          </TickerHover>
        )
      })}
      {/* with a mouse the ticker hover card takes over; touch screens and the keyboard without one keep this */}
      {t && !hover && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 w-60 rounded-lg border bg-popover p-2.5 text-[12px] text-popover-foreground shadow-lg"
          style={{ left: Math.min(Math.max(4, t.x + t.w / 2 - 120), W - 244), top: t.y + t.h + 92 < height ? t.y + t.h + 4 : Math.max(4, t.y - 92) }}
        >
          <div className="flex items-baseline gap-2"><b className="text-[13px]">{t.row.ticker}</b><span className="min-w-0 truncate text-muted-foreground">{niceName(t.row.name)}</span></div>
          <div className="truncate text-muted-foreground">{t.row.sector || 'Other'} · {t.row.industry || 'Other'}</div>
          <div className="num mt-1 grid grid-cols-2 gap-x-3">
            <span className="text-muted-foreground">Market cap</span><span className="text-right">{big(t.row.market_cap)}</span>
            <span className="text-muted-foreground">Price</span><span className="text-right">{fmt(t.row.price, 'usdps')}</span>
            <span className="text-muted-foreground">{scale.label}</span>
            <span className={cn('text-right font-semibold', scale.kind === 'diverging' && !shownZero(scale.text(t.row[scale.key] as number)) && tone(t.row[scale.key] as number))}>{scale.text(t.row[scale.key] as number)}</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** The stepped legend under (or beside) a map. */
export function HeatLegend({ scale, className }: { scale: Scale; className?: string }) {
  return (
    <div className={cn('flex items-center gap-px', className)} aria-label="Colour legend">
      {scale.legend.map((s) => (
        <span key={s.label} className="num flex h-5 min-w-9 items-center justify-center px-1 text-[10.5px] font-medium first:rounded-l last:rounded-r" style={{ background: s.bg, color: s.bg.startsWith('#') && parseInt(s.bg.slice(1, 3), 16) + parseInt(s.bg.slice(3, 5), 16) + parseInt(s.bg.slice(5, 7), 16) > 420 ? '#111318' : '#fff' }}>
          {s.label}
        </span>
      ))}
    </div>
  )
}
