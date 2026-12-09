import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, RefreshCw, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Card } from '@/components/app/Page'
import { Bone } from '@/components/app/Skeleton'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import type { AiQuota } from '@/lib/auth'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type StructuredOverview = {
  headline: string
  snapshot: string
  valuation: string
  strengths: string[]
  risks: string[]
  catalysts: string[]
  raw?: boolean
}

type OverviewResponse = {
  ticker: string
  connected: boolean
  cached: boolean
  model?: string
  overview: StructuredOverview | null
  created_at?: number | null
  data_changed?: boolean
  quota?: AiQuota
}

function relativeTime(unixSec?: number | null): string {
  if (!unixSec) return ''
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - unixSec))
  if (diff < 60) return 'just now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  const days = Math.floor(diff / 86400)
  return days === 1 ? 'yesterday' : `${days}d ago`
}

/** Remember which tickers already tried auto-generation this session so an error never loops. */
const autoTried = new Set<string>()

export function AiOverview({ ticker }: { ticker: string }) {
  const qc = useQueryClient()
  const { isCloud, canUsePersonal, aiQuota, setAiQuota, openSignInPrompt } = useAuth()
  const { settings, pref, setPref } = useSettings()
  const open = pref('ui2', 'ai_overview_open', true)

  const q = useQuery({
    queryKey: ['ai', 'overview', ticker],
    queryFn: () => api.get<OverviewResponse>(`/api/ai/overview/${ticker}`),
    retry: false,
  })

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeTicker = useRef(ticker)
  activeTicker.current = ticker

  useEffect(() => {
    setError(null)
    setBusy(false)
  }, [ticker])

  const generate = useCallback(async () => {
    if (!canUsePersonal) {
      openSignInPrompt(`Sign in with Google to generate a fresh AI overview for ${ticker}. Cached overviews are always free to read.`)
      return
    }
    const t = ticker
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<OverviewResponse>(`/api/ai/overview/${t}`)
      if (res.quota) setAiQuota(res.quota)
      if (activeTicker.current === t) {
        qc.setQueryData(['ai', 'overview', t], res)
      }
    } catch (e) {
      if (activeTicker.current === t) {
        setError(e instanceof Error ? e.message : 'Could not generate AI overview.')
      }
    } finally {
      if (activeTicker.current === t) {
        setBusy(false)
      }
    }
  }, [ticker, qc, canUsePersonal, openSignInPrompt, setAiQuota])

  const d = q.data
  useEffect(() => {
    if (!canUsePersonal || !settings.ai_auto_overview || !d?.connected || d.cached || busy || autoTried.has(ticker)) return
    if (isCloud && aiQuota && aiQuota.remaining <= 0) return
    autoTried.add(ticker)
    void generate()
  }, [canUsePersonal, isCloud, aiQuota, settings.ai_auto_overview, d?.connected, d?.cached, busy, ticker, generate])

  // Stay completely quiet on stock pages when AI is not enabled and no cached summary exists.
  if (!d || (!d.connected && !d.overview)) return null

  const ov = d.overview
  const hasStructured = !!ov && !ov.raw && (ov.headline || ov.snapshot || ov.valuation || ov.strengths.length > 0 || ov.risks.length > 0)
  const limitReached = isCloud && canUsePersonal && aiQuota !== null && aiQuota.remaining <= 0

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <h2 className="text-[15px] font-semibold">AI overview</h2>
        </div>
        {d.created_at && (
          <span className="text-xs text-muted-foreground">
            Updated {relativeTime(d.created_at)}
          </span>
        )}
        {d.data_changed && (
          <span className="rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-accent-foreground">
            Newer data available
          </span>
        )}
        <div className="grow" />
        {d.connected && (
          <Button
            size="sm"
            variant={ov ? 'outline' : 'default'}
            disabled={busy || limitReached}
            title={limitReached ? `Daily AI limit reached (${aiQuota?.limit}/day)` : undefined}
            onClick={() => void generate()}
          >
            {ov ? <RefreshCw className={cn(busy && 'animate-spin')} /> : <Sparkles />}
            {busy
              ? 'Generating…'
              : !canUsePersonal
                ? ov ? 'Sign in to regenerate' : 'Sign in to generate'
                : limitReached
                  ? 'Daily limit reached'
                  : ov ? 'Regenerate' : 'Generate AI overview'}
          </Button>
        )}
        {ov && (
          <Hint label={open ? 'Collapse AI overview' : 'Expand AI overview'}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={open ? 'Collapse AI overview' : 'Expand AI overview'}
              onClick={() => setPref('ui2', 'ai_overview_open', !open)}
            >
              {open ? <ChevronUp /> : <ChevronDown />}
            </Button>
          </Hint>
        )}
      </div>

      {error && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-down/30 bg-down-bg px-3 py-2 text-[13px] text-down">
          <span className="flex-1">{error}</span>
        </div>
      )}

      {busy && !ov && (
        <div className="flex flex-col gap-2.5 py-1">
          <Bone className="h-4 w-3/4" />
          <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Bone className="h-3.5 w-32" />
              <Bone className="h-3.5 w-full" />
              <Bone className="h-3.5 w-5/6" />
            </div>
            <div className="flex flex-col gap-2">
              <Bone className="h-3.5 w-36" />
              <Bone className="h-3.5 w-full" />
              <Bone className="h-3.5 w-4/5" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Synthesizing {ticker}&apos;s stored financials, valuation and news…
          </p>
        </div>
      )}

      {!busy && !ov && !error && (
        <p className="text-[13px] text-muted-foreground">
          No AI overview cached for {ticker} yet. Click <span className="font-medium text-foreground">Generate AI overview</span> to synthesize this stock&apos;s stored numbers.
        </p>
      )}

      {ov && open && (
        <div className={cn('flex flex-col gap-3.5 transition-opacity', busy && 'opacity-60')}>
          {hasStructured ? (
            <>
              {ov.headline && <p className="text-[14px] leading-snug font-medium">{ov.headline}</p>}

              {(ov.snapshot || ov.valuation) && (
                <div className={cn('grid grid-cols-1 gap-4', ov.snapshot && ov.valuation && 'md:grid-cols-2')}>
                  {ov.snapshot && (
                    <div className="flex flex-col gap-1">
                      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Business &amp; financials</h3>
                      <p className="text-[13px] leading-relaxed">{ov.snapshot}</p>
                    </div>
                  )}
                  {ov.valuation && (
                    <div className="flex flex-col gap-1">
                      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Valuation &amp; outlook</h3>
                      <p className="text-[13px] leading-relaxed">{ov.valuation}</p>
                    </div>
                  )}
                </div>
              )}

              {(ov.strengths.length > 0 || ov.risks.length > 0) && (
                <div className={cn('grid grid-cols-1 gap-4 border-t pt-3', ov.strengths.length > 0 && ov.risks.length > 0 && 'md:grid-cols-2')}>
                  {ov.strengths.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Strengths</h3>
                      <ul className="flex flex-col gap-1 text-[13px]">
                        {ov.strengths.map((s, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-up" />
                            <span>{s}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {ov.risks.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Risks &amp; watch items</h3>
                      <ul className="flex flex-col gap-1 text-[13px]">
                        {ov.risks.map((r, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-flag" />
                            <span>{r}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {ov.catalysts.length > 0 && (
                <div className="flex flex-col gap-1.5 border-t pt-3">
                  <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Recent catalysts</h3>
                  <ul className="flex flex-col gap-1 text-[13px]">
                    {ov.catalysts.map((c, i) => (
                      <li key={i} className="flex gap-2">
                        <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-primary" />
                        <span>{c}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="whitespace-pre-line text-[13px] leading-relaxed">{ov.snapshot}</p>
          )}

          <p className="border-t pt-2 text-xs text-muted-foreground">
            Generated from Stock Terminal&apos;s stored financials, valuation, analyst estimates and news. Not investment advice.
          </p>
        </div>
      )}
    </Card>
  )
}
