import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Download, ExternalLink, FileText, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { openLibraryFile, type LibraryFile } from './isLibraryFiles'

/*
 * One look for an IS Code's Standards Library files wherever they are listed (owner, 1 Dec 2026): IS Files in IS Code
 * Master and on the application screens, and Choose Product Manual PDFs in CMPF-311. A section per kind of file
 * (Main Standard, Amendments, Product Manual …), one row per file with a tick, its name, edition and pages, and
 * View / Download.
 */

const STATUS_TONE: Record<string, string> = {
  Withdrawn: 'bg-red-100 text-red-800',
  Superseded: 'bg-stone-200 text-stone-700',
  Included: 'bg-sky-100 text-sky-800',
}

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

export function LibraryFileRow({
  file,
  label,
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
  /** Bold line above the file name (a Reference Standard's number). */
  label?: string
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
  // Phones: Edition and Pages move under the file name and View / Download keep only their icons, so the name gets
  // the width instead of wrapping one letter per line.
  const btn = 'h-7 gap-1 rounded-none px-2 text-[11px] max-sm:w-8 max-sm:justify-center max-sm:px-0'
  const meta = [file.year, file.pages != null ? `${file.pages} Pages` : ''].filter(Boolean).join(' · ')
  const view = onView ?? (() => openLibraryFile(file.relpath))
  const download = onDownload ?? (() => openLibraryFile(file.relpath, true))
  return (
    <tr className={cn('border-b border-stone-200 transition-colors last:border-b-0', checked ? 'bg-amber-50' : 'hover:bg-amber-50/40')}>
      <td className="w-9 px-3 py-2 align-middle max-sm:w-8 max-sm:pl-2.5 max-sm:pr-1">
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
      <td className="min-w-0 px-2 py-2 align-middle text-sm text-stone-900">
        <div className="flex min-w-0 items-start gap-2">
          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden />
          <div className="min-w-0 flex-1">
            {label ? <span className="block font-medium">{label}</span> : null}
            <span className={cn('[overflow-wrap:anywhere]', label ? 'block text-xs text-stone-500' : 'font-medium')}>{file.name}</span>
            {tag ? <span className="ml-1 inline-flex bg-amber-100 px-1.5 text-[10px] font-medium uppercase text-amber-800">{tag}</span> : null}
            {file.status && file.status !== 'Current' ? (
              <span
                className={cn('ml-1 inline-flex px-1.5 text-[10px] font-medium uppercase', STATUS_TONE[file.status] ?? 'bg-stone-100 text-stone-600')}
                title={file.supersededBy ? `Superseded by ${file.supersededBy}` : undefined}
              >
                {file.status}
                {file.supersededBy ? ` → ${file.supersededBy}` : ''}
              </span>
            ) : null}
            {meta ? <span className="mt-0.5 block text-[11px] tabular-nums text-stone-500 sm:hidden">{meta}</span> : null}
          </div>
        </div>
      </td>
      <td className="hidden w-16 px-2 py-2 text-center align-middle text-xs tabular-nums text-stone-600 sm:table-cell">{file.year || '—'}</td>
      <td className="hidden w-16 px-2 py-2 text-right align-middle text-xs tabular-nums text-stone-600 sm:table-cell">{file.pages ?? '—'}</td>
      <td className="w-px px-2 py-2 align-middle sm:w-[11.5rem] sm:px-3">
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void view().catch(fail)} aria-label={`View ${file.name}`} title="View">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            <span className="max-sm:hidden">View</span>
          </Button>
          <Button type="button" variant="outline" size="sm" className={btn} onClick={() => void download().catch(fail)} aria-label={`Download ${file.name}`} title="Download">
            <Download className="h-3.5 w-3.5" aria-hidden />
            <span className="max-sm:hidden">Download</span>
          </Button>
        </div>
      </td>
    </tr>
  )
}

export function LibraryGroup({
  title,
  count,
  collapsible = false,
  action,
  children,
}: {
  title: string
  count: number
  collapsible?: boolean
  action?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(!collapsible)
  const label = (
    <>
      {collapsible ? open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden /> : null}
      {title}
      <span className="ml-0.5 inline-flex min-w-5 justify-center rounded-full bg-stone-200 px-1.5 text-[10px] font-semibold tabular-nums text-stone-700">{count}</span>
    </>
  )
  return (
    <section className="overflow-hidden border border-stone-300 bg-white shadow-sm">
      <div className={cn('flex items-center gap-2 bg-stone-100 px-3 py-2', open && 'border-b border-stone-300')}>
        {collapsible ? (
          <button
            type="button"
            className="flex flex-1 items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wide text-stone-700"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {label}
          </button>
        ) : (
          <h3 className="flex flex-1 items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-700">{label}</h3>
        )}
        {action}
      </div>
      {open ? (
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-stone-200 text-[10px] uppercase tracking-wide text-stone-500">
              <th className="w-9 px-3 py-1 max-sm:w-8" />
              <th className="px-2 py-1 text-left font-medium">File</th>
              <th className="hidden w-16 px-2 py-1 text-center font-medium sm:table-cell">Edition</th>
              <th className="hidden w-16 px-2 py-1 text-right font-medium sm:table-cell">Pages</th>
              <th className="w-px px-2 py-1 sm:w-[11.5rem] sm:px-3" />
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      ) : null}
    </section>
  )
}

export function LibraryEmpty({ text }: { text: string }) {
  return (
    <tr>
      <td colSpan={5} className="px-3 py-2.5 text-xs text-muted-foreground">
        {text}
      </td>
    </tr>
  )
}
