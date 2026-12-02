import { useEffect } from 'react'
import { useSettings } from '@/lib/settings'

// The companies and ETFs you opened last, newest first (prefs ui2.recent: "TICKER|stock|Name" per line), for Home
// and the empty search. Remembered with your settings like every other view choice, never in browser storage.
export type Recent = { t: string; kind: 'stock' | 'etf'; name: string }
const MAX = 12

export function parseRecent(text: string): Recent[] {
  return (text || '')
    .split('\n')
    .map((l) => l.split('|'))
    .filter((p) => p[0])
    .map(([t, kind, ...name]) => ({ t, kind: kind === 'etf' ? 'etf' : 'stock', name: name.join('|') || t }))
}

export function useRecent(): Recent[] {
  const { pref } = useSettings()
  return parseRecent(pref<string>('ui2', 'recent', ''))
}

/** Put a page you opened at the front of the list (once its name is known). */
export function useTrackRecent(t: string | undefined, kind: 'stock' | 'etf', name: string | null | undefined) {
  const { pref, setPref } = useSettings()
  const current = pref<string>('ui2', 'recent', '')
  useEffect(() => {
    if (!t || !name) return
    const list = parseRecent(current)
    if (list[0]?.t === t && list[0]?.name === name) return
    const next = [{ t, kind, name: name.replace(/[|\n]/g, ' ') }, ...list.filter((r) => r.t !== t)].slice(0, MAX)
    setPref('ui2', 'recent', next.map((r) => `${r.t}|${r.kind}|${r.name}`).join('\n'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, kind, name])
}

/** The same as a component, for pages that only know the name deep inside their markup. */
export function TrackRecent({ t, kind, name }: { t: string; kind: 'stock' | 'etf'; name: string | null | undefined }) {
  useTrackRecent(t, kind, name)
  return null
}
