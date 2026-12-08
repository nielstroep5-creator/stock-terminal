import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, RefreshCw, Settings2, Sparkles, Square } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '@/components/app/Page'
import { Bone } from '@/components/app/Skeleton'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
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

type AiRuntime = {
  state: 'stopped' | 'warming' | 'running'
  gpu: string
  model_loaded?: string
  idle_minutes?: number
  idle_remaining_sec?: number | null
}

type OverviewResponse = {
  ticker: string
  connected: boolean
  provider?: string
  runtime?: AiRuntime | null
  cached: boolean
  model?: string
  overview: StructuredOverview | null
  created_at?: number | null
  data_changed?: boolean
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

/** Remember which tickers already tried auto-generation this session so an unreachable server never loops. */
const autoTried = new Set<string>()

export function AiOverview({ ticker }: { ticker: string }) {
  const qc = useQueryClient()
  const { settings, pref, setPref } = useSettings()
  const open = pref('ui2', 'ai_overview_open', true)
  const setupHidden = pref('ui2', 'ai_setup_hidden', false)

  const q = useQuery({
    queryKey: ['ai', 'overview', ticker],
    queryFn: () => api.get<OverviewResponse>(`/api/ai/overview/${ticker}`),
    retry: false,
    refetchInterval: (query) => {
      const st = query.state.data?.runtime?.state
      return st === 'warming' || st === 'running' ? 5000 : false
    },
  })

  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeTicker = useRef(ticker)
  activeTicker.current = ticker

  useEffect(() => {
    setError(null)
    setBusy(false)
  }, [ticker])

  const generate = useCallback(async () => {
    const t = ticker
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<OverviewResponse>(`/api/ai/overview/${t}`)
      if (activeTicker.current === t) {
        qc.setQueryData(['ai', 'overview', t], res)
        void qc.invalidateQueries({ queryKey: ['ai', 'status'] })
      }
    } catch (e) {
      if (activeTicker.current === t) {
        setError(e instanceof Error ? e.message : 'Could not generate AI overview.')
        void qc.invalidateQueries({ queryKey: ['ai'] })
      }
    } finally {
      if (activeTicker.current === t) {
        setBusy(false)
      }
    }
  }, [ticker, qc])

  const stopGpu = async () => {
    setStopping(true)
    try {
      await api.post('/api/ai/runtime/stop')
      void qc.invalidateQueries({ queryKey: ['ai'] })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not stop Colab GPU runtime.')
    } finally {
      setStopping(false)
    }
  }

  const d = q.data
  useEffect(() => {
    if (!settings.ai_auto_overview || !d?.connected || d.cached || busy || autoTried.has(ticker)) return
    autoTried.add(ticker)
    void generate()
  }, [settings.ai_auto_overview, d?.connected, d?.cached, busy, ticker, generate])

  if (!d) return null

  // Not connected and no cached overview: show a quiet setup bar unless the user dismissed it.
  if (!d.connected && !d.overview) {
    if (setupHidden) return null
    return (
      <Card className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <h2 className="text-[15px] font-semibold">AI overview</h2>
        </div>
        <p className="min-w-[200px] flex-1 text-[13px] text-muted-foreground">
          Connect Google AI Studio (Free Tier) or Google Colab in Settings to generate an AI summary grounded in this stock&apos;s stored financials, valuation and news.
        </p>
        <div className="flex items-center gap-2">
          <Button asChild size="sm">
            <Link to="/settings?find=ai_server">
              <Settings2 /> Set up in Settings
            </Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPref('ui2', 'ai_setup_hidden', true)}>
            Hide
          </Button>
        </div>
      </Card>
    )
  }

  const ov = d.overview
  const hasStructured = !!ov && !ov.raw && (ov.headline || ov.snapshot || ov.valuation || ov.strengths.length > 0 || ov.risks.length > 0)
  const rt = d.provider === 'colab_mcp' ? d.runtime : null
  const rtActive = !!rt && rt.state !== 'stopped'

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <h2 className="text-[15px] font-semibold">AI overview</h2>
        </div>
        {d.model && (
          <span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {d.model}
          </span>
        )}
        {rt && (
          <span
            className={cn(
              'rounded-md px-1.5 py-0.5 text-[11px] font-medium',
              rt.state === 'running'
                ? 'bg-up-bg text-up'
                : rt.state === 'warming'
                  ? 'bg-accent text-accent-foreground'
                  : 'bg-secondary text-muted-foreground',
            )}
          >
            {rt.state === 'running'
              ? `Running on ${rt.gpu || 'GPU'}`
              : rt.state === 'warming'
                ? `Warming up ${rt.gpu || 'GPU'}…`
                : 'GPU stopped'}
          </span>
        )}
        {d.created_at && (
          <span className="text-xs text-muted-foreground">
            Generated {relativeTime(d.created_at)}
          </span>
        )}
        {d.data_changed && (
          <span className="rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-accent-foreground">
            Newer data available
          </span>
        )}
        <div className="grow" />
        {rtActive && (
          <Hint label="Delete the warm Colab GPU runtime immediately to stop using CCUs">
            <Button size="sm" variant="outline" disabled={stopping || busy} onClick={() => void stopGpu()}>
              <Square className="size-3.5" />
              {stopping ? 'Stopping…' : 'Stop Colab GPU'}
            </Button>
          </Hint>
        )}
        {d.connected ? (
          <Button
            size="sm"
            variant={ov ? 'outline' : 'default'}
            disabled={busy}
            onClick={() => void generate()}
          >
            {ov ? <RefreshCw className={cn(busy && 'animate-spin')} /> : <Sparkles />}
            {busy ? (rt?.state === 'stopped' ? 'Starting GPU…' : 'Generating…') : ov ? 'Regenerate' : 'Generate AI overview'}
          </Button>
        ) : (
          <Button asChild size="sm">
            <Link to="/settings?find=ai_server">
              <Settings2 /> Reconnect AI
            </Link>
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
          <Link to="/settings?find=ai_server" className="font-medium underline">
            Check Settings
          </Link>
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
            {d.provider === 'colab_mcp' && rt?.state !== 'running'
              ? `Starting Colab GPU and running ${d.model || 'Ollama'} for ${ticker} (first cold start takes ~30–90s; reused while warm)…`
              : `Synthesizing ${ticker}'s stored financials, valuation and news${d.model ? ` with ${d.model}` : ''}…`}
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
            Generated from Stock Terminal&apos;s stored financials, valuation, analyst estimates and news. Cached locally; not investment advice.
          </p>
        </div>
      )}
    </Card>
  )
}
