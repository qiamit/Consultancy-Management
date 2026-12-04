import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Archive,
  ChevronLeft,
  ChevronUp,
  Download,
  FileText,
  Flag,
  FolderInput,
  Forward,
  Image as ImageIcon,
  Inbox,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { FileViewer } from '@/features/file-view/FileViewPage'
import { cn } from '@/lib/utils'
import { fetchAttachment, fetchMessage, type MailAttachment, type MailFolder, type MailMessage, type MailRole, type MailThreadItem } from './mailApi'
import { addressLine, avatarColour, canPreview, displayName, folderLabel, formatFullDate, formatListDate, formatSize, fullAddress, hasRemoteContent, initials, linkParts, ROLE_LABEL, viewerName } from './mailFormat'
import { MailHtmlFrame } from './MailHtmlFrame'
import { setLoadPictures, useLoadPictures } from './mailPrefs'

export type ReaderAction = 'reply' | 'replyAll' | 'forward' | 'archive' | 'trash' | 'junk' | 'notJunk' | 'flag' | 'unread'

const smallBtn = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 hover:text-foreground'

const iconBtn =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 hover:text-foreground disabled:opacity-35 disabled:hover:bg-transparent'

function AttachmentChip({ message, attachment }: { message: MailMessage; attachment: MailAttachment }) {
  const [busy, setBusy] = useState(false)
  // PDFs and pictures open here, over the mail; the file is only in this screen's memory.
  const [viewing, setViewing] = useState<string | null>(null)
  const previewable = canPreview(attachment.contentType)
  const Icon = /^image\//i.test(attachment.contentType) ? ImageIcon : /pdf/i.test(attachment.contentType) ? FileText : Paperclip

  const closeViewer = () => {
    if (viewing) URL.revokeObjectURL(viewing)
    setViewing(null)
  }

  const open = async (mode: 'view' | 'download') => {
    if (busy) return
    setBusy(true)
    try {
      const blob = await fetchAttachment(message.folder, message.uid, attachment)
      const url = URL.createObjectURL(blob)
      if (mode === 'view') {
        setViewing(url)
        return
      }
      const a = document.createElement('a')
      a.href = url
      a.download = attachment.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could Not Open the Attachment.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span data-keep-case className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-stone-200 bg-stone-50 text-xs text-foreground">
      <button
        type="button"
        className="inline-flex min-w-0 items-center gap-1.5 px-2 py-1.5 hover:bg-stone-100 disabled:opacity-60"
        title={previewable ? `View ${attachment.filename}` : `Download ${attachment.filename}`}
        disabled={busy}
        onClick={() => void open(previewable ? 'view' : 'download')}
      >
        {busy ? <Loader2 size={14} className="shrink-0 animate-spin text-muted-foreground" aria-hidden /> : <Icon size={14} className="shrink-0 text-amber-700" aria-hidden />}
        <span className="truncate font-medium">{attachment.filename}</span>
        <span className="shrink-0 text-muted-foreground">{formatSize(attachment.size)}</span>
      </button>
      <button
        type="button"
        className="inline-flex shrink-0 items-center border-l border-stone-200 px-2 text-stone-600 hover:bg-stone-100 hover:text-foreground disabled:opacity-60"
        title={`Download ${attachment.filename}`}
        aria-label={`Download ${attachment.filename}`}
        disabled={busy}
        onClick={() => void open('download')}
      >
        <Download size={14} aria-hidden />
      </button>
      {viewing ? (
        <Dialog open onOpenChange={(next) => !next && closeViewer()}>
          <DialogContent aria-describedby={undefined} showCloseButton={false} className="h-[92dvh] w-[min(64rem,calc(100vw-1.5rem))] max-w-none gap-0 overflow-hidden p-0">
            <DialogTitle className="sr-only">{attachment.filename}</DialogTitle>
            <FileViewer url={viewing} name={viewerName(attachment)} className="h-full" onClose={closeViewer} />
          </DialogContent>
        </Dialog>
      ) : null}
    </span>
  )
}

type ReplyMode = 'reply' | 'replyAll' | 'forward'

/** One mail, read: who and when, its files, and its content (the mail's own HTML only inside the safe frame). */
function MailContent({
  mail,
  onComposeTo,
  tools,
}: {
  mail: MailMessage
  onComposeTo: (address: string) => void
  /** Buttons at the right of the sender's line (a conversation's own reply buttons). */
  tools?: React.ReactNode
}) {
  // Pictures from the internet show by themselves unless this browser was told to ask (the list's options).
  const autoPictures = useLoadPictures()
  const [remote, setRemote] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const loadRemote = autoPictures || remote
  const sender = mail.from[0]

  return (
    <>
      <header className="border-b border-stone-200 px-4 py-3">
        <div className="flex items-start gap-3">
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
            style={{ backgroundColor: avatarColour(sender) }}
            aria-hidden
          >
            {initials(sender)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground" title={sender ? fullAddress(sender) : undefined}>
                {displayName(sender)}
              </p>
              <time className="shrink-0 text-xs text-muted-foreground">{formatFullDate(mail.date)}</time>
              {tools}
            </div>
            <p className="break-words text-sm font-medium text-foreground">{mail.subject}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              <span className="mr-1">To:</span>
              <span className="text-foreground/80">{addressLine(mail.to) || '—'}</span>
              {mail.cc.length ? (
                <>
                  <span className="mx-1">Cc:</span>
                  <span className="text-foreground/80">{addressLine(mail.cc)}</span>
                </>
              ) : null}
              <button type="button" className="ml-2 text-amber-700 hover:underline" onClick={() => setShowDetails((v) => !v)}>
                {showDetails ? 'Hide Details' : 'Details'}
              </button>
            </p>
            {showDetails ? (
              <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs text-foreground/80">
                <dt className="text-muted-foreground">From:</dt>
                <dd className="break-all">{mail.from.map(fullAddress).join(', ') || '—'}</dd>
                <dt className="text-muted-foreground">To:</dt>
                <dd className="break-all">{mail.to.map(fullAddress).join(', ') || '—'}</dd>
                {mail.cc.length ? (
                  <>
                    <dt className="text-muted-foreground">Cc:</dt>
                    <dd className="break-all">{mail.cc.map(fullAddress).join(', ')}</dd>
                  </>
                ) : null}
                {mail.bcc.length ? (
                  <>
                    <dt className="text-muted-foreground">Bcc:</dt>
                    <dd className="break-all">{mail.bcc.map(fullAddress).join(', ')}</dd>
                  </>
                ) : null}
                {mail.replyTo.length ? (
                  <>
                    <dt className="text-muted-foreground">Reply-To:</dt>
                    <dd className="break-all">{mail.replyTo.map(fullAddress).join(', ')}</dd>
                  </>
                ) : null}
              </dl>
            ) : null}
          </div>
        </div>
        {mail.attachments.length ? (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {mail.attachments.map((a) => (
              <AttachmentChip key={a.index} message={mail} attachment={a} />
            ))}
          </div>
        ) : null}
      </header>

      {mail.html && !loadRemote && hasRemoteContent(mail.html) ? (
        <div className="flex items-center gap-3 border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">Pictures From the Internet Are Not Shown.</span>
          <button type="button" className="shrink-0 font-medium text-amber-700 hover:underline" onClick={() => setRemote(true)}>
            Load Pictures
          </button>
          <button type="button" className="shrink-0 font-medium text-amber-700 hover:underline" onClick={() => setLoadPictures(true)}>
            Always Load
          </button>
        </div>
      ) : null}
      {mail.htmlDropped ? (
        <p className="border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-xs text-muted-foreground">This Mail Is Very Large; Its Plain Text Is Shown.</p>
      ) : null}

      {mail.html ? (
        <MailHtmlFrame html={mail.html} loadRemote={loadRemote} onMailto={onComposeTo} />
      ) : (
        <div className="whitespace-pre-wrap break-words px-4 py-3.5 text-sm leading-relaxed text-foreground">
          {linkParts(mail.text || '').map((part, index) =>
            part.href ? (
              <a
                key={index}
                href={part.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-amber-700 underline"
                onClick={(e) => {
                  if (!part.href?.startsWith('mailto:')) return
                  e.preventDefault()
                  onComposeTo(part.text)
                }}
              >
                {part.text}
              </a>
            ) : (
              part.text
            ),
          )}
          {!mail.text ? <span className="text-muted-foreground">This Mail Has No Text.</span> : null}
        </div>
      )}
    </>
  )
}

/**
 * One mail of a conversation. The mail opened from the list is always shown in full; the others are one line each
 * until they are clicked, and are only then asked from the mailbox.
 */
function ConversationCard({
  item,
  opened,
  canEdit,
  onComposeTo,
  onReplyTo,
  onSeen,
}: {
  item: MailThreadItem
  /** Set for the mail that was opened from the list. */
  opened: MailMessage | null
  canEdit: boolean
  onComposeTo: (address: string) => void
  onReplyTo: (mail: MailMessage, mode: ReplyMode) => void
  onSeen: (item: MailThreadItem) => void
}) {
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState<MailMessage | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [failure, setFailure] = useState('')
  const mail = opened ?? loaded
  const shown = Boolean(opened) || open

  const expand = async () => {
    setOpen(true)
    if (mail || state === 'loading') return
    setState('loading')
    try {
      const found = await fetchMessage(item.folder, item.uid)
      setLoaded(found)
      setState('idle')
      if (!item.seen) onSeen(item)
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Could Not Open the Mail.')
      setState('error')
    }
  }

  if (!shown || !mail) {
    const fromMe = item.folderRole === 'sent'
    return (
      <div className="border-b border-stone-200">
        <button type="button" data-keep-case className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-stone-50" onClick={() => void expand()}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white" style={{ backgroundColor: avatarColour(item.from) }} aria-hidden>
            {initials(item.from)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className={cn('min-w-0 truncate text-sm', item.seen ? 'font-medium' : 'font-bold')}>{displayName(item.from)}</span>
              {fromMe ? <span className="shrink-0 rounded bg-stone-100 px-1.5 text-[10px] font-medium text-muted-foreground">{ROLE_LABEL.sent}</span> : null}
              {item.hasAttachments ? <Paperclip size={12} className="shrink-0 text-muted-foreground" aria-label="Has Attachments" /> : null}
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatListDate(item.date)}</span>
            </span>
            <span className="block truncate text-[13px] text-muted-foreground">{state === 'error' ? failure : item.preview || ' '}</span>
          </span>
          {state === 'loading' ? <Loader2 size={15} className="shrink-0 animate-spin text-muted-foreground" aria-hidden /> : null}
        </button>
      </div>
    )
  }

  const tools = (
    <span className="flex shrink-0 items-center">
      {canEdit ? (
        <>
          <button type="button" className={smallBtn} title="Reply to This Mail" aria-label="Reply to This Mail" onClick={() => onReplyTo(mail, 'reply')}>
            <Reply size={15} aria-hidden />
          </button>
          <button type="button" className={smallBtn} title="Reply All to This Mail" aria-label="Reply All to This Mail" onClick={() => onReplyTo(mail, 'replyAll')}>
            <ReplyAll size={15} aria-hidden />
          </button>
          <button type="button" className={smallBtn} title="Forward This Mail" aria-label="Forward This Mail" onClick={() => onReplyTo(mail, 'forward')}>
            <Forward size={15} aria-hidden />
          </button>
        </>
      ) : null}
      {opened ? null : (
        <button type="button" className={smallBtn} title="Collapse" aria-label="Collapse" onClick={() => setOpen(false)}>
          <ChevronUp size={15} aria-hidden />
        </button>
      )}
    </span>
  )

  return (
    <article data-opened={opened ? 'true' : undefined} className={cn('border-b-4 border-stone-100', opened && 'border-l-2 border-l-amber-500')}>
      <MailContent mail={mail} onComposeTo={onComposeTo} tools={tools} />
    </article>
  )
}

export function MailMessageView({
  message,
  thread,
  loading,
  error,
  folderRole,
  folders,
  canEdit,
  showBack,
  onBack,
  onAction,
  onMove,
  onComposeTo,
  onReplyTo,
  onThreadSeen,
}: {
  message: MailMessage | null
  /** The conversation the open mail belongs to, oldest first; empty or one mail when it stands alone. */
  thread: MailThreadItem[]
  loading: boolean
  error: string
  folderRole: MailRole | ''
  folders: MailFolder[]
  /** False for View access: the mail can be read, nothing can be changed or sent. */
  canEdit: boolean
  showBack: boolean
  onBack: () => void
  onAction: (action: ReaderAction) => void
  onMove: (folder: MailFolder) => void
  onComposeTo: (address: string) => void
  onReplyTo: (mail: MailMessage, mode: ReplyMode) => void
  onThreadSeen: (item: MailThreadItem) => void
}) {
  const has = Boolean(message)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const key = message ? `${message.folder}|${message.uid}` : ''
  // Newest on top, as Apple Mail shows a conversation.
  const chain = useMemo(() => {
    if (!message || thread.length < 2 || !thread.some((t) => t.folder === message.folder && t.uid === message.uid)) return []
    return [...thread].reverse()
  }, [message, thread])

  // The chain arrives a moment after the mail itself; the mail that was opened stays in view.
  useEffect(() => {
    if (chain.length < 2) return
    scrollRef.current?.querySelector('[data-opened="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [key, chain.length])

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card" aria-label="Message">
      <div className="flex h-12 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-stone-200 px-2">
        {showBack ? (
          <button type="button" className={cn(iconBtn, 'w-auto gap-0.5 px-1.5 text-amber-700')} onClick={onBack}>
            <ChevronLeft size={18} aria-hidden /> <span className="text-sm">Back</span>
          </button>
        ) : null}
        {canEdit ? (
          <>
            <button type="button" className={iconBtn} title="Archive" aria-label="Archive" disabled={!has || folderRole === 'archive' || folderRole === 'drafts'} onClick={() => onAction('archive')}>
              <Archive size={17} aria-hidden />
            </button>
            <button type="button" className={iconBtn} title={folderRole === 'trash' || folderRole === 'junk' ? 'Delete for Good' : 'Move to Trash'} aria-label="Delete" disabled={!has} onClick={() => onAction('trash')}>
              <Trash2 size={17} aria-hidden />
            </button>
            {folderRole === 'junk' ? (
              <button type="button" className={iconBtn} title="Not Junk (Move to Inbox)" aria-label="Not Junk" disabled={!has} onClick={() => onAction('notJunk')}>
                <Inbox size={17} aria-hidden />
              </button>
            ) : (
              <button type="button" className={iconBtn} title="Move to Junk" aria-label="Move to Junk" disabled={!has || folderRole === 'drafts' || folderRole === 'sent'} onClick={() => onAction('junk')}>
                <ShieldAlert size={17} aria-hidden />
              </button>
            )}
            <span className="mx-1 h-5 w-px shrink-0 bg-stone-200" aria-hidden />
            <button type="button" className={iconBtn} title="Reply" aria-label="Reply" disabled={!has} onClick={() => onAction('reply')}>
              <Reply size={17} aria-hidden />
            </button>
            <button type="button" className={iconBtn} title="Reply All" aria-label="Reply All" disabled={!has} onClick={() => onAction('replyAll')}>
              <ReplyAll size={17} aria-hidden />
            </button>
            <button type="button" className={iconBtn} title="Forward" aria-label="Forward" disabled={!has} onClick={() => onAction('forward')}>
              <Forward size={17} aria-hidden />
            </button>
            <span className="mx-1 h-5 w-px shrink-0 bg-stone-200" aria-hidden />
            <button type="button" className={iconBtn} title={message?.flagged ? 'Remove Flag' : 'Flag'} aria-label="Flag" disabled={!has} onClick={() => onAction('flag')}>
              <Flag size={17} className={message?.flagged ? 'fill-orange-500 text-orange-500' : undefined} aria-hidden />
            </button>
            <button type="button" className={iconBtn} title="Mark as Unread" aria-label="Mark as Unread" disabled={!has} onClick={() => onAction('unread')}>
              <Mail size={17} aria-hidden />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={iconBtn} title="Move to Mailbox" aria-label="Move to Mailbox" disabled={!has}>
                  <FolderInput size={17} aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
                <DropdownMenuLabel>Move to</DropdownMenuLabel>
                {folders
                  .filter((f) => f.path !== message?.folder && f.role !== 'drafts')
                  .map((f) => (
                    <DropdownMenuItem key={f.path} onSelect={() => onMove(f)} style={{ paddingLeft: `${0.5 + f.depth * 0.9}rem` }}>
                      {folderLabel(f)}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <span className="px-2 text-xs font-medium text-muted-foreground">View Only</span>
        )}
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <Loader2 size={16} className="mr-2 animate-spin" aria-hidden /> Opening…
        </div>
      ) : error ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-red-700">{error}</div>
      ) : !message ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
          <MailOpen size={44} strokeWidth={1.2} aria-hidden />
          <p className="text-lg font-medium">No Message Selected</p>
        </div>
      ) : (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {chain.length ? (
            <>
              <div className="flex items-baseline gap-2 border-b border-stone-200 bg-stone-50 px-4 py-2">
                <p className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{message.subject}</p>
                <p className="shrink-0 text-xs text-muted-foreground">{chain.length} Messages</p>
              </div>
              {chain.map((item) => {
                const opened = item.folder === message.folder && item.uid === message.uid
                return (
                  <ConversationCard
                    key={`${item.folder}|${item.uid}`}
                    item={item}
                    opened={opened ? message : null}
                    canEdit={canEdit}
                    onComposeTo={onComposeTo}
                    onReplyTo={onReplyTo}
                    onSeen={onThreadSeen}
                  />
                )
              })}
            </>
          ) : (
            <MailContent key={key} mail={message} onComposeTo={onComposeTo} />
          )}
        </div>
      )}
    </section>
  )
}
