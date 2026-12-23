import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { limsDialogClass } from '@/lib/limsThemeUi'
import {
  fetchAuditTimelinePage,
  isAuditForbiddenError,
  type AuditRelatedTable,
  type AuditTimelineEntry,
} from '@/lib/auditApi'
import { cn } from '@/lib/utils'
import { AuditHistoryEntry, type ValueContext } from './AuditHistoryEntry'

const PAGE_SIZE = 50

type LoadedHistory = {
  key: string
  entries: AuditTimelineEntry[]
  nextBeforeId: number | null
  references: Record<string, string>
  error: string | null
}

const EMPTY_LABELS: Record<string, string> = {}
const NO_RELATED: AuditRelatedTable[] = []

function historyErrorMessage(err: unknown): string {
  return isAuditForbiddenError(err)
    ? 'Only an Admin Signed In With Two-Step Verification Can View Change History.'
    : 'Could Not Load Change History. Check the Connection and Try Again.'
}

/**
 * "Who changed what" for one record, newest first. Pass module-level constants for `related` and
 * `fieldLabels` (a new array or object on every render would reload the history).
 */
export function AuditHistoryDialog({
  open,
  onOpenChange,
  table,
  rowId,
  recordLabel,
  related = NO_RELATED,
  fieldLabels = EMPTY_LABELS,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  table: string
  rowId: string | null
  recordLabel: string
  /** Child tables whose changes belong in the same history (module data, files, contacts …). */
  related?: AuditRelatedTable[]
  /** Column → the label the screen uses for it; other columns are shown as their name in words. */
  fieldLabels?: Record<string, string>
}) {
  const requestKey = open && rowId ? `${table}:${rowId}` : ''
  const [loaded, setLoaded] = useState<LoadedHistory | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const current = loaded && loaded.key === requestKey ? loaded : null
  const loading = Boolean(requestKey) && !current

  useEffect(() => {
    if (!requestKey || !rowId) return
    let cancelled = false
    void fetchAuditTimelinePage({ table, rowId, related }, { limit: PAGE_SIZE })
      .then((page) => {
        if (cancelled) return
        setLoaded({ key: requestKey, entries: page.entries, nextBeforeId: page.nextBeforeId, references: page.references, error: null })
        setMoreError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoaded({ key: requestKey, entries: [], nextBeforeId: null, references: {}, error: historyErrorMessage(err) })
        setMoreError(null)
      })
    return () => {
      cancelled = true
    }
  }, [requestKey, table, rowId, related])

  const loadMore = () => {
    if (!current || current.nextBeforeId == null || !rowId || loadingMore) return
    const key = current.key
    setLoadingMore(true)
    setMoreError(null)
    void fetchAuditTimelinePage({ table, rowId, related }, { limit: PAGE_SIZE, beforeId: current.nextBeforeId })
      .then((page) => {
        // Ignored when another record was opened meanwhile.
        setLoaded((prev) =>
          prev && prev.key === key
            ? {
                ...prev,
                entries: [...prev.entries, ...page.entries],
                nextBeforeId: page.nextBeforeId,
                references: { ...prev.references, ...page.references },
              }
            : prev,
        )
      })
      .catch((err: unknown) => setMoreError(historyErrorMessage(err)))
      .finally(() => setLoadingMore(false))
  }

  const ctx: ValueContext = { references: current?.references ?? {}, fieldLabels }
  const entries = current?.entries ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          limsDialogClass,
          'flex max-h-[85dvh] w-[min(44rem,calc(100vw-1rem))] flex-col overflow-hidden p-0',
          // Phones: a full-screen sheet.
          'max-sm:left-0 max-sm:top-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-screen max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:border-0',
        )}
        aria-describedby={undefined}
      >
        <DialogHeader className="shrink-0 border-b border-border bg-muted px-4 py-3 text-left">
          <DialogTitle className="break-words pr-10 text-base text-foreground [overflow-wrap:anywhere]">
            Change History — {recordLabel || 'Record'}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto bg-background px-3 py-3 sm:px-4">
          {loading ? <p className="text-sm text-muted-foreground" role="status">Loading…</p> : null}
          {current?.error ? <p className="text-sm text-destructive" role="alert">{current.error}</p> : null}
          {current && !current.error && entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No Changes Recorded Yet for This Record.</p>
          ) : null}
          {entries.length > 0 ? (
            <ol className="space-y-2">
              {entries.map((entry) => (
                <AuditHistoryEntry key={entry.id} entry={entry} ctx={ctx} />
              ))}
            </ol>
          ) : null}
          {current && !current.error && entries.length > 0 ? (
            <div className="flex flex-col items-center gap-2 pt-3">
              {moreError ? <p className="text-sm text-destructive" role="alert">{moreError}</p> : null}
              {current.nextBeforeId != null ? (
                <Button type="button" variant="outline" className="h-10 min-h-10 rounded-none" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? 'Loading…' : 'Load Older Changes'}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {entries.length > PAGE_SIZE ? 'End of History.' : `${entries.length} Change(s).`}
                </p>
              )}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
