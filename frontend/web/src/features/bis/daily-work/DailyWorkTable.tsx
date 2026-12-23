import { useState } from 'react'
import { CalendarClock, CheckCheck, Pencil, RefreshCw } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { FmcsFollowUpButton } from '../fmcs/FmcsFollowUpDialog'
import { formatDisplayDate } from '../projects/types'
import type { DailyWorkRow } from './dailyWorkApi'
import { missingText, timing, workText, type ListMeta } from './dailyWorkLists'

const HEAD = 'bg-stone-800 text-center text-[11px] font-bold uppercase tracking-[0.14em] text-amber-200'
const ACTION = 'h-10 gap-1.5 px-2 text-amber-800 hover:bg-amber-50'
const isRenewal = (row: DailyWorkRow) => row.list === 'late' || row.list === 'due' || row.list === 'expired'

export function DailyWorkTable({
  list,
  rows,
  canRenew,
  canEdit,
  editHref,
  onRenewalDone,
  onPlan,
}: {
  list: ListMeta
  rows: DailyWorkRow[]
  canRenew: boolean
  canEdit: (row: DailyWorkRow) => boolean
  editHref: (row: DailyWorkRow) => string | null
  onRenewalDone: (rows: DailyWorkRow[]) => void
  onPlan: (row: DailyWorkRow) => void
}) {
  const navigate = useNavigate()
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const canTick = canRenew && (list.key === 'late' || list.key === 'due' || list.key === 'expired')
  // A row that has left the list since it was ticked no longer counts.
  const selected = canTick ? rows.filter((r) => ticked.has(r.id)) : []
  const missing = list.key === 'missing'

  const toggle = (id: string) =>
    setTicked((old) => {
      const next = new Set(old)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <>
      {selected.length ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-[rgb(var(--lims-paper-border))] bg-amber-50 px-4 py-2" role="status">
          <span className="text-sm font-semibold">{selected.length} Selected</span>
          <Button type="button" size="sm" className="h-10 rounded-none bg-amber-700 text-white hover:bg-amber-800" onClick={() => onRenewalDone(selected)}>
            <CheckCheck className="mr-1.5 h-4 w-4" aria-hidden="true" /> Renewal Done
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-10" onClick={() => setTicked(new Set())}>Clear</Button>
        </div>
      ) : null}
      <div className="sm-container overflow-x-auto">
        <Table className="sm-cards w-full border-collapse [&_td]:border [&_td]:border-border [&_th]:border [&_th]:border-border">
          <TableHeader>
            <TableRow className="bg-stone-800 hover:bg-stone-800">
              {canTick ? (
                <TableHead className={cn(HEAD, 'w-10')}>
                  <input
                    type="checkbox"
                    className="size-4 accent-amber-600"
                    aria-label="Select All"
                    checked={rows.length > 0 && selected.length === rows.length}
                    onChange={(e) => setTicked(new Set(e.target.checked ? rows.map((r) => r.id) : []))}
                  />
                </TableHead>
              ) : null}
              <TableHead className={cn(HEAD, 'min-w-[200px] text-left')}>Firm Name</TableHead>
              <TableHead className={cn(HEAD, 'min-w-[140px]')}>IS Code</TableHead>
              {list.key === 'idle' || missing ? null : <TableHead className={cn(HEAD, 'min-w-[120px]')}>CM/L Number</TableHead>}
              <TableHead className={cn(HEAD, 'min-w-[110px]')}>{list.dateLabel}</TableHead>
              {missing ? null : <TableHead className={cn(HEAD, 'min-w-[130px]')}>Timing</TableHead>}
              <TableHead className={cn(HEAD, 'min-w-[130px]')}>{list.statusLabel}</TableHead>
              <TableHead className={cn(HEAD, 'min-w-[150px]')}>Plan</TableHead>
              <TableHead className={cn(HEAD, list.key === 'today' || rows.some(isRenewal) ? 'min-w-[250px]' : 'min-w-[130px]')}>Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const when = timing(r)
              const edit = editHref(r)
              const name = `${r.client}, ${r.isCode}`
              return (
                <TableRow key={`${r.list}/${r.table}/${r.id}`}>
                  {canTick ? (
                    <TableCell className="lc-check text-center align-middle">
                      <input type="checkbox" className="size-4 accent-amber-700" aria-label={`Select ${name}`} checked={ticked.has(r.id)} onChange={() => toggle(r.id)} />
                    </TableCell>
                  ) : null}
                  <TableCell className="lc-title align-middle">
                    <p className="break-words font-medium leading-snug text-foreground">{r.client}</p>
                    {!r.hasEmail && isRenewal(r) ? <p className="text-xs font-normal text-red-700">No Client Email</p> : null}
                  </TableCell>
                  <TableCell data-label="IS Code" className="text-center align-middle text-sm">{r.isCode}</TableCell>
                  {list.key === 'idle' || missing ? null : (
                    <TableCell data-label="CM/L" className="text-center align-middle font-mono text-xs tabular-nums">{r.cmL}</TableCell>
                  )}
                  <TableCell data-label={list.dateLabel} className="text-center align-middle text-sm tabular-nums">
                    {missing ? <span className="font-semibold text-red-700">{missingText(r)}</span> : formatDisplayDate(r.date)}
                    {isRenewal(r) && r.validity && r.validity !== r.date ? (
                      <span className="block text-xs text-muted-foreground">Valid Till {formatDisplayDate(r.validity)}</span>
                    ) : null}
                  </TableCell>
                  {missing ? null : (
                    <TableCell data-label="Timing" className="text-center align-middle text-sm">
                      <span className={cn('font-semibold', when.urgent ? 'text-red-700' : 'text-foreground')}>{when.text}</span>
                      {r.lastDate ? <span className="block text-xs text-muted-foreground">Last Date {formatDisplayDate(r.lastDate)}</span> : null}
                    </TableCell>
                  )}
                  <TableCell data-label={list.statusLabel} className="text-center align-middle text-sm">
                    {list.key === 'today' ? workText(r) : r.status}
                    {list.key === 'today' || r.detail ? (
                      <span className="block text-xs text-muted-foreground">{list.key === 'today' ? (r.list === 'guarantee' ? r.detail : r.status) : r.detail}</span>
                    ) : null}
                  </TableCell>
                  <TableCell data-label="Plan" className="text-center align-middle text-sm">
                    {r.handledBy || '—'}
                    {r.nextActionDate || r.nextAction ? (
                      <span className="block break-words text-xs text-muted-foreground">
                        {[r.nextAction, r.nextActionDate ? formatDisplayDate(r.nextActionDate) : ''].filter(Boolean).join(', ')}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="lc-actions text-center align-middle">
                    <div className="inline-flex flex-wrap items-center justify-center gap-1">
                      {canRenew && isRenewal(r) ? (
                        <Button type="button" size="sm" variant="ghost" className={ACTION} onClick={() => onRenewalDone([r])} aria-label={`Renewal Done for ${name}`} title="Renewal Done">
                          <CheckCheck className="h-4 w-4" aria-hidden="true" /> Done
                        </Button>
                      ) : null}
                      {canEdit(r) ? (
                        <Button type="button" size="sm" variant="ghost" className={ACTION} onClick={() => onPlan(r)} aria-label={`${missing ? 'Fill' : 'Plan'} ${name}`} title={missing ? 'Enter the Missing Details' : 'Person, Next Action and Date'}>
                          <CalendarClock className="h-4 w-4" aria-hidden="true" /> {missing ? 'Fill' : 'Plan'}
                        </Button>
                      ) : null}
                      {canRenew && (r.list === 'late' || r.list === 'due') ? (
                        <Button type="button" size="sm" variant="ghost" className={cn(ACTION, 'w-10 px-0')} onClick={() => navigate(`/bis/license-renewals?projectId=${encodeURIComponent(r.id)}`)} aria-label={`Renewal Sheet of ${name}`} title="Renewal Sheet">
                          <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      ) : null}
                      {r.list === 'guarantee' ? (
                        <FmcsFollowUpButton row={{ id: r.id, client: r.client, isCode: r.isCode }} canEdit={canEdit(r)} className={cn(ACTION, 'w-10 px-0')} />
                      ) : null}
                      {edit ? (
                        <Button type="button" size="sm" variant="ghost" className={cn(ACTION, 'w-10 px-0')} onClick={() => navigate(edit)} aria-label={`Edit ${name}`} title="Open the Record">
                          <Pencil className="h-4 w-4" aria-hidden="true" />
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
    </>
  )
}
