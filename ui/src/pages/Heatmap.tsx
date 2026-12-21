// Markets > Heatmap (blueprint §2.1, §4.7, §6.6): every company of S&P 500 / Nasdaq 100 / All US as a tile sized by market
// cap and coloured by a price change (1D … 5Y) or a valuation number, grouped by sector. A sector header zooms in
// (industries), an industry header zooms in again. Everything you choose is in the address, so a link shows the same map:
//   /heatmap?u=ndx&p=1M&c=change&s=Technology&i=Semiconductors&v=table
// The choices (universe, period, colour, table) are also remembered (prefs ui2: heat_u, heat_p, heat_c, heat_table).
import { ChevronDown, ChevronRight, Image, LayoutGrid, Table2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Ago } from '@/components/app/Ago'
import { Empty } from '@/components/app/bits'
import { Logo } from '@/components/app/Logo'
import { Card, Page } from '@/components/app/Page'
import { HeatLegend, Treemap } from '@/components/app/Treemap'
import type { HeatRow } from '@/components/app/Treemap'
import { Bone } from '@/components/app/Skeleton'
import { useSortPref } from '@/components/app/SortTh'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { IconToggle } from '@/components/ui/toggle'
import { big, fmt, niceName, signed, tone } from '@/lib/format'
import { basket, COLOUR_BY, colourOf, PERIODS, periodInfo, periodOf, useHeat, useScale } from '@/lib/heat'
import type { ColourBy, ColourGroup, Period, ScaleMode } from '@/lib/heat'
import { usePhone } from '@/lib/phone'
import { useSettings } from '@/lib/settings'
import { fromList } from '@/lib/stocklist'
import { cn, rowFocus, rowKeys } from '@/lib/utils'

const btn = 'inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] font-medium outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring'

export function HeatmapPage() {
  const nav = useNavigate()
  const phone = usePhone()
  const [params, setParams] = useSearchParams()
  const { pref, setPref } = useSettings()
  const u = params.get('u') || pref<string>('ui2', 'heat_u', 'sp500')
  const p = periodOf(params.get('p') || pref<string>('ui2', 'heat_p', '1D'))
  const c = colourOf(params.get('c') || pref<string>('ui2', 'heat_c', 'change'))
  const table = (params.get('v') ?? (pref('ui2', 'heat_table', false) ? 'table' : 'map')) === 'table'
  const showLogos = pref<boolean>('ui2', 'heat_logos', true)
  const [colourOpen, setColourOpen] = useState(false)
  const sector = params.get('s') || undefined
  const industry = (sector && params.get('i')) || undefined
  const zoom = useMemo(() => ({ sector, industry }), [sector, industry])

  /** Change the address (and remember the choice). Zooming adds a history step, so Back zooms out again. */
  const set = (changes: Record<string, string | null>, push = false) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k)
      else next.set(k, v)
    }
    // keep the current choices in the address so a copied link shows this exact map
    if (!next.has('u')) next.set('u', u)
    if (!next.has('p')) next.set('p', p)
    setParams(next, { replace: !push, preventScrollReset: true })
  }
  const setU = (v: string) => { setPref('ui2', 'heat_u', v); set({ u: v, s: null, i: null }) }
  const setP = (v: Period) => { setPref('ui2', 'heat_p', v); set({ p: v }) }
  const setC = (v: ColourBy) => { setPref('ui2', 'heat_c', v); set({ c: v === 'change' ? null : v }); setColourOpen(false) }
  const setTable = (on: boolean) => { setPref('ui2', 'heat_table', on); set({ v: on ? 'table' : null }) }
  const zoomTo = (s?: string, i?: string) => set({ s: s ?? null, i: i ?? null }, true)

  const heat = useHeat(u)
  const d = heat.data
  const scaleMode = pref<ScaleMode>('ui2', 'heat_scale', 'fixed')
  const info = periodInfo(p)
  const rows = useMemo(() => (d?.rows ?? []).filter((r) => (!sector || (r.sector || 'Other') === sector) && (!industry || (r.industry || 'Other') === industry)), [d, sector, industry])
  const scale = useScale(p, c, rows, scaleMode)
  const total = basket(rows, (r) => r[info.key] as number | null)
  const uLabel = d?.universes.find((x) => x.key === d.universe)?.label ?? 'All US'
  const height = phone ? 520 : Math.max(440, Math.min(820, window.innerHeight - 250))
  const open = (t: string) => {
    fromList([...rows].sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0)).map((r) => r.ticker), industry ?? sector ?? uLabel)
    nav(`/stock/${t}`)
  }

  const colourGroups: ColourGroup[] = ['Performance', 'Valuation', 'Growth & Quality']
  const colourMenu = (
    <Popover open={colourOpen} onOpenChange={setColourOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={btn} aria-label={`Colour by: ${COLOUR_BY.find((x) => x.value === c)!.label}`}>
          <span className="text-muted-foreground">Colour:</span> {COLOUR_BY.find((x) => x.value === c)!.label} <ChevronDown className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        {colourGroups.map((grp, gi) => (
          <div key={grp} className={gi > 0 ? 'mt-1 border-t pt-1' : undefined}>
            <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{grp}</div>
            {COLOUR_BY.filter((x) => x.group === grp).map((x) => (
              <button key={x.value} type="button" role="menuitemradio" aria-checked={c === x.value} onClick={() => setC(x.value)} className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary', c === x.value && 'font-semibold')}>
                <span className={cn('size-1.5 rounded-full', c === x.value ? 'bg-primary' : 'bg-transparent')} />
                {x.label}
              </button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )

  return (
    <Page title="Heatmap">
      <div className="-mt-2 flex flex-col gap-2">
        {/* phones: the period tabs get their own row, the universe, colour and map/table controls wrap below them */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="max-sm:w-full"><Segmented label="Period" value={p} onChange={setP} options={PERIODS.map((x) => ({ value: x.value, label: x.value }))} /></div>
          {d && <Segmented label="Which companies" value={d.universes.some((x) => x.key === u) ? u : d.universe} onChange={setU} options={d.universes.map((x) => ({ value: x.key, label: x.label }))} />}
          {colourMenu}
          {c !== 'change' && (
            <Segmented
              label="Colour scale"
              value={scaleMode}
              onChange={(v) => setPref('ui2', 'heat_scale', v)}
              options={[{ value: 'fixed', label: 'Fixed' }, { value: 'percentile', label: 'Percentile' }]}
            />
          )}
          {!table && (
            <IconToggle on={showLogos} onChange={(v) => setPref('ui2', 'heat_logos', v)} label="Show company logos on tiles" text="Logos">
              <Image />
            </IconToggle>
          )}
          <Segmented
            label="Map or table"
            value={table ? 'table' : 'map'}
            onChange={(v) => setTable(v === 'table')}
            options={[{ value: 'map', icon: <LayoutGrid />, hint: 'View as map' }, { value: 'table', icon: <Table2 />, hint: 'View as table' }]}
          />
          <div className="grow max-sm:hidden" />
          {!table && <HeatLegend scale={scale} className="max-sm:hidden" />}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <nav aria-label="Zoom" className="flex flex-wrap items-center gap-1">
            {sector ? <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => zoomTo()}>{uLabel}</button> : <span className="font-semibold">{uLabel}</span>}
            {sector && (
              <>
                <ChevronRight className="size-3.5 text-muted-foreground" />
                {industry ? <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => zoomTo(sector)}>{sector}</button> : <span className="font-semibold">{sector}</span>}
              </>
            )}
            {industry && <><ChevronRight className="size-3.5 text-muted-foreground" /><span className="font-semibold">{industry}</span></>}
            {total !== null && <span className={cn('num ml-1 font-semibold', tone(total))}>{signed(total, 'pct')}</span>}
            <span className="text-muted-foreground">· {rows.length} companies</span>
          </nav>
          <span className="text-xs text-muted-foreground">{scale.caption}</span>
          <div className="grow" />
          <Ago at={heat.at} live={heat.isLive} asOf={heat.asOf} />
        </div>
        {!table && <HeatLegend scale={scale} className="sm:hidden" />}
        {d && d.asked !== d.universe && d.asked !== 'all' && (
          <p className="text-xs text-muted-foreground">The {d.asked === 'ndx' ? 'Nasdaq 100' : 'S&P 500'} list is not in the database yet, so this shows all US companies.</p>
        )}
      </div>

      {!d ? (
        heat.stored.isError ? <Card><Empty>The heatmap could not be loaded: {String((heat.stored.error as Error)?.message || heat.stored.error)}</Empty></Card> : <Bone className="w-full rounded-lg" style={{ height }} />
      ) : !rows.length ? (
        <Card><Empty>No companies with a market cap here yet.</Empty></Card>
      ) : table ? (
        <HeatTable rows={rows} period={p} colour={c} scale={scale} open={open} zoom={zoomTo} sector={sector} industry={industry} />
      ) : (
        <Treemap
          rows={rows}
          zoom={zoom}
          scale={scale}
          changeKey={info.key}
          height={height}
          compact={phone}
          showLogos={showLogos}
          onZoom={(s, i) => zoomTo(s, i)}
          onOpen={open}
          label={`Heatmap of ${industry ?? sector ?? uLabel}: ${scale.caption}. Arrow keys move between companies, Enter opens one.`}
        />
      )}
      <p className="text-xs text-muted-foreground">
        Click a sector or industry name to zoom in. A group's change is its companies held together by market cap, like an index. Price changes leave out dividends.
      </p>
    </Page>
  )
}

/** The same companies as a table (biggest first): for reading exact numbers and for screen readers. */
function HeatTable({ rows, period, colour, scale, open, zoom, sector, industry }: { rows: HeatRow[]; period: Period; colour: ColourBy; scale: ReturnType<typeof useScale>; open: (t: string) => void; zoom: (s?: string, i?: string) => void; sector?: string; industry?: string }) {
  const key = periodInfo(period).key
  const s = useSortPref('heat_sort', 'market_cap:desc', ['ticker', 'group'])
  const extraCol = colour !== 'change' && colour !== 'pe' && colour !== 'div_yield'
  const sorted = s.sort(rows, (r, k) => {
    if (k === 'ticker') return r.ticker
    if (k === 'group') return sector ? r.industry || 'Other' : r.sector || 'Other'
    if (k === 'change') return r[key] as number | null
    if (k === 'extra') return r[scale.key] as number | null
    return r[k as keyof HeatRow]
  })
  return (
    <Card className="min-w-0 overflow-x-auto">
      <table className="tbl sticky-first">
        <thead>
          <tr>
            {s.th('ticker', 'Company', { left: true })}
            {!industry && s.th('group', sector ? 'Industry' : 'Sector', { left: true, className: 'max-sm:hidden' })}
            {s.th('market_cap', 'Market cap')}
            {s.th('price', 'Price', { className: 'max-sm:hidden' })}
            {s.th('change', period)}
            {extraCol && s.th('extra', scale.label)}
            {s.th('pe', 'P/E', { className: 'max-sm:hidden' })}
            {s.th('div_yield', 'Div. yield', { className: 'max-sm:hidden' })}
          </tr>
        </thead>
        <tbody onFocus={rowFocus} onKeyDown={rowKeys}>
          {sorted.map((r, i) => {
            const v = r[key] as number | null
            const g = sector ? r.industry || 'Other' : r.sector || 'Other'
            return (
              <tr key={r.ticker} tabIndex={i === 0 ? 0 : -1} className="cursor-pointer" onClick={() => open(r.ticker)}>
                <td>
                  <div className="flex items-center gap-2">
                    <Logo t={r.ticker} size={18} keep />
                    <span className="w-14 shrink-0 font-semibold">{r.ticker}</span>
                    <span className="max-w-52 truncate text-muted-foreground max-sm:hidden">{niceName(r.name)}</span>
                  </div>
                </td>
                {!industry && (
                  <td className="text-left! max-sm:hidden">
                    <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={(e) => { e.stopPropagation(); zoom(sector ?? g, sector ? g : undefined) }}>{g}</button>
                  </td>
                )}
                <td>{big(r.market_cap)}</td>
                <td className="max-sm:hidden">{fmt(r.price, 'usdps')}</td>
                <td className={tone(v)}>{signed(v, 'pct')}</td>
                {extraCol && <td className={scale.kind === 'diverging' ? tone(r[scale.key] as number | null) : undefined}>{scale.text(r[scale.key] as number | null)}</td>}
                <td className="max-sm:hidden">{fmt(r.pe as number | null, 'x')}</td>
                <td className="max-sm:hidden">{r.div_yield === 0 ? <span className="text-muted-foreground">–</span> : fmt(r.div_yield as number | null, 'pct')}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Card>
  )
}
