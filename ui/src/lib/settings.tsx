import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'

// Mirrors stockterminal/settings.py.
// - Local mode: saved in data/settings.json (never browser storage; the desktop window clears it on close).
// - Cloud mode (signed in): saved per-user in data/users/<user_id>/settings.json.
// - Cloud mode (guest): view choices persist in browser localStorage so guests never mutate server files.
type PrefValue = string | number | boolean | null
export type Settings = {
  theme: 'light' | 'dark' | 'system'
  sec_email: string
  default_period: 'FY' | 'Q' | 'TTM'
  price_range: '1D' | '5D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '3Y' | '5Y' | '10Y' | 'Max'
  single_keys: boolean
  show_extended: boolean
  range_change: 'always' | 'hover'
  compare_years: 'fy' | 'cal'
  page_width: 'full' | 'centered'
  daily_update: boolean
  earnings_watch: boolean
  chart_style: 'line' | 'candles'
  show_logos: boolean
  logo_style: 'plain' | 'dark' | 'soft' | 'round'
  update_check: boolean
  server_url: string
  ai_auto_overview: boolean
  density: 'comfortable' | 'compact'
  palette: 'standard' | 'colorblind'
  prefs: Record<string, PrefValue | Record<string, PrefValue>>
}

const DEFAULT_SETTINGS: Settings = {
  theme: 'light',
  sec_email: '',
  default_period: 'FY',
  price_range: '1Y',
  single_keys: true,
  show_extended: true,
  range_change: 'always',
  compare_years: 'fy',
  page_width: 'full',
  daily_update: true,
  earnings_watch: true,
  chart_style: 'line',
  show_logos: true,
  logo_style: 'dark',
  update_check: true,
  server_url: '',
  ai_auto_overview: false,
  density: 'comfortable',
  palette: 'standard',
  prefs: {},
}

const GUEST_STORAGE_KEY = 'st_guest_settings_v1'

function loadGuestSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(GUEST_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS, prefs: {} }
    const saved = JSON.parse(raw) as Partial<Settings> | null
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_SETTINGS, prefs: {} }
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      sec_email: '',
      server_url: '',
      prefs: saved.prefs && typeof saved.prefs === 'object' ? saved.prefs : {},
    }
  } catch {
    return { ...DEFAULT_SETTINGS, prefs: {} }
  }
}

function saveGuestSettings(s: Settings) {
  try {
    const { sec_email: _se, server_url: _su, ...rest } = s
    void _se
    void _su
    window.localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(rest))
  } catch {
    /* private browsing / storage quota exceeded */
  }
}

type Ctx = {
  settings: Settings
  /** Save one or more settings. Resolves to an error text when the server refuses the value. */
  update: (changes: Partial<Settings>) => Promise<string | null>
  /** The remembered value of a view choice (a toggle, a tab, a sort order). */
  pref: <T extends PrefValue>(group: string, key: string, fallback: T) => T
  /** Remember a view choice. Every toggle in the app goes through this. */
  setPref: (group: string, key: string, value: PrefValue) => void
  /** A whole pref at once, the way the old screen keeps some ("compare": one text, "charts": name -> address). */
  setPrefGroup: (group: string, value: PrefValue | Record<string, PrefValue>) => void
}

const SettingsContext = createContext<Ctx | null>(null)

/** A view choice could not be saved: say so (the toast at the bottom listens for this event) instead of
 *  silently forgetting it after the next restart. */
function savePrefsFailed() {
  window.dispatchEvent(new CustomEvent('st-toast', { detail: "Couldn't save your view choices. They will be lost after a restart." }))
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const auth = useAuth()
  const isGuest = auth.isCloud && !auth.user
  const guestRef = useRef(isGuest)
  guestRef.current = isGuest

  const [settings, setSettings] = useState<Settings | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = useRef<Settings | null>(null)
  const timer = useRef<number | undefined>(undefined)
  // the view choices changed since the last save: only these go to the server, so a second window (or an old copy
  // of the settings in this one) never overwrites what was chosen elsewhere
  const pending = useRef<{ group: string; key?: string; value: unknown }[]>([])
  const flush = useCallback(() => {
    if (guestRef.current) {
      pending.current = []
      if (latest.current) saveGuestSettings(latest.current)
      return
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const changes = pending.current
      pending.current = []
      if (changes.length && !guestRef.current) api.put('/api/settings', { prefs_changes: changes }).catch(savePrefsFailed)
    }, 400)
  }, [])

  useEffect(() => {
    if (auth.loading) return
    window.clearTimeout(timer.current)
    pending.current = []
    setFailed(false)
    if (isGuest) {
      const g = loadGuestSettings()
      latest.current = g
      setSettings(g)
      return
    }
    if (auth.initialSettings) {
      const s = auth.initialSettings as Settings
      latest.current = s
      setSettings(s)
      return
    }
    let alive = true
    api
      .get<Settings>('/api/settings')
      .then((s) => {
        if (!alive) return
        latest.current = s
        setSettings(s)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [auth.loading, auth.isCloud, auth.user?.id, auth.initialSettings, isGuest])

  const update = useCallback(async (changes: Partial<Settings>) => {
    const before = latest.current
    if (!before) return 'Settings are not loaded yet.'
    latest.current = { ...before, ...changes }
    setSettings(latest.current)
    if (guestRef.current) {
      saveGuestSettings(latest.current)
      return null
    }
    try {
      const saved = await api.put<Settings>('/api/settings', changes)
      latest.current = { ...saved, prefs: latest.current?.prefs ?? saved.prefs }
      setSettings(latest.current)
      return null
    } catch (e) {
      latest.current = { ...latest.current, ...Object.fromEntries(Object.keys(changes).map((k) => [k, before[k as keyof Settings]])) } as Settings
      setSettings(latest.current)
      return e instanceof Error ? e.message : 'Could not save this setting.'
    }
  }, [])

  const setPref = useCallback((group: string, key: string, value: PrefValue) => {
    const cur = latest.current
    if (!cur) return
    const g = cur.prefs[group]
    const groupObj = g && typeof g === 'object' ? g : {}
    if (groupObj[key] === value) return
    latest.current = { ...cur, prefs: { ...cur.prefs, [group]: { ...groupObj, [key]: value } } }
    setSettings(latest.current)
    pending.current.push({ group, key, value })
    flush()
  }, [flush])

  const setPrefGroup = useCallback((group: string, value: PrefValue | Record<string, PrefValue>) => {
    const cur = latest.current
    if (!cur || JSON.stringify(cur.prefs[group]) === JSON.stringify(value)) return
    latest.current = { ...cur, prefs: { ...cur.prefs, [group]: value } }
    setSettings(latest.current)
    pending.current.push({ group, value })
    flush()
  }, [flush])

  const value = useMemo<Ctx | null>(() => {
    if (!settings) return null
    return {
      settings,
      update,
      setPref,
      setPrefGroup,
      pref: (group, key, fallback) => {
        const g = settings.prefs[group]
        const v = g && typeof g === 'object' ? g[key] : undefined
        return (v === undefined || typeof v !== typeof fallback ? fallback : v) as typeof fallback
      },
    }
  }, [settings, update, setPref, setPrefGroup])

  if (failed)
    return (
      <div className="flex h-screen items-center justify-center p-8 text-center text-muted-foreground">
        Could not load settings. Reload the page to try again.
      </div>
    )
  if (!value) return null
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider')
  return ctx
}

/** Puts the chosen theme on the page; "system" follows the computer and reacts when it changes. */
export function useApplyTheme(theme: Settings['theme']) {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      const root = document.documentElement
      root.dataset.theme = dark ? 'dark' : 'light'
      root.classList.toggle('dark', dark)
      root.style.backgroundColor = ''
      root.style.color = ''
      try {
        window.localStorage.setItem('st_theme_hint', dark ? 'dark' : 'light')
      } catch {
        /* ignore storage restrictions */
      }
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
}

/** Puts the table density and the up/down colours on the page (`data-density`, `data-palette` on <html>), which
 *  switch the size tokens and the colour tokens in index.css. The server and the pre-paint script in index.html
 *  set the same attributes before the first paint, so there is no jump on load. */
export function useApplyDisplay(density: Settings['density'], palette: Settings['palette']) {
  useEffect(() => {
    const root = document.documentElement
    root.dataset.density = density === 'compact' ? 'compact' : 'comfortable'
    root.dataset.palette = palette === 'colorblind' ? 'colorblind' : 'standard'
  }, [density, palette])
}
