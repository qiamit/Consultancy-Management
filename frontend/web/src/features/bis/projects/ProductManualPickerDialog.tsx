import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, ExternalLink, FileText, Laptop, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { limsDarkBarGlowStyle, limsDialogClass, limsOutlineBtnClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { EMPTY_LIBRARY_FILES, loadIsLibraryFiles, openLibraryFile, type IsLibraryFiles, type LibraryFile } from '@/features/masters/is-codes/isLibraryFiles'
import { downloadCmpf311MasterFile, type Cmpf311MasterFileOption } from './cmpf311Model'

/** Prefix of an option's id / storage path that is a Standards Library file (same as cmpf311Model). */
const LIBRARY_PATH = 'library:'

const libraryOption = (file: LibraryFile, documentKind: string): Cmpf311MasterFileOption => ({
  id: `${LIBRARY_PATH}${file.relpath}`,
  fileName: file.name,
  storagePath: `${LIBRARY_PATH}${file.relpath}`,
  documentKind,
})

type Row = { option: Cmpf311MasterFileOption; year: string; pages: number | null; status: string | null; supersededBy: string | null }

const fromLibrary = (files: LibraryFile[], kind: string): Row[] =>
  files.map((f) => ({ option: libraryOption(f, kind), year: f.year, pages: f.pages, status: f.status, supersededBy: f.supersededBy }))

const STATUS_TONE: Record<string, string> = {
  Withdrawn: 'bg-red-100 text-red-800',
  Superseded: 'bg-stone-200 text-stone-700',
  Included: 'bg-sky-100 text-sky-800',
}

const isPdf = (name: string) => name.toLowerCase().endsWith('.pdf')

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

/** View (new tab) or Download one file: Standards Library files from the server, IS Code Master uploads from storage. */
async function openOption(option: Cmpf311MasterFileOption, download: boolean) {
  if (option.storagePath.startsWith(LIBRARY_PATH)) return openLibraryFile(option.storagePath.slice(LIBRARY_PATH.length), download)
  const tab = download ? null : window.open('', '_blank')
  try {
    const file = await downloadCmpf311MasterFile(option)
    const url = URL.createObjectURL(file)
    if (tab) tab.location.href = url
    else {
      const a = document.createElement('a')
      a.href = url
      a.download = option.fileName
      document.body.appendChild(a)
      a.click()
      a.remove()
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    tab?.close()
    throw e
  }
}

function Group({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="border border-stone-300 bg-white">
      <h3 className="flex items-center gap-1.5 border-b border-stone-300 bg-stone-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-stone-700">
        {title} <span className="font-normal text-stone-500">({count})</span>
      </h3>
      {count ? (
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-stone-200 text-[10px] uppercase tracking-wide text-stone-500">
              <th className="w-12 px-3 py-1 text-left font-medium">Use</th>
              <th className="px-2 py-1 text-left font-medium">File</th>
              <th className="hidden w-16 px-2 py-1 text-center font-medium sm:table-cell">Edition</th>
              <th className="hidden w-14 px-2 py-1 text-right font-medium sm:table-cell">Pages</th>
              <th className="w-px px-2 py-1 sm:w-[11.5rem] sm:px-3" />
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">{empty}</p>
      )}
    </section>
  )
}

/**
 * Choose Product Manual PDFs (CMPF-311 Own SIT): the IS Code's files from the Standards Library (Main Standard,
 * Amendments, Product Manual — the same list as IS Code Master → IS Files), plus any PDF uploaded to the IS Code
 * Master, each with Use, View and Download; then PDFs browsed from this computer, and the selected list.
 */
export function ProductManualPickerDialog({
  open,
  onOpenChange,
  isCodeId,
  masterUploads,
  selected,
  loadingId,
  disabled,
  onToggle,
  onRemove,
  onBrowse,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isCodeId: string | null
  /** Files uploaded to the IS Code Master itself (not Standards Library files). */
  masterUploads: Cmpf311MasterFileOption[]
  selected: Array<{ fileName: string; fileId: string | null }>
  /** The file being fetched after Use was switched on. */
  loadingId: string | null
  disabled: boolean
  onToggle: (option: Cmpf311MasterFileOption) => void
  onRemove: (index: number) => void
  onBrowse: (files: File[]) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Loaded once per IS Code (when the dialog first opens); a failed load is tried again on the next opening.
  const [library, setLibrary] = useState<{ id: string; data: IsLibraryFiles | null; error: string | null } | null>(null)
  const current = library?.id === isCodeId ? library : null

  useEffect(() => {
    if (!open || !isCodeId || current?.data) return
    let cancelled = false
    loadIsLibraryFiles(isCodeId)
      .then((data) => {
        if (!cancelled) setLibrary({ id: isCodeId, data, error: null })
      })
      .catch((e: unknown) => {
        if (!cancelled) setLibrary({ id: isCodeId, data: null, error: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      cancelled = true
    }
  }, [open, isCodeId, current?.data])

  const error = current?.error ?? null
  const loading = open && !!isCodeId && !current
  const f = current?.data ?? EMPTY_LIBRARY_FILES
  const groups: Array<{ title: string; empty: string; rows: Row[] }> = [
    { title: 'Main Standard', empty: 'Not in the Standards Library.', rows: fromLibrary(f.standards, 'Indian Standard') },
    { title: 'Amendments', empty: 'No Separate Amendment File.', rows: fromLibrary(f.amendments, 'Amendment') },
    { title: 'Product Manual', empty: 'Not in the Standards Library.', rows: fromLibrary(f.manuals, 'Product Manual') },
  ]
  if (masterUploads.length) {
    groups.push({
      title: 'Uploaded to IS Code Master',
      empty: '',
      rows: masterUploads.map((option) => ({ option, year: '', pages: null, status: null, supersededBy: null })),
    })
  }
  const selectedIds = new Set(selected.map((s) => s.fileId).filter(Boolean))
  const btn = 'h-7 gap-1 rounded-none px-2 text-[11px] max-sm:w-8 max-sm:justify-center max-sm:px-0'

  const row = ({ option, year, pages, status, supersededBy }: Row) => {
    const pdf = isPdf(option.fileName)
    const on = selectedIds.has(option.id)
    const busy = loadingId === option.id
    const meta = [year, pages != null ? `${pages} Pages` : '', pdf ? '' : 'Not a PDF'].filter(Boolean).join(' · ')
    return (
      <tr key={option.id} className={cn('border-b border-stone-200 last:border-b-0', on ? 'bg-amber-50' : 'hover:bg-amber-50/40')}>
        <td className="w-12 px-3 py-1.5 align-middle">
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin text-amber-700" aria-label={`Loading ${option.fileName}`} />
          ) : (
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={`Use ${option.fileName}`}
              title={pdf ? (on ? 'Selected — Click to Remove' : 'Use This PDF') : 'Only PDF Files Can Be Used'}
              disabled={!pdf || disabled || loadingId !== null}
              onClick={() => onToggle(option)}
              className={cn(
                'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                on ? 'border-amber-700 bg-amber-700' : 'border-stone-400 bg-stone-200',
              )}
            >
              <span className={cn('inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform', on ? 'translate-x-[18px]' : 'translate-x-0.5')} />
            </button>
          )}
        </td>
        <td className="min-w-0 px-2 py-1.5 align-middle text-sm text-stone-900">
          <span className="[overflow-wrap:anywhere]">{option.fileName}</span>
          {status && status !== 'Current' ? (
            <span
              className={cn('ml-1 inline-flex px-1.5 text-[10px] font-medium uppercase', STATUS_TONE[status] ?? 'bg-stone-100 text-stone-600')}
              title={supersededBy ? `Superseded by ${supersededBy}` : undefined}
            >
              {status}
              {supersededBy ? ` → ${supersededBy}` : ''}
            </span>
          ) : null}
          {meta ? <span className="mt-0.5 block text-[11px] tabular-nums text-stone-500 sm:hidden">{meta}</span> : null}
        </td>
        <td className="hidden w-16 px-2 py-1.5 text-center align-middle text-xs tabular-nums text-stone-600 sm:table-cell">{year || '—'}</td>
        <td className="hidden w-14 px-2 py-1.5 text-right align-middle text-xs tabular-nums text-stone-600 sm:table-cell">{pages ?? '—'}</td>
        <td className="w-px px-2 py-1.5 align-middle sm:w-[11.5rem] sm:px-3">
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void openOption(option, false).catch(fail)} aria-label={`View ${option.fileName}`} title="View">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              <span className="max-sm:hidden">View</span>
            </Button>
            <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void openOption(option, true).catch(fail)} aria-label={`Download ${option.fileName}`} title="Download">
              <Download className="h-3.5 w-3.5" aria-hidden />
              <span className="max-sm:hidden">Download</span>
            </Button>
          </div>
        </td>
      </tr>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layer="stacked"
        aria-describedby={undefined}
        className={cn(limsDialogClass, 'flex !flex-col gap-0 overflow-hidden p-0', 'max-h-[min(92dvh,860px)] w-[min(48rem,calc(100vw-1.5rem))] max-w-3xl bg-white')}
      >
        <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
          <DialogHeader className="relative pr-10 text-left">
            <DialogTitle className="truncate text-base font-semibold tracking-tight text-white">Choose Product Manual PDFs</DialogTitle>
          </DialogHeader>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-gradient-to-b from-stone-100/80 to-white px-4 py-4">
          {!isCodeId ? <p className="text-sm text-muted-foreground">Select the IS Code of This Application First.</p> : null}
          {loading ? <p className="text-sm text-muted-foreground">Loading the Standards Library…</p> : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {isCodeId && !loading && !error
            ? groups.map((g) => (
                <Group key={g.title} title={g.title} count={g.rows.length} empty={g.empty}>
                  {g.rows.map(row)}
                </Group>
              ))
            : null}

          {selected.length ? (
            <section className="space-y-1 border border-stone-300 bg-white p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">Selected PDFs ({selected.length})</p>
              {selected.map((file, index) => (
                <div key={`${file.fileName}-${file.fileId ?? index}`} className="flex items-center gap-2 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-amber-800" aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={file.fileName}>
                    {file.fileName}
                  </span>
                  <Button type="button" variant="outline" size="sm" className="h-7 rounded-none px-2 text-red-700" disabled={disabled} onClick={() => onRemove(index)}>
                    Remove
                  </Button>
                </div>
              ))}
            </section>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-white px-4 py-3">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf"
            className="hidden"
            disabled={disabled}
            onChange={(event) => {
              onBrowse(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <Button
            type="button"
            variant="outline"
            className={cn(limsOutlineBtnClass, 'h-9 min-w-0 flex-1 justify-center px-3')}
            title="Browse Multiple PDF Files from This Computer"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <Laptop className="mr-2 h-4 w-4" aria-hidden /> Browse
          </Button>
          <Button
            type="button"
            className="h-9 min-w-0 flex-1 rounded-none border border-amber-700 bg-amber-700 px-3 text-white hover:bg-amber-800"
            disabled={disabled || !selected.length}
            onClick={() => onOpenChange(false)}
          >
            Use Selected PDFs ({selected.length})
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
