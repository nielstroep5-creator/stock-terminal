import { ChevronDown, ChevronRight, Image } from 'lucide-react'
import { useMemo, useState } from 'react'
import { HeatLegend, Treemap } from '@/components/app/Treemap'
import type { HeatRow } from '@/components/app/Treemap'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import { IconToggle } from '@/components/ui/toggle'
import { signed, tone } from '@/lib/format'
import { basket, COLOUR_BY, colourOf, PERIODS, periodInfo, periodOf, useScale } from '@/lib/heat'
import type { ColourBy, ColourGroup, Period } from '@/lib/heat'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'
import type { Row } from './model'

const btn = 'inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-[13px] font-medium outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-ring'
const GROUPS: ColourGroup[] = ['Performance', 'Valuation', 'Growth & Quality']

export function ScreenerMapView({ rows, phone, onOpen }: { rows: Row[]; phone: boolean; onOpen: (ticker: string) => void }) {
  const { pref, setPref } = useSettings()
  const p = periodOf(pref<string>('ui2', 'scr_map_p', '1D'))
  const c = colourOf(pref<string>('ui2', 'scr_map_c', 'change'))
  const showLogos = pref<boolean>('ui2', 'heat_logos', true)
  const [zoom, setZoom] = useState<{ sector?: string; industry?: string }>({})
  const scale = useScale(p, c)
  const info = periodInfo(p)

  const mapped = useMemo(() => {
    const withCap = rows.filter((r) => typeof r.market_cap === 'number' && r.market_cap > 0) as HeatRow[]
    return withCap.filter((r) => (!zoom.sector || (r.sector || 'Other') === zoom.sector) && (!zoom.industry || (r.industry || 'Other') === zoom.industry))
  }, [rows, zoom])

  const skipped = useMemo(() => rows.filter((r) => !(typeof r.market_cap === 'number' && r.market_cap > 0)).length, [rows])
  const total = basket(mapped, (r) => r[info.key] as number | null)
  const height = phone ? 440 : Math.max(420, Math.min(680, window.innerHeight - 300))

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="max-sm:w-full">
          <Segmented label="Period" value={p} onChange={(v: Period) => setPref('ui2', 'scr_map_p', v)} options={PERIODS.map((x) => ({ value: x.value, label: x.value }))} />
        </div>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={btn} aria-label={`Colour by: ${COLOUR_BY.find((x) => x.value === c)!.label}`}>
              <span className="text-muted-foreground">Colour:</span> {COLOUR_BY.find((x) => x.value === c)!.label} <ChevronDown className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 p-1">
            {GROUPS.map((grp, gi) => (
              <div key={grp} className={gi > 0 ? 'mt-1 border-t pt-1' : undefined}>
                <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{grp}</div>
                {COLOUR_BY.filter((x) => x.group === grp).map((x) => (
                  <button
                    key={x.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={c === x.value}
                    onClick={() => setPref('ui2', 'scr_map_c', x.value as ColourBy)}
                    className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-secondary focus-visible:bg-secondary', c === x.value && 'font-semibold')}
                  >
                    <span className={cn('size-1.5 rounded-full', c === x.value ? 'bg-primary' : 'bg-transparent')} />
                    {x.label}
                  </button>
                ))}
              </div>
            ))}
          </PopoverContent>
        </Popover>
        <IconToggle on={showLogos} onChange={(v) => setPref('ui2', 'heat_logos', v)} label="Show company logos on tiles" text="Logos">
          <Image />
        </IconToggle>
        <div className="grow max-sm:hidden" />
        <HeatLegend scale={scale} className="max-sm:hidden" />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <nav aria-label="Zoom" className="flex flex-wrap items-center gap-1">
          {zoom.sector ? (
            <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => setZoom({})}>
              All matches
            </button>
          ) : (
            <span className="font-semibold">All matches</span>
          )}
          {zoom.sector && (
            <>
              <ChevronRight className="size-3.5 text-muted-foreground" />
              {zoom.industry ? (
                <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => setZoom({ sector: zoom.sector })}>
                  {zoom.sector}
                </button>
              ) : (
                <span className="font-semibold">{zoom.sector}</span>
              )}
            </>
          )}
          {zoom.industry && (
            <>
              <ChevronRight className="size-3.5 text-muted-foreground" />
              <span className="font-semibold">{zoom.industry}</span>
            </>
          )}
          {total !== null && <span className={cn('num ml-1 font-semibold', tone(total))}>{signed(total, 'pct')}</span>}
          <span className="text-muted-foreground">· {mapped.length.toLocaleString('en-US')} companies</span>
        </nav>
        <span className="text-xs text-muted-foreground">{scale.caption}</span>
      </div>
      <HeatLegend scale={scale} className="sm:hidden" />

      {!mapped.length ? (
        <div className="py-10 text-center text-[13px] text-muted-foreground">
          {zoom.sector ? (
            <>No matching companies in this group. <button type="button" className="font-medium text-primary hover:underline" onClick={() => setZoom({})}>Zoom out</button>.</>
          ) : (
            'None of the matching companies have a market cap to size the map.'
          )}
        </div>
      ) : (
        <Treemap
          rows={mapped}
          zoom={zoom}
          scale={scale}
          changeKey={info.key}
          height={height}
          compact={phone}
          showLogos={showLogos}
          onZoom={(s, i) => setZoom({ sector: s, industry: i })}
          onOpen={onOpen}
          label={`Screener map: ${scale.caption}. Arrow keys move between companies, Enter opens one.`}
        />
      )}
      {skipped > 0 && (
        <p className="text-xs text-muted-foreground">
          {skipped.toLocaleString('en-US')} matching {skipped === 1 ? 'company has' : 'companies have'} no market cap and {skipped === 1 ? 'is' : 'are'} left off the map.
        </p>
      )}
    </div>
  )
}
