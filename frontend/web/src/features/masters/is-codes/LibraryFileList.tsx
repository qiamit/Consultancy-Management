import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Download, ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { openLibraryFile, standardNumberOf, type LibraryFile } from './isLibraryFiles'

/*
 * One look for an IS Code's Standards Library files wherever they are listed (owner, 1 Dec 2026): IS Files in IS Code
 * Master and on the application screens, and Choose Product Manual PDFs in CMPF-311. One table in a rounded,
 * bordered iPhone-style card, one row per file with a tick and the columns Type of Standard, Nature, Prefix, Number,
 * Revision Year, Amendments (how many, and View to open them under the Standard's row) and Action (View, Download).
 */

/** Columns of the table, the tick included (for rows that span it). */
export const LIBRARY_COLUMNS = 8

const STATUS_TONE: Record<string, string> = {
  Withdrawn: 'bg-red-100 text-red-800',
  Superseded: 'bg-stone-200 text-stone-700',
  Included: 'bg-sky-100 text-sky-800',
}

const TYPE_TONE: Record<string, string> = {
  'Main Standard': 'bg-sky-100 text-sky-800',
  Amendment: 'bg-orange-100 text-orange-800',
  'Product Manual': 'bg-emerald-100 text-emerald-800',
  'Reference Standard': 'bg-stone-100 text-stone-700',
}

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

const pill = 'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium'
const btn = 'h-8 gap-1 rounded-lg px-2.5 text-xs max-sm:w-8 max-sm:justify-center max-sm:px-0'
const cell = 'px-2 py-2.5 align-middle'
const iconBtn = 'h-8 w-9 justify-center rounded-lg px-0'

function TypePill({ type }: { type: string }) {
  return <span className={cn(pill, TYPE_TONE[type] ?? 'bg-stone-100 text-stone-700')}>{type}</span>
}

/** A year in a file name, also between underscores ("IS_5346_1994_…"). */
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g

/** The edition year shown for a file: the indexer's, else the first year in its name ("IS_5346_1994_Reaffirmed_2020"). */
function yearOf(file: LibraryFile): string {
  return file.year || (file.name.match(YEAR)?.[0] ?? '')
}

/** The Amendment's number: a range in its file name ("Amd 1-5"), else the indexer's, else its place in the list. */
function amendmentNoOf(file: LibraryFile, index: number): string {
  const m = file.name.match(/(?:^|[^a-z])(?:amd|amendment)\.?[\s_]*(?:no\.?\s*)?-?\s*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?(?!\d)/i)
  if (m?.[2]) return `${m[1]}–${m[2]}`
  return String(file.amendmentNo ?? (m?.[1] ? Number(m[1]) : index + 1))
}

/**
 * The year the Amendment came out, when its file name says it ("IS_458_Amd1_2024", "… First Amendment (2021)"):
 * a year other than the Standard's own edition. '' when the name gives only the edition year.
 */
function amendmentYearOf(file: LibraryFile, standardYear: string): string {
  const years = file.name.match(YEAR) ?? []
  const issued = years.filter((y) => y !== standardYear)
  return issued[issued.length - 1] ?? ''
}

type AmendmentRow = { no: number; label: string; file: LibraryFile | null; inMain: boolean }

/**
 * A Standard's Amendments, one row each in number order: the separate Amendment files, and the ones with no file of
 * their own, which are either inside the Standard's file (its "- 02" ending) or not in the library (the Standards
 * List counts more). IS 1161 2014 - 02.pdf: two Amendments, both in the Standard's file (owner, 1 Dec 2026).
 */
function amendmentRows(standard: LibraryFile, files: LibraryFile[]): AmendmentRow[] {
  const rows: AmendmentRow[] = files.map((f, i) => {
    const label = amendmentNoOf(f, i)
    return { no: Number(label.split('–')[0]) || i + 1, label, file: f, inMain: false }
  })
  const covered = new Set<number>()
  for (const r of rows) {
    const [from, to] = r.label.split('–').map(Number)
    for (let n = from || r.no; n <= (to || from || r.no); n++) covered.add(n)
  }
  const total = Math.max(standard.includedAmendments, standard.listedAmendments, ...covered, 0)
  for (let n = 1; n <= total; n++) {
    if (!covered.has(n)) rows.push({ no: n, label: String(n), file: null, inMain: n <= standard.includedAmendments })
  }
  return rows.sort((a, b) => a.no - b.no)
}

/** The tick of a row, or a spinner while the file is being fetched. */
function Tick({ file, checked, onToggle, disabled, title, loading }: { file: LibraryFile; checked: boolean; onToggle: () => void; disabled?: boolean; title?: string; loading?: boolean }) {
  return loading ? (
    <Loader2 className="h-4 w-4 animate-spin text-amber-700" aria-label={`Loading ${file.name}`} />
  ) : (
    <input
      type="checkbox"
      className="h-4 w-4 accent-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
      checked={checked}
      disabled={disabled}
      onChange={onToggle}
      aria-label={`Select ${file.name}`}
      title={title}
    />
  )
}

/** Action column: View (new tab) and Download, side by side, icons only (owner, 1 Dec 2026); the name is the tooltip. */
function Actions({ file, onView, onDownload }: { file: LibraryFile; onView?: () => Promise<void>; onDownload?: () => Promise<void> }) {
  const view = onView ?? (() => openLibraryFile(file.relpath))
  const download = onDownload ?? (() => openLibraryFile(file.relpath, true))
  return (
    <div className="flex justify-end gap-1.5">
      <Button type="button" variant="outline" size="sm" className={iconBtn} onClick={() => void view().catch(fail)} aria-label={`View ${file.name}`} title="View">
        <ExternalLink className="h-4 w-4" aria-hidden />
      </Button>
      <Button type="button" variant="outline" size="sm" className={iconBtn} onClick={() => void download().catch(fail)} aria-label={`Download ${file.name}`} title="Download">
        <Download className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  )
}

/** The Amendments of a Standard, ticked like any other file (Download Selected / Ask AI / Use This PDF). */
export type LibraryAmendments = {
  files: LibraryFile[]
  checked: (file: LibraryFile) => boolean
  onToggle: (file: LibraryFile) => void
  selectDisabled?: (file: LibraryFile) => boolean
  loading?: (file: LibraryFile) => boolean
}

export function LibraryFileRow({
  file,
  type,
  tag,
  checked,
  onToggle,
  selectDisabled = false,
  selectTitle,
  loading = false,
  onView,
  onDownload,
  amendments,
}: {
  file: LibraryFile
  /** Type of Standard: Main Standard, Amendment, Product Manual, Reference Standard … */
  type: string
  tag?: string
  checked: boolean
  onToggle: () => void
  selectDisabled?: boolean
  selectTitle?: string
  /** The file is being fetched after it was ticked. */
  loading?: boolean
  /** Defaults: open / download from the Standards Library by relpath. */
  onView?: () => Promise<void>
  onDownload?: () => Promise<void>
  /** This Standard's Amendments: their count and a View that opens them as rows under this one. Omit when not known. */
  amendments?: LibraryAmendments
}) {
  const [amdOpen, setAmdOpen] = useState(false)
  const { prefix, number } = standardNumberOf(file)
  const amdRows = amendments ? amendmentRows(file, amendments.files) : []
  const amdCount = amdRows.length
  return (
    <>
      <tr className={cn('border-b border-stone-200 transition-colors last:border-b-0', checked ? 'bg-amber-50' : 'hover:bg-stone-50')}>
        <td className="w-10 py-2.5 pl-4 pr-1 align-middle">
          <Tick file={file} checked={checked} onToggle={onToggle} disabled={selectDisabled} title={selectTitle} loading={loading} />
        </td>
        <td className={cell}>
          <TypePill type={type} />
        </td>
        <td className={cn(cell, 'hidden text-sm text-stone-700 md:table-cell')}>{file.nature || '—'}</td>
        <td className={cn(cell, 'hidden text-sm font-medium text-stone-700 sm:table-cell')}>{prefix || '—'}</td>
        <td className={cn(cell, 'min-w-0 text-sm text-stone-900')} title={file.name}>
          <span className="font-semibold tabular-nums">
            <span className="sm:hidden">{prefix ? `${prefix} ` : ''}</span>
            {number || file.name}
          </span>
          {tag ? <span className={cn(pill, 'ml-1.5 bg-amber-100 text-amber-800')}>{tag}</span> : null}
          {file.status && file.status !== 'Current' ? (
            <span
              className={cn(pill, 'ml-1.5', STATUS_TONE[file.status] ?? 'bg-stone-100 text-stone-600')}
              title={file.supersededBy ? `Superseded by ${file.supersededBy}` : undefined}
            >
              {file.status}
              {file.supersededBy ? ` → ${file.supersededBy}` : ''}
            </span>
          ) : null}
          {file.nature ? <span className="mt-0.5 block text-xs text-stone-500 md:hidden">{file.nature}</span> : null}
        </td>
        <td className={cn(cell, 'text-center text-sm tabular-nums text-stone-700')}>{yearOf(file) || '—'}</td>
        <td className={cn(cell, 'text-center')}>
          {!amendments ? (
            <span className="text-sm text-stone-400">—</span>
          ) : (
            <div className="flex items-center justify-center gap-1.5">
              <span className="inline-flex min-w-6 justify-center rounded-full bg-stone-100 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-stone-700">{amdCount}</span>
              {amdCount ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={btn}
                  onClick={() => setAmdOpen((o) => !o)}
                  aria-expanded={amdOpen}
                  aria-label={`${amdOpen ? 'Hide' : 'View'} the Amendments of ${file.name}`}
                  title={amdOpen ? 'Hide Amendments' : 'View Amendments'}
                >
                  {amdOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                  <span className="max-sm:hidden">{amdOpen ? 'Hide' : 'View'}</span>
                </Button>
              ) : null}
            </div>
          )}
        </td>
        <td className="w-px py-2.5 pl-2 pr-4 align-middle">
          <Actions file={file} onView={onView} onDownload={onDownload} />
        </td>
      </tr>
      {amendments && amdOpen
        ? amdRows.map((row) => {
            const a = row.file
            if (!a) {
              // An Amendment with no file of its own: inside the Standard's file, or not in the library.
              return (
                <tr key={`n${row.no}`} className="border-b border-stone-200 bg-stone-50/60 last:border-b-0">
                  <td className="w-10 py-2 pl-4 pr-1" />
                  <td className={cn(cell, 'py-2 pl-6')}>
                    <TypePill type="Amendment" />
                  </td>
                  <td colSpan={3} className={cn(cell, 'py-2 text-sm font-medium text-stone-800')}>
                    Amendment No. {row.no}
                    <span className={cn(pill, 'ml-1.5', row.inMain ? 'bg-sky-100 text-sky-800' : 'bg-stone-100 text-stone-600')}>
                      {row.inMain ? "In the Standard's File" : 'Not in the Library'}
                    </span>
                  </td>
                  <td className={cn(cell, 'py-2 text-center text-sm tabular-nums text-stone-700')}>—</td>
                  <td className={cn(cell, 'py-2')} />
                  <td className="w-px py-2 pl-2 pr-4 align-middle">{row.inMain ? <Actions file={file} onView={onView} onDownload={onDownload} /> : null}</td>
                </tr>
              )
            }
            const on = amendments.checked(a)
            return (
              <tr key={a.relpath} className={cn('border-b border-stone-200 transition-colors last:border-b-0', on ? 'bg-amber-50' : 'bg-stone-50/60 hover:bg-stone-50')}>
                <td className="w-10 py-2 pl-4 pr-1 align-middle">
                  <Tick
                    file={a}
                    checked={on}
                    onToggle={() => amendments.onToggle(a)}
                    disabled={amendments.selectDisabled?.(a)}
                    loading={amendments.loading?.(a)}
                  />
                </td>
                <td className={cn(cell, 'py-2 pl-6')}>
                  <TypePill type="Amendment" />
                </td>
                <td colSpan={3} className={cn(cell, 'py-2 text-sm font-medium text-stone-800')} title={a.name}>
                  Amendment No. {row.label}
                  {a.status && a.status !== 'Current' ? <span className={cn(pill, 'ml-1.5', STATUS_TONE[a.status] ?? 'bg-stone-100 text-stone-600')}>{a.status}</span> : null}
                </td>
                <td className={cn(cell, 'py-2 text-center text-sm tabular-nums text-stone-700')}>{amendmentYearOf(a, yearOf(file)) || '—'}</td>
                <td className={cn(cell, 'py-2')} />
                <td className="w-px py-2 pl-2 pr-4 align-middle">
                  <Actions file={a} />
                </td>
              </tr>
            )
          })
        : null}
    </>
  )
}

/**
 * The files table: a rounded, bordered card (iPhone grouped-list look) with one header row. shrink-0: in a dialog's
 * scrolling flex column the card keeps its full height and the dialog scrolls, instead of the card being squeezed
 * and its rows cut off.
 */
export function LibraryTable({ children }: { children: ReactNode }) {
  const th = 'px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500'
  return (
    <div className="shrink-0 overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead className="border-b border-stone-200 bg-stone-50">
            <tr>
              <th className="w-10 py-2 pl-4 pr-1" aria-label="Select" />
              <th className={th}>Type of Standard</th>
              <th className={cn(th, 'hidden md:table-cell')}>Nature</th>
              <th className={cn(th, 'hidden sm:table-cell')}>Prefix</th>
              <th className={th}>Number</th>
              <th className={cn(th, 'text-center')}>Revision Year</th>
              <th className={cn(th, 'text-center')}>Amendments</th>
              <th className={cn(th, 'w-px pr-4 text-center')}>Action</th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  )
}

/** A row in place of a type with no file ("Product Manual — Not in the Library."). */
export function LibraryEmpty({ type, text }: { type: string; text: string }) {
  return (
    <tr className="border-b border-stone-200 last:border-b-0">
      <td className="w-10 py-2.5 pl-4 pr-1" />
      <td className={cell}>
        <TypePill type={type} />
      </td>
      <td colSpan={LIBRARY_COLUMNS - 2} className="px-2 py-2.5 text-sm text-stone-400">
        {text}
      </td>
    </tr>
  )
}

/** A section row inside the table (Reference Standards, Older Editions …), optionally folding its rows away. */
export function LibrarySectionRow({
  title,
  count,
  open,
  onToggle,
  action,
}: {
  title: string
  count: number
  /** Omit for a section that does not fold. */
  open?: boolean
  onToggle?: () => void
  action?: ReactNode
}) {
  const label = (
    <>
      {onToggle ? open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden /> : null}
      {title}
      <span className="ml-0.5 inline-flex min-w-5 justify-center rounded-full bg-stone-200 px-1.5 text-[11px] font-semibold tabular-nums text-stone-700">{count}</span>
    </>
  )
  return (
    <tr className="border-b border-stone-200 bg-stone-50 last:border-b-0">
      <td colSpan={LIBRARY_COLUMNS} className="px-4 py-2">
        <div className="flex items-center gap-2">
          {onToggle ? (
            <button
              type="button"
              className="flex flex-1 items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wide text-stone-600"
              onClick={onToggle}
              aria-expanded={open}
            >
              {label}
            </button>
          ) : (
            <span className="flex flex-1 items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-600">{label}</span>
          )}
          {action}
        </div>
      </td>
    </tr>
  )
}
