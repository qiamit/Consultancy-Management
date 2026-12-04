import { useState } from 'react'
import { toast } from 'sonner'
import {
  Archive,
  ChevronLeft,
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
import { fetchAttachment, type MailAttachment, type MailFolder, type MailMessage, type MailRole } from './mailApi'
import { addressLine, avatarColour, canPreview, displayName, folderLabel, formatFullDate, formatSize, fullAddress, hasRemoteContent, initials, linkParts, viewerName } from './mailFormat'
import { MailHtmlFrame } from './MailHtmlFrame'

export type ReaderAction = 'reply' | 'replyAll' | 'forward' | 'archive' | 'trash' | 'junk' | 'notJunk' | 'flag' | 'unread'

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

export function MailMessageView({
  message,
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
}: {
  message: MailMessage | null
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
}) {
  // Pictures from the internet are asked for mail by mail.
  const [remoteFor, setRemoteFor] = useState<string | null>(null)
  const [showDetails, setShowDetails] = useState(false)
  const key = message ? `${message.folder}|${message.uid}` : ''
  const loadRemote = remoteFor === key
  const has = Boolean(message)
  const sender = message?.from[0]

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
        <div className="min-h-0 flex-1 overflow-y-auto">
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
                <div className="flex items-baseline gap-2">
                  <p className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground" title={sender ? fullAddress(sender) : undefined}>
                    {displayName(sender)}
                  </p>
                  <time className="shrink-0 text-xs text-muted-foreground">{formatFullDate(message.date)}</time>
                </div>
                <p className="break-words text-sm font-medium text-foreground">{message.subject}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <span className="mr-1">To:</span>
                  <span className="text-foreground/80">{addressLine(message.to) || '—'}</span>
                  {message.cc.length ? (
                    <>
                      <span className="mx-1">Cc:</span>
                      <span className="text-foreground/80">{addressLine(message.cc)}</span>
                    </>
                  ) : null}
                  <button type="button" className="ml-2 text-amber-700 hover:underline" onClick={() => setShowDetails((v) => !v)}>
                    {showDetails ? 'Hide Details' : 'Details'}
                  </button>
                </p>
                {showDetails ? (
                  <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs text-foreground/80">
                    <dt className="text-muted-foreground">From:</dt>
                    <dd className="break-all">{message.from.map(fullAddress).join(', ') || '—'}</dd>
                    <dt className="text-muted-foreground">To:</dt>
                    <dd className="break-all">{message.to.map(fullAddress).join(', ') || '—'}</dd>
                    {message.cc.length ? (
                      <>
                        <dt className="text-muted-foreground">Cc:</dt>
                        <dd className="break-all">{message.cc.map(fullAddress).join(', ')}</dd>
                      </>
                    ) : null}
                    {message.bcc.length ? (
                      <>
                        <dt className="text-muted-foreground">Bcc:</dt>
                        <dd className="break-all">{message.bcc.map(fullAddress).join(', ')}</dd>
                      </>
                    ) : null}
                    {message.replyTo.length ? (
                      <>
                        <dt className="text-muted-foreground">Reply-To:</dt>
                        <dd className="break-all">{message.replyTo.map(fullAddress).join(', ')}</dd>
                      </>
                    ) : null}
                  </dl>
                ) : null}
              </div>
            </div>
            {message.attachments.length ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {message.attachments.map((a) => (
                  <AttachmentChip key={a.index} message={message} attachment={a} />
                ))}
              </div>
            ) : null}
          </header>

          {message.html && !loadRemote && hasRemoteContent(message.html) ? (
            <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1">Pictures From the Internet Are Not Shown, to Protect Your Privacy.</span>
              <button type="button" className="shrink-0 font-medium text-amber-700 hover:underline" onClick={() => setRemoteFor(key)}>
                Load Pictures
              </button>
            </div>
          ) : null}
          {message.htmlDropped ? (
            <p className="border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-xs text-muted-foreground">This Mail Is Very Large; Its Plain Text Is Shown.</p>
          ) : null}

          {message.html ? (
            <MailHtmlFrame key={key} html={message.html} loadRemote={loadRemote} onMailto={onComposeTo} />
          ) : (
            <div className="whitespace-pre-wrap break-words px-4 py-3.5 text-sm leading-relaxed text-foreground">
              {linkParts(message.text || '').map((part, index) =>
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
              {!message.text ? <span className="text-muted-foreground">This Mail Has No Text.</span> : null}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
