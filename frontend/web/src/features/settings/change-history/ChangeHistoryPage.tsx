import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { History, RefreshCw } from 'lucide-react'
import { AuditHistoryEntry } from '@/components/lims/AuditHistoryEntry'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { fetchAuditUsers, fetchRecentChanges, isAuditForbiddenError } from '@/lib/auditApi'
import { BIS_LICENCE_AUDIT_LABELS, CLIENT_AUDIT_LABELS } from '@/lib/auditScopes'
import { AUDIT_AREAS, AUDIT_TABLES, auditTablesOf } from '@/lib/auditTables'
import {
  limsDarkBarAccentClass,
  limsDarkBarBtnClass,
  limsDarkBarClass,
  limsDarkBarFieldClass,
  limsDarkBarGlowStyle,
  limsPageShellClass,
  limsPanelClass,
} from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'

const PAGE_SIZE = 50
const FIELD_LABELS = {
  ...CLIENT_AUDIT_LABELS,
  ...BIS_LICENCE_AUDIT_LABELS,
  bis_deadline: 'Reply Due',
  bis_reference: 'BIS Reference',
  bis_reason: 'BIS Reason',
  tds_section: 'TDS Section',
  hsn_sac: 'HSN / SAC',
  locked_until: 'Books Locked Up To',
  stages: 'Days Before the Renewal',
  send_hour_ist: 'Sending Hour',
}

/** Settings → Change History (admin only): who changed what in the whole app, newest first. */
export default function ChangeHistoryPage() {
  /** An area ("area:Sales"), one table, or empty for everything. */
  const [what, setWhat] = useState('')
  const [userId, setUserId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const tables = what.startsWith('area:') ? auditTablesOf(what.slice(5)) : what ? [what] : []

  const { data: users = [] } = useQuery({ queryKey: ['audit-users'], queryFn: fetchAuditUsers, staleTime: 300_000 })
  const history = useInfiniteQuery({
    queryKey: ['change-history', what, userId, from, to],
    queryFn: ({ pageParam }) => fetchRecentChanges({ tables, userId, from, to }, { limit: PAGE_SIZE, beforeId: pageParam }),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBeforeId,
    retry: false,
  })
  const entries = history.data?.pages.flatMap((page) => page.entries) ?? []
  const ctx = { references: Object.assign({}, ...(history.data?.pages.map((page) => page.references) ?? [])), fieldLabels: FIELD_LABELS }

  return (
    <div className={limsPageShellClass}>
      <div className={cn(limsPanelClass, limsDarkBarClass, 'px-3 py-3 sm:px-4')}>
        <div className="pointer-events-none absolute inset-0 opacity-90" style={limsDarkBarGlowStyle} />
        <div className={limsDarkBarAccentClass} />
        <div className="relative flex flex-wrap items-center gap-2">
          <History className="h-5 w-5 text-amber-300" aria-hidden />
          <h1 className="mr-auto text-base font-semibold tracking-wide">Change History</h1>
          <select aria-label="What Changed" className={cn(limsDarkBarFieldClass, 'max-w-[14rem] px-2 text-sm')} value={what} onChange={(e) => setWhat(e.target.value)}>
            <option value="">Everything</option>
            {AUDIT_AREAS.map((area) => (
              <optgroup key={area} label={area}>
                <option value={`area:${area}`}>All of {area}</option>
                {auditTablesOf(area).map((table) => <option key={table} value={table}>{AUDIT_TABLES[table]!.label}</option>)}
              </optgroup>
            ))}
          </select>
          <select aria-label="Changed By" className={cn(limsDarkBarFieldClass, 'max-w-[12rem] px-2 text-sm')} value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            <option value="system">System</option>
          </select>
          <DateInput aria-label="From Date" className={cn(limsDarkBarFieldClass, 'px-2 text-sm')} value={from} onChange={(e) => setFrom(e.target.value)} />
          <DateInput aria-label="To Date" className={cn(limsDarkBarFieldClass, 'px-2 text-sm')} value={to} onChange={(e) => setTo(e.target.value)} />
          <Button type="button" variant="outline" className={limsDarkBarBtnClass} onClick={() => void history.refetch()}>
            <RefreshCw className={cn('h-4 w-4', history.isFetching && 'animate-spin')} aria-hidden /> Refresh
          </Button>
        </div>
      </div>

      {history.error ? (
        <p role="alert" className="text-sm text-destructive">
          {isAuditForbiddenError(history.error)
            ? 'Only an Admin Signed In With Two-Step Verification Can View Change History.'
            : 'Could Not Load Change History. Check the Connection and Try Again.'}
        </p>
      ) : null}

      {entries.length ? (
        <ol className="space-y-2">
          {entries.map((entry) => <AuditHistoryEntry key={entry.id} entry={entry} ctx={ctx} />)}
        </ol>
      ) : history.error ? null : (
        <p className={cn(limsPanelClass, 'p-6 text-center text-sm text-muted-foreground')} role="status">
          {history.isPending ? 'Loading…' : 'No Changes for These Filters.'}
        </p>
      )}
      {history.hasNextPage ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" className="h-10 rounded-none" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? 'Loading…' : 'Load Older Changes'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
