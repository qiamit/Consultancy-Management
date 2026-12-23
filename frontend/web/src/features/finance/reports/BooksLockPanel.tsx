import { useEffect, useState } from 'react'
import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { useIsLaboratoryDirector } from '@/components/lims/LaboratoryDirectorOnly'
import { limsPanelClass } from '@/lib/limsThemeUi'
import { todayLocalIso } from '@/lib/localDate'
import { supabase } from '@/lib/supabaseClient'
import { bookDate } from '../books/bookFormat'
import { formatSaleApiError } from '../sale/shared/saleDocumentsApi'

type BooksLock = { gst: string; money: string }

async function readBooksLock(): Promise<BooksLock> {
  const { data, error } = await supabase.from('finance_period_lock').select('locked_until, money_locked_until').maybeSingle()
  if (error) throw error
  const row = data as { locked_until?: string | null; money_locked_until?: string | null } | null
  return { gst: row?.locked_until ?? '', money: row?.money_locked_until ?? '' }
}

async function saveBooksLock(lock: BooksLock): Promise<void> {
  const { data, error } = await supabase
    .from('finance_period_lock')
    .update({ locked_until: lock.gst || null, money_locked_until: lock.money || null })
    .eq('id', true)
    .select('id')
  if (error) throw error
  if (!data?.length) throw new Error('Only an admin signed in with the two-step code can change the lock.')
}

const lockText = (date: string) => (date ? bookDate(date) : 'Not Locked')

/**
 * Up to which day the books are closed. The database refuses every change dated on or before it, from any
 * screen; an admin can move the date at any time, and each change is in the audit log.
 */
export function BooksLockPanel() {
  const isAdmin = useIsLaboratoryDirector()
  const [lock, setLock] = useState<BooksLock | null>(null)
  const [draft, setDraft] = useState<BooksLock | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [confirm, confirmDialog] = useConfirmDialog()

  useEffect(() => {
    let cancelled = false
    void readBooksLock()
      .then((next) => {
        if (!cancelled) setLock(next)
      })
      .catch((err: unknown) => {
        if (!cancelled) setMessage(`Books lock could not be read: ${formatSaleApiError(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const save = async () => {
    if (!draft) return
    const ok = await confirm(
      `Invoices, credit notes, debit notes and purchase bills: ${draft.gst ? `closed up to ${bookDate(draft.gst)}` : 'open'}. Receipts, payments, expenses and journals: ${draft.money ? `closed up to ${bookDate(draft.money)}` : 'open'}. Nothing on or before these days can be added, changed, cancelled or deleted.`,
      { title: 'Books Lock', confirmLabel: 'Save Lock', destructive: false },
    )
    if (!ok) return
    setSaving(true)
    setMessage(null)
    try {
      await saveBooksLock(draft)
      setLock(draft)
      setDraft(null)
      setMessage('Books lock saved.')
    } catch (err) {
      setMessage(formatSaleApiError(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={`${limsPanelClass} space-y-3 p-3 sm:p-4`}>
      {confirmDialog}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <Lock size={16} aria-hidden className="text-stone-600" />
        <span>GST Documents Locked Till: <strong>{lock ? lockText(lock.gst) : '—'}</strong></span>
        <span>Payments Locked Till: <strong>{lock ? lockText(lock.money) : '—'}</strong></span>
        {isAdmin && lock && !draft ? (
          <Button type="button" variant="outline" className="min-h-10" onClick={() => { setMessage(null); setDraft(lock) }}>
            Change Lock
          </Button>
        ) : null}
      </div>
      {draft ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-2">
              <Label htmlFor="lock-gst">GST Documents Locked Till</Label>
              <Input id="lock-gst" className="min-h-10" type="date" max={todayLocalIso()} value={draft.gst} onChange={(e) => setDraft({ ...draft, gst: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="lock-money">Payments Locked Till</Label>
              <Input id="lock-money" className="min-h-10" type="date" max={todayLocalIso()} value={draft.money} onChange={(e) => setDraft({ ...draft, money: e.target.value })} />
            </div>
            <Button type="button" className="min-h-10" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save Lock'}</Button>
            <Button type="button" variant="outline" className="min-h-10" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
          <p className="text-xs text-stone-600">
            Use the last day of the month whose GST return is filed. Lock payments only after the bank statement of that month is entered. Clear a date to open the books again.
          </p>
        </div>
      ) : null}
      {message ? <p className="text-sm text-stone-700" role="status">{message}</p> : null}
    </div>
  )
}
