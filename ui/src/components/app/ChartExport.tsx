import { Copy, Download, FileSpreadsheet, ImageDown, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { echarts } from '@/components/chart/EChart'
import type { ChartColors, ChartOption } from '@/components/chart/EChart'
import type { LwProps } from '@/components/chart/LwPriceChart'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { focusPanel } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { api, downloadExport } from '@/lib/api'
import { useSettings } from '@/lib/settings'
import { useToast } from '@/lib/toast'

/** What a chart hands the export dialog (blueprint §5 #11, §4.3). One of `echarts` (the option on screen) or
 *  `lw` (the price chart, built again in the chosen colours). */
export type ExportSpec = {
  title: string
  subtitle?: string
  /** the start of the file name ("NVDA revenue"); the date is added */
  name: string
  legend?: { name: string; color: string }[]
  echarts?: () => ChartOption | null
  lw?: (c: ChartColors) => LwProps | null
  csv?: () => string
  /** where the numbers come from, for the footer */
  source?: string
}

type ThemeChoice = 'app' | 'light' | 'dark'
type SizeChoice = 'wide' | 'slide' | 'square'
const SIZES: Record<SizeChoice, [number, number]> = { wide: [1200, 675], slide: [1200, 900], square: [1080, 1080] }
const PAD = 40

/* ---------------------------------------------------------------- colours of a theme (without switching the page) */
type Pal = ChartColors & { background: string }
const NAMES: [keyof Omit<Pal, 'series'>, string][] = [['text', '--foreground'], ['muted', '--muted-foreground'], ['border', '--border'], ['card', '--popover'], ['primary', '--primary'], ['up', '--up'], ['down', '--down'], ['background', '--background']]

/** The custom properties of the app's own theme rules (:root, dark, colour-blind), read once from the style sheets. */
function themeVars(theme: 'light' | 'dark', palette: string): Record<string, string> {
  const norm = (x: string) => x.replace(/["\s]/g, "'").replace(/'+/g, "'")
  const want = [':root', ...(theme === 'dark' ? ["[data-theme='dark']"] : []), ...(palette === 'colorblind' ? ["[data-palette='colorblind']", ...(theme === 'dark' ? ["[data-palette='colorblind'][data-theme='dark']"] : [])] : [])]
  const got: Record<string, Record<string, string>> = {}
  const walk = (rules: CSSRuleList) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule) {
        for (const sel of r.selectorText.split(',').map((x) => norm(x.trim()))) {
          if (!want.includes(sel)) continue
          const bag = (got[sel] ??= {})
          for (let i = 0; i < r.style.length; i++) {
            const k = r.style[i]
            if (k.startsWith('--')) bag[k] = r.style.getPropertyValue(k).trim()
          }
        }
      } else if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules)
    }
  }
  for (const sh of Array.from(document.styleSheets)) {
    try { walk(sh.cssRules) } catch { /* another origin's sheet */ }
  }
  return Object.assign({}, ...want.map((w) => got[w] ?? {}))
}

function palFor(choice: ThemeChoice): Pal {
  const el = document.documentElement
  const theme = choice === 'app' ? (el.dataset.theme === 'dark' ? 'dark' : 'light') : choice
  const live = (n: string) => getComputedStyle(el).getPropertyValue(n).trim()
  const v = choice === 'app' ? null : themeVars(theme, el.dataset.palette || 'standard')
  const get = (n: string) => (v?.[n] || live(n))
  const p = Object.fromEntries(NAMES.map(([k, n]) => [k, get(n)])) as Omit<Pal, 'series'>
  return { ...p, series: ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6'].map(get) }
}

/** Swaps the page's chart colours for another theme's in an option (hex colours, also with an alpha suffix). */
function recolor<T>(x: T, map: Map<string, string>): T {
  if (typeof x === 'string') {
    const k = x.toLowerCase()
    if (map.has(k)) return map.get(k) as T
    if (/^#[0-9a-f]{8}$/.test(k) && map.has(k.slice(0, 7))) return (map.get(k.slice(0, 7)) + k.slice(7)) as T
    return x
  }
  if (Array.isArray(x)) return x.map((y) => recolor(y, map)) as T
  if (x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(x)) o[k] = recolor(v, map)
    return o as T
  }
  return x
}
function colorMap(from: Pal, to: Pal) {
  const m = new Map<string, string>()
  const add = (a: string, b: string) => { if (a && b && a.toLowerCase() !== b.toLowerCase()) m.set(a.toLowerCase(), b) }
  for (const [k] of NAMES) add(from[k], to[k])
  from.series.forEach((s, i) => add(s, to.series[i]))
  return m
}

/* ---------------------------------------------------------------- drawing */
const load = (src: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = src })

async function drawECharts(option: ChartOption, w: number, h: number, scale: number, bg: string) {
  const div = document.createElement('div')
  div.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px`
  document.body.appendChild(div)
  const ch = echarts.init(div, null, { renderer: 'canvas', width: w, height: h, devicePixelRatio: scale })
  try {
    ch.setOption({ ...(option as object), animation: false, dataZoom: [] }, true)
    return await load(ch.getDataURL({ type: 'png', pixelRatio: scale, backgroundColor: bg }))
  } finally {
    ch.dispose()
    div.remove()
  }
}

async function drawLw(props: LwProps, colors: ChartColors, w: number, h: number, ratio: number) {
  const { default: Lw } = await import('@/components/chart/LwPriceChart')
  // Lightweight Charts draws at the screen's pixel ratio: ask it for the picture's ratio while it draws
  const had = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => ratio })
  const div = document.createElement('div')
  div.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px`
  document.body.appendChild(div)
  const root = createRoot(div)
  try {
    const canvas = await new Promise<HTMLCanvasElement>((ok, bad) => {
      const t = window.setTimeout(() => bad(new Error('The chart did not draw')), 5000)
      root.render(<Lw {...props} colors={colors} className="h-full w-full" onChart={(c) => { window.clearTimeout(t); ok(c.takeScreenshot()) }} />)
    })
    return canvas
  } finally {
    root.unmount()
    div.remove()
    if (had) Object.defineProperty(window, 'devicePixelRatio', had)
    else delete (window as { devicePixelRatio?: number }).devicePixelRatio
  }
}

type Look = { title: string; subtitle: string; theme: ThemeChoice; size: SizeChoice; footer: boolean }

/** The finished picture: title, subtitle, legend, the chart, and the Tenkra footer, at `scale` x the size. */
async function compose(spec: ExportSpec, look: Look, scale: number): Promise<HTMLCanvasElement> {
  const [W, H] = SIZES[look.size]
  const pal = palFor(look.theme)
  const font = getComputedStyle(document.body).fontFamily
  const cv = document.createElement('canvas')
  cv.width = W * scale
  cv.height = H * scale
  const g = cv.getContext('2d')!
  g.scale(scale, scale)
  g.fillStyle = pal.card
  g.fillRect(0, 0, W, H)
  let y = PAD
  g.textBaseline = 'top'
  if (look.title) {
    g.fillStyle = pal.text
    g.font = `600 26px ${font}`
    g.fillText(look.title, PAD, y, W - 2 * PAD)
    y += 36
  }
  if (look.subtitle) {
    g.fillStyle = pal.muted
    g.font = `400 15px ${font}`
    g.fillText(look.subtitle, PAD, y, W - 2 * PAD)
    y += 24
  }
  const map = colorMap(palFor('app'), pal)
  if (spec.legend?.length) {
    y += 4
    let x = PAD
    g.font = `500 14px ${font}`
    for (const it of spec.legend) {
      const tw = g.measureText(it.name).width
      if (x + 18 + tw > W - PAD) { x = PAD; y += 22 }
      g.fillStyle = recolor(it.color, map)
      g.beginPath()
      g.roundRect(x, y + 2, 11, 11, 2)
      g.fill()
      g.fillStyle = pal.text
      g.fillText(it.name, x + 17, y)
      x += 17 + tw + 18
    }
    y += 24
  }
  y += 8
  const footH = look.footer ? 34 : 0
  const cw = W - 2 * PAD
  const chH = Math.max(120, H - y - PAD - footH)
  let img: CanvasImageSource | null = null
  // the chart is laid out on a smaller canvas and drawn larger, so its axis labels keep a readable size next to
  // the title (the page's 11-12px labels would look tiny on a 1200px picture)
  const z = W / 860
  const lw = Math.round(cw / z), lh = Math.round(chH / z)
  if (spec.echarts) {
    const o = spec.echarts()
    if (o) img = await drawECharts(map.size ? recolor(o, map) : o, lw, lh, scale * z, pal.card)
  } else if (spec.lw) {
    const p = spec.lw(pal)
    if (p) img = await drawLw(p, pal, lw, lh, scale * z)
  }
  if (img) g.drawImage(img, PAD, y, cw, chH)
  if (look.footer) {
    const fy = H - PAD - 14
    g.strokeStyle = pal.border
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(PAD, fy - 12)
    g.lineTo(W - PAD, fy - 12)
    g.stroke()
    g.font = `700 13px ${font}`
    g.fillStyle = pal.primary
    g.fillText('Tenkra', PAD, fy)
    const tw = g.measureText('Tenkra').width
    g.font = `400 13px ${font}`
    g.fillStyle = pal.muted
    g.fillText('  ·  tenkra.app', PAD + tw, fy)
    const right = `${spec.source ?? 'Data: SEC filings, Yahoo Finance'} · ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    g.textAlign = 'right'
    g.fillText(right, W - PAD, fy)
    g.textAlign = 'left'
  }
  return cv
}

/* ---------------------------------------------------------------- the dialog */
const fileName = (s: string) => `${s.replace(/[\\/:*?"<>|·]+/g, '-').replace(/\s+/g, ' ').trim()} ${new Date().toISOString().slice(0, 10)}`

/** Export Chart: title, subtitle, theme, size, 1x / 2x and the footer, with a live preview; copy, PNG and CSV. */
export function ChartExportDialog({ spec, onClose }: { spec: ExportSpec | null; onClose: () => void }) {
  const { pref, setPref } = useSettings()
  const toast = useToast()
  const theme = pref<ThemeChoice>('ui2', 'cx_theme', 'app')
  const size = pref<SizeChoice>('ui2', 'cx_size', 'wide')
  const scale = pref<number>('ui2', 'cx_scale', 2)
  const footer = pref<boolean>('ui2', 'cx_footer', true)
  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState<'' | 'copy' | 'png' | 'csv'>('')
  const [err, setErr] = useState('')
  const seq = useRef(0)
  useEffect(() => {
    if (!spec) return
    setTitle(spec.title)
    setSubtitle(spec.subtitle ?? '')
    setPreview(null)
  }, [spec])
  const look: Look = { title, subtitle, theme, size, footer }
  // the preview follows every choice (a short pause while typing)
  useEffect(() => {
    if (!spec) return
    const n = ++seq.current
    const t = window.setTimeout(() => {
      compose(spec, look, 1)
        .then((cv) => { if (n === seq.current) { setPreview(cv.toDataURL('image/png')); setErr('') } })
        .catch((e) => { if (n === seq.current) setErr(e instanceof Error ? e.message : 'Could not draw the chart') })
    }, 150)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, title, subtitle, theme, size, footer])

  const saved = (j: { downloaded?: boolean; filename?: string; path?: string }, what: string) => {
    if (j.downloaded) toast(`Downloaded ${what} (${j.filename})`)
    else if (j.path) toast(<>Saved {what}: {j.path} <button type="button" className="font-semibold underline" onClick={() => void api.post('/api/reveal', { path: j.path }).catch(() => {})}>Show in folder</button></>)
  }
  const run = async (kind: 'copy' | 'png' | 'csv') => {
    if (!spec) return
    setBusy(kind)
    try {
      const name = fileName(title || spec.name)
      if (kind === 'csv') {
        const data = spec.csv?.()
        if (!data) return
        saved(await downloadExport('/api/export', { kind: 'csv', name, data }, `${name}.csv`), 'the numbers')
        return
      }
      const cv = await compose(spec, look, scale)
      if (kind === 'png') {
        saved(await downloadExport('/api/export', { kind: 'png', name, data: cv.toDataURL('image/png') }, `${name}.png`), 'the picture')
        return
      }
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        toast('This browser cannot copy pictures. Use Download PNG instead.')
        return
      }
      const blob = new Promise<Blob>((ok, bad) => cv.toBlob((b) => (b ? ok(b) : bad(new Error('no picture'))), 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      toast('Picture copied: paste it into a document, chat or slide')
    } catch (e) {
      toast('Could not export: ' + (e instanceof Error ? e.message : 'unknown error'))
    } finally {
      setBusy('')
    }
  }
  const [W, H] = SIZES[size]
  return (
    <Dialog open={!!spec} onOpenChange={(o) => !o && onClose()}>
      {/* focus on the dialog itself, not the title box: no on-screen keyboard popping up on phones; Tab walks in */}
      <DialogContent className="top-[6vh] max-h-[88vh] max-w-5xl overflow-y-auto p-0" onOpenAutoFocus={focusPanel}>
        <div className="flex items-center gap-2 border-b px-5 py-3">
          <ImageDown className="size-4 text-muted-foreground" />
          <DialogTitle className="text-base font-semibold">Export chart</DialogTitle>
          <DialogDescription className="sr-only">Choose a title, theme and size, then copy the picture or download it as PNG, or the numbers as CSV.</DialogDescription>
        </div>
        <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0">
            <div className="flex items-center justify-center rounded-lg border bg-panel p-2" style={{ aspectRatio: `${W} / ${H}` }}>
              {preview ? <img src={preview} alt={`Preview: ${title || spec?.title || 'chart'}`} className="max-h-full max-w-full rounded shadow-sm" /> : err ? <p className="px-4 text-center text-[13px] text-down">{err}</p> : <Loader2 className="size-5 animate-spin text-muted-foreground" />}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{W * scale} × {H * scale} px PNG</p>
          </div>
          <div className="flex min-w-0 flex-col gap-3.5 text-[13px]">
            <label className="flex flex-col gap-1">
              <span className="font-medium">Title</span>
              <Input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">Subtitle <span className="font-normal text-muted-foreground">(optional)</span></span>
              <Input value={subtitle} maxLength={140} placeholder="A caption under the title" onChange={(e) => setSubtitle(e.target.value)} />
            </label>
            <div className="flex flex-col gap-1">
              <span className="font-medium">Theme</span>
              <Segmented label="Theme" value={theme} onChange={(v: ThemeChoice) => setPref('ui2', 'cx_theme', v)} options={[{ value: 'app', label: 'Match app' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-medium">Size</span>
              <Segmented label="Size" value={size} onChange={(v: SizeChoice) => setPref('ui2', 'cx_size', v)} options={[{ value: 'wide', label: '16:9 Wide' }, { value: 'slide', label: '4:3' }, { value: 'square', label: '1:1' }]} />
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-medium">Sharpness</span>
              <Segmented label="Sharpness" value={String(scale)} onChange={(v) => setPref('ui2', 'cx_scale', Number(v))} options={[{ value: '1', label: '1x' }, { value: '2', label: '2x (retina)' }]} />
            </div>
            <label className="flex items-center gap-2">
              <Switch checked={footer} onCheckedChange={(v) => setPref('ui2', 'cx_footer', v)} />
              Tenkra footer with source and date
            </label>
            <div className="mt-1 flex flex-col gap-2 border-t pt-3.5">
              <Button variant="default" disabled={!!busy || !preview} onClick={() => void run('png')}>{busy === 'png' ? <Loader2 className="animate-spin" /> : <Download />} Download PNG</Button>
              <Button disabled={!!busy || !preview} onClick={() => void run('copy')}>{busy === 'copy' ? <Loader2 className="animate-spin" /> : <Copy />} Copy image</Button>
              {spec?.csv && (
                <Hint label="The chart's numbers as a spreadsheet (Excel)">
                  <Button disabled={!!busy} onClick={() => void run('csv')}>{busy === 'csv' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} Download CSV</Button>
                </Hint>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
