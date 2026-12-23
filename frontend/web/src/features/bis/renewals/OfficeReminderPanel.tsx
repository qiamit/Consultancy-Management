import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { EMAIL_INPUT_PATTERN } from '@/lib/validation'
import { cn } from '@/lib/utils'
import { formatDisplayDate } from '../projects/types'
import { saveOfficeReminder, sendOfficeReminderNow, type OfficeReminderSettings } from './renewalRemindersApi'

const EMAIL = new RegExp(EMAIL_INPUT_PATTERN)
const addresses = (text: string) => text.split(/[,;\s]+/).filter(Boolean)

/** The daily renewal email to the office: who gets it, on or off, and one to look at now. Nothing here goes to a client. */
export function OfficeReminderPanel({ office, isAdmin, onSaved }: { office: OfficeReminderSettings; isAdmin: boolean; onSaved: () => Promise<void> }) {
  const [emails, setEmails] = useState(office.emails)
  const [busy, setBusy] = useState(false)
  const list = addresses(emails)
  const wrong = list.filter((a) => !EMAIL.test(a))
  const changed = list.join() !== addresses(office.emails).join()
  const running = office.enabled && !office.disabledByServer

  const run = async (work: () => Promise<string>) => {
    setBusy(true)
    try {
      toast.success(await work())
      await onSaved()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could Not Save the Reminder.')
    } finally {
      setBusy(false)
    }
  }
  const save = (enabled: boolean, done: string) => run(async () => {
    // Turning it off keeps the saved addresses, whatever is being typed.
    await saveOfficeReminder({ enabled, emails: enabled ? list.join(', ') : office.emails })
    return done
  })

  return (
    <section aria-label="Daily Email to the Office" className="space-y-3 border border-stone-300 bg-white p-3">
      <div className="space-y-1">
        <p className="font-semibold">
          Daily Email to the Office:{' '}
          <span className={running ? 'text-emerald-700' : 'text-red-700'}>
            {office.enabled ? (office.disabledByServer ? 'On, but Off on This Server' : 'On') : 'Off'}
          </span>
        </p>
        <p className="text-xs text-stone-600">
          Every day after {office.sendHourIst}:00 AM IST: renewal windows that open (90 days before the date), renewals due within 30 and
          7 days, Deferred licences and their last date. On Mondays the full list. It comes every year, also when the validity runs 5 years.
          {office.lastRunOn ? ` Last run: ${formatDisplayDate(office.lastRunOn)}.` : ''}
        </p>
      </div>
      {isAdmin ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-64 space-y-1">
            <Label htmlFor="office-reminder-emails">Send To</Label>
            <Input id="office-reminder-emails" value={emails} disabled={busy} maxLength={500} aria-invalid={wrong.length > 0} onChange={(e) => setEmails(e.target.value)} />
          </div>
          {office.enabled ? (
            <Button type="button" variant="outline" className="h-10 rounded-none border-stone-500" disabled={busy || !changed || !list.length || wrong.length > 0} onClick={() => void save(true, 'Saved.')}>
              Save
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="h-10 rounded-none border-stone-500" disabled={busy || changed || !list.length} onClick={() => void run(async () => {
            const { sent, to } = await sendOfficeReminderNow()
            return sent ? `Sent to ${to.join(', ')}.` : 'Nothing Is Due, So No Email Was Sent.'
          })}>
            Send Now
          </Button>
          <Button
            type="button"
            className={cn('h-10 min-w-24 rounded-none text-white', office.enabled ? 'bg-red-700 hover:bg-red-800' : 'bg-amber-700 hover:bg-amber-800')}
            disabled={busy || (!office.enabled && (!list.length || wrong.length > 0))}
            onClick={() => void save(!office.enabled, office.enabled ? 'The Daily Email Is Off.' : 'The Daily Email Is On.')}
          >
            {office.enabled ? 'Turn Off' : 'Turn On'}
          </Button>
          {wrong.length ? <p role="alert" className="basis-full text-xs text-red-700">Not an Email Address: {wrong.join(', ')}</p> : null}
        </div>
      ) : (
        <p className="break-words text-xs text-stone-600">Sent to: {office.emails || '—'}</p>
      )}
    </section>
  )
}
