import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CalendarDateField } from '@/features/masters/clients/CalendarDateField'
import { addMonthsIso } from '@/lib/localDate'
import { formatBisApiError } from '../projects/bisProjectsApi'
import { formatDisplayDate, todayIsoDate } from '../projects/types'
import { BisFormDialog } from '../shared/BisFormDialog'
import { markYearlyRenewalDone } from './yearlyRenewalApi'

export type RenewalDoneRow = { id: string; client: string; isCode: string; cmL: string; due: string; validity: string }

/**
 * "Renewal Done": this year's renewal of one licence, or of several at once. A licence whose validity ends with this
 * renewal needs its new validity date, so several at once leaves those out and says so.
 */
export function YearlyRenewalDoneDialog({
  rows,
  onOpenChange,
  onDone,
}: {
  /** Null while closed. */
  rows: RenewalDoneRow[] | null
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  // Keyed so that every opening starts fresh.
  return rows?.length ? <DoneForm key={rows.map((r) => r.id).join()} rows={rows} onOpenChange={onOpenChange} onDone={onDone} /> : null
}

function DoneForm({ rows, onOpenChange, onDone }: { rows: RenewalDoneRow[]; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [doneOn, setDoneOn] = useState(todayIsoDate())
  const [newValidity, setNewValidity] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const single = rows.length === 1 ? rows[0]! : null
  const endsNow = (r: RenewalDoneRow) => r.validity <= r.due
  const ready = single ? rows : rows.filter((r) => !endsNow(r))
  const needValidity = rows.length - ready.length
  const canSave = Boolean(doneOn) && doneOn <= todayIsoDate() && ready.length > 0 && !(single && endsNow(single) && !newValidity)

  const save = async () => {
    if (saving || !canSave) return
    setSaving(true)
    setError(null)
    const failed: string[] = []
    let last = ''
    for (const [index, row] of ready.entries()) {
      setProgress(index + 1)
      try {
        const result = await markYearlyRenewalDone({ projectId: row.id, dueDate: row.due, doneOn, newValidity: single ? newValidity : '', note })
        last = result.next_due
      } catch (err) {
        failed.push(single ? formatBisApiError(err) : `${row.client}, ${row.cmL}: ${formatBisApiError(err)}`)
      }
    }
    setSaving(false)
    const done = ready.length - failed.length
    if (done) onDone()
    if (failed.length) {
      setError(`${done ? `${done} Saved. ` : ''}${failed.length > 1 ? `${failed.length} Not Saved: ` : ''}${failed.slice(0, 5).join(' ')}`)
      return
    }
    toast.success(single ? `Renewal Saved. Next Renewal ${formatDisplayDate(last)}.` : `${done} Renewals Saved.`)
    onOpenChange(false)
  }

  return (
    <BisFormDialog
      open
      onOpenChange={(open) => !saving && onOpenChange(open)}
      compact
      title={single ? 'Renewal Done' : `Renewal Done for ${rows.length} Licences`}
      saveLabel={single ? 'Save' : `Save ${ready.length}`}
      canSave={canSave}
      saving={saving}
      errorMessage={error}
      onSave={() => void save()}
      footerExtra={saving && !single ? <span role="status" className="text-xs text-muted-foreground">{progress} of {ready.length}</span> : undefined}
    >
      {single ? (
        <div className="col-span-12 border border-stone-300 bg-white p-3 text-sm">
          <p className="font-semibold text-foreground">{single.client}</p>
          <p className="text-xs text-muted-foreground">{single.isCode} · {single.cmL}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Renewal Due {formatDisplayDate(single.due)} · Valid Till {formatDisplayDate(single.validity)}
          </p>
        </div>
      ) : (
        <div className="col-span-12 space-y-1 border border-stone-300 bg-white p-3 text-sm">
          <p className="font-semibold text-foreground">{ready.length} Licences Will Be Due Again Next Year.</p>
          {needValidity ? (
            <p className="text-xs text-red-700">
              {needValidity} Left Out: Their Validity Ends With This Renewal. Enter the New Validity First, With Validity List or One by One.
            </p>
          ) : null}
        </div>
      )}
      <div className="col-span-12 space-y-2 sm:col-span-6">
        <Label htmlFor="renewal-done-on">Done On <span className="text-destructive">*</span></Label>
        <CalendarDateField id="renewal-done-on" label="Done On" value={doneOn} onChange={setDoneOn} disabled={saving} />
        {doneOn > todayIsoDate() ? <p className="text-xs text-destructive">Cannot Be After Today.</p> : null}
      </div>
      {single ? (
        <div className="col-span-12 space-y-2 sm:col-span-6">
          <Label htmlFor="renewal-new-validity">
            New Validity {endsNow(single) ? <span className="text-destructive">*</span> : <span className="font-normal text-muted-foreground">(Only If It Changed)</span>}
          </Label>
          <CalendarDateField id="renewal-new-validity" label="New Validity" value={newValidity} onChange={setNewValidity} disabled={saving} />
          {endsNow(single) ? (
            <Button type="button" variant="outline" size="sm" className="h-8 rounded-none border-stone-500" disabled={saving} onClick={() => setNewValidity(addMonthsIso(single.due, 60))}>
              5 Years: {formatDisplayDate(addMonthsIso(single.due, 60))}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="col-span-12 space-y-2">
        <Label htmlFor="renewal-done-note">Note</Label>
        <Input id="renewal-done-note" maxLength={300} value={note} disabled={saving} onChange={(e) => setNote(e.target.value)} />
      </div>
    </BisFormDialog>
  )
}
