// Where a screen lives: in the address (filters, sectors, search, view, columns, sort, name), so Back, reload and a
// shared link all show the same screen (blueprint §4.4, §10 routing). The last screen is also remembered in your
// settings (the old screen's keys: state.scrF / scrSort / scrName / scrCols, plus ui2 scr_view / scr_cols_<view>),
// so /screener without anything in the address opens where you left off.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useSettings } from '@/lib/settings'
import { decodeFilter, DEFAULT_SORT, EMPTY, encodeFilter, VIEW_COLS, VIEWS } from './model'
import type { Screen, View } from './model'

const parse = <T,>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}
const KEYS = ['f', 'sec', 'ind', 'q', 'v', 'c', 's', 'n']

export type ScreenState = {
  screen: Screen
  view: View
  /** the columns the user chose for this view, or null for the view's defaults */
  customCols: string[] | null
  sortKey: string
  sortDir: 'asc' | 'desc'
  name: string
}

function read(p: URLSearchParams): ScreenState {
  const f = p.getAll('f').map(decodeFilter).filter((c): c is NonNullable<typeof c> => !!c)
  const s = (p.get('s') || DEFAULT_SORT.replace(':', '-')).split('-')
  const v = p.get('v') as View | null
  return {
    screen: { f, sec: p.getAll('sec'), q: p.get('q') ?? '', ind: p.getAll('ind') },
    view: v && VIEWS.some(([k]) => k === v) ? v : 'general',
    customCols: p.get('c') ? p.get('c')!.split(',').filter(Boolean) : null,
    sortKey: s[0] || 'market_cap',
    sortDir: s[1] === 'asc' ? 'asc' : 'desc',
    name: p.get('n') ?? '',
  }
}

function write(st: ScreenState): URLSearchParams {
  const p = new URLSearchParams()
  st.screen.f.forEach((c) => p.append('f', encodeFilter(c)))
  st.screen.sec.forEach((x) => p.append('sec', x))
  ;(st.screen.ind ?? []).forEach((x) => p.append('ind', x))
  if (st.screen.q) p.set('q', st.screen.q)
  if (st.view !== 'general') p.set('v', st.view)
  if (st.customCols) p.set('c', st.customCols.join(','))
  if (`${st.sortKey}:${st.sortDir}` !== DEFAULT_SORT) p.set('s', `${st.sortKey}-${st.sortDir}`)
  if (st.name) p.set('n', st.name)
  return p
}

export function useScreenState() {
  const [params, setParams] = useSearchParams()
  const { pref, setPref } = useSettings()
  const st = useMemo(() => read(params), [params])

  // the address is empty: open the last screen from your settings (one replace, so Back still leaves the page)
  const hydrated = useRef(false)
  useEffect(() => {
    if (hydrated.current) return
    hydrated.current = true
    if (KEYS.some((k) => params.has(k))) return
    const view = pref<string>('ui2', 'scr_view', 'general') as View
    const cols = view === 'general' ? pref<string>('state', 'scrCols', '') : pref<string>('ui2', `scr_cols_${view}`, '')
    const [sk, sd] = (pref<string>('state', 'scrSort', '') || DEFAULT_SORT).split(':')
    const last: ScreenState = {
      screen: { ...EMPTY, ...parse<Partial<Screen>>(pref<string>('state', 'scrF', '') || '{}', {}) },
      view: VIEWS.some(([k]) => k === view) ? view : 'general',
      customCols: cols && !(view === 'general' && cols === VIEW_COLS.general.join(',')) ? cols.split(',') : null,
      sortKey: sk || 'market_cap',
      sortDir: sd === 'asc' ? 'asc' : 'desc',
      name: pref<string>('state', 'scrName', ''),
    }
    const p = write(last)
    if ([...p.keys()].length) setParams(p, { replace: true, preventScrollReset: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Change the screen. `push`: a new history entry (view, preset, reset), else the current one is replaced
   *  (typing in a filter), so Back is not one step per keystroke. */
  const set = useCallback(
    (change: Partial<ScreenState>, push = false) => {
      const next = { ...st, ...change }
      setParams(write(next), { replace: !push, preventScrollReset: true })
      // remember it as your last screen (same keys as the old screen)
      if (change.screen) setPref('state', 'scrF', JSON.stringify(next.screen))
      if (change.name !== undefined) setPref('state', 'scrName', next.name)
      if (change.sortKey || change.sortDir) setPref('state', 'scrSort', `${next.sortKey}:${next.sortDir}`)
      if (change.view) setPref('ui2', 'scr_view', next.view)
      if (change.customCols !== undefined) {
        const v = next.view
        const text = next.customCols ? next.customCols.join(',') : ''
        if (v === 'general') setPref('state', 'scrCols', text)
        else setPref('ui2', `scr_cols_${v}`, text)
      }
    },
    [st, setParams, setPref],
  )
  /** The columns you chose for a view earlier (when switching to it). */
  const savedCols = useCallback(
    (v: View): string[] | null => {
      const t = v === 'general' ? pref<string>('state', 'scrCols', '') : pref<string>('ui2', `scr_cols_${v}`, '')
      return t ? t.split(',') : null
    },
    [pref],
  )
  return { ...st, set, savedCols, params }
}
