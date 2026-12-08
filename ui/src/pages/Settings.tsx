import { Bell, ChartLine, Database, Info, Monitor, Moon, RefreshCw, Search, Sparkles, Square, Sun, Table2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { UpdateField } from '@/components/app/AppUpdate'
import { DataField, DataFolderField } from '@/components/app/DataSetup'
import { ReportField } from '@/components/app/Report'
import { Card, Page } from '@/components/app/Page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { DISCLAIMER } from '@/lib/about'
import { api } from '@/lib/api'
import { useSettings } from '@/lib/settings'
import type { Settings as S } from '@/lib/settings'
import { cn } from '@/lib/utils'

type Row = { id: string; section: string; name: string; desc: string }

const SECTIONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'appearance', label: 'Appearance', icon: Sun },
  { id: 'charts', label: 'Price charts', icon: ChartLine },
  { id: 'financials', label: 'Financials and Compare', icon: Table2 },
  { id: 'data', label: 'Data and accounts', icon: Database },
  { id: 'ai', label: 'AI', icon: Sparkles },
  { id: 'alerts', label: 'Alerts', icon: Bell },
  { id: 'about', label: 'About', icon: Info },
]

// Every setting, in one list: the page draws from it and the search palette finds settings through it.
const ROWS: Row[] = [
  { id: 'theme', section: 'appearance', name: 'Theme', desc: 'Light, dark, or the same as your computer.' },
  { id: 'page_width', section: 'appearance', name: 'Page width', desc: 'Use the whole window, or a narrower column in the middle.' },
  { id: 'show_logos', section: 'appearance', name: 'Company logos', desc: 'Show the logo next to the ticker. Downloaded once per company; without one you just see the ticker.' },
  { id: 'logo_style', section: 'appearance', name: 'Logo style', desc: 'Logos as they are, on a dark tile like app icons, or on a tile or circle in the page colour.' },
  { id: 'price_range', section: 'charts', name: 'Range when a chart opens', desc: 'You can always change it on the chart itself.' },
  { id: 'show_extended', section: 'charts', name: 'Before and after hours price', desc: 'Show it under the main price when the market is closed.' },
  { id: 'chart_style', section: 'charts', name: 'Chart style', desc: 'A line, or candlesticks: open, high, low and close of each day.' },
  { id: 'range_change', section: 'charts', name: 'Change over the chosen range', desc: 'Show the percentage next to the range buttons always, or only while you point at them.' },
  { id: 'default_period', section: 'financials', name: 'Period shown first', desc: 'On Financials, Ratios and Segments.' },
  { id: 'compare_years', section: 'financials', name: 'Years in Compare', desc: "Each company's own fiscal year, or January to December for all." },
  { id: 'daily_update', section: 'data', name: 'Daily update at 07:00', desc: 'New prices, filings and analyst data every morning. Off: the scheduled update skips its run.' },
  { id: 'earnings_watch', section: 'data', name: 'Watch for new results', desc: "On a company's results day, look every 5 minutes for its results and load the official numbers as soon as they are filed. Works with the app closed; the computer has to be on." },
  { id: 'data_folder', section: 'data', name: 'Data folder', desc: 'Where this copy keeps your companies, portfolio, watchlists and settings. Another copy on this computer (installed app or test copy) has its own folder.' },
  { id: 'company_data', section: 'data', name: 'Company data', desc: 'Get the S&P 500 in one go (starter pack), or use the data of another Stock Terminal copy on this computer.' },
  { id: 'server_url', section: 'data', name: 'Cloud server', desc: 'Open a remote Stock Terminal server in this window instead of running one on this computer. Leave blank for local mode; restart to apply.' },
  { id: 'sec_email', section: 'data', name: 'Contact email for the SEC', desc: 'The SEC asks for one on every download. It stays on this computer.' },
  { id: 't212', section: 'data', name: 'Trading 212', desc: 'Connect your account to see your portfolio.' },
  { id: 'pf_hidden', section: 'data', name: 'Hidden holdings', desc: 'Leave holdings out of the portfolio lists. Only on this computer; totals, returns and box 3 still count them.' },
  { id: 'ai_server', section: 'ai', name: 'AI provider', desc: 'Use Google AI Studio Free Tier (instant, $0 unbilled key), Google Colab Headless GPU (uses your 200 monthly CCUs with auto-stop), or a Colab notebook tunnel / local Ollama.' },
  { id: 'ai_model', section: 'ai', name: 'AI model', desc: 'Choose from the models currently available on your connected Colab or local AI server.' },
  { id: 'ai_auto_overview', section: 'ai', name: 'Auto-generate AI overview', desc: 'Generate an AI overview automatically when you open a stock that does not have one cached yet. Off: click Generate on each stock.' },
  { id: 'alerts_rules', section: 'alerts', name: 'Alert rules', desc: 'What you hear about: price limits, big daily moves, results, dividend cuts, analysts. Price limits and moves are checked every 5 minutes while markets are open.' },
  { id: 'alerts_limits', section: 'alerts', name: 'Price limits per stock', desc: 'Every price limit, own daily-move % and muted stock in one table. Or use the bell on a stock page.' },
  { id: 'alerts_phone', section: 'alerts', name: 'Phone messages and quiet hours', desc: 'Alerts on your phone through the free ntfy app, and the hours they wait until the morning.' },
  { id: 'version', section: 'about', name: 'Version', desc: 'The version of Stock Terminal on this computer. Check for a newer one and update it here.' },
  { id: 'update_check', section: 'about', name: 'Check for updates at start', desc: 'When a newer version is available, offer it in a pop-up when the app opens.' },
  { id: 'report', section: 'about', name: 'Report a problem', desc: 'Something broken or a wrong number? Make a short report (version and the last errors) to copy or send on GitHub. Nothing is sent by itself.' },
  { id: 'licence', section: 'about', name: 'Licence', desc: 'Free and open source under the MIT licence: you may use, change and share it.' },
  { id: 'disclaimer', section: 'about', name: 'Not investment advice', desc: DISCLAIMER },
]

export const SETTING_INDEX = ROWS.map((r) => ({
  id: r.id,
  name: r.name,
  section: SECTIONS.find((s) => s.id === r.section)?.label ?? '',
  text: `${r.name} ${r.desc}`,
}))

function OptionCards<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; icon: LucideIcon }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex min-w-[92px] flex-col items-center gap-1.5 rounded-lg border bg-card px-3.5 py-2.5 text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            value === o.value && 'border-primary bg-accent font-semibold text-accent-foreground hover:text-accent-foreground',
          )}
        >
          <o.icon className="size-5" />
          {o.label}
        </button>
      ))}
    </div>
  )
}

function EmailField() {
  const { settings, update } = useSettings()
  const [text, setText] = useState(settings.sec_email)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const save = async () => {
    if (text.trim() === settings.sec_email) return
    const err = await update({ sec_email: text.trim() })
    setError(err)
    setSaved(!err)
  }
  return (
    <div className="flex w-[260px] max-w-full flex-col gap-1">
      <Input
        id="set-sec_email"
        type="email"
        value={text}
        placeholder="you@example.com"
        aria-invalid={!!error}
        onChange={(e) => {
          setText(e.target.value)
          setSaved(false)
        }}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
      {error && <span className="text-xs text-down">{error}</span>}
      {saved && <span className="text-xs text-up">Saved</span>}
    </div>
  )
}

function ServerUrlField() {
  const { settings, update } = useSettings()
  const [text, setText] = useState(settings.server_url)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    setText(settings.server_url)
  }, [settings.server_url])
  const save = async (next?: string) => {
    const clean = (next ?? text).trim().replace(/\/+$/, '')
    if (clean === settings.server_url) return
    const err = await update({ server_url: clean })
    setError(err)
    setSaved(!err)
    if (!err) setText(clean)
  }
  return (
    <div className="flex w-[320px] max-w-full flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          id="set-server_url"
          type="url"
          value={text}
          placeholder="https://stock-terminal.example.ts.net"
          spellCheck={false}
          aria-invalid={!!error}
          onChange={(e) => {
            setText(e.target.value)
            setSaved(false)
            setError(null)
          }}
          onBlur={() => void save()}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
        {settings.server_url && (
          <Button type="button" size="sm" onClick={() => void save('')}>
            Clear
          </Button>
        )}
      </div>
      {error && <span className="text-xs text-down">{error}</span>}
      {saved && <span className="text-xs text-up">Saved — restart Stock Terminal to apply</span>}
    </div>
  )
}

type T212Status = { connected: boolean; account_id?: number | string; currency?: string; key_hint?: string }
type T212Sync = { running?: boolean; step?: string; last_sync?: string; error?: string; last_error?: string; totals?: Record<string, number> }
const T212_STEPS: Record<string, string> = { starting: 'Starting', account: 'Account', positions: 'Positions', orders: 'Orders (first time: the whole history)', dividends: 'Dividends', transactions: 'Deposits and withdrawals' }

/** Trading 212: connect with an API key and secret (read-only), or sync now and disconnect. */
function T212Field() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['t212', 'status'], queryFn: () => api.get<T212Status>('/api/t212/status') })
  const sync = useQuery({
    queryKey: ['t212', 'sync'],
    queryFn: () => api.get<T212Sync>('/api/t212/sync'),
    enabled: !!status.data?.connected,
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  })
  const [key, setKey] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const after = () => {
    void qc.invalidateQueries({ queryKey: ['t212'] })
    void qc.invalidateQueries({ queryKey: ['portfolio'] })
    void qc.invalidateQueries({ queryKey: ['pf'] })
    void qc.invalidateQueries({ queryKey: ['tax'] })
  }
  const connect = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.put<{ currency?: string; summary?: { totalValue?: number } }>('/api/t212/connect', { key, secret })
      setKey('')
      setSecret('')
      const v = r.summary?.totalValue
      setMsg({ ok: true, text: `Connected${typeof v === 'number' ? `. Account value ${v.toLocaleString('en-US', { style: 'currency', currency: r.currency || 'EUR' })}` : ''}. The first sync is running.` })
      after()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }
  const s = status.data
  if (!s) return null
  if (!s.connected)
    return (
      <form onSubmit={connect} autoComplete="off" className="flex w-[300px] max-w-full flex-col gap-2">
        <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="API key" spellCheck={false} autoComplete="off" aria-label="Trading 212 API key" />
        <Input value={secret} onChange={(e) => setSecret(e.target.value)} type="password" placeholder="API secret" spellCheck={false} autoComplete="new-password" aria-label="Trading 212 API secret" />
        <Button type="submit" variant="default" disabled={busy || !key || !secret} className="self-start">{busy ? 'Checking…' : 'Connect'}</Button>
        {msg && <span className={cn('text-xs', msg.ok ? 'text-up' : 'text-down')}>{msg.text}</span>}
        <p className="text-xs text-muted-foreground">
          Make a key in the Trading 212 app or website under Settings, API (Beta): give it only read permissions. While it is
          connected the Portfolio shows your Trading 212 account instead of the trades you typed in or imported under My trades
          (those stay saved on this computer).
        </p>
      </form>
    )
  const sy = sync.data
  const t = sy?.totals ?? {}
  const err = sy?.error || sy?.last_error
  return (
    <div className="flex w-[300px] max-w-full flex-col gap-2 text-[13px]">
      <div>
        <span className="font-semibold text-up">Connected</span> · account {s.account_id ?? ''} · {s.currency}
        <div className="text-xs text-muted-foreground">Key …{s.key_hint}</div>
      </div>
      <div className="text-xs text-muted-foreground">
        {sy?.running ? `Syncing: ${T212_STEPS[sy.step ?? ''] ?? sy.step ?? ''}…` : sy?.last_sync ? `Synced ${sy.last_sync}: ${t.pf_positions ?? 0} positions, ${t.pf_trades ?? 0} orders, ${t.pf_dividends ?? 0} dividends, ${t.pf_cash ?? 0} cash movements` : 'Not synced yet'}
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={!!sy?.running} onClick={() => void api.post('/api/t212/sync').then(() => sync.refetch()).catch((e: Error) => setMsg({ ok: false, text: e.message }))}>Sync now</Button>
        <Button size="sm" variant="ghost" onClick={() => void api.del('/api/t212/connect').then(() => { setMsg({ ok: true, text: 'Disconnected. The key is removed from this computer; your synced portfolio stays.' }); after() })}>Disconnect</Button>
      </div>
      {(msg || err) && <span className={cn('text-xs', msg?.ok && !err ? 'text-up' : 'text-down')}>{err || msg?.text}</span>}
    </div>
  )
}

type Instrument = { t212_ticker: string; name: string; open: boolean; hidden: boolean }

/** Holdings left out of the portfolio lists (prefs group "pf_hidden", only on this computer). */
function HiddenField() {
  const qc = useQueryClient()
  const { settings, setPref, pref } = useSettings()
  const open = pref('ui2', 'hidden_open', false)
  const q = useQuery({ queryKey: ['portfolio', 'stored'], queryFn: () => api.get<{ instruments?: Instrument[] }>('/api/portfolio') })
  const all = q.data?.instruments ?? []
  const hidden = (settings.prefs.pf_hidden ?? {}) as Record<string, boolean | null>
  const isHidden = (t: string) => !!hidden[t]
  const n = all.filter((i) => isHidden(i.t212_ticker)).length
  if (!all.length) return <span className="text-xs text-muted-foreground">Connect Trading 212 first.</span>
  return (
    <div className="flex w-[300px] max-w-full flex-col gap-2 text-[13px]">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{n ? `${n} hidden` : 'Nothing hidden'}</span>
        <div className="grow" />
        <Button size="sm" onClick={() => setPref('ui2', 'hidden_open', !open)}>{open ? 'Done' : 'Choose'}</Button>
      </div>
      {open && (
        <div className="flex max-h-60 flex-col gap-1 overflow-y-auto rounded-md border bg-card p-2">
          {all.map((i) => (
            <label key={i.t212_ticker} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-secondary">
              <input type="checkbox" className="accent-[var(--color-primary)]" checked={isHidden(i.t212_ticker)}
                onChange={(e) => {
                  setPref('pf_hidden', i.t212_ticker, e.target.checked ? true : null)
                  window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['portfolio'] }), 600)
                }} />
              <span className="min-w-0 flex-1 truncate">{i.name}</span>
              {!i.open && <span className="text-xs text-muted-foreground">sold</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

type AiProvider = 'gemini_studio' | 'colab_mcp' | 'openai'
type AiRuntime = {
  state: 'stopped' | 'warming' | 'running'
  gpu: string
  model_loaded: string
  idle_minutes: number
  idle_remaining_sec?: number | null
  error?: string
}
type AiStatus = {
  connected: boolean
  provider?: AiProvider | ''
  url: string
  model: string
  models?: string[]
  backend: string
  has_token: boolean
  token_last4: string
  client_id_hint?: string
  use_adc?: boolean
  quota_project?: string
  gpu_type?: 'T4' | 'L4'
  idle_minutes?: number
  runtime?: AiRuntime | null
  checked_at?: number | null
}

function fmtIdleRem(sec?: number | null): string {
  if (sec == null) return ''
  const mins = Math.max(1, Math.ceil(sec / 60))
  return `auto-stops in ${mins}m`
}

/** 3-mode AI provider setup: Google AI Studio (Free Tier), Colab Headless GPU (MCP), or Colab Tunnel / Local. */
function AiField() {
  const qc = useQueryClient()
  const { pref, setPref } = useSettings()
  const showHelp = pref('ui2', 'ai_mcp_help', false)
  const status = useQuery({
    queryKey: ['ai', 'status'],
    queryFn: () => api.get<AiStatus>('/api/ai/status'),
    refetchInterval: (q) => {
      const st = q.state.data?.runtime?.state
      return st === 'warming' || st === 'running' ? 5000 : false
    },
  })
  const s = status.data
  const [editing, setEditing] = useState(false)
  const [provider, setProvider] = useState<AiProvider>('gemini_studio')
  // Google AI Studio
  const [apiKey, setApiKey] = useState('')
  // OpenAI-compatible / Colab Tunnel
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [model, setModel] = useState('')
  // Colab Headless MCP (GPU + Ollama)
  const [useAdc, setUseAdc] = useState(true)
  const [credJson, setCredJson] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [refreshToken, setRefreshToken] = useState('')
  const [quotaProject, setQuotaProject] = useState('')
  const [gpuType, setGpuType] = useState<'T4' | 'L4'>('T4')
  const [idleMinutes, setIdleMinutes] = useState<'10' | '15' | '30'>('15')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (s && !editing) {
      if (s.connected && (s.provider === 'gemini_studio' || s.provider === 'colab_mcp' || s.provider === 'openai')) {
        setProvider(s.provider)
      }
      setUrl(s.provider === 'openai' ? s.url || '' : '')
      setQuotaProject(s.quota_project || '')
      setUseAdc(s.provider === 'colab_mcp' ? !!s.use_adc : true)
      setGpuType(s.gpu_type === 'L4' ? 'L4' : 'T4')
      const im = s.idle_minutes
      setIdleMinutes(im === 10 || im === 30 ? String(im) as '10' | '30' : '15')
      setModel('')
    }
  }, [s, editing])

  const after = () => {
    void qc.invalidateQueries({ queryKey: ['ai'] })
  }

  const handleJsonPaste = (raw: string) => {
    setCredJson(raw)
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const nested = (parsed.installed ?? parsed.web ?? {}) as Record<string, unknown>
      if (typeof parsed.client_id === 'string') setClientId(parsed.client_id)
      else if (typeof nested.client_id === 'string') setClientId(nested.client_id)
      if (typeof parsed.client_secret === 'string') setClientSecret(parsed.client_secret)
      else if (typeof nested.client_secret === 'string') setClientSecret(nested.client_secret)
      if (typeof parsed.refresh_token === 'string') setRefreshToken(parsed.refresh_token)
      const qp = parsed.quota_project_id ?? parsed.quota_project
      if (typeof qp === 'string') setQuotaProject(qp)
    } catch {
      /* partial paste; backend also validates */
    }
  }

  const providerLabel = (r: AiStatus) =>
    r.provider === 'gemini_studio'
      ? 'Google AI Studio'
      : r.provider === 'colab_mcp'
        ? `Colab Headless ${r.gpu_type || 'T4'} GPU`
        : r.backend || 'OpenAI-compatible'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const payload =
        provider === 'gemini_studio'
          ? {
              provider: 'gemini_studio',
              api_key: apiKey,
              model,
              keep_token: !!s?.connected && s.provider === 'gemini_studio' && !apiKey.trim(),
            }
          : provider === 'colab_mcp'
            ? {
                provider: 'colab_mcp',
                use_adc: useAdc,
                credentials_json: useAdc ? '' : credJson,
                client_id: useAdc ? '' : clientId,
                client_secret: useAdc ? '' : clientSecret,
                refresh_token: useAdc ? '' : refreshToken,
                quota_project: quotaProject,
                gpu_type: gpuType,
                idle_minutes: Number(idleMinutes),
                model,
                keep_token: !!s?.connected && s.provider === 'colab_mcp',
              }
            : {
                provider: 'openai',
                url,
                token,
                model,
                keep_token: !!s?.connected && s.provider === 'openai' && !token.trim(),
              }
      const r = await api.put<AiStatus>('/api/ai/connect', payload)
      setApiKey('')
      setToken('')
      setCredJson('')
      setClientSecret('')
      setRefreshToken('')
      setEditing(false)
      const label = [r.model, providerLabel(r)].filter(Boolean).join(' · ')
      setMsg({ ok: true, text: `Connected${label ? ` (${label})` : ''}. Ready to generate AI overviews.` })
      after()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const retest = async () => {
    if (!s?.connected) return
    setBusy(true)
    setMsg(null)
    try {
      const payload =
        s.provider === 'gemini_studio'
          ? { provider: 'gemini_studio', keep_token: true }
          : s.provider === 'colab_mcp'
            ? { provider: 'colab_mcp', keep_token: true, use_adc: s.use_adc, gpu_type: s.gpu_type, idle_minutes: s.idle_minutes }
            : { provider: 'openai', url: s.url, token: '', model: '', keep_token: true }
      const r = await api.put<AiStatus>('/api/ai/connect', payload)
      const label = [r.model, providerLabel(r)].filter(Boolean).join(' · ')
      setMsg({ ok: true, text: `Connection verified${label ? ` (${label})` : ''}.` })
      after()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const stopGpu = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.post<AiStatus>('/api/ai/runtime/stop')
      qc.setQueryData(['ai', 'status'], r)
      void qc.invalidateQueries({ queryKey: ['ai', 'overview'] })
      setMsg({ ok: true, text: 'Colab GPU runtime deleted. No CCUs are being used.' })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    setMsg(null)
    try {
      await api.del('/api/ai/connect')
      setApiKey('')
      setUrl('')
      setToken('')
      setModel('')
      setCredJson('')
      setClientId('')
      setClientSecret('')
      setRefreshToken('')
      setQuotaProject('')
      setEditing(false)
      setMsg({ ok: true, text: 'Disconnected. Saved credentials removed; cached stock overviews stay in your database.' })
      after()
    } finally {
      setBusy(false)
    }
  }

  if (!s) return null
  if (!s.connected || editing) {
    const canSubmit =
      provider === 'gemini_studio'
        ? !!(apiKey.trim() || (s.connected && s.provider === 'gemini_studio'))
        : provider === 'colab_mcp'
          ? !!(
              useAdc ||
              credJson.trim() ||
              (clientId.trim() && refreshToken.trim()) ||
              (s.connected && s.provider === 'colab_mcp')
            )
          : !!url.trim()

    return (
      <form onSubmit={submit} autoComplete="off" className="flex w-[390px] max-w-full flex-col gap-2.5">
        <Segmented
          label="AI provider"
          value={provider}
          onChange={(v) => {
            setProvider(v)
            setMsg(null)
          }}
          options={[
            { value: 'gemini_studio', label: 'AI Studio (Free)', hint: 'Instant 1-click Gemini via Google AI Studio Free Tier ($0 unbilled key)' },
            { value: 'colab_mcp', label: 'Colab GPU (MCP)', hint: 'Headless Colab T4/L4 GPU + Ollama using your 200 monthly CCUs (auto-stops when idle)' },
            { value: 'openai', label: 'Tunnel / Local', hint: 'Interactive colab/stock_terminal_ai.ipynb tunnel or local Ollama / LM Studio' },
          ]}
        />

        {provider === 'gemini_studio' && (
          <>
            <Input
              id="set-ai_server"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              type="password"
              placeholder={s.connected && s.provider === 'gemini_studio' ? `API key (blank = keep …${s.token_last4})` : 'Google AI Studio API key (free)'}
              spellCheck={false}
              autoComplete="new-password"
              aria-label="Google AI Studio API key"
            />
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Model (blank = gemini-3.8-flash)"
              spellCheck={false}
              autoComplete="off"
              aria-label="AI model name"
            />
          </>
        )}

        {provider === 'colab_mcp' && (
          <>
            <label className="flex cursor-pointer items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                className="accent-[var(--color-primary)]"
                checked={useAdc}
                onChange={(e) => setUseAdc(e.target.checked)}
              />
              <span>Use local gcloud ADC credentials</span>
            </label>
            {!useAdc && (
              <>
                <textarea
                  id="set-ai_server"
                  rows={2}
                  value={credJson}
                  onChange={(e) => handleJsonPaste(e.target.value)}
                  placeholder="Optional: paste token.json / ADC JSON to auto-fill"
                  spellCheck={false}
                  aria-label="OAuth credentials JSON"
                  className="w-full min-w-0 rounded-md border bg-card px-3 py-1.5 font-mono text-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                />
                <Input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder={s.connected && s.provider === 'colab_mcp' && s.client_id_hint ? `Client ID (blank = keep ${s.client_id_hint})` : 'OAuth Client ID'}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="OAuth Client ID"
                />
                <Input
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  type="password"
                  placeholder={s.connected && s.provider === 'colab_mcp' ? 'Client Secret (blank = keep saved)' : 'OAuth Client Secret'}
                  spellCheck={false}
                  autoComplete="new-password"
                  aria-label="OAuth Client Secret"
                />
                <Input
                  value={refreshToken}
                  onChange={(e) => setRefreshToken(e.target.value)}
                  type="password"
                  placeholder={s.connected && s.provider === 'colab_mcp' ? 'Refresh token (blank = keep saved)' : 'OAuth Refresh Token'}
                  spellCheck={false}
                  autoComplete="new-password"
                  aria-label="OAuth Refresh Token"
                />
              </>
            )}
            <Input
              id={useAdc ? 'set-ai_server' : undefined}
              value={quotaProject}
              onChange={(e) => setQuotaProject(e.target.value)}
              placeholder={useAdc ? 'Quota project ID (blank = auto from ADC)' : 'Quota project ID (unbilled project)'}
              spellCheck={false}
              autoComplete="off"
              aria-label="Quota project ID"
            />
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">GPU</span>
                <Segmented
                  label="Colab GPU type"
                  value={gpuType}
                  onChange={setGpuType}
                  options={[
                    { value: 'T4', label: 'T4', hint: 'Fast cold start — gemma4:12b / qwen3.5:9b' },
                    { value: 'L4', label: 'L4', hint: 'More VRAM — qwen3.8:27b / gemma4:27b' },
                  ]}
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Auto-stop</span>
                <Segmented
                  label="Idle auto-stop timeout"
                  value={idleMinutes}
                  onChange={setIdleMinutes}
                  options={[
                    { value: '10', label: '10m' },
                    { value: '15', label: '15m' },
                    { value: '30', label: '30m' },
                  ]}
                />
              </div>
            </div>
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={`Ollama model (blank = ${gpuType === 'L4' ? 'qwen3.8:27b' : 'gemma4:12b'})`}
              spellCheck={false}
              autoComplete="off"
              aria-label="Ollama model name"
            />
          </>
        )}

        {provider === 'openai' && (
          <>
            <Input
              id="set-ai_server"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.trycloudflare.com"
              spellCheck={false}
              autoComplete="off"
              aria-label="AI server URL"
            />
            <Input
              value={token}
              onChange={(e) => setToken(e.target.value)}
              type="password"
              placeholder={s.connected && s.provider === 'openai' && s.has_token ? 'Access token (blank = keep saved)' : 'Access token (optional for local Ollama)'}
              spellCheck={false}
              autoComplete="new-password"
              aria-label="AI server access token"
            />
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Model (blank = auto-detect from server)"
              spellCheck={false}
              autoComplete="off"
              aria-label="AI model name"
            />
          </>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="default" disabled={busy || !canSubmit}>
            {busy ? 'Testing…' : 'Test & save'}
          </Button>
          {s.connected && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setApiKey('')
                setToken('')
                setCredJson('')
                setClientSecret('')
                setRefreshToken('')
                setMsg(null)
              }}
            >
              Cancel
            </Button>
          )}
        </div>
        {msg && <span className={cn('text-xs', msg.ok ? 'text-up' : 'text-down')}>{msg.text}</span>}

        {provider === 'gemini_studio' && (
          <p className="text-xs text-muted-foreground">
            Create a free, unbilled API key at <span className="font-mono">aistudio.google.com</span> (no credit card or GCP billing required). Defaults to{' '}
            <span className="font-mono">gemini-3.8-flash</span> with instant replies on local PC and cloud server.
          </p>
        )}

        {provider === 'colab_mcp' && (
          <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            <p>
              Spins up a headless Colab {gpuType} GPU running Ollama via <span className="font-mono">colaboratory.googleapis.com/mcp</span> (reused while warm; automatically deleted after {idleMinutes}m idle or on server shutdown).{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => setPref('ui2', 'ai_mcp_help', !showHelp)}>
                {showHelp ? 'Hide gcloud setup' : 'One-time gcloud setup'}
              </button>
            </p>
            {showHelp && (
              <pre className="overflow-x-auto rounded-md border bg-panel p-2 font-mono text-[11px] leading-relaxed text-foreground">{`gcloud services enable colaboratory.googleapis.com --project=YOUR_PROJECT
gcloud auth application-default login \\
  --scopes=openid,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/colaboratory`}</pre>
            )}
          </div>
        )}

        {provider === 'openai' && (
          <p className="text-xs text-muted-foreground">
            Run <span className="font-mono">colab/stock_terminal_ai.ipynb</span> in Google Colab (interactive <span className="font-mono">colab_ai</span> or GPU <span className="font-mono">ollama</span> via Cloudflare Tunnel) or local Ollama at <span className="font-mono">http://127.0.0.1:11434</span>.
          </p>
        )}
      </form>
    )
  }

  const isMcp = s.provider === 'colab_mcp'
  const rt = s.runtime
  const rtActive = rt && rt.state !== 'stopped'
  return (
    <div className="flex w-[390px] max-w-full flex-col gap-2 text-[13px]">
      <div>
        <span className="font-semibold text-up">Connected</span>
        {s.model && <> · <span className="font-medium">{s.model}</span></>}
        <span className="text-muted-foreground"> ({providerLabel(s)})</span>
        {s.provider === 'gemini_studio' && <div className="text-xs text-muted-foreground">Google AI Studio key …{s.token_last4}</div>}
        {isMcp && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span
              className={cn(
                'rounded-md px-1.5 py-0.5 font-medium',
                rt?.state === 'running'
                  ? 'bg-up-bg text-up'
                  : rt?.state === 'warming'
                    ? 'bg-accent text-accent-foreground'
                    : 'bg-secondary text-muted-foreground',
              )}
            >
              {rt?.state === 'running'
                ? `Running on ${rt.gpu || s.gpu_type}`
                : rt?.state === 'warming'
                  ? `Warming up ${rt.gpu || s.gpu_type}…`
                  : 'Stopped'}
            </span>
            {rt?.state === 'running' && rt.idle_remaining_sec != null && (
              <span className="text-muted-foreground">{fmtIdleRem(rt.idle_remaining_sec)}</span>
            )}
            <span className="text-muted-foreground">
              {s.use_adc ? 'Local ADC' : `Token …${s.token_last4}`} · project {s.quota_project}
            </span>
          </div>
        )}
        {s.provider === 'openai' && (
          <>
            <div className="truncate font-mono text-xs text-muted-foreground" title={s.url}>{s.url}</div>
            {s.has_token && <div className="text-xs text-muted-foreground">Access token …{s.token_last4}</div>}
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {isMcp && rtActive && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void stopGpu()}>
            <Square className="size-3.5" /> Stop Colab GPU
          </Button>
        )}
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setProvider((s.provider as AiProvider) || 'gemini_studio')
            setUrl(s.provider === 'openai' ? s.url : '')
            setQuotaProject(s.quota_project || '')
            setUseAdc(s.provider === 'colab_mcp' ? !!s.use_adc : true)
            setGpuType(s.gpu_type === 'L4' ? 'L4' : 'T4')
            const im = s.idle_minutes
            setIdleMinutes(im === 10 || im === 30 ? (String(im) as '10' | '30') : '15')
            setModel('')
            setApiKey('')
            setToken('')
            setCredJson('')
            setClientId('')
            setClientSecret('')
            setRefreshToken('')
            setMsg(null)
            setEditing(true)
          }}
        >
          Change settings
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void retest()}>
          {busy ? 'Testing…' : 'Test'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()}>
          Disconnect
        </Button>
      </div>
      {msg && <span className={cn('text-xs', msg.ok ? 'text-up' : 'text-down')}>{msg.text}</span>}
    </div>
  )
}

/** Dynamic model picker populated from the connected AI server's GET /v1/models list. */
function AiModelField() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['ai', 'status'], queryFn: () => api.get<AiStatus>('/api/ai/status') })
  const s = status.data
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  if (!s) return null
  if (!s.connected) return <span className="text-xs text-muted-foreground">Connect an AI server first.</span>

  const models = s.models?.length ? s.models : s.model ? [s.model] : []

  const selectModel = async (next: string) => {
    if (!next || next === s.model) return
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.put<AiStatus>('/api/ai/model', { model: next })
      qc.setQueryData(['ai', 'status'], r)
      void qc.invalidateQueries({ queryKey: ['ai', 'overview'] })
      setMsg({ ok: true, text: `Switched to ${r.model}.` })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const refresh = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await api.post<AiStatus>('/api/ai/models/refresh')
      qc.setQueryData(['ai', 'status'], r)
      setMsg({ ok: true, text: `Found ${r.models?.length ?? 0} model${(r.models?.length ?? 0) === 1 ? '' : 's'} on your server.` })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex w-[340px] max-w-full flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <select
          id="set-ai_model"
          aria-label="AI model"
          disabled={busy || models.length === 0}
          value={s.model || models[0] || ''}
          onChange={(e) => void selectModel(e.target.value)}
          className="h-8.5 w-full min-w-0 flex-1 rounded-md border bg-card px-2.5 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
        >
          {models.length === 0 && <option value="">No models reported</option>}
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <Hint label="Refresh available models from your AI server">
          <Button type="button" size="icon" disabled={busy} aria-label="Refresh available models" onClick={() => void refresh()}>
            <RefreshCw className={cn(busy && 'animate-spin')} />
          </Button>
        </Hint>
      </div>
      {msg && <span className={cn('text-xs', msg.ok ? 'text-up' : 'text-down')}>{msg.text}</span>}
    </div>
  )
}

function Control({ id }: { id: string }) {
  const { settings, update } = useSettings()
  const set = <K extends keyof S>(key: K) => (value: S[K]) => void update({ [key]: value } as Partial<S>)
  switch (id) {
    case 'theme':
      return (
        <OptionCards
          label="Theme"
          value={settings.theme}
          onChange={set('theme')}
          options={[
            { value: 'light', label: 'Light', icon: Sun },
            { value: 'dark', label: 'Dark', icon: Moon },
            { value: 'system', label: 'Computer', icon: Monitor },
          ]}
        />
      )
    case 'page_width':
      return (
        <Segmented
          label="Page width"
          value={settings.page_width}
          onChange={set('page_width')}
          options={[
            { value: 'full', label: 'Full' },
            { value: 'centered', label: 'Centered' },
          ]}
        />
      )
    case 'show_logos':
      return <Switch aria-label="Company logos" checked={settings.show_logos} onCheckedChange={set('show_logos')} />
    case 'logo_style':
      return (
        <Segmented
          label="Logo style"
          value={settings.logo_style}
          onChange={set('logo_style')}
          options={[
            { value: 'plain', label: 'Plain' },
            { value: 'dark', label: 'Dark tile' },
            { value: 'soft', label: 'Soft tile' },
            { value: 'round', label: 'Round' },
          ]}
        />
      )
    case 'chart_style':
      return <Segmented label="Chart style" value={settings.chart_style} onChange={set('chart_style')} options={[{ value: 'line', label: 'Line' }, { value: 'candles', label: 'Candles' }]} />
    case 'earnings_watch':
      return <Switch checked={settings.earnings_watch} onCheckedChange={set('earnings_watch')} aria-label="Watch for new results" />
    case 'daily_update':
      return <Switch checked={settings.daily_update} onCheckedChange={set('daily_update')} aria-label="Daily update at 07:00" />
    case 'price_range':
      return (
        <Segmented
          label="Range when a chart opens"
          value={settings.price_range}
          onChange={set('price_range')}
          options={(['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', '10Y', 'Max'] as const).map((r) => ({ value: r, label: r }))}
        />
      )
    case 'show_extended':
      return <Switch aria-label="Before and after hours price" checked={settings.show_extended} onCheckedChange={set('show_extended')} />
    case 'range_change':
      return (
        <Segmented
          label="Change over the chosen range"
          value={settings.range_change}
          onChange={set('range_change')}
          options={[
            { value: 'always', label: 'Always' },
            { value: 'hover', label: 'On hover' },
          ]}
        />
      )
    case 'default_period':
      return (
        <Segmented
          label="Period shown first"
          value={settings.default_period}
          onChange={set('default_period')}
          options={[
            { value: 'FY', label: 'Annual' },
            { value: 'Q', label: 'Quarterly' },
            { value: 'TTM', label: 'TTM' },
          ]}
        />
      )
    case 'compare_years':
      return (
        <Segmented
          label="Years in Compare"
          value={settings.compare_years}
          onChange={set('compare_years')}
          options={[
            { value: 'fy', label: 'Fiscal' },
            { value: 'cal', label: 'Calendar' },
          ]}
        />
      )
    case 'data_folder':
      return <DataFolderField />
    case 'company_data':
      return <DataField />
    case 'server_url':
      return <ServerUrlField />
    case 'sec_email':
      return <EmailField />
    case 't212':
      return <T212Field />
    case 'pf_hidden':
      return <HiddenField />
    case 'ai_server':
      return <AiField />
    case 'ai_model':
      return <AiModelField />
    case 'ai_auto_overview':
      return <Switch id="set-ai_auto_overview" aria-label="Auto-generate AI overview" checked={settings.ai_auto_overview} onCheckedChange={set('ai_auto_overview')} />
    case 'version':
      return <UpdateField />
    case 'report':
      return <ReportField />
    case 'update_check':
      return <Switch aria-label="Check for updates at start" checked={settings.update_check} onCheckedChange={set('update_check')} />
    case 'alerts_rules':
    case 'alerts_phone':
    case 'alerts_limits':
      return <Button asChild><Link to="/alerts/rules">Open in Alerts</Link></Button>
    default:
      return null
  }
}

function SettingRow({ row, highlight, children }: { row: Row; highlight: boolean; children: ReactNode }) {
  return (
    <div
      id={`row-${row.id}`}
      className={cn('-mx-5 flex flex-wrap items-center gap-x-6 gap-y-3 border-t px-5 py-3.5 transition-colors duration-700', highlight && 'bg-accent')}
    >
      <div className="min-w-0 flex-1 basis-[220px]">
        <label htmlFor={`set-${row.id}`} className="font-medium">
          {row.name}
        </label>
        <p className="text-[12.5px] text-muted-foreground">{row.desc}</p>
      </div>
      {children}
    </div>
  )
}

export function SettingsPage() {
  const [params] = useSearchParams()
  const find = params.get('find')
  const [filter, setFilter] = useState('')
  const [flash, setFlash] = useState<string | null>(null)
  const low = filter.trim().toLowerCase()
  const visible = ROWS.filter((r) => !low || `${r.name} ${r.desc}`.toLowerCase().includes(low))
  const broken = useQuery({ queryKey: ['settings', 'broken'], queryFn: () => api.get<{ copy: string | null }>('/api/settings/broken'), retry: false })

  // arriving from the search palette: scroll to the setting and light it up briefly
  useEffect(() => {
    if (!find) return
    setFilter('')
    const el = document.getElementById(`row-${find}`)
    el?.scrollIntoView({ block: 'center' })
    setFlash(find)
    const t = window.setTimeout(() => setFlash(null), 1600)
    return () => window.clearTimeout(t)
  }, [find])

  return (
    <Page
      title="Settings"
      actions={
        <div className="relative w-[280px] max-w-full">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search settings" placeholder="Search settings" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 bg-panel pl-9" />
        </div>
      }
    >
      {/* Wide: the sections stay on the left while you scroll. Narrow (small window): a row of section links above
          the settings, not sticky, so it never lies on top of them. Measured on this area, not on the window. */}
      <div className="@container">
      <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start @3xl:gap-6">
        <nav aria-label="Settings sections" className="flex flex-wrap gap-1 @3xl:sticky @3xl:top-20 @3xl:w-[220px] @3xl:shrink-0 @3xl:flex-col @3xl:flex-nowrap @3xl:gap-0.5">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={`#sec-${s.id}`}
              onClick={(e) => {
                e.preventDefault()
                document.getElementById(`sec-${s.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
              }}
              className="flex h-9 items-center gap-2.5 rounded-md border border-border px-2.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground @3xl:border-transparent"
            >
              <s.icon className="size-4" />
              {s.label}
            </a>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {broken.data?.copy && (
            <Card className="border-flag px-5 py-3.5">
              Your settings file was damaged, so the app started with the default settings. The old file is kept as{' '}
              <span className="font-mono text-[13px] break-all">{broken.data.copy}</span>.
            </Card>
          )}
          {SECTIONS.map((s) => {
            const rows = visible.filter((r) => r.section === s.id)
            if (!rows.length) return null
            return (
              <Card key={s.id} id={`sec-${s.id}`} className="scroll-mt-20 overflow-hidden px-5">
                <h2 className="py-3.5 text-[15px] font-semibold">{s.label}</h2>
                {rows.map((r) => (
                  <SettingRow key={r.id} row={r} highlight={flash === r.id}>
                    <Control id={r.id} />
                  </SettingRow>
                ))}
              </Card>
            )
          })}
          {!visible.length && <Card className="px-6 py-12 text-center text-muted-foreground">No setting matches "{filter}".</Card>}
        </div>
      </div>
      </div>
    </Page>
  )
}
