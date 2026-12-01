import type { ReactNode } from 'react'
import { ChevronDown, ChevronRight, Download, ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { openLibraryFile, standardNumberOf, type LibraryFile } from './isLibraryFiles'

/*
 * One look for an IS Code's Standards Library files wherever they are listed (owner, 1 Dec 2026): IS Files in IS Code
 * Master and on the application screens, and Choose Product Manual PDFs in CMPF-311. One table in a rounded,
 * bordered iPhone-style card (owner, 1 Dec 2026), one row per file with a tick and the columns Type of Standard,
 * Nature, Prefix, Number, Revision Year, View and Download.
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
  Amendment: 'bg-violet-100 text-violet-800',
  'Product Manual': 'bg-emerald-100 text-emerald-800',
  'Reference Standard': 'bg-stone-100 text-stone-700',
}

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

const pill = 'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium'

function TypePill({ type }: { type: string }) {
  return <span className={cn(pill, TYPE_TONE[type] ?? 'bg-stone-100 text-stone-700')}>{type}</span>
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
}) {
  // Phones: Nature and Prefix fold into the Number cell and View / Download keep only their icons.
  const btn = 'h-8 gap-1 rounded-lg px-2.5 text-xs max-sm:w-8 max-sm:justify-center max-sm:px-0'
  const view = onView ?? (() => openLibraryFile(file.relpath))
  const download = onDownload ?? (() => openLibraryFile(file.relpath, true))
  const { prefix, number } = standardNumberOf(file)
  return (
    <tr className={cn('border-b border-stone-200 transition-colors last:border-b-0', checked ? 'bg-amber-50' : 'hover:bg-stone-50')}>
      <td className="w-10 py-2.5 pl-4 pr-1 align-middle">
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-amber-700" aria-label={`Loading ${file.name}`} />
        ) : (
          <input
            type="checkbox"
            className="h-4 w-4 accent-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
            checked={checked}
            disabled={selectDisabled}
            onChange={onToggle}
            aria-label={`Select ${file.name}`}
            title={selectTitle}
          />
        )}
      </td>
      <td className="px-2 py-2.5 align-middle">
        <TypePill type={type} />
      </td>
      <td className="hidden px-2 py-2.5 align-middle text-sm text-stone-700 md:table-cell">{file.nature || '—'}</td>
      <td className="hidden px-2 py-2.5 align-middle text-sm font-medium text-stone-700 sm:table-cell">{prefix || '—'}</td>
      <td className="min-w-0 px-2 py-2.5 align-middle text-sm text-stone-900" title={file.name}>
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
      <td className="px-2 py-2.5 text-center align-middle text-sm tabular-nums text-stone-700">{file.year || '—'}</td>
      <td className="w-px py-2.5 pl-2 pr-1 align-middle">
        <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void view().catch(fail)} aria-label={`View ${file.name}`} title="View">
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          <span className="max-sm:hidden">View</span>
        </Button>
      </td>
      <td className="w-px py-2.5 pl-1 pr-4 align-middle">
        <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void download().catch(fail)} aria-label={`Download ${file.name}`} title="Download">
          <Download className="h-3.5 w-3.5" aria-hidden />
          <span className="max-sm:hidden">Download</span>
        </Button>
      </td>
    </tr>
  )
}

/** The files table: a rounded, bordered card (iPhone grouped-list look) with one header row. */
export function LibraryTable({ children }: { children: ReactNode }) {
  const th = 'px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500'
  return (
    <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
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
              <th className={cn(th, 'w-px pr-1 text-center')}>View</th>
              <th className={cn(th, 'w-px pr-4 text-center')}>Download</th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  )
}

/** A row in place of a type with no file ("Amendment — No Separate Amendment File."). */
export function LibraryEmpty({ type, text }: { type: string; text: string }) {
  return (
    <tr className="border-b border-stone-200 last:border-b-0">
      <td className="w-10 py-2.5 pl-4 pr-1" />
      <td className="px-2 py-2.5 align-middle">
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
