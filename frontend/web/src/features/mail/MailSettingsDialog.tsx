import { useState } from 'react'
import { CheckCircle2, Loader2, Unplug } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { cn } from '@/lib/utils'
import { disconnectMailAccount, fetchFolders, saveMailAccount, type MailAccount } from './mailApi'
import { EMAIL_PATTERN } from './mailFormat'

const field =
  'h-9 w-full rounded-md border border-stone-300 bg-background px-2.5 text-sm text-foreground outline-none focus:border-amber-600 focus:ring-1 focus:ring-amber-600'
const label = 'text-xs font-medium text-muted-foreground'

/**
 * The mailbox this Email Assistant works on (moved here from QE Assistant → Connectors, owner 4 Dec 2026).
 * The App Password is typed here only; it is stored encrypted and never shown again.
 */
export function MailSettingsDialog({
  account,
  onClose,
  onSaved,
}: {
  account: MailAccount | null
  onClose: () => void
  /** Saved and the mailbox answered, or the mailbox was disconnected. */
  onSaved: () => void
}) {
  const connected = Boolean(account?.password_set)
  const [form, setForm] = useState({
    email: account?.email ?? '',
    username: account?.username ?? '',
    imap_host: account?.imap_host || 'imap.zoho.in',
    imap_port: account?.imap_port || 993,
    smtp_host: account?.smtp_host || 'smtp.zoho.in',
    smtp_port: account?.smtp_port || 465,
    enabled: account?.enabled ?? true,
    display_name: account?.display_name ?? '',
    signature: account?.signature ?? '',
  })
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'save' | 'disconnect' | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirm, confirmDialog] = useConfirmDialog({ layer: 'top' })

  const save = async () => {
    const email = form.email.trim()
    if (!EMAIL_PATTERN.test(email)) {
      setStatus({ ok: false, text: 'Enter the Mailbox Email Address.' })
      return
    }
    if (!connected && !password) {
      setStatus({ ok: false, text: 'Enter the App Password of the Mailbox.' })
      return
    }
    setBusy('save')
    setStatus(null)
    try {
      await saveMailAccount(
        account,
        {
          email,
          username: form.username.trim() || email,
          imap_host: form.imap_host.trim(),
          imap_port: Number(form.imap_port) || 993,
          smtp_host: form.smtp_host.trim(),
          smtp_port: Number(form.smtp_port) || 465,
          enabled: form.enabled,
          display_name: form.display_name.trim() || null,
          signature: form.signature.trim() ? form.signature.replace(/\s+$/, '') : null,
        },
        password,
      )
      setPassword('')
      if (form.enabled) await fetchFolders()
      onSaved()
      onClose()
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : 'Could Not Connect.' })
    } finally {
      setBusy(null)
    }
  }

  const disconnect = async () => {
    if (!account) return
    const ok = await confirm(`Disconnect ${account.email}? The mails stay safe in the mailbox itself; only this app stops showing them.`, {
      title: 'Disconnect Mailbox',
      confirmLabel: 'Disconnect',
    })
    if (!ok) return
    setBusy('disconnect')
    try {
      await disconnectMailAccount(account.id)
      onSaved()
      onClose()
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : 'Could Not Disconnect.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && busy === null && onClose()}>
      <DialogContent aria-describedby={undefined} persistOnFocusLoss className="flex max-h-[92dvh] w-[min(34rem,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden bg-card p-0">
        <div className="shrink-0 border-b border-stone-200 bg-stone-50 px-4 py-3 pr-12">
          <DialogTitle className="text-base font-semibold text-foreground">Mail Account</DialogTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {connected ? `Connected: ${account?.email}` : 'Connect the Mailbox This Email Assistant Reads and Sends From.'}
          </p>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {account?.last_error ? <p className="rounded-md border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{account.last_error}</p> : null}
          <div className="grid grid-cols-2 gap-2.5">
            <label className="col-span-2 space-y-1">
              <span className={label}>Email Address</span>
              <input className={field} value={form.email} placeholder="info@yourcompany.in" autoComplete="off" onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="space-y-1">
              <span className={label}>User Name</span>
              <input className={field} value={form.username} placeholder="Same as Email" autoComplete="off" onChange={(e) => setForm({ ...form, username: e.target.value })} />
            </label>
            <label className="space-y-1">
              <span className={label}>App Password {connected ? '(Saved)' : ''}</span>
              <input
                className={field}
                type="password"
                autoComplete="new-password"
                value={password}
                placeholder={connected ? 'Leave Blank to Keep' : 'App Password'}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className={label}>Incoming Mail Server (IMAP)</span>
              <input className={field} value={form.imap_host} onChange={(e) => setForm({ ...form, imap_host: e.target.value })} />
            </label>
            <label className="space-y-1">
              <span className={label}>Port</span>
              <input className={field} inputMode="numeric" value={form.imap_port} onChange={(e) => setForm({ ...form, imap_port: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
            </label>
            <label className="space-y-1">
              <span className={label}>Outgoing Mail Server (SMTP)</span>
              <input className={field} value={form.smtp_host} onChange={(e) => setForm({ ...form, smtp_host: e.target.value })} />
            </label>
            <label className="space-y-1">
              <span className={label}>Port</span>
              <input className={field} inputMode="numeric" value={form.smtp_port} onChange={(e) => setForm({ ...form, smtp_port: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
            </label>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            In Zoho Mail: Settings → Mail Accounts → IMAP Access On; then Zoho Accounts → Security → App Passwords → Generate. The Password Is Stored Encrypted and Never
            Shown Again.
          </p>

          <div className="space-y-2.5 border-t border-stone-200 pt-3">
            <label className="block space-y-1">
              <span className={label}>Your Name on Sent Mail</span>
              <input className={field} value={form.display_name} maxLength={120} placeholder="Quality Engineering" onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
            </label>
            <label className="block space-y-1">
              <span className={label}>Signature (Added to Every New Mail)</span>
              <textarea
                className={cn(field, 'h-24 resize-none py-2 leading-snug')}
                value={form.signature}
                maxLength={4000}
                placeholder={'Regards,\nYour Name\nCompany · Phone'}
                onChange={(e) => setForm({ ...form, signature: e.target.value })}
              />
            </label>
            <label className="flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
              Mailbox Switched On
            </label>
          </div>
          {status ? <p className={cn('text-xs', status.ok ? 'text-emerald-700' : 'text-red-700')}>{status.text}</p> : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-2.5">
          {connected ? (
            <button
              type="button"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-stone-300 bg-background px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              disabled={busy !== null}
              onClick={() => void disconnect()}
            >
              {busy === 'disconnect' ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Unplug size={14} aria-hidden />} Disconnect
            </button>
          ) : null}
          <button
            type="button"
            className="ml-auto inline-flex h-9 items-center rounded-md border border-stone-300 bg-background px-3 text-sm font-medium text-foreground hover:bg-stone-100 disabled:opacity-50"
            disabled={busy !== null}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-amber-600 px-3.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            disabled={busy !== null}
            onClick={() => void save()}
          >
            {busy === 'save' ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CheckCircle2 size={14} aria-hidden />} {connected ? 'Save' : 'Connect'}
          </button>
        </div>
        {confirmDialog}
      </DialogContent>
    </Dialog>
  )
}
