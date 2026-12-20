import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '@/lib/api'

export type AuthUser = {
  id: string
  email: string
  name: string
  avatar_url: string
  role: 'admin' | 'user'
}

export type AiQuota = {
  used: number
  limit: number
  remaining: number
  day: string
}

type AuthMeResponse = {
  mode: 'local' | 'cloud'
  oauth_enabled: boolean
  invite_only: boolean
  require_login?: boolean
  ai_enabled?: boolean
  etf_count?: number | null
  user: AuthUser | null
  ai_quota: AiQuota | null
  settings?: Record<string, unknown> | null
}

type AuthCtx = {
  mode: 'local' | 'cloud'
  isCloud: boolean
  oauthEnabled: boolean
  inviteOnly: boolean
  requireLogin: boolean
  aiEnabled: boolean
  etfCount: number | null
  user: AuthUser | null
  isAdmin: boolean
  /** True when personal features (watchlists, portfolio, alerts, tax, server settings) can be accessed. */
  canUsePersonal: boolean
  aiQuota: AiQuota | null
  /** Settings returned alongside /api/auth/me (signed-in cloud or local mode) to avoid a second blocking startup fetch. */
  initialSettings: Record<string, unknown> | null
  loading: boolean
  authError: string | null
  clearAuthError: () => void
  signIn: (nextPath?: string) => void
  logout: () => Promise<void>
  refresh: () => Promise<void>
  setAiQuota: (q: AiQuota | null) => void
  signInPrompt: { open: boolean; reason: string }
  openSignInPrompt: (reason?: string) => void
  closeSignInPrompt: () => void
}

const AuthContext = createContext<AuthCtx | null>(null)

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  invite_only: 'Access is currently invite-only. Ask the administrator to add your Google account.',
  cancelled: 'Google sign-in was cancelled.',
  email_unverified: 'Your Google email address must be verified before signing in.',
  oauth_not_configured: 'Google sign-in is not configured on this server yet.',
  invalid_state: 'Your sign-in session expired. Please try again.',
  token_expired: 'Your Google sign-in token expired. Please try again.',
  account_conflict: 'This email is already linked to a different Google account.',
}

function readInitialAuthError(): string | null {
  try {
    const params = new URLSearchParams(window.location.search)
    const code = params.get('auth_error')
    if (!code) return null
    params.delete('auth_error')
    const qs = params.toString()
    const cleanUrl = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
    window.history.replaceState(null, '', cleanUrl)
    return AUTH_ERROR_MESSAGES[code] ?? 'Could not complete Google sign-in. Please try again.'
  } catch {
    return null
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [state, setState] = useState<AuthMeResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState<string | null>(() => readInitialAuthError())
  const [signInPrompt, setSignInPrompt] = useState<{ open: boolean; reason: string }>({ open: false, reason: '' })

  const load = useCallback(async () => {
    try {
      const data = await api.get<AuthMeResponse>('/api/auth/me')
      setState(data)
    } catch {
      // Fallback safely to local mode defaults if /api/auth/me is unreachable
      setState({ mode: 'local', oauth_enabled: false, invite_only: false, user: null, ai_quota: null })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const signIn = useCallback((nextPath?: string) => {
    const target = nextPath ?? `${window.location.pathname || '/'}${window.location.search}${window.location.hash}`
    window.location.assign(`/api/auth/google/start?next=${encodeURIComponent(target)}`)
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout')
    } catch {
      /* ignore network failure; refresh auth state below */
    }
    qc.clear()
    await load()
  }, [qc, load])

  const setAiQuota = useCallback((q: AiQuota | null) => {
    setState((prev) => (prev ? { ...prev, ai_quota: q } : prev))
  }, [])

  const clearAuthError = useCallback(() => setAuthError(null), [])
  const openSignInPrompt = useCallback((reason = '') => setSignInPrompt({ open: true, reason }), [])
  const closeSignInPrompt = useCallback(() => setSignInPrompt({ open: false, reason: '' }), [])

  const value = useMemo<AuthCtx>(() => {
    const mode = state?.mode ?? 'local'
    const isCloud = mode === 'cloud'
    const user = isCloud ? (state?.user ?? null) : null
    const isAdmin = !isCloud || user?.role === 'admin'
    return {
      mode,
      isCloud,
      oauthEnabled: !!state?.oauth_enabled,
      inviteOnly: !!state?.invite_only,
      requireLogin: isCloud && !!state?.require_login,
      aiEnabled: !!state?.ai_enabled,
      etfCount: typeof state?.etf_count === 'number' ? state.etf_count : null,
      user,
      isAdmin,
      canUsePersonal: !isCloud || !!user,
      aiQuota: isCloud ? (state?.ai_quota ?? null) : null,
      initialSettings: state?.settings ?? null,
      loading,
      authError,
      clearAuthError,
      signIn,
      logout,
      refresh: load,
      setAiQuota,
      signInPrompt,
      openSignInPrompt,
      closeSignInPrompt,
    }
  }, [state, loading, authError, clearAuthError, signIn, logout, load, setAiQuota, signInPrompt, openSignInPrompt, closeSignInPrompt])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
