import { createElement, useCallback } from 'react'
import { api, downloadExport } from '@/lib/api'
import { useToast } from '@/lib/toast'

/** A table as CSV text (Excel reads it): quotes where needed, Windows line ends. */
export function toCsv(head: string[], rows: (string | number | null | undefined)[][]) {
  const q = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  return [head.map(q).join(','), ...rows.map((r) => r.map(q).join(','))].join('\r\n')
}

/** Percent cells in a CSV: 0.1234 -> 12.34 (the header says "(%)"). */
export const pctCell = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? +(v * 100).toFixed(4) : '')
export const numCell = (v: unknown, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(d) : '')

/** Save a CSV through downloadExport (a browser download in cloud mode, a file in Downloads locally) with a toast. */
export function useCsvExport() {
  const toast = useToast()
  return useCallback(async (name: string, head: string[], rows: (string | number | null | undefined)[][]) => {
    const fileName = `${name} ${new Date().toISOString().slice(0, 10)}`
    try {
      const j = await downloadExport('/api/export', { kind: 'csv', name: fileName, data: toCsv(head, rows) }, `${fileName}.csv`)
      if (j.downloaded) toast(`Downloaded ${rows.length} rows (${j.filename})`)
      else if (j.path) {
        const path = j.path
        toast(createElement('span', null, `Saved ${rows.length} rows: ${path} `, createElement('button', { type: 'button', onClick: () => void api.post('/api/reveal', { path }).catch(() => {}) }, 'Show in folder')))
      }
    } catch (e) {
      toast('Could not save: ' + (e instanceof Error ? e.message : 'unknown error'))
    }
  }, [toast])
}
