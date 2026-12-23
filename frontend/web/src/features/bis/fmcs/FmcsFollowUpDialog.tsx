import { useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Landmark } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { CalendarDateField } from '@/features/masters/clients/CalendarDateField'
import { useModuleAccessOptional } from '@/features/settings/module-access/ModuleAccessProvider'
import { fetchBisModulePayload, saveBisModulePayload } from '../projects/bisModuleDataApi'
import { formatBisApiError } from '../projects/bisProjectsApi'
import { SharedProjectFileButton } from '../projects/RowFileAttachment'
import { formatDisplayDate } from '../projects/types'
import { BisFormDialog } from '../shared/BisFormDialog'
import {
  BIS_FMCS_FORMATS_URL,
  CURRENCIES,
  FMCS_FOLLOW_UP_KIND,
  FOLLOW_UP_PAPERS,
  PAPER_STATUSES,
  followUpIssue,
  guaranteeReminderDate,
  paperFileKind,
  parseFollowUp,
  type FmcsFollowUp,
} from './fmcsFollowUp'

type FmcsFollowUpRow = { id: string; client: string; isCode: string }

/** Row button of an FMCS application or licence: acceptances, inspection, agreement, indemnity bond, bank guarantee. */
export function FmcsFollowUpButton({ row, className, canEdit: canEditRow }: { row: FmcsFollowUpRow; className?: string; canEdit?: boolean }) {
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const canEditPage = useModuleAccessOptional()?.canEditPath(pathname) ?? true
  const canEdit = canEditRow ?? canEditPage
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className={className} aria-label={`FMCS Follow-Up for ${row.client}`} title="FMCS Follow-Up: Agreement, Indemnity Bond, Bank Guarantee" onClick={() => setOpen(true)}>
        <Landmark size={16} />
      </Button>
      {open ? <Loader row={row} canEdit={canEdit} onOpenChange={setOpen} /> : null}
    </>
  )
}

function Loader({ row, canEdit, onOpenChange }: { row: FmcsFollowUpRow; canEdit: boolean; onOpenChange: (open: boolean) => void }) {
  const query = useQuery({
    queryKey: ['fmcs-follow-up', row.id],
    queryFn: async () => parseFollowUp(await fetchBisModulePayload(row.id, FMCS_FOLLOW_UP_KIND)),
    staleTime: 0,
    gcTime: 0,
  })
  if (query.data) return <FollowUpForm row={row} canEdit={canEdit} start={query.data} onOpenChange={onOpenChange} />
  return (
    <BisFormDialog open onOpenChange={onOpenChange} compact title="FMCS Follow-Up" saveLabel="Save" canSave={false} saving={false} errorMessage={query.error ? formatBisApiError(query.error) : null} onSave={() => undefined}>
      <p className="col-span-12 text-sm text-muted-foreground">{query.error ? 'The Details Could Not Be Loaded.' : 'Loading…'}</p>
    </BisFormDialog>
  )
}

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="col-span-12 grid grid-cols-12 gap-3 border border-stone-300 bg-white p-3">
      <h3 className="col-span-12 flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-foreground">
        {title}
        {extra}
      </h3>
      {children}
    </section>
  )
}

function FollowUpForm({ row, canEdit, start, onOpenChange }: { row: FmcsFollowUpRow; canEdit: boolean; start: FmcsFollowUp; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(start)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<FmcsFollowUp>) => setForm((f) => ({ ...f, ...patch }))
  const locked = saving || !canEdit
  const changed = (Object.keys(form) as Array<keyof FmcsFollowUp>).some((k) => form[k] !== start[k])
  const issue = followUpIssue(form)
  const reminder = guaranteeReminderDate(form.guaranteeValidUntil)

  const save = async () => {
    if (saving || !canEdit || issue || !changed) return
    setSaving(true)
    setError(null)
    try {
      await saveBisModulePayload(row.id, FMCS_FOLLOW_UP_KIND, form)
      void queryClient.invalidateQueries({ queryKey: ['bis-daily-work'] })
      toast.success('Saved.')
      onOpenChange(false)
    } catch (err) {
      setError(formatBisApiError(err))
    } finally {
      setSaving(false)
    }
  }

  const dateField = (key: 'stiAcceptedOn' | 'markingFeeAcceptedOn' | 'inspectionFrom' | 'inspectionTo' | 'agreementOn' | 'bondOn' | 'guaranteeOn' | 'guaranteeValidUntil', label: string) => (
    <div className="col-span-12 space-y-2 sm:col-span-6">
      <Label htmlFor={`fmcs-${key}`}>{label}</Label>
      <CalendarDateField id={`fmcs-${key}`} label={label} value={form[key]} onChange={(v) => set({ [key]: v })} disabled={locked} />
    </div>
  )
  const amountField = (key: 'markingFee' | 'inspectionCharges' | 'guaranteeAmount', currencyKey: 'markingFeeCurrency' | 'inspectionChargesCurrency' | 'guaranteeCurrency', label: string) => (
    <div className="col-span-12 space-y-2 sm:col-span-6">
      <Label htmlFor={`fmcs-${key}`}>{label}</Label>
      <div className="flex gap-1">
        <Select value={form[currencyKey]} onValueChange={(v) => set({ [currencyKey]: v })} disabled={locked}>
          <SelectTrigger className="w-24 shrink-0" aria-label={`Currency of ${label}`}><SelectValue /></SelectTrigger>
          <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
        </Select>
        <Input id={`fmcs-${key}`} inputMode="decimal" autoComplete="off" value={form[key]} disabled={locked} onChange={(e) => set({ [key]: e.target.value })} />
      </div>
    </div>
  )

  return (
    <BisFormDialog
      open
      onOpenChange={(open) => !saving && onOpenChange(open)}
      compact
      title="FMCS Follow-Up"
      saveLabel="Save"
      canSave={canEdit && changed && !issue}
      saving={saving}
      errorMessage={error ?? (changed ? issue : null)}
      onSave={() => void save()}
    >
      <div className="col-span-12 border border-stone-300 bg-white p-3 text-sm">
        <p className="font-semibold text-foreground">{row.client}</p>
        <p className="text-xs text-muted-foreground">{row.isCode}</p>
      </div>

      <Section title="After Submission">
        {dateField('stiAcceptedOn', 'STI Accepted On')}
        {dateField('markingFeeAcceptedOn', 'Marking Fee Accepted On')}
        {amountField('markingFee', 'markingFeeCurrency', 'Marking Fee Per Year')}
        {amountField('inspectionCharges', 'inspectionChargesCurrency', 'Inspection Charges')}
        {dateField('inspectionFrom', 'Inspection From')}
        {dateField('inspectionTo', 'Inspection To')}
      </Section>

      <Section
        title="Papers for the Licence"
        extra={
          <a href={BIS_FMCS_FORMATS_URL} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-amber-800 underline">
            BIS Formats <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        }
      >
        {FOLLOW_UP_PAPERS.map(({ key, label }) => (
          <div key={key} className="col-span-12 grid grid-cols-12 gap-3 border-t border-stone-200 pt-3">
            <div className="col-span-12 flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">{label}</p>
              <SharedProjectFileButton projectId={row.id} docKind={paperFileKind(key)} label={label} disabled={locked} />
            </div>
            <div className="col-span-12 space-y-2 sm:col-span-6">
              <Label htmlFor={`fmcs-${key}-status`}>Status</Label>
              <Select value={form[`${key}Status`]} onValueChange={(v) => set({ [`${key}Status`]: v })} disabled={locked}>
                <SelectTrigger id={`fmcs-${key}-status`} aria-label={`Status of ${label}`}><SelectValue /></SelectTrigger>
                <SelectContent>{PAPER_STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {dateField(`${key}On`, key === 'guarantee' ? 'Issued On' : 'Signed On')}
            {key === 'guarantee' ? (
              <>
                <div className="col-span-12 space-y-2 sm:col-span-6">
                  <Label htmlFor="fmcs-guarantee-bank">Bank and Branch in India</Label>
                  <Input id="fmcs-guarantee-bank" maxLength={200} value={form.guaranteeBank} disabled={locked} onChange={(e) => set({ guaranteeBank: e.target.value })} />
                </div>
                <div className="col-span-12 space-y-2 sm:col-span-6">
                  <Label htmlFor="fmcs-guarantee-number">Guarantee Number</Label>
                  <Input id="fmcs-guarantee-number" maxLength={100} value={form.guaranteeNumber} disabled={locked} onChange={(e) => set({ guaranteeNumber: e.target.value })} />
                </div>
                {amountField('guaranteeAmount', 'guaranteeCurrency', 'Guarantee Amount')}
                {dateField('guaranteeValidUntil', 'Valid Until')}
                {reminder ? <p className="col-span-12 text-xs text-muted-foreground">It Comes on Daily Work From {formatDisplayDate(reminder)}, Until a New Date Is Entered.</p> : null}
              </>
            ) : null}
          </div>
        ))}
      </Section>

      <div className="col-span-12 space-y-2">
        <Label htmlFor="fmcs-note">Note</Label>
        <Textarea id="fmcs-note" rows={2} maxLength={1000} value={form.note} disabled={locked} onChange={(e) => set({ note: e.target.value })} />
      </div>
    </BisFormDialog>
  )
}
