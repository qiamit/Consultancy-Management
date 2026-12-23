import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, Inbox, Pencil, RefreshCw } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAuth } from '@/hooks/useAuth'
import { useModuleAccessOptional } from '@/features/settings/module-access/ModuleAccessProvider'
import {
  limsDarkBarAccentClass,
  limsDarkBarBtnClass,
  limsDarkBarClass,
  limsDarkBarGlowStyle,
  limsPageShellClass,
  limsPanelClass,
} from '@/lib/limsThemeUi'
import { useAppDateFormat } from '@/lib/AppDateFormatProvider'
import { canAccessPath as legacyCanAccessPath } from '@/lib/moduleAccess'
import { cn } from '@/lib/utils'
import { formatDisplayDate, todayIsoDate } from '../projects/types'
import { downloadCsv } from '../shared/downloadCsv'
import {
  DUE_DAYS,
  IDLE_DAYS,
  loadDailyWork,
  type DailyWorkAccess,
  type DailyWorkList,
  type DailyWorkRow,
} from './dailyWorkApi'

type ListMeta = {
  key: DailyWorkList
  label: string
  color: string
  /** One line above the table: what the list holds and what to do. */
  hint: string
  dateLabel: string
  statusLabel: string
  empty: string
}

const LISTS: ListMeta[] = [
  {
    key: 'late',
    label: 'Late Renewals',
    color: '#FF9500',
    hint: 'Past Validity, Still Renewable for 90 Days With ₹5,000 Late Fee. If BIS Has Already Renewed the Licence, Edit It and Enter the New Validity Date.',
    dateLabel: 'Validity',
    statusLabel: 'Renewal',
    empty: 'No Late Renewals',
  },
  {
    key: 'due',
    label: `Due in ${DUE_DAYS} Days`,
    color: '#007AFF',
    hint: `Validity Ends Within ${DUE_DAYS} Days.`,
    dateLabel: 'Validity',
    statusLabel: 'Renewal',
    empty: `No Licence Is Due in ${DUE_DAYS} Days`,
  },
  {
    key: 'notices',
    label: 'BIS Notices',
    color: '#FF2D55',
    hint: 'Reply Not Sent Yet. After Sending a Reply, Set the Case to Reply Sent and It Leaves This List.',
    dateLabel: 'Reply Due',
    statusLabel: 'Status',
    empty: 'No BIS Notice Is Waiting for a Reply',
  },
  {
    key: 'idle',
    label: 'Idle Applications',
    color: '#5856D6',
    hint: `Open Applications With No Change for More Than ${IDLE_DAYS} Days.`,
    dateLabel: 'Last Update',
    statusLabel: 'Stage',
    empty: 'No Idle Applications',
  },
  {
    key: 'expired',
    label: 'Expired',
    color: '#FF3B30',
    hint: 'More Than 90 Days Past Validity in the App. Check on Manak: If the Licence Was Renewed, Edit It and Enter the New Validity Date.',
    dateLabel: 'Validity',
    statusLabel: 'Renewal',
    empty: 'No Expired Licences',
  },
]

const HEAD = 'bg-stone-800 text-center text-[11px] font-bold uppercase tracking-[0.14em] text-amber-200'
const days = (n: number) => `${n} ${n === 1 ? 'Day' : 'Days'}`

function timing(row: DailyWorkRow): { text: string; urgent: boolean } {
  const n = row.days
  if (row.list === 'notices') {
    if (n == null) return { text: 'Reply Date Not Entered', urgent: true }
    if (n < 0) return { text: `${days(-n)} Overdue`, urgent: true }
    return { text: n === 0 ? 'Due Today' : `${days(n)} Left`, urgent: n <= 3 }
  }
  if (row.list === 'idle') return n == null ? { text: 'Never Updated', urgent: true } : { text: `Idle ${days(-n)}`, urgent: n < -90 }
  if (n == null) return { text: '—', urgent: false }
  if (row.list === 'late') return { text: n === 0 ? 'Last Day Today' : `${days(n)} to Last Date`, urgent: n <= 15 }
  if (row.list === 'expired') return { text: `${days(-n)} Past Validity`, urgent: true }
  return { text: n === 0 ? 'Ends Today' : `${days(n)} Left`, urgent: n <= 7 }
}

function useCanOpen() {
  const moduleAccess = useModuleAccessOptional()
  const { user, designation, departmentName, role, profileReady } = useAuth()
  const ready = Boolean(user) && profileReady && !moduleAccess?.loading
  return useMemo(() => {
    const can = (path: string) =>
      moduleAccess ? moduleAccess.canAccessPath(path) : legacyCanAccessPath(path, { designation, departmentName, role })
    const access: DailyWorkAccess = {
      licences: can('/bis/license-renewals') || can('/bis/projects') || can('/bis/expired-licenses'),
      notices: can('/bis/stop-marking'),
      applications: can('/bis/new-applications'),
    }
    return { ready, can, access, userId: user?.id ?? null }
  }, [moduleAccess, designation, departmentName, role, ready, user?.id])
}

export default function DailyWorkPage() {
  useAppDateFormat()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { ready, can, access, userId } = useCanOpen()
  const today = todayIsoDate()

  const { data, isPending, isFetching, error, refetch } = useQuery({
    queryKey: ['bis-daily-work', userId, access, today],
    queryFn: () => loadDailyWork(access, today),
    enabled: ready,
    // The work happens on other pages: coming back must show what is left.
    staleTime: 0,
  })

  const lists = LISTS.filter((l) => data?.[l.key])
  const wanted = params.get('list')
  const active = lists.find((l) => l.key === wanted) ?? lists.find((l) => data?.[l.key]?.rows.length) ?? lists[0]
  const section = active ? data?.[active.key] : undefined
  const rows = section?.rows ?? []

  const editHref = (row: DailyWorkRow): string | null => {
    const id = encodeURIComponent(row.id)
    if (row.list === 'notices') return `/bis/stop-marking?edit=${id}`
    if (row.list === 'idle') return `/bis/new-applications?edit=${id}`
    const path = ['/bis/projects', '/bis/license-renewals', '/bis/expired-licenses'].find(can)
    return path ? `${path}?edit=${id}` : null
  }
  const canRenew = can('/bis/license-renewals')

  const exportList = () => {
    if (!active) return
    const headers = ['Client', 'CM/L', 'IS Code', active.dateLabel, 'Timing', active.statusLabel, 'Details', 'Client Email']
    downloadCsv(
      `Daily_Work_${active.label.replace(/\s+/g, '_')}_${today}.csv`,
      headers,
      rows.map((r) => ({
        Client: r.client,
        'CM/L': r.cmL,
        'IS Code': r.isCode,
        [active.dateLabel]: formatDisplayDate(r.date),
        Timing: timing(r).text,
        [active.statusLabel]: r.status,
        Details: r.lastDate ? `Last Date ${formatDisplayDate(r.lastDate)}` : r.detail,
        'Client Email': r.hasEmail ? 'Yes' : 'No',
      })),
    )
  }

  return (
    <div className={limsPageShellClass} aria-busy={!ready || isPending}>
      <header className={cn(limsDarkBarClass, 'border-2 border-stone-700 px-4 py-3 sm:px-6')}>
        <div className="pointer-events-none absolute inset-0 opacity-70" style={limsDarkBarGlowStyle} aria-hidden="true" />
        <div className={limsDarkBarAccentClass} aria-hidden="true" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-jakarta text-xl font-bold tracking-tight text-white sm:text-2xl">Daily Work</h1>
            <p className="text-xs text-white/70 sm:text-sm">{formatDisplayDate(today)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" className={cn(limsDarkBarBtnClass, 'w-10 p-0')} onClick={exportList} disabled={!rows.length} aria-label="Export This List" title="Export This List (CSV)">
              <Download className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" className={cn(limsDarkBarBtnClass, 'w-10 p-0')} onClick={() => void refetch()} disabled={!ready || isFetching} aria-label="Refresh" title="Refresh">
              <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} aria-hidden="true" />
            </Button>
          </div>
        </div>
      </header>

      {!ready || (isPending && !error) ? (
        <p role="status" className={cn(limsPanelClass, 'px-5 py-10 text-center text-sm text-muted-foreground')}>Loading…</p>
      ) : error ? (
        <LoadError message={error.message} onRetry={() => void refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label="Lists">
            {lists.map((l) => {
              const s = data?.[l.key]
              const on = l.key === active?.key
              return (
                <button
                  key={l.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setParams({ list: l.key }, { replace: true })}
                  className={cn(limsPanelClass, 'min-h-16 px-3 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-600', !on && 'hover:bg-amber-500/10')}
                  style={on ? { outline: `3px solid ${l.color}`, outlineOffset: -1 } : undefined}
                >
                  <span className="block font-jakarta text-2xl font-bold leading-none tabular-nums" style={{ color: l.color }}>{s?.error ? '—' : s?.rows.length}</span>
                  <span className="mt-1 block text-xs font-medium text-muted-foreground">{l.label}</span>
                </button>
              )
            })}
          </div>

          {active ? (
            <section className={limsPanelClass} aria-label={active.label}>
              <div className="border-b border-[rgb(var(--lims-paper-border))] px-4 py-2.5">
                <h2 className="font-jakarta text-sm font-bold text-foreground sm:text-base">{active.label}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{active.hint}</p>
              </div>
              {section?.error ? (
                <LoadError message={section.error} onRetry={() => void refetch()} />
              ) : rows.length === 0 ? (
                <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
                  <Inbox className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-semibold text-foreground">{active.empty}</p>
                </div>
              ) : (
                <div className="sm-container overflow-x-auto">
                  <Table className="sm-cards w-full border-collapse [&_td]:border [&_td]:border-border [&_th]:border [&_th]:border-border">
                    <TableHeader>
                      <TableRow className="bg-stone-800 hover:bg-stone-800">
                        <TableHead className={cn(HEAD, 'min-w-[220px] text-left')}>Firm Name</TableHead>
                        <TableHead className={cn(HEAD, 'min-w-[150px]')}>IS Code</TableHead>
                        {active.key === 'idle' ? null : <TableHead className={cn(HEAD, 'min-w-[120px]')}>CM/L Number</TableHead>}
                        <TableHead className={cn(HEAD, 'min-w-[110px]')}>{active.dateLabel}</TableHead>
                        <TableHead className={cn(HEAD, 'min-w-[150px]')}>Timing</TableHead>
                        <TableHead className={cn(HEAD, 'min-w-[140px]')}>{active.statusLabel}</TableHead>
                        <TableHead className={cn(HEAD, 'min-w-[130px]')}>Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((r) => {
                        const when = timing(r)
                        const edit = editHref(r)
                        return (
                          <TableRow key={r.id}>
                            <TableCell className="lc-title align-middle">
                              <p className="break-words font-medium leading-snug text-foreground">{r.client}</p>
                              {!r.hasEmail && (r.list === 'late' || r.list === 'due') ? (
                                <p className="text-xs font-normal text-red-700">No Client Email</p>
                              ) : null}
                            </TableCell>
                            <TableCell data-label="IS Code" className="text-center align-middle text-sm">{r.isCode}</TableCell>
                            {active.key === 'idle' ? null : (
                              <TableCell data-label="CM/L" className="text-center align-middle font-mono text-xs tabular-nums">{r.cmL}</TableCell>
                            )}
                            <TableCell data-label={active.dateLabel} className="text-center align-middle text-sm tabular-nums">{formatDisplayDate(r.date)}</TableCell>
                            <TableCell data-label="Timing" className="text-center align-middle text-sm">
                              <span className={cn('font-semibold', when.urgent ? 'text-red-700' : 'text-foreground')}>{when.text}</span>
                              {r.lastDate ? <span className="block text-xs text-muted-foreground">Last Date {formatDisplayDate(r.lastDate)}</span> : null}
                            </TableCell>
                            <TableCell data-label={active.statusLabel} className="text-center align-middle text-sm">
                              {r.status}
                              {r.detail ? <span className="block text-xs text-muted-foreground">{r.detail}</span> : null}
                            </TableCell>
                            <TableCell className="lc-actions text-center align-middle">
                              <div className="inline-flex items-center justify-center gap-1">
                                {edit ? (
                                  <Button type="button" size="sm" variant="ghost" className="h-10 gap-1.5 px-2 text-amber-800 hover:bg-amber-50" onClick={() => navigate(edit)} aria-label={`Edit ${r.client}, ${r.isCode}`}>
                                    <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
                                  </Button>
                                ) : null}
                                {canRenew && (r.list === 'late' || r.list === 'due') ? (
                                  <Button type="button" size="sm" variant="ghost" className="h-10 gap-1.5 px-2 text-amber-800 hover:bg-amber-50" onClick={() => navigate(`/bis/license-renewals?projectId=${encodeURIComponent(r.id)}`)} aria-label={`Renewal of ${r.client}, ${r.isCode}`}>
                                    <RefreshCw className="h-4 w-4" aria-hidden="true" /> Renewal
                                  </Button>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <p className="text-sm text-destructive">Could Not Load This List: {message}</p>
      <Button type="button" variant="outline" size="sm" className="h-10 rounded-none border-stone-500" onClick={onRetry}>Retry</Button>
    </div>
  )
}
