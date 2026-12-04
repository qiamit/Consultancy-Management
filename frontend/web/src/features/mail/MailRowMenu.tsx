import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Flag, Forward, Inbox, Mail, MailOpen, Reply, ReplyAll, ShieldAlert, Trash2, type LucideIcon } from 'lucide-react'
import type { MailFolder, MailRole, MailSummary } from './mailApi'
import { folderLabel } from './mailFormat'
import type { ReaderAction } from './MailMessageView'

export type RowAction = ReaderAction | 'read'

const ITEM_PX = 32
const WIDTH_PX = 232

/**
 * The right-click menu of a mail in the list (owner, 4 Dec 2026: the same quick choices Apple Mail gives):
 * reply, mark, flag, archive, junk, trash, and move to another mailbox.
 */
export function MailRowMenu({
  at,
  row,
  folderRole,
  folderPath,
  folders,
  onAction,
  onMove,
  onClose,
}: {
  at: { x: number; y: number }
  row: MailSummary
  folderRole: MailRole | ''
  folderPath: string
  folders: MailFolder[]
  onAction: (action: RowAction) => void
  onMove: (folder: MailFolder) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const away = (event: Event) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', away, true)
    document.addEventListener('wheel', away, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    ref.current?.querySelector<HTMLElement>('button')?.focus()
    return () => {
      document.removeEventListener('mousedown', away, true)
      document.removeEventListener('wheel', away, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const actions: Array<{ action: RowAction; label: string; icon: LucideIcon; danger?: boolean } | null> = [
    { action: 'reply', label: 'Reply', icon: Reply },
    { action: 'replyAll', label: 'Reply All', icon: ReplyAll },
    { action: 'forward', label: 'Forward', icon: Forward },
    null,
    row.seen ? { action: 'unread', label: 'Mark as Unread', icon: Mail } : { action: 'read', label: 'Mark as Read', icon: MailOpen },
    { action: 'flag', label: row.flagged ? 'Remove Flag' : 'Flag', icon: Flag },
    null,
    folderRole === 'archive' ? null : { action: 'archive', label: 'Archive', icon: Archive },
    folderRole === 'junk' ? { action: 'notJunk', label: 'Not Junk (Move to Inbox)', icon: Inbox } : folderRole === 'sent' ? null : { action: 'junk', label: 'Move to Junk', icon: ShieldAlert },
    { action: 'trash', label: folderRole === 'trash' || folderRole === 'junk' ? 'Delete for Good' : 'Move to Trash', icon: Trash2, danger: true },
  ]
  // Junk and Trash have their own lines above.
  const targets = folders.filter((f) => f.path !== folderPath && !['drafts', 'junk', 'trash'].includes(f.role))

  // Kept inside the window: the list scrolls when the mailbox has many folders.
  const wanted = (actions.length + 1 + targets.length) * ITEM_PX
  const height = Math.min(wanted, window.innerHeight - 16)
  const left = Math.max(8, Math.min(at.x, window.innerWidth - WIDTH_PX - 8))
  const top = Math.max(8, Math.min(at.y, window.innerHeight - height - 8))
  const item = 'flex h-8 w-full items-center gap-2 px-3 text-left text-sm text-foreground hover:bg-stone-100 focus:bg-stone-100 focus:outline-none'

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="Mail Actions"
      className="fixed z-[80] overflow-y-auto rounded-lg border border-stone-200 bg-card py-1 shadow-xl"
      style={{ left, top, width: WIDTH_PX, maxHeight: height }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {actions.map((entry, index) =>
        entry ? (
          <button
            key={entry.action}
            type="button"
            role="menuitem"
            className={entry.danger ? `${item} text-red-700` : item}
            onClick={() => {
              onClose()
              onAction(entry.action)
            }}
          >
            <entry.icon size={15} className="shrink-0" aria-hidden /> {entry.label}
          </button>
        ) : index === 3 || index === 6 ? (
          <div key={`sep-${index}`} className="my-1 border-t border-stone-200" />
        ) : null,
      )}
      {targets.length ? (
        <>
          <div className="my-1 border-t border-stone-200" />
          <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Move to</p>
          {targets.map((f) => (
            <button
              key={f.path}
              type="button"
              role="menuitem"
              data-keep-case={f.role ? undefined : true}
              className={item}
              style={{ paddingLeft: `${0.75 + f.depth * 0.9}rem` }}
              onClick={() => {
                onClose()
                onMove(f)
              }}
            >
              <span className="truncate">{folderLabel(f)}</span>
            </button>
          ))}
        </>
      ) : null}
    </div>,
    document.body,
  )
}
