import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, CircleAlert, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Card, Page } from '@/components/app/Page'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'

type Job = { ticker?: string; state: 'running' | 'done' | 'error' | 'none'; lines: string[] }
const OFFLINE = /ConnectionError|Max retries|getaddrinfo|timed out|Temporary failure|NameResolution/i

/** The real reason a load failed, in words, from the log (the top bar can say Live while one site refuses). */
function reason(log: string, t: string) {
  const site = /sec\.gov|edgar/i.test(log) ? 'The SEC' : /yahoo/i.test(log) ? 'Yahoo Finance' : 'The data site'
  if (/\b429\b|Too Many Requests/i.test(log)) return `${site} was asked too often and asks to wait. Try again in a few minutes.`
  if (/\b403\b|Forbidden/i.test(log)) return `${site} refused the download (error 403). That is usually temporary; try again later. A network that blocks the site (a work network, a VPN) gives the same error.`
  if (/\b5\d\d\b.*(Server Error|error)|Service Unavailable|Bad Gateway/i.test(log)) return `${site} had a problem of its own. Try again later.`
  if (OFFLINE.test(log) || /ProxyError/i.test(log)) return "Couldn't reach the SEC or Yahoo Finance. Check your internet connection and try again."
  return `Couldn't find ${t}. Check the ticker (for example BRK-B, not BRK/B) and try again.`
}

/** /load/<ticker>: downloads a company or ETF that is not in the database yet, shows the progress, then opens it. */
export function LoadPage() {
  const { ticker = '' } = useParams()
  const t = ticker.toUpperCase()
  const { isCloud, isAdmin } = useAuth()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [job, setJob] = useState<Job | null>(null)
  const [run, setRun] = useState(0)
  const [open, setOpen] = useState(false)
  const log = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (isCloud && !isAdmin) return
    let stop = false
    let timer = 0
    setJob(null)
    let misses = 0
    const poll = async () => {
      const j = await api.get<Job>(`/api/job/${encodeURIComponent(t)}`).catch(() => null)
      if (stop) return
      if (!j) {
        // a missed answer (the app busy writing) is no reason to stop: try again, give up after about a minute
        misses += 1
        if (misses < 75) timer = window.setTimeout(poll, 800)
        else setJob((old) => ({ state: 'error', lines: [...(old?.lines ?? []), 'The app stopped answering about this load. Try again.'] }))
        return
      }
      misses = 0
      setJob(j)
      if (j.state === 'running') timer = window.setTimeout(poll, 800)
      else if (j.state === 'done') {
        void qc.invalidateQueries()
        nav(`/stock/${j.ticker || t}`, { replace: true }) // the stock page sends an ETF on to its own page
      }
    }
    api.post(`/api/load/${encodeURIComponent(t)}`).then(poll, (e: Error) => !stop && setJob({ state: 'error', lines: [e.message] }))
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [t, run, nav, qc, isCloud, isAdmin])

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [job?.lines.length])

  if (isCloud && !isAdmin) {
    return (
      <Page title={t}>
        <Card className="flex flex-col items-start gap-3 p-5 text-[13.5px]">
          <span className="font-medium">{t} is not loaded on this server yet.</span>
          <span className="text-muted-foreground">Only administrators can load new SEC tickers onto the cloud server.</span>
          <Button variant="outline" size="sm" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))}>
            <ArrowLeft /> Back
          </Button>
        </Card>
      </Page>
    )
  }

  const failed = job?.state === 'error'
  const all = job?.lines.join('\n') ?? ''
  return (
    <Page title={`Adding ${t}`}>
      <Card className="flex flex-col gap-3 p-5">
        <div className="flex items-start gap-3 text-[13.5px]">
          {failed ? <CircleAlert className="mt-0.5 size-5 shrink-0 text-down" /> : <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-primary" />}
          <div className="flex flex-col gap-2">
            {failed ? (
              <>
                <span>{reason(all, t)}</span>
                <div className="flex flex-wrap gap-2">
                  <Button variant="default" size="sm" onClick={() => setRun((r) => r + 1)}>Try again</Button>
                  <Button variant="outline" size="sm" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/'))}><ArrowLeft /> Back</Button>
                </div>
              </>
            ) : (
              <>
                <span className="font-medium">Downloading data from the SEC and Yahoo Finance.</span>
                <span className="text-muted-foreground">The first time takes about a minute. The page opens by itself when it is ready.</span>
              </>
            )}
          </div>
        </div>
        {!!job?.lines.length && failed && (
          <button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 self-start text-xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} /> Technical details
          </button>
        )}
        {!!job?.lines.length && (open || !failed) && (
          <pre ref={log} className="max-h-80 overflow-auto rounded-lg bg-panel p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{all}</pre>
        )}
      </Card>
    </Page>
  )
}
