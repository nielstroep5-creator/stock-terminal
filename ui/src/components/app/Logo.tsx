import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

// One watcher of the page theme for every logo on the screen (the Screener can show hundreds).
function subscribe(cb: () => void) {
  const o = new MutationObserver(cb)
  o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => o.disconnect()
}
const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

// Tickers without a logo, so a list that draws again doesn't ask the server again.
const none = new Set<string>()
// Logos that have loaded once: drawn at once from then on, without the ticker tile in between.
const seen = new Set<string>()
// Contrast fix cache per (src|surface): catches monochrome white-on-light or black-on-dark logos (e.g. AAPL).
type ToneFix = 'ok' | 'darken' | 'lighten'
const contrastCache = new Map<string, ToneFix>()

function detectContrastFix(img: HTMLImageElement, surface: 'light' | 'dark'): ToneFix {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 16
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return 'ok'
    ctx.drawImage(img, 0, 0, 16, 16)
    const data = ctx.getImageData(0, 0, 16, 16).data
    let opaque = 0
    let nearWhite = 0
    let nearBlack = 0
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]
      if (a < 80) continue
      opaque++
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b)
      if (hi - lo < 32) {
        if (lo > 205) nearWhite++
        else if (hi < 60) nearBlack++
      }
    }
    if (opaque === 0) return 'ok'
    if (surface === 'light' && nearWhite / opaque >= 0.85) return 'darken'
    if (surface === 'dark' && nearBlack / opaque >= 0.85) return 'lighten'
    return 'ok'
  } catch {
    return 'ok'
  }
}

/**
 * A company's or ETF's logo (stockterminal/logos.py, downloaded once into data/logos). Shown next to the ticker,
 * never instead of it. Without a logo a tile with the ticker in it takes its place (like the stock page badge), so
 * every row looks the same.
 */
export function Logo({ t, size = 20, fallback, className }: {
  t: string | null | undefined
  size?: number
  /** in a list: kept for callers; the ticker tile now always fills the space of a missing logo */
  keep?: boolean
  /** drawn when there is no logo instead of the ticker tile */
  fallback?: ReactNode
  className?: string
}) {
  const { settings } = useSettings()
  const bg = useSyncExternalStore(subscribe, theme)
  const [, redraw] = useState(0)
  const [loaded, setLoaded] = useState(false)
  // a logo that takes long (downloaded for the first time) shows the ticker tile meanwhile; a stored one comes
  // within a blink, and a tile flashing by on every start would look nervous
  const [slow, setSlow] = useState(false)
  const k = (t || '').toUpperCase()
  useEffect(() => {
    if (seen.has(k) || none.has(k)) return
    const id = window.setTimeout(() => setSlow(true), 350)
    return () => window.clearTimeout(id)
  }, [k])
  const style = settings.logo_style ?? 'dark'
  if (!t || settings.show_logos === false) {
    return fallback ?? null
  }
  const key = t.toUpperCase()
  if (none.has(key)) return fallback ?? <TickerTile t={key} size={size} style={style} className={className} />
  // the dark tile always gets the version made for a dark background; the others follow the page
  const surface: 'light' | 'dark' = style === 'dark' ? 'dark' : bg
  const src = `/api/logo/${encodeURIComponent(key)}?bg=${surface}`
  const cacheKey = `${src}|${surface}`
  const toneFix = contrastCache.get(cacheKey) ?? 'ok'
  const img = (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      className={cn(
        'size-full object-contain',
        !seen.has(key) && !loaded && slow && 'opacity-0',
        toneFix === 'darken' && 'brightness-0 opacity-85',
        toneFix === 'lighten' && 'brightness-0 invert opacity-90',
      )}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth <= 1) {
          none.add(key) // the server's "no logo" answer is an empty 1x1 picture
          redraw((n) => n + 1)
        } else {
          seen.add(key)
          if (!contrastCache.has(cacheKey)) {
            const fix = detectContrastFix(e.currentTarget, surface)
            contrastCache.set(cacheKey, fix)
            if (fix !== 'ok') redraw((n) => n + 1)
          }
          setLoaded(true)
        }
      }}
      onError={() => {
        none.add(key)
        redraw((n) => n + 1)
      }}
    />
  )
  // the first time a logo is fetched (it is downloaded then, a second or two) the ticker tile shows in its place
  const waiting = !seen.has(key) && !loaded
  if (waiting && slow)
    return (
      <span className={cn('relative inline-flex shrink-0', className)} style={{ width: size, height: size }}>
        <TickerTile t={key} size={size} style={style} />
        <span className="absolute inset-0">{img}</span>
      </span>
    )
  if (style === 'plain') return <span className={cn('inline-flex shrink-0', className)} style={{ width: size, height: size }}>{img}</span>
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden',
        style === 'dark' ? 'bg-logo-tile ring-1 ring-white/10 ring-inset' : 'bg-secondary ring-1 ring-foreground/6 ring-inset',
        style === 'round' ? 'rounded-full' : 'rounded-[22%]',
        className,
      )}
      style={{ width: size, height: size, padding: Math.max(2, Math.round(size * 0.16)) }}
    >
      {img}
    </span>
  )
}

/** The ticker in a tile the size of a logo, for a company or ETF without one. */
function TickerTile({ t, size, style, className }: { t: string; size: number; style: string; className?: string }) {
  // small tiles (a list row) get the first letter only: four letters at 16 px are a smudge, and the ticker is next to it
  const text = t.split(/[.-]/)[0].slice(0, size < 20 ? 1 : 4)
  const scale = text.length === 1 ? 0.56 : text.length === 2 ? 0.44 : text.length === 3 ? 0.36 : 0.29
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden leading-none font-bold tracking-tight select-none',
        // the same tile as the logos around it: dark app-icon tile, else the stock page's ticker badge
        style === 'dark' ? 'bg-logo-tile text-white ring-1 ring-white/10 ring-inset' : 'bg-accent text-accent-foreground',
        style === 'round' ? 'rounded-full' : 'rounded-[22%]',
        className,
      )}
      style={{ width: size, height: size, fontSize: Math.max(6, Math.round(size * scale)) }}
    >
      {text}
    </span>
  )
}
