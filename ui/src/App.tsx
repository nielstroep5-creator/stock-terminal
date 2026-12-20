import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { PageError } from '@/components/app/PageError'
import { SearchPalette } from '@/components/app/SearchPalette'
import { Sidebar } from '@/components/app/Sidebar'
import { Topbar } from '@/components/app/Topbar'
import { UpdatePrompt } from '@/components/app/AppUpdate'
import { DataPrompt } from '@/components/app/DataSetup'
import { AuthErrorBanner, PrivateGate, SignInDialog } from '@/components/app/SignInCard'
import { Welcome } from '@/components/app/Welcome'
import { useAuth } from '@/lib/auth'
import { useApplyDisplay, useApplyTheme, useSettings } from '@/lib/settings'
import { ComingSoon } from '@/pages/ComingSoon'
import { HomePage } from '@/pages/Home'
import { SettingsPage } from '@/pages/Settings'
import { Bone, TableSkeleton } from '@/components/app/Skeleton'

// Pages loaded when they are first opened, so the app starts with less JavaScript.
const AlertsPage = lazy(() => import('@/pages/Alerts').then((m) => ({ default: m.AlertsPage })))
const ComparePage = lazy(() => import('@/pages/compare/ComparePage').then((m) => ({ default: m.ComparePage })))
const DataHealthPage = lazy(() => import('@/pages/DataHealth').then((m) => ({ default: m.DataHealthPage })))
const DividendsCalendarPage = lazy(() => import('@/pages/DividendsCalendar').then((m) => ({ default: m.DividendsCalendarPage })))
const EarningsPage = lazy(() => import('@/pages/Earnings').then((m) => ({ default: m.EarningsPage })))
const EtfPage = lazy(() => import('@/pages/Etf').then((m) => ({ default: m.EtfPage })))
const HeatmapPage = lazy(() => import('@/pages/Heatmap').then((m) => ({ default: m.HeatmapPage })))
const EtfsPage = lazy(() => import('@/pages/Etf').then((m) => ({ default: m.EtfsPage })))
const LoadPage = lazy(() => import('@/pages/Load').then((m) => ({ default: m.LoadPage })))
const PortfolioRoute = lazy(() => import('@/pages/portfolio/PortfolioPage').then((m) => ({ default: m.PortfolioRoute })))
const ScreenerPage = lazy(() => import('@/pages/Screener').then((m) => ({ default: m.ScreenerPage })))
const SectorsPage = lazy(() => import('@/pages/Sectors').then((m) => ({ default: m.SectorsPage })))
const StockPage = lazy(() => import('@/pages/stock/StockPage').then((m) => ({ default: m.StockPage })))
const TaxPage = lazy(() => import('@/pages/Tax').then((m) => ({ default: m.TaxPage })))
const WatchlistPage = lazy(() => import('@/pages/Watchlist').then((m) => ({ default: m.WatchlistPage })))


/** "Skip to content" and a page change put the keyboard on the page itself, not on the sidebar again. */
function focusMain() {
  const m = document.querySelector('main')
  if (!m) return
  m.setAttribute('tabindex', '-1')
  m.classList.add('outline-none')
  m.focus({ preventScroll: true })
}

/** After a page change made with the keyboard (Enter on a link or a result), focus the new page, so the next
 *  Tab starts there instead of at the top of the sidebar. Mouse users see no change. */
function useFocusOnPageChange() {
  const { pathname } = useLocation()
  const keyboard = useRef(false)
  const first = useRef(true)
  useEffect(() => {
    const k = () => (keyboard.current = true)
    const m = () => (keyboard.current = false)
    window.addEventListener('keydown', k, true)
    window.addEventListener('pointerdown', m, true)
    return () => {
      window.removeEventListener('keydown', k, true)
      window.removeEventListener('pointerdown', m, true)
    }
  }, [])
  useEffect(() => {
    if (first.current) return void (first.current = false)
    if (!keyboard.current) return
    const t = window.setTimeout(() => {
      const a = document.activeElement
      // a tab inside the page (Overview -> Financials) keeps its focus; anything else moves to the new page
      if (a && a !== document.body && a.isConnected && a.closest('main')) return
      focusMain()
    }, 60)
    return () => window.clearTimeout(t)
  }, [pathname])
}

export default function App() {
  const { settings } = useSettings()
  const { requireLogin, user, loading: authLoading } = useAuth()
  useApplyTheme(settings.theme)
  useApplyDisplay(settings.density, settings.palette)
  const [searching, setSearching] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const openSearch = useCallback(() => setSearching(true), [])
  const openMenu = useCallback(() => setMenuOpen(true), [])
  const closeMenu = useCallback(() => setMenuOpen(false), [])

  useFocusOnPageChange()

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Bone className="h-56 w-full max-w-sm rounded-xl" />
      </div>
    )
  }

  if (requireLogin && !user) {
    return <PrivateGate />
  }

  return (
    <div className="flex min-h-screen overflow-x-clip">
      <button
        type="button"
        onClick={focusMain}
        className="fixed top-2 left-2 z-[100] -translate-y-16 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground shadow focus-visible:translate-y-0 focus-visible:outline-none"
      >
        Skip to content
      </button>
      <Sidebar mobileOpen={menuOpen} onMobileClose={closeMenu} onSearch={openSearch} />
      {/* the full-screen menu on phones makes the page behind it inert (no focus or clicks leaking through) */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip" inert={menuOpen || undefined} aria-hidden={menuOpen || undefined}>
        <Topbar onSearch={openSearch} onMenu={openMenu} />
        <AuthErrorBanner />
        <PageError>
        <Suspense fallback={<TableSkeleton label="Loading…" />}>
        <Routes>
          <Route path="/" element={<HomePage onSearch={openSearch} />} />
          <Route path="/portfolio/:sub?" element={<PortfolioRoute />} />
          <Route path="/tax/:year?" element={<TaxPage />} />
          <Route path="/watchlist/:id?" element={<WatchlistPage />} />
          <Route path="/earnings/:scope?" element={<EarningsPage />} />
          <Route path="/dividends/:scope?" element={<DividendsCalendarPage />} />
          <Route path="/companies" element={<Navigate to="/screener" replace />} />
          <Route path="/screener" element={<ScreenerPage />} />
          <Route path="/heatmap" element={<HeatmapPage />} />
          <Route path="/sectors/:sector?/:industry?" element={<SectorsPage />} />
          <Route path="/data-health" element={<DataHealthPage />} />
          <Route path="/etfs" element={<EtfsPage />} />
          <Route path="/etf/:ticker/:tab?" element={<EtfPage />} />
          <Route path="/stock/:ticker/:tab?" element={<StockPage onSearch={openSearch} />} />
          <Route path="/load/:ticker" element={<LoadPage />} />
          <Route path="/compare" element={<ComparePage />} />
          <Route path="/compare/:list" element={<ComparePage />} />
          <Route path="/alerts/:tab?" element={<AlertsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<ComingSoon title="Page not found" />} />
        </Routes>
        </Suspense>
        </PageError>
      </div>
      <SearchPalette open={searching} onOpenChange={setSearching} />
      <SignInDialog />
      <Welcome />
      <DataPrompt />
      <UpdatePrompt />
    </div>
  )
}
