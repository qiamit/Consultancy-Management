import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CalendarDateField } from '@/features/masters/clients/CalendarDateField'
import { isValidGstin } from '@/lib/indiaValidators'
import { formatBisApiError } from '../projects/bisProjectsApi'
import { todayIsoDate } from '../projects/types'
import { BisFormDialog } from '../shared/BisFormDialog'
import { fetchEmployeeNames } from '../shared/bisLookupApi'
import { saveWorkDetails, type DailyWorkRow, type WorkDetails } from './dailyWorkApi'

const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/i

/** The person, the next action and its date for a row of Daily Work, or the details a row is missing. */
export function WorkDetailsDialog({ row, onOpenChange, onSaved }: { row: DailyWorkRow | null; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  // Keyed so that every row starts with its own values.
  return row ? <DetailsForm key={`${row.table}/${row.id}`} row={row} onOpenChange={onOpenChange} onSaved={onSaved} /> : null
}

function DetailsForm({ row, onOpenChange, onSaved }: { row: DailyWorkRow; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const isClient = row.table === 'clients'
  const isNotice = row.table === 'bis_stop_marking_cases'
  const start: Required<WorkDetails> = {
    handledBy: row.handledBy,
    nextAction: row.nextAction,
    nextActionDate: row.nextActionDate ?? '',
    replyDue: row.list === 'notices' ? row.date ?? '' : '',
    applicationDate: '',
    email: '',
    gstin: '',
  }
  const [form, setForm] = useState(start)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: WorkDetails) => setForm((f) => ({ ...f, ...patch }))

  const { data: names = [] } = useQuery({ queryKey: ['employee-names'], queryFn: fetchEmployeeNames, enabled: !isClient, staleTime: 300_000 })
  const people = [...new Set([row.handledBy, ...names].filter(Boolean))].sort((a, b) => a.localeCompare(b))

  const changed = (Object.keys(form) as Array<keyof WorkDetails>).filter((k) => form[k] !== start[k])
  const issue =
    form.email.trim() && !EMAIL.test(form.email.trim()) ? 'Enter One Correct Email Address.'
    : !isValidGstin(form.gstin) ? 'This GSTIN Is Not Correct. Check Each Character.'
    : form.applicationDate > todayIsoDate() ? 'The Application Date Cannot Be After Today.'
    : form.nextAction.trim() && !form.nextActionDate ? 'Enter the Date of the Next Action, So It Comes on the List.'
    : null

  const save = async () => {
    if (saving || issue || !changed.length) return
    setSaving(true)
    setError(null)
    try {
      await saveWorkDetails(row, Object.fromEntries(changed.map((k) => [k, form[k]])))
      toast.success('Saved.')
      onSaved()
      onOpenChange(false)
    } catch (err) {
      setError(formatBisApiError(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <BisFormDialog
      open
      onOpenChange={(open) => !saving && onOpenChange(open)}
      compact
      title={isClient ? 'Fill Missing Details' : 'Plan the Work'}
      saveLabel="Save"
      canSave={!issue && changed.length > 0}
      saving={saving}
      errorMessage={error}
      onSave={() => void save()}
    >
      <div className="col-span-12 border border-stone-300 bg-white p-3 text-sm">
        <p className="font-semibold text-foreground">{row.client}</p>
        {isClient ? null : <p className="text-xs text-muted-foreground">{[row.isCode, row.cmL].filter((v) => v !== '—').join(' · ')}</p>}
      </div>

      {isClient ? (
        <>
          {row.missing.includes('email') ? (
            <div className="col-span-12 space-y-2">
              <Label htmlFor="work-email">Email</Label>
              <Input id="work-email" type="email" autoComplete="off" value={form.email} disabled={saving} onChange={(e) => set({ email: e.target.value })} />
            </div>
          ) : null}
          {row.missing.includes('gstin') ? (
            <div className="col-span-12 space-y-2">
              <Label htmlFor="work-gstin">GSTIN</Label>
              <Input id="work-gstin" maxLength={15} autoComplete="off" className="font-mono uppercase" value={form.gstin} disabled={saving} onChange={(e) => set({ gstin: e.target.value.toUpperCase().replace(/\s/g, '') })} />
              <p className="text-xs text-muted-foreground">Leave It Empty for a Client Without GST Registration.</p>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {row.missing.includes('applicationDate') ? (
            <div className="col-span-12 space-y-2 sm:col-span-6">
              <Label htmlFor="work-application-date">Application Date</Label>
              <CalendarDateField id="work-application-date" label="Application Date" value={form.applicationDate} disabled={saving} onChange={(applicationDate) => set({ applicationDate })} />
            </div>
          ) : null}
          {isNotice && row.list === 'notices' ? (
            <div className="col-span-12 space-y-2 sm:col-span-6">
              <Label htmlFor="work-reply-due">Reply Due</Label>
              <CalendarDateField id="work-reply-due" label="Reply Due" value={form.replyDue} disabled={saving} onChange={(replyDue) => set({ replyDue })} />
            </div>
          ) : null}
          <div className="col-span-12 space-y-2 sm:col-span-6">
            <Label htmlFor="work-handled-by">Handled By</Label>
            <Select value={form.handledBy || undefined} disabled={saving} onValueChange={(handledBy) => set({ handledBy })}>
              <SelectTrigger id="work-handled-by" aria-label="Handled By"><SelectValue placeholder="Select a Person" /></SelectTrigger>
              <SelectContent className="max-h-64 rounded-none border-stone-500">
                {people.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-12 space-y-2 sm:col-span-6">
            <Label htmlFor="work-next-date">Next Action Date</Label>
            <CalendarDateField id="work-next-date" label="Next Action Date" value={form.nextActionDate} disabled={saving} onChange={(nextActionDate) => set({ nextActionDate })} />
          </div>
          <div className="col-span-12 space-y-2">
            <Label htmlFor="work-next-action">Next Action</Label>
            <Input id="work-next-action" maxLength={300} placeholder="What Has to Be Done Next" value={form.nextAction} disabled={saving} onChange={(e) => set({ nextAction: e.target.value })} />
          </div>
          {start.nextActionDate ? (
            <button
              type="button"
              className="col-span-12 justify-self-start text-sm font-medium text-amber-800 underline underline-offset-2"
              disabled={saving}
              onClick={() => set({ nextAction: '', nextActionDate: '' })}
            >
              This Action Is Done, Clear It
            </button>
          ) : null}
        </>
      )}
      {issue && changed.length ? <p role="alert" className="col-span-12 text-sm text-destructive">{issue}</p> : null}
    </BisFormDialog>
  )
}
