import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { AssistantMessage } from '@/components/qi-assistant/AssistantMessage'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { downloadCsv } from '@/features/bis/shared/downloadCsv'
import { limsDarkBarGlowStyle, limsDialogClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { listAllAsks, listAsks, type AskRecord, type AskVerdict } from './askAiHistoryApi'
import { AskVerdictBar } from './AskVerdictBar'
import { openLibraryFile } from './isLibraryFiles'

const PAGE = 30
type Filter = AskVerdict | 'unmarked' | ''

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

const EXPORT_HEADERS = ['IS Code', 'Question', 'Answer', 'Mark', 'Correct Answer', 'Source Pages', 'Asked By', 'Asked At', 'Marked At', 'AI Model']

/** A cell that a spreadsheet would run as a formula (an answer starting with "=" or "-") is kept as text. */
const cell = (text: string) => (/^[=+\-@]/.test(text) ? `'${text}` : text)

/** The chats as a CSV file: every question with its Sahi / Galat mark, for the Standards Engine's test list. */
async function exportAsks(search: string, verdict: Filter): Promise<number> {
  const rows = await listAllAsks({ search, verdict })
  downloadCsv(
    `ask-ai-history-${new Date().toISOString().slice(0, 10)}.csv`,
    EXPORT_HEADERS,
    rows.map((r) => ({
      'IS Code': r.is_label || 'Whole Library',
      Question: cell(r.question),
      Answer: cell(r.answer),
      Mark: r.verdict === 'right' ? 'Sahi' : r.verdict === 'wrong' ? 'Galat' : '',
      'Correct Answer': cell(r.correction ?? ''),
      'Source Pages': [...new Set(r.sources.map((s) => `${s.name} p${s.page}`))].join('; '),
      'Asked By': r.asked_by_name,
      'Asked At': when(r.asked_at),
      'Marked At': r.verdict_at ? when(r.verdict_at) : '',
      'AI Model': r.model ?? '',
    })),
  )
  return rows.length
}

function HistoryRow({ record, onMark }: { record: AskRecord; onMark: (verdict: AskVerdict | null, correction: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const pages = [...new Map(record.sources.map((s) => [`${s.relpath}#${s.page}`, s])).values()]
  return (
    <li className="border border-stone-300 bg-white">
      <button type="button" className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-amber-50" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={14} className="mt-0.5 shrink-0" aria-hidden /> : <ChevronRight size={14} className="mt-0.5 shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className={cn('block break-words text-sm text-stone-900', !open && 'line-clamp-2')}>{record.question}</span>
          <span className="block text-[11px] text-stone-500">
            {[record.is_label || 'Whole Library', record.asked_by_name, when(record.asked_at), record.model].filter(Boolean).join(' · ')}
          </span>
        </span>
        {record.verdict ? (
          <span
            className={cn(
              'shrink-0 border px-1.5 text-[11px] font-semibold',
              record.verdict === 'right' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-red-300 bg-red-50 text-red-800',
            )}
          >
            {record.verdict === 'right' ? 'Sahi' : 'Galat'}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="space-y-2 border-t border-stone-200 px-3 py-2 text-sm">
          <AssistantMessage content={record.answer} clampQuotes={false} />
          {pages.length ? (
            <div className="flex flex-wrap gap-1">
              {pages.map((s) => (
                <button
                  key={`${s.relpath}#${s.page}`}
                  type="button"
                  className="border border-stone-300 bg-stone-50 px-1.5 py-0.5 text-[11px] text-stone-700 hover:bg-amber-50"
                  title="Open This Page in a New Tab"
                  onClick={() =>
                    void openLibraryFile(s.relpath, false, s.page).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
                  }
                >
                  {s.name.replace(/\.pdf$/i, '')} p{s.page}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-0.5">
            <AskVerdictBar id={record.id} verdict={record.verdict} correction={record.correction} onChange={onMark} />
          </div>
        </div>
      ) : null}
    </li>
  )
}

function HistoryList() {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('')
  const [rows, setRows] = useState<AskRecord[]>([])
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const runExport = () => {
    setExporting(true)
    exportAsks(search, filter)
      .then((n) => toast.success(`${n} Questions Exported.`))
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => setExporting(false))
  }

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        setBusy(true)
        listAsks({ scope: { kind: 'all' }, search, verdict: filter, limit: PAGE })
          .then((list) => {
            if (cancelled) return
            setRows(list)
            setMore(list.length === PAGE)
            setError(null)
          })
          .catch((e: unknown) => {
            if (!cancelled) setError(e instanceof Error ? e.message : String(e))
          })
          .finally(() => {
            if (!cancelled) setBusy(false)
          })
      },
      search ? 350 : 0,
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [search, filter])

  const loadMore = () => {
    listAsks({ scope: { kind: 'all' }, search, verdict: filter, offset: rows.length, limit: PAGE })
      .then((list) => {
        setRows((old) => [...old, ...list.filter((r) => !old.some((x) => x.id === r.id))])
        setMore(list.length === PAGE)
      })
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 bg-stone-50 px-4 py-3">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          className="h-9 min-w-0 flex-1 border border-stone-300 bg-white px-2 text-sm outline-none focus:border-amber-600"
          placeholder="Search Questions, Answers, IS Codes…"
          aria-label="Search Ask AI History"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="h-9 border border-stone-300 bg-white px-2 text-sm"
          aria-label="Filter by Mark"
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}
        >
          <option value="">All Answers</option>
          <option value="right">Sahi</option>
          <option value="wrong">Galat</option>
          <option value="unmarked">Not Marked</option>
        </select>
        <button
          type="button"
          className="inline-flex h-9 items-center gap-1 border border-stone-300 bg-white px-2 text-sm font-semibold text-stone-800 hover:bg-amber-50 disabled:opacity-50"
          title="Download These Questions With Their Sahi / Galat Marks (CSV, Opens in Excel)"
          disabled={exporting || !rows.length}
          onClick={runExport}
        >
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download size={14} aria-hidden />} Export
        </button>
      </div>
      {error ? <p className="text-sm text-red-700">History Could Not Be Loaded: {error}</p> : null}
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {rows.map((r) => (
          <HistoryRow
            key={r.id}
            record={r}
            onMark={(verdict, correction) => setRows((list) => list.map((x) => (x.id === r.id ? { ...x, verdict, correction } : x)))}
          />
        ))}
        {!busy && !error && !rows.length ? <li className="text-sm text-muted-foreground">No Question Found.</li> : null}
        {busy ? (
          <li className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading…
          </li>
        ) : null}
        {more && !busy ? (
          <li>
            <button type="button" className="border border-stone-300 bg-white px-2 py-1 text-xs font-semibold hover:bg-amber-50" onClick={loadMore}>
              Load More
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  )
}

/** Every Ask AI chat, on any IS Code or the whole library: search, filter by Sahi / Galat, and mark. */
export function AskHistoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        persistOnFocusLoss
        layer="top"
        aria-describedby={undefined}
        className={cn(
          limsDialogClass,
          'flex !flex-col gap-0 overflow-hidden p-0',
          'h-[min(92dvh,860px)] w-[min(56rem,calc(100vw-1.5rem))] max-w-4xl bg-white',
        )}
      >
        <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
          <DialogHeader className="relative pr-10 text-left">
            <DialogTitle className="text-base font-semibold tracking-tight text-white">Ask AI History</DialogTitle>
          </DialogHeader>
        </div>
        {open ? <HistoryList /> : null}
      </DialogContent>
    </Dialog>
  )
}
