import { cn } from '@/lib/utils'
import {
  limsDarkBarBtnClass,
  limsDarkBarFieldClass,
  limsDarkBarGlowStyle,
  limsDeleteBtnClass,
  limsPanelClass,
} from '@/lib/limsThemeUi'
import { ChevronLeft, ChevronRight, Download, Landmark, LayoutTemplate, Printer, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LaboratoryDirectorOnly } from '@/components/lims/LaboratoryDirectorOnly'

/** A finished action fits in the bar in short; anything else is a problem and is shown in full above it, on a phone too. */
function isDoneMessage(message: string | null): boolean {
  return (
    /^(saved|created|deleted|exported|status updated|preparing pdf|pdf downloaded)|emailed/i.test(message ?? '') &&
    !/ not created| could not /i.test(message ?? '')
  )
}

export function QuotationFooterBar({
  message,
  loading,
  selectedCount,
  page,
  pageCount,
  showTemplates = true,
  onTemplates,
  onExport,
  onBankStatement,
  onPrintSelected,
  onDeleteSelected,
  onPrevPage,
  onNextPage,
  jumpTo,
  onJumpToChange,
  onJumpToGo,
}: {
  message: string | null
  loading: boolean
  selectedCount: number
  page: number
  pageCount: number
  showTemplates?: boolean
  onTemplates: () => void
  onExport?: () => void
  /** Payment Receipt: compare a bank statement with the receipts. */
  onBankStatement?: () => void
  onPrintSelected: () => void
  onDeleteSelected: () => void
  onPrevPage: () => void
  onNextPage: () => void
  jumpTo: string
  onJumpToChange: (value: string) => void
  onJumpToGo: () => void
}) {
  const selectionDisabled = selectedCount === 0
  const done = isDoneMessage(message)
  const actionBtnClass = cn('h-8 shrink-0 gap-1 px-2 text-xs sm:gap-1.5 sm:px-2.5', limsDarkBarBtnClass)

  return (
    <>
      {message && !done ? (
        <p role="alert" className="mb-2 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {message}
        </p>
      ) : null}
      <div className={cn(limsPanelClass, 'lims-footer-bar')}>
        <div className="relative overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-2 py-2 text-white sm:px-4 md:px-5">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute top-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />

          <div className="relative flex min-w-0 flex-nowrap items-center gap-1 sm:gap-1.5 md:gap-2.5">
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1 sm:gap-1.5">
              {showTemplates ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={actionBtnClass}
                  onClick={onTemplates}
                  disabled={loading}
                  title="Templates"
                >
                  <LayoutTemplate size={14} />
                  <span className="hidden md:inline">Templates</span>
                </Button>
              ) : null}
              {onExport ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={actionBtnClass}
                  onClick={onExport}
                  disabled={loading}
                  title="Export CSV (Selected Rows, or Current Page)"
                >
                  <Download size={14} />
                  <span className="hidden md:inline">Export</span>
                </Button>
              ) : null}
              {onBankStatement ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={actionBtnClass}
                  onClick={onBankStatement}
                  aria-label="Bank Statement"
                  title="Bank Statement: Find Payments Without a Receipt"
                >
                  <Landmark size={14} />
                  <span className="hidden md:inline">Bank Statement</span>
                </Button>
              ) : null}
              <LaboratoryDirectorOnly>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={actionBtnClass}
                  onClick={onPrintSelected}
                  disabled={loading || selectionDisabled}
                  title="Print Selected"
                >
                  <Printer size={14} />
                  <span className="hidden md:inline">Print</span>
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className={cn(limsDeleteBtnClass, 'h-8 shrink-0 gap-1 px-2 text-xs sm:px-2.5')}
                  onClick={onDeleteSelected}
                  disabled={loading || selectionDisabled}
                  title="Delete Selected"
                >
                  <Trash2 size={14} />
                  <span className="hidden md:inline">Delete</span>
                </Button>
              </LaboratoryDirectorOnly>
              {selectedCount > 0 ? (
                <span className="lims-footer-selected shrink-0 whitespace-nowrap text-[10px] text-stone-300 sm:text-xs">
                  Selected: {selectedCount}
                </span>
              ) : null}
              {message && done ? (
                <p
                  className="lims-footer-message min-w-0 max-w-[8rem] truncate text-[10px] text-emerald-300 sm:max-w-[12rem] sm:text-xs md:max-w-[16rem]"
                  title={message}
                >
                  {message}
                </p>
              ) : null}
            </div>

            <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-1 sm:gap-1.5">
              <Input
                aria-label="Jump to Page"
                placeholder="Page"
                value={jumpTo}
                onChange={(e) => onJumpToChange(e.target.value.replace(/[^0-9]/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onJumpToGo()
                }}
                className={cn(limsDarkBarFieldClass, 'lims-footer-page-input h-8 w-12 shrink-0 text-xs sm:w-14')}
                inputMode="numeric"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={cn(actionBtnClass, 'lims-footer-jump hidden sm:inline-flex')}
                onClick={onJumpToGo}
                disabled={loading}
              >
                Jump
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className={cn(limsDarkBarBtnClass, 'h-8 w-8 shrink-0')}
                onClick={onPrevPage}
                disabled={loading || page <= 1}
              >
                <ChevronLeft size={16} />
                <span className="sr-only">Previous Page</span>
              </Button>
              <span className="lims-footer-page shrink-0 whitespace-nowrap text-center text-xs font-medium text-stone-300 sm:min-w-[5rem]">
                <span className="lims-footer-page-word hidden sm:inline">Page </span>
                {page}/{Math.max(pageCount, 1)}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className={cn(limsDarkBarBtnClass, 'h-8 w-8 shrink-0')}
                onClick={onNextPage}
                disabled={loading || page >= pageCount}
              >
                <ChevronRight size={16} />
                <span className="sr-only">Next Page</span>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
