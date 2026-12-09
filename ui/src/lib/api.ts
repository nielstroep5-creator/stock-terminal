// Talks to the Stock Terminal Python server.
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readError(res: Response): Promise<string> {
  let detail = res.statusText
  try {
    const j = await res.json()
    if (typeof j?.detail === 'string') detail = j.detail
  } catch {
    /* not JSON */
  }
  return detail
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new ApiError(res.status, await readError(res))
  return (await res.json()) as T
}

export const api = {
  get: <T,>(path: string) => request<T>('GET', path),
  put: <T,>(path: string, body: unknown) => request<T>('PUT', path, body),
  post: <T,>(path: string, body?: unknown) => request<T>('POST', path, body),
  del: <T,>(path: string) => request<T>('DELETE', path),
}

export type ExportResult = { downloaded: boolean; filename?: string; path?: string }

/** Export via POST: in local mode returns the saved file path; in cloud mode triggers a direct browser download. */
export async function downloadExport(path: string, body?: unknown, fallbackName = 'export'): Promise<ExportResult> {
  const res = await fetch(path, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new ApiError(res.status, await readError(res))
  const ct = (res.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('application/json')) {
    const j = (await res.json()) as { path?: string }
    return { downloaded: false, path: j.path }
  }
  const blob = await res.blob()
  const hdrName = res.headers.get('x-export-filename') || ''
  const disp = res.headers.get('content-disposition') || ''
  const match = disp.match(/filename="?([^"]+)"?/i)
  const filename = hdrName || (match ? match[1] : '') || fallbackName
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  return { downloaded: true, filename }
}

export type SearchHit = { ticker: string; name: string; loaded: boolean; etf?: boolean }

/** One row of /api/companies (Home: biggest moves). */
export type CompanyRow = { ticker: string; name: string; sector?: string | null; close?: number | null; change?: number | null; market_cap?: number | null; pe_ttm?: number | null; date?: string | null; live?: boolean; in_screener?: number | boolean }
