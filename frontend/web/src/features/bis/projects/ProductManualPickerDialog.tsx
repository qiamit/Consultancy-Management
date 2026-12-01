import { useEffect, useRef, useState } from 'react'
import { FileText, Laptop } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { limsDarkBarGlowStyle, limsDialogClass, limsOutlineBtnClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { EMPTY_LIBRARY_FILES, loadIsLibraryFiles, openLibraryFile, type IsLibraryFiles, type LibraryFile } from '@/features/masters/is-codes/isLibraryFiles'
import { LibraryEmpty, LibraryFileRow, LibrarySectionRow, LibraryTable, type LibraryAmendments } from '@/features/masters/is-codes/LibraryFileList'
import { downloadCmpf311MasterFile, type Cmpf311MasterFileOption } from './cmpf311Model'

/** Prefix of an option's id / storage path that is a Standards Library file (same as cmpf311Model). */
const LIBRARY_PATH = 'library:'

const libraryOption = (file: LibraryFile, documentKind: string): Cmpf311MasterFileOption => ({
  id: `${LIBRARY_PATH}${file.relpath}`,
  fileName: file.name,
  storagePath: `${LIBRARY_PATH}${file.relpath}`,
  documentKind,
})

type Row = { option: Cmpf311MasterFileOption; file: LibraryFile; library: boolean; type: string }

const fromLibrary = (files: LibraryFile[], kind: string, type: string): Row[] =>
  files.map((f) => ({ option: libraryOption(f, kind), file: f, library: true, type }))

/** An IS Code Master upload shown with the same row as a library file (no edition / pages known). */
const uploadRow = (option: Cmpf311MasterFileOption): Row => ({
  option,
  file: { relpath: option.storagePath, name: option.fileName, base: '', nature: '', amendmentNo: null, includedAmendments: 0, listedAmendments: 0, kind: option.documentKind, year: '', pages: null, status: null, supersededBy: null },
  library: false,
  type: option.documentKind || 'Uploaded File',
})

const isPdf = (name: string) => name.toLowerCase().endsWith('.pdf')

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

/**
 * Choose Product Manual PDFs (CMPF-311 Own SIT): the IS Code's files from the Standards Library (Main Standard,
 * Amendments, Product Manual — the same list as IS Code Master → IS Files), plus any PDF uploaded to the IS Code
 * Master, in the same rows as IS Files (tick, View, Download); then PDFs browsed from this computer, and the selected list.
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
  const groups: Array<{ type: string; empty: string; rows: Row[] }> = [
    { type: 'Main Standard', empty: 'Not in the Standards Library.', rows: fromLibrary(f.standards, 'Indian Standard', 'Main Standard') },
    { type: 'Product Manual', empty: 'Not in the Standards Library.', rows: fromLibrary(f.manuals, 'Product Manual', 'Product Manual') },
  ]
  const uploads = masterUploads.map(uploadRow)
  const selectedIds = new Set(selected.map((s) => s.fileId).filter(Boolean))
  // Amendments open under the Main Standard's row (Amendments column → View), ticked to use them like any PDF.
  const amendmentOption = (a: LibraryFile) => libraryOption(a, 'Amendment')
  const amendments: LibraryAmendments = {
    files: f.amendments,
    checked: (a) => selectedIds.has(amendmentOption(a).id),
    onToggle: (a) => onToggle(amendmentOption(a)),
    selectDisabled: (a) => !isPdf(a.name) || disabled || loadingId !== null,
    loading: (a) => loadingId === amendmentOption(a).id,
  }
  // The same rows as IS Files (IS Code Master): tick a PDF to use it; View / Download open it.
  const row = ({ option, file, library, type }: Row, index: number) => {
    const pdf = isPdf(option.fileName)
    return (
      <LibraryFileRow
        key={option.id}
        file={file}
        type={type}
        tag={pdf ? undefined : 'Not a PDF'}
        checked={selectedIds.has(option.id)}
        onToggle={() => onToggle(option)}
        selectDisabled={!pdf || disabled || loadingId !== null}
        selectTitle={pdf ? 'Use This PDF' : 'Only PDF Files Can Be Used'}
        loading={loadingId === option.id}
        onView={library ? undefined : () => openOption(option, false)}
        onDownload={library ? undefined : () => openOption(option, true)}
        amendments={type === 'Main Standard' ? (index === 0 ? amendments : { ...amendments, files: [] }) : undefined}
      />
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layer="stacked"
        aria-describedby={undefined}
        className={cn(limsDialogClass, 'flex !flex-col gap-0 overflow-hidden p-0', 'max-h-[min(92dvh,860px)] w-[min(52rem,calc(100vw-1.5rem))] max-w-4xl bg-white')}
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
          {isCodeId && !loading && !error ? (
            <LibraryTable>
              {groups.map((g) =>
                g.rows.length ? (
                  g.rows.map(row)
                ) : (
                  <LibraryEmpty key={g.type} type={g.type} text={g.empty} />
                ),
              )}
              {!f.standards.length ? fromLibrary(f.amendments, 'Amendment', 'Amendment').map(row) : null}
              {uploads.length ? (
                <>
                  <LibrarySectionRow title="Uploaded to IS Code Master" count={uploads.length} />
                  {uploads.map(row)}
                </>
              ) : null}
            </LibraryTable>
          ) : null}

          {selected.length ? (
            <section className="space-y-1 rounded-2xl border border-stone-200 bg-white p-3 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">Selected PDFs ({selected.length})</p>
              {selected.map((file, index) => (
                <div key={`${file.fileName}-${file.fileId ?? index}`} className="flex items-center gap-2 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-amber-800" aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={file.fileName}>
                    {file.fileName}
                  </span>
                  <Button type="button" variant="outline" size="sm" className="h-7 rounded-lg px-2.5 text-red-700" disabled={disabled} onClick={() => onRemove(index)}>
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
