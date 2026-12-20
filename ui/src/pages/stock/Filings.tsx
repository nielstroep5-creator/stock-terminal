import { useQuery } from '@tanstack/react-query'
import { Download, ExternalLink, FileText, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Card } from '@/components/app/Page'
import { TableBones } from '@/components/app/Skeleton'
import { useSortPref } from '@/components/app/SortTh'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { api } from '@/lib/api'
import { useCsvExport } from '@/lib/csv'
import { day } from '@/lib/format'
import { useSettings } from '@/lib/settings'

type Filing = {
  accn: string
  form?: string | null
  filing_date?: string | null
  report_date?: string | null
  primary_doc?: string | null
  url: string
}

type FilingsResponse = {
  cik: number
  ticker: string
  edgar_browse_url: string
  filings: Filing[]
}

const KNOWN_FORMS = ['10-K', '10-Q', '8-K', '20-F', '40-F']

function formBucket(form?: string | null): string {
  const f = (form || '').toUpperCase().replace(/\/A$/, '')
  return KNOWN_FORMS.includes(f) ? f : 'other'
}

export function Filings({ t, name }: { t: string; name: string }) {
  const { pref, setPref } = useSettings()
  const csvExport = useCsvExport()
  const formFilter = pref<string>('ui2', 'filings_form', 'all')
  const [query, setQuery] = useState('')
  const sort = useSortPref('filings_sort', 'filing_date:desc', ['form', 'accn'])

  const q = useQuery({
    queryKey: ['company', t, 'filings'],
    queryFn: () => api.get<FilingsResponse>(`/api/filings/${encodeURIComponent(t)}`),
  })

  const all = q.data?.filings ?? []
  const presentForms = useMemo(() => {
    const set = new Set(all.map((f) => formBucket(f.form)))
    const opts = [{ value: 'all', label: 'All' }]
    for (const k of KNOWN_FORMS) {
      if (set.has(k)) opts.push({ value: k, label: k })
    }
    if (set.has('other')) opts.push({ value: 'other', label: 'Other' })
    return opts
  }, [all])

  const filtered = useMemo(() => {
    const w = query.trim().toLowerCase()
    const list = all.filter((f) => {
      if (formFilter !== 'all' && formBucket(f.form) !== formFilter) return false
      if (!w) return true
      return `${f.form ?? ''} ${f.filing_date ?? ''} ${f.report_date ?? ''} ${f.accn ?? ''} ${f.primary_doc ?? ''}`.toLowerCase().includes(w)
    })
    return sort.sort(list, (f, k) => {
      if (k === 'form') return f.form ?? ''
      if (k === 'report_date') return f.report_date ?? ''
      if (k === 'accn') return f.accn ?? ''
      return f.filing_date ?? ''
    })
  }, [all, formFilter, query, sort])

  const saveCsv = async () => {
    await csvExport(
      `${t} SEC filings`,
      ['Form', 'Filing date', 'Period end', 'Accession', 'Document', 'SEC URL'],
      filtered.map((f) => [f.form ?? '', f.filing_date ?? '', f.report_date ?? '', f.accn, f.primary_doc ?? '', f.url]),
    )
  }

  if (q.isError) {
    return <Card className="p-card text-muted-foreground">Could not load SEC filings for {t}.</Card>
  }
  if (q.isLoading || !q.data) {
    return (
      <Card className="p-card">
        <TableBones rows={8} />
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {presentForms.length > 2 && (
          <Segmented
            label="Filter by form"
            value={presentForms.some((o) => o.value === formFilter) ? formFilter : 'all'}
            onChange={(v) => setPref('ui2', 'filings_form', v)}
            options={presentForms}
          />
        )}
        <label className="relative max-sm:w-full">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find form, date or accession"
            spellCheck={false}
            aria-label="Filter filings"
            className="h-8 pl-8 text-[13px] sm:w-56"
          />
        </label>
        <div className="grow" />
        <Button size="sm" onClick={() => void saveCsv()} disabled={!filtered.length}>
          <Download /> CSV
        </Button>
        <Button asChild size="sm">
          <a href={q.data.edgar_browse_url} target="_blank" rel="noopener noreferrer">
            Browse all on SEC.gov <ExternalLink className="size-3.5" />
          </a>
        </Button>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
          <span>
            {filtered.length.toLocaleString('en-US')} {filtered.length === 1 ? 'filing' : 'filings'} stored for {name} ({t}) · CIK {String(q.data.cik).padStart(10, '0')}
          </span>
          <span>Links open the official filing on sec.gov in a new tab</span>
        </div>
        {!filtered.length ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-muted-foreground">
            <FileText className="size-5" />
            <p className="text-[13px]">No stored filings match this filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  {sort.th('form', 'Form', { left: true })}
                  {sort.th('filing_date', 'Filing date')}
                  {sort.th('report_date', 'Period end', { className: 'max-sm:hidden' })}
                  {sort.th('accn', 'Accession #', { left: true, className: 'max-md:hidden' })}
                  <th className="w-28 text-right!">Document</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((f) => {
                  const major = /^10-K|^20-F|^40-F/i.test(f.form ?? '')
                  return (
                    <tr key={f.accn}>
                      <td className="text-left!">
                        <span className={major ? 'inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary' : 'inline-flex items-center rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-foreground'}>
                          {f.form || 'Filing'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">{day(f.filing_date)}</td>
                      <td className="whitespace-nowrap text-muted-foreground max-sm:hidden">{f.report_date ? day(f.report_date) : '–'}</td>
                      <td className="text-left! font-mono text-xs text-muted-foreground max-md:hidden">{f.accn}</td>
                      <td className="text-right!">
                        <a
                          href={f.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          Open <ExternalLink className="size-3" />
                        </a>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
