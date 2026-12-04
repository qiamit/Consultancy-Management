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
  group,
  folderRole,
  folderPath,
  folders,
  onAction,
  onMove,
  onClose,
}: {
  at: { x: number; y: number }
  row: MailSummary
  /** Several chosen mails the menu is for (then there is no reply or forward). */
  group?: MailSummary[]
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

  type Entry = { action: RowAction; label: string; icon: LucideIcon; danger?: boolean }
  const many = Boolean(group && group.length > 1)
  const seen = group ? group.every((m) => m.seen) : row.seen
  const flagged = group ? group.every((m) => m.flagged) : row.flagged
  const replies: Entry[] = many
    ? []
    : [
        { action: 'reply', label: 'Reply', icon: Reply },
        { action: 'replyAll', label: 'Reply All', icon: ReplyAll },
        { action: 'forward', label: 'Forward', icon: Forward },
      ]
  const marks: Entry[] = [
    seen ? { action: 'unread', label: 'Mark as Unread', icon: Mail } : { action: 'read', label: 'Mark as Read', icon: MailOpen },
    { action: 'flag', label: flagged ? 'Remove Flag' : 'Flag', icon: Flag },
  ]
  const places: Entry[] = []
  if (folderRole !== 'archive') places.push({ action: 'archive', label: 'Archive', icon: Archive })
  if (folderRole === 'junk') places.push({ action: 'notJunk', label: 'Not Junk (Move to Inbox)', icon: Inbox })
  else if (folderRole !== 'sent') places.push({ action: 'junk', label: 'Move to Junk', icon: ShieldAlert })
  places.push({ action: 'trash', label: folderRole === 'trash' || folderRole === 'junk' ? 'Delete for Good' : 'Move to Trash', icon: Trash2, danger: true })
  // Groups of lines, with a rule between them.
  const groups = [replies, marks, places].filter((entries) => entries.length)
  const lines = groups.reduce((sum, entries) => sum + entries.length, 0) + (many ? 1 : 0)
  // Junk and Trash have their own lines above.
  const targets = folders.filter((f) => f.path !== folderPath && !['drafts', 'junk', 'trash'].includes(f.role))

  // Kept inside the window: the list scrolls when the mailbox has many folders.
  const wanted = (lines + groups.length + 1 + targets.length) * ITEM_PX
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
      {many && group ? <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{group.length} Mails</p> : null}
      {groups.map((entries, index) => (
        <div key={entries[0].action} className={index ? 'mt-1 border-t border-stone-200 pt-1' : undefined}>
          {entries.map((entry) => (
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
          ))}
        </div>
      ))}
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
