import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { fetchRenewalReminderPlan } from './renewalRemindersApi'

/**
 * A line on the License Renewals screen when automatic reminders are ON in the app but the server's
 * RENEWAL_REMINDERS_DISABLED switch stops them, so nobody assumes clients are being reminded.
 * `refreshKey` changes when the reminders window closes (the setting may have been changed there).
 */
export function RenewalServerSwitchNotice({ onOpenDetails, refreshKey }: { onOpenDetails: () => void; refreshKey: unknown }) {
  const [blocked, setBlocked] = useState(false)

  useEffect(() => {
    let active = true
    fetchRenewalReminderPlan()
      .then((plan) => {
        if (active) setBlocked(plan.schedulerDisabledByServer === true && plan.settings.enabled)
      })
      // No plan (no access, server not reachable): say nothing here; the reminders window shows the error.
      .catch(() => {
        if (active) setBlocked(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  if (!blocked) return null
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <TriangleAlert className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        Automatic renewal reminders are ON in the app but switched OFF on the server, so no reminder email goes out.
      </span>
      <button type="button" className="min-h-8 font-semibold underline underline-offset-2" onClick={onOpenDetails}>
        Details
      </button>
    </div>
  )
}
