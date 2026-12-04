import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Mail } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useModuleAccessOptional } from '@/features/settings/module-access/ModuleAccessProvider'
import { cn } from '@/lib/utils'
import { fetchMessages, fetchUnread } from './mailApi'
import { displayName } from './mailFormat'
import { getMailUnread, setMailUnread, useMailUnread } from './mailUnreadStore'

const POLL_MS = 2 * 60 * 1000
const TOAST_MS = 8000

/**
 * The header's Email Assistant button (owner, 4 Dec 2026): mail has its own place, apart from QE Assistant.
 * The badge is the INBOX's unread count, straight from the mailbox; a new mail also shows as a short popup.
 * It shows for whoever the admin gave Email Assistant to in Settings → Module Access (an admin always has it).
 */
export function MailHeaderButton({ variant, className }: { variant: 'default' | 'icon'; className?: string }) {
  const moduleAccess = useModuleAccessOptional()
  const allowed = Boolean(moduleAccess && !moduleAccess.loading && moduleAccess.canAccessPath('/mail'))
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const onMail = pathname === '/mail' || pathname.startsWith('/mail/')
  const unread = useMailUnread()
  const navigateRef = useRef(navigate)
  useEffect(() => {
    navigateRef.current = navigate
  }, [navigate])

  useEffect(() => {
    // The mail screen keeps the count itself while it is open.
    if (!allowed || onMail) return
    let stopped = false
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      const before = getMailUnread()
      try {
        const { unread: now } = await fetchUnread()
        if (stopped) return
        setMailUnread(now)
        if (before === null || now <= before) return
        const open = { label: 'Open', onClick: () => navigateRef.current('/mail') }
        const fresh = now - before
        if (fresh > 1) {
          toast(`${fresh} New Emails`, { id: 'mail-new', description: 'Email Assistant', action: open, duration: TOAST_MS })
          return
        }
        const { messages } = await fetchMessages({ folder: 'INBOX', filter: 'unread', limit: 1 }).catch(() => ({ messages: [] }))
        if (stopped) return
        const latest = messages[0]
        toast(latest ? `New Email: ${latest.subject}` : 'New Email', {
          id: 'mail-new',
          description: latest ? displayName(latest.from) : 'Email Assistant',
          action: open,
          duration: TOAST_MS,
        })
      } catch {
        // No mailbox connected yet, or the mailbox did not answer: no badge.
        if (!stopped) setMailUnread(null)
      }
    }
    void check()
    const timer = window.setInterval(() => void check(), POLL_MS)
    const onVisible = () => void check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [allowed, onMail])

  if (!allowed) return null
  const count = unread && unread > 0 ? (unread > 999 ? '999+' : String(unread)) : ''
  const label = `Email Assistant${count ? ` (${count} Unread)` : ''}`

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn(
        'relative gap-1.5 rounded-none border border-amber-500/40 bg-stone-800/80 text-amber-100 shadow-none hover:bg-amber-500/20 hover:text-amber-50',
        onMail && 'bg-amber-500/25',
        className,
      )}
      title={label}
      aria-label={label}
      aria-current={onMail ? 'page' : undefined}
      onClick={() => navigate('/mail')}
    >
      <Mail size={variant === 'icon' ? 14 : 16} className={variant === 'icon' ? 'text-current' : 'text-amber-300'} aria-hidden />
      {variant === 'icon' ? null : <span className="hidden lg:inline">Email Assistant</span>}
      {count ? (
        <span
          className={cn(
            'inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white',
            variant === 'icon' && 'absolute -right-1 -top-1 px-0.5 text-[9px]',
          )}
          aria-hidden
        >
          {count}
        </span>
      ) : null}
    </Button>
  )
}
