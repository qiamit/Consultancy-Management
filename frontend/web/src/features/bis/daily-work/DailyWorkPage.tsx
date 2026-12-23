import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, Inbox, ListPlus, RefreshCw } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
import { ValidityListDialog } from '../renewals/ValidityListDialog'
import { YearlyRenewalDoneDialog } from '../renewals/YearlyRenewalDoneDialog'
import { downloadCsv } from '../shared/downloadCsv'
import { DailyWorkTable } from './DailyWorkTable'
import { WorkDetailsDialog } from './WorkDetailsDialog'
import { loadDailyWork, type DailyWorkAccess, type DailyWorkRow } from './dailyWorkApi'
import { LISTS, missingText, timing, workText } from './dailyWorkLists'

const EVERYONE = 'all'

function useCanOpen() {
  const moduleAccess = useModuleAccessOptional()
  const { user, designation, departmentName, role, profileReady, profileName } = useAuth()
  const ready = Boolean(user) && profileReady && !moduleAccess?.loading
  return useMemo(() => {
    const can = (path: string) =>
      moduleAccess ? moduleAccess.canAccessPath(path) : legacyCanAccessPath(path, { designation, departmentName, role })
    const canEdit = (path: string) => (moduleAccess ? moduleAccess.canEditPath(path) : can(path))
    const access: DailyWorkAccess = {
      licences: can('/bis/license-renewals') || can('/bis/projects') || can('/bis/expired-licenses'),
      notices: can('/bis/stop-marking'),
      applications: can('/bis/new-applications'),
      // The list is there to fill the details in, so it is for those who may change clients.
      clients: canEdit('/masters/clients') && can('/bis/projects'),
    }
    return { ready, can, canEdit, access, userId: user?.id ?? null, me: profileName.trim() }
  }, [moduleAccess, designation, departmentName, role, ready, user?.id, profileName])
}

export default function DailyWorkPage() {
  useAppDateFormat()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const { ready, can, canEdit, access, userId, me } = useCanOpen()
  const [doneRows, setDoneRows] = useState<DailyWorkRow[] | null>(null)
  const [planRow, setPlanRow] = useState<DailyWorkRow | null>(null)
  const [validityListOpen, setValidityListOpen] = useState(false)
  const today = todayIsoDate()

  const { data, isPending, isFetching, error, refetch } = useQuery({
    queryKey: ['bis-daily-work', userId, access, today],
    queryFn: () => loadDailyWork(access, today),
    enabled: ready,
    // The work happens on other pages: coming back must show what is left.
    staleTime: 0,
  })

  const lists = LISTS.filter((l) => data?.[l.key])
  const people = useMemo(() => {
    const names = new Set(LISTS.flatMap((l) => data?.[l.key]?.rows ?? []).map((r) => r.handledBy).filter(Boolean))
    if (me) names.add(me)
    return [...names].sort((a, b) => a.localeCompare(b))
  }, [data, me])
  const by = people.find((p) => p === params.get('by')) ?? EVERYONE
  const rowsOf = (key: (typeof LISTS)[number]['key']) => {
    const all = data?.[key]?.rows ?? []
    return by === EVERYONE ? all : all.filter((r) => r.handledBy === by)
  }
  const wanted = params.get('list')
  const active = lists.find((l) => l.key === wanted) ?? lists.find((l) => rowsOf(l.key).length) ?? lists[0]
  const section = active ? data?.[active.key] : undefined
  const rows = active ? rowsOf(active.key) : []
  const show = (next: { list?: string; by?: string }) => {
    const query = new URLSearchParams(params)
    for (const [key, value] of Object.entries(next)) {
      if (value === EVERYONE) query.delete(key)
      else query.set(key, value)
    }
    setParams(query, { replace: true })
  }
  const reload = () => {
    void refetch()
    void queryClient.invalidateQueries({ queryKey: ['bis-work-for-today'] })
  }

  const editHref = (row: DailyWorkRow): string | null => {
    const id = encodeURIComponent(row.id)
    if (row.table === 'clients') return `/masters/clients?edit=${id}`
    if (row.table === 'bis_stop_marking_cases') return `/bis/stop-marking?edit=${id}`
    if (row.isApplication) return `/bis/new-applications?edit=${id}`
    const path = ['/bis/projects', '/bis/license-renewals', '/bis/expired-licenses'].find(can)
    return path ? `${path}?edit=${id}` : null
  }
  const canRenew = canEdit('/bis/license-renewals')
  const canEditRow = (row: DailyWorkRow) =>
    row.table === 'clients' ? canEdit('/masters/clients')
    : row.table === 'bis_stop_marking_cases' ? canEdit('/bis/stop-marking')
    : canEdit(row.isApplication ? '/bis/new-applications' : '/bis/projects') || canRenew

  const exportList = () => {
    if (!active) return
    const headers = ['Client', 'CM/L', 'IS Code', active.dateLabel, 'Timing', active.statusLabel, 'Details', 'Valid Till', 'Handled By', 'Next Action', 'Next Action Date', 'Client Email']
    downloadCsv(
      `Daily_Work_${active.label.replace(/\s+/g, '_')}_${today}.csv`,
      headers,
      rows.map((r) => ({
        Client: r.client,
        'CM/L': r.cmL,
        'IS Code': r.isCode,
        [active.dateLabel]: active.key === 'missing' ? missingText(r) : formatDisplayDate(r.date),
        Timing: timing(r).text,
        [active.statusLabel]: active.key === 'today' ? workText(r) : r.status,
        Details: r.lastDate ? `Last Date ${formatDisplayDate(r.lastDate)}` : r.detail,
        'Valid Till': r.validity ? formatDisplayDate(r.validity) : '',
        'Handled By': r.handledBy,
        'Next Action': r.nextAction,
        'Next Action Date': r.nextActionDate ? formatDisplayDate(r.nextActionDate) : '',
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
            {canRenew ? (
              <Button type="button" className={cn(limsDarkBarBtnClass, 'w-10 p-0 sm:w-auto sm:px-3')} onClick={() => setValidityListOpen(true)} aria-label="Validity List" title="New Validity Dates From a List">
                <ListPlus className="h-4 w-4 sm:mr-1.5" aria-hidden="true" /> <span className="hidden sm:inline">Validity List</span>
              </Button>
            ) : null}
            <Button type="button" className={cn(limsDarkBarBtnClass, 'w-10 p-0')} onClick={exportList} disabled={!rows.length} aria-label="Export This List" title="Export This List (CSV)">
              <Download className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" className={cn(limsDarkBarBtnClass, 'w-10 p-0')} onClick={reload} disabled={!ready || isFetching} aria-label="Refresh" title="Refresh">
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
          {people.length > 1 || by !== EVERYONE ? (
            <div className="flex items-center gap-2">
              <span id="daily-work-by" className="text-sm font-medium text-foreground">Handled By</span>
              <Select value={by} onValueChange={(value) => show({ by: value })}>
                <SelectTrigger className="h-10 w-56 max-w-full bg-white" aria-labelledby="daily-work-by"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72 rounded-none border-stone-500">
                  <SelectItem value={EVERYONE}>Everyone</SelectItem>
                  {people.map((p) => <SelectItem key={p} value={p}>{p === me ? `${p} (Me)` : p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 2xl:grid-cols-8" role="group" aria-label="Lists">
            {lists.map((l) => {
              const s = data?.[l.key]
              const on = l.key === active?.key
              return (
                <button
                  key={l.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => show({ list: l.key })}
                  className={cn(limsPanelClass, 'min-h-16 px-3 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-600', !on && 'hover:bg-amber-500/10')}
                  style={on ? { outline: `3px solid ${l.color}`, outlineOffset: -1 } : undefined}
                >
                  <span className="block font-jakarta text-2xl font-bold leading-none tabular-nums" style={{ color: l.color }}>{s?.error ? '—' : rowsOf(l.key).length}</span>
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
                <DailyWorkTable
                  key={active.key}
                  list={active}
                  rows={rows}
                  canRenew={canRenew}
                  canEdit={canEditRow}
                  editHref={editHref}
                  onRenewalDone={setDoneRows}
                  onPlan={setPlanRow}
                />
              )}
            </section>
          ) : null}
        </>
      )}

      <YearlyRenewalDoneDialog
        rows={doneRows?.map((r) => ({ id: r.id, client: r.client, isCode: r.isCode, cmL: r.cmL, due: r.date ?? '', validity: r.validity ?? '' })) ?? null}
        onOpenChange={(open) => { if (!open) setDoneRows(null) }}
        onDone={reload}
      />
      <WorkDetailsDialog row={planRow} onOpenChange={(open) => { if (!open) setPlanRow(null) }} onSaved={reload} />
      <ValidityListDialog open={validityListOpen} onOpenChange={setValidityListOpen} onSaved={reload} />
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
