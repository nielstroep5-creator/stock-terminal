import { Lock, Monitor, Moon, Sun, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Card } from '@/components/app/Page'
import { Empty } from '@/components/app/bits'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAuth } from '@/lib/auth'
import { useSettings } from '@/lib/settings'
import type { Settings } from '@/lib/settings'
import { cn } from '@/lib/utils'

/** Clean 4-colour Google "G" mark for the "Continue with Google" button. */
export function GoogleMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cn('size-4 shrink-0', className)}>
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.57.38-2.29V6.61H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1z" />
      <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.69 1.29 6.61l4 3.1C6.23 6.86 8.88 4.75 12 4.75z" />
    </svg>
  )
}

export function GoogleSignInButton({
  nextPath,
  label = 'Continue with Google',
  size,
  variant = 'default',
  className,
}: {
  nextPath?: string
  label?: string
  size?: 'default' | 'sm' | 'icon'
  variant?: 'default' | 'outline' | 'ghost'
  className?: string
}) {
  const { oauthEnabled, signIn } = useAuth()
  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      disabled={!oauthEnabled}
      title={oauthEnabled ? undefined : 'Google sign-in is not configured on this server yet.'}
      onClick={() => signIn(nextPath)}
      className={cn('gap-2', className)}
    >
      <GoogleMark className="rounded-full bg-white p-0.5" />
      {label}
    </Button>
  )
}

/** Full-card sign-in prompt shown on personal pages (Portfolio, Watchlist, Alerts, Tax) for cloud guests. */
export function SignInCard({
  icon: Icon = Lock,
  title,
  description,
}: {
  icon?: LucideIcon
  title: string
  description: string
}) {
  const { oauthEnabled, inviteOnly } = useAuth()
  return (
    <Card>
      <Empty className="min-h-72">
        <span className="mb-1 flex size-11 items-center justify-center rounded-full bg-secondary text-primary">
          <Icon className="size-5" />
        </span>
        <span className="text-[15px] font-semibold text-foreground">{title}</span>
        <span className="max-w-md">{description}</span>
        <div className="mt-2 flex flex-col items-center gap-2">
          <GoogleSignInButton />
          {!oauthEnabled && (
            <span className="text-xs text-muted-foreground">
              Google sign-in is not configured on this server yet.
            </span>
          )}
          {oauthEnabled && inviteOnly && (
            <span className="text-xs text-muted-foreground">
              Private preview — invite-only Google accounts.
            </span>
          )}
        </div>
      </Empty>
    </Card>
  )
}

/** Global sign-in modal opened when a cloud guest clicks a personal action (Watch, Alert, Note, Generate AI). */
export function SignInDialog() {
  const { signInPrompt, closeSignInPrompt, oauthEnabled, inviteOnly } = useAuth()
  return (
    <Dialog open={signInPrompt.open} onOpenChange={(o) => !o && closeSignInPrompt()}>
      <DialogContent className="max-w-sm p-5">
        <div className="flex items-start justify-between gap-3">
          <DialogTitle className="text-[15px] font-semibold">Sign in to continue</DialogTitle>
          <Button variant="ghost" size="icon" aria-label="Close" onClick={closeSignInPrompt}>
            <X />
          </Button>
        </div>
        <DialogDescription className="mt-1.5 text-[13px] text-muted-foreground">
          {signInPrompt.reason || 'Sign in with your Google account to save watchlists, track your portfolio, set alerts, and generate AI overviews.'}
        </DialogDescription>
        <div className="mt-4 flex flex-col gap-2">
          <GoogleSignInButton className="w-full justify-center" />
          {!oauthEnabled && (
            <p className="text-center text-xs text-muted-foreground">
              Google sign-in is not configured on this server yet.
            </p>
          )}
          {oauthEnabled && inviteOnly && (
            <p className="text-center text-xs text-muted-foreground">
              Private preview — sign-in is limited to invited Google accounts.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Dismissible banner shown at the top of the app if Google OAuth redirected back with an error (e.g. invite-only). */
export function AuthErrorBanner() {
  const { authError, clearAuthError } = useAuth()
  if (!authError) return null
  return (
    <div role="alert" className="flex items-center gap-3 border-b border-down/30 bg-down-bg px-4 py-2.5 text-[13px] text-down sm:px-6">
      <span className="min-w-0 flex-1">{authError}</span>
      <Button type="button" variant="ghost" size="icon" aria-label="Dismiss message" className="size-7 text-down hover:bg-down/10" onClick={clearAuthError}>
        <X className="size-4" />
      </Button>
    </div>
  )
}

const NEXT_THEME: Record<Settings['theme'], Settings['theme']> = { light: 'dark', dark: 'system', system: 'light' }

/** Full-screen private preview gate shown when STOCKTERMINAL_REQUIRE_LOGIN=1 and visitor is signed out. */
export function PrivateGate() {
  const { oauthEnabled, inviteOnly, authError, clearAuthError } = useAuth()
  const { settings, update } = useSettings()
  const ThemeIcon = settings.theme === 'light' ? Sun : settings.theme === 'dark' ? Moon : Monitor
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-background p-4 sm:p-6">
      <div className="absolute top-4 right-4">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Switch theme"
          onClick={() => update({ theme: NEXT_THEME[settings.theme] })}
        >
          <ThemeIcon />
        </Button>
      </div>
      <Card className="flex w-full max-w-sm flex-col items-center gap-4 p-6 text-center shadow-xs sm:p-8">
        <div className="flex items-center gap-2.5">
          <img src="/static/logo.svg" alt="" className="size-7 shrink-0" />
          <span className="text-lg font-bold tracking-tight">Stock Terminal</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-primary uppercase">Private preview</span>
          <h1 className="text-lg font-semibold tracking-tight">Sign in to continue</h1>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {inviteOnly
              ? 'This workspace is currently private. Sign in with an invited Google account to continue.'
              : 'Sign in with your Google account to access this workspace.'}
          </p>
        </div>
        {authError && (
          <div role="alert" className="flex w-full items-start gap-2 rounded-lg border border-down/30 bg-down-bg px-3 py-2 text-left text-xs text-down">
            <span className="min-w-0 flex-1">{authError}</span>
            <button type="button" aria-label="Dismiss message" onClick={clearAuthError} className="rounded p-0.5 hover:bg-down/10">
              <X className="size-3.5" />
            </button>
          </div>
        )}
        <GoogleSignInButton className="w-full justify-center" />
        {!oauthEnabled && (
          <p className="text-xs text-muted-foreground">
            Google sign-in is not configured on this server yet.
          </p>
        )}
      </Card>
    </div>
  )
}
