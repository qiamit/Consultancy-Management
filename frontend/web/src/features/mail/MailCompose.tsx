import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { CornerUpLeft, Forward, Loader2, Paperclip, Send, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { blobToBase64 } from '@/lib/sendAppEmail'
import { cn } from '@/lib/utils'
import { fetchMessage, saveDraft, sendMail, type MailAttachment, type MailDraftInput, type MailMessage, type MailQuoteRef, type MailUpload } from './mailApi'
import { addressLine, addressOf, EMAIL_PATTERN, formatFullDate, formatSize, fullAddress } from './mailFormat'
import { MailHtmlFrame } from './MailHtmlFrame'
import { useLoadPictures } from './mailPrefs'

const MAX_ATTACH_BYTES = 20 * 1024 * 1024
const MAX_ATTACH_FILES = 20
const MAX_SUGGESTIONS = 6

/** What a new message window starts from: blank, a reply / forward of a mail, or a saved draft. */
export type ComposeInit = {
  title: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  text: string
  /** The mail quoted under the message (reply / forward), and one line to describe it. */
  quote?: MailQuoteRef
  quoteLabel?: string
  /** Files already in the mailbox that travel with this message (a forwarded mail's, or the saved draft's own). */
  kept?: { folder: string; uid: number; attachments: MailAttachment[] }
  draftUid?: number
}

const rowLabel = 'w-14 shrink-0 pt-1.5 text-sm text-muted-foreground'
const toolBtn =
  'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-40 disabled:hover:bg-transparent'

function RecipientField({
  label,
  values,
  onChange,
  contacts,
  autoFocus,
  trailing,
}: {
  label: string
  values: string[]
  onChange: (next: string[]) => void
  contacts: string[]
  autoFocus?: boolean
  trailing?: React.ReactNode
}) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const add = (raw: string) => {
    const found = raw.split(/[,;\n]/).map((entry) => addressOf(entry)).filter(Boolean)
    if (!found.length) return
    onChange([...new Set([...values, ...found])])
    setText('')
  }

  const suggestions = useMemo(() => {
    const needle = text.trim().toLowerCase()
    if (needle.length < 2) return []
    return contacts.filter((c) => c.toLowerCase().includes(needle) && !values.includes(addressOf(c))).slice(0, MAX_SUGGESTIONS)
  }, [contacts, text, values])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === 'Enter' || event.key === ',' || event.key === ';' || (event.key === 'Tab' && text.trim())) && text.trim()) {
      event.preventDefault()
      add(text)
    } else if (event.key === 'Backspace' && !text && values.length) {
      onChange(values.slice(0, -1))
    }
  }

  return (
    <div className="relative flex items-start gap-2 border-b border-stone-200 px-4 py-1">
      <span className={rowLabel}>{label}</span>
      <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1 py-0.5" onClick={() => inputRef.current?.focus()}>
        {values.map((value) => (
          <span
            key={value}
            className={cn(
              'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-sm',
              EMAIL_PATTERN.test(value) ? 'bg-amber-100 text-amber-900' : 'bg-red-100 text-red-800',
            )}
            title={EMAIL_PATTERN.test(value) ? value : 'This Does Not Look Like an Email Address'}
          >
            <span className="truncate">{value}</span>
            <button type="button" className="shrink-0 opacity-60 hover:opacity-100" aria-label={`Remove ${value}`} onClick={() => onChange(values.filter((v) => v !== value))}>
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          className="mail-plain-field h-7 min-w-[10rem] flex-1 border-0 bg-transparent p-0 text-sm text-foreground outline-none focus:ring-0"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            const next = e.target.value
            // Pasting several addresses at once.
            if (/[,;\n]/.test(next) && next.trim().length > 1) add(next)
            else setText(next)
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            if (text.trim()) add(text)
          }}
        />
      </div>
      {trailing}
      {focused && suggestions.length ? (
        <ul className="absolute left-[4.5rem] right-4 top-full z-20 max-h-56 overflow-auto rounded-lg border border-stone-200 bg-card py-1 shadow-lg">
          {suggestions.map((contact) => (
            <li key={contact}>
              <button
                type="button"
                className="block w-full truncate px-3 py-1.5 text-left text-sm text-foreground hover:bg-amber-50"
                // Before the field's blur, so the half-typed text is not added as an address.
                onMouseDown={(e) => {
                  e.preventDefault()
                  onChange([...new Set([...values, addressOf(contact)])])
                  setText('')
                }}
              >
                {contact}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function MailCompose({
  init,
  fromLabel,
  contacts,
  onClose,
  onChanged,
}: {
  init: ComposeInit
  fromLabel: string
  /** Addresses seen in the mailbox, offered while typing a recipient. */
  contacts: string[]
  onClose: () => void
  /** A draft was saved or a mail was sent: the lists behind should refresh. */
  onChanged: (what: 'sent' | 'draft') => void
}) {
  const [to, setTo] = useState(init.to)
  const [cc, setCc] = useState(init.cc)
  const [bcc, setBcc] = useState(init.bcc)
  const [showCc, setShowCc] = useState(init.cc.length > 0 || init.bcc.length > 0)
  const [subject, setSubject] = useState(init.subject)
  const [text, setText] = useState(init.text)
  const [uploads, setUploads] = useState<MailUpload[]>([])
  const [keptIndexes, setKeptIndexes] = useState<number[]>(() => init.kept?.attachments.map((a) => a.index) ?? [])
  const [withQuote, setWithQuote] = useState(Boolean(init.quote))
  const [busy, setBusy] = useState<'send' | 'draft' | null>(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  // The mail being answered or forwarded, shown under the message as it will travel with it (owner, 4 Dec 2026:
  // the earlier replies must stay in view while writing). undefined while it loads, null when it could not be read.
  const [original, setOriginal] = useState<MailMessage | null | undefined>(undefined)
  const autoPictures = useLoadPictures()
  const quoteFolder = init.quote?.folder
  const quoteUid = init.quote?.uid
  useEffect(() => {
    if (!quoteFolder || !quoteUid) return
    let cancelled = false
    // Not marked read: looking at it here is not reading it in the mailbox.
    fetchMessage(quoteFolder, quoteUid, false)
      .then((found) => {
        if (!cancelled) setOriginal(found)
      })
      .catch(() => {
        if (!cancelled) setOriginal(null)
      })
    return () => {
      cancelled = true
    }
  }, [quoteFolder, quoteUid])

  const snapshot = JSON.stringify([to, cc, bcc, subject, text, uploads.map((u) => u.filename), keptIndexes, withQuote])
  const [initial] = useState(snapshot)
  const dirty = snapshot !== initial

  const kept = (init.kept?.attachments ?? []).filter((a) => keptIndexes.includes(a.index))
  const attachedBytes = uploads.reduce((sum, u) => sum + u.size, 0) + kept.reduce((sum, a) => sum + a.size, 0)

  const payload = (): MailDraftInput => ({
    to,
    cc,
    bcc,
    subject,
    text,
    attachments: uploads.map(({ filename, contentType, content }) => ({ filename, contentType, content })),
    keep: init.kept && keptIndexes.length ? { folder: init.kept.folder, uid: init.kept.uid, indexes: keptIndexes } : undefined,
    quote: withQuote ? init.quote : undefined,
    draftUid: init.draftUid,
  })

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return
    setError('')
    const next = [...uploads]
    let total = attachedBytes
    for (const file of Array.from(files)) {
      if (next.length + kept.length >= MAX_ATTACH_FILES) {
        setError(`At Most ${MAX_ATTACH_FILES} Attachments.`)
        break
      }
      if (total + file.size > MAX_ATTACH_BYTES) {
        setError('Attachments Can Be 20 MB Together at Most.')
        break
      }
      total += file.size
      next.push({ filename: file.name, contentType: file.type || 'application/octet-stream', content: await blobToBase64(file), size: file.size })
    }
    setUploads(next)
    if (fileRef.current) fileRef.current.value = ''
  }

  const send = async () => {
    const everyone = [...to, ...cc, ...bcc]
    if (!everyone.length) {
      setError('Add at Least One Recipient.')
      return
    }
    const bad = everyone.find((a) => !EMAIL_PATTERN.test(a))
    if (bad) {
      setError(`Check This Email Address: ${bad}`)
      return
    }
    if (!subject.trim() && !text.trim() && !withQuote) {
      setError('Write a Subject or a Message First.')
      return
    }
    setBusy('send')
    setError('')
    try {
      const result = await sendMail(payload())
      toast.success(`Mail Sent to ${result.to.length === 1 ? result.to[0] : `${result.to.length} Recipients`}.`)
      for (const note of result.notes ?? []) toast.warning(note)
      onChanged('sent')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Mail Was Not Sent.')
    } finally {
      setBusy(null)
    }
  }

  const saveAsDraft = async () => {
    setBusy('draft')
    setError('')
    try {
      await saveDraft(payload())
      toast.success('Saved to Drafts.')
      onChanged('draft')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Draft Was Not Saved.')
      setAsking(false)
    } finally {
      setBusy(null)
    }
  }

  const requestClose = () => {
    if (busy) return
    if (dirty) setAsking(true)
    else onClose()
  }

  return (
    <Dialog open onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        persistOnFocusLoss
        onInteractOutside={(e) => e.preventDefault()}
        className="flex h-[min(46rem,92dvh)] w-[min(52rem,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden bg-card p-0"
      >
        <div className="flex shrink-0 items-center gap-1 border-b border-stone-200 bg-stone-50 px-2 py-1.5">
          <button type="button" className={toolBtn} onClick={requestClose} disabled={busy !== null}>
            Cancel
          </button>
          <DialogTitle className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-foreground">{subject.trim() || init.title}</DialogTitle>
          <button type="button" className={toolBtn} title="Attach Files" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
            <Paperclip size={16} aria-hidden /> <span className="hidden sm:inline">Attach</span>
          </button>
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-600 px-3 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            onClick={() => void send()}
            disabled={busy !== null}
          >
            {busy === 'send' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Send size={15} aria-hidden />} Send
          </button>
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
        </div>

        {asking ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-foreground">
            <span className="mr-auto font-medium">Save This Message as a Draft?</span>
            <button type="button" className={toolBtn} onClick={() => setAsking(false)} disabled={busy !== null}>
              Keep Writing
            </button>
            <button type="button" className={cn(toolBtn, 'text-red-700 hover:bg-red-50')} onClick={onClose} disabled={busy !== null}>
              Don't Save
            </button>
            <button
              type="button"
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-600 px-3 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              onClick={() => void saveAsDraft()}
              disabled={busy !== null}
            >
              {busy === 'draft' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Save Draft
            </button>
          </div>
        ) : null}

        {/* What the user typed and file names stay exactly as written (the app otherwise Title-Cases button text). */}
        <div data-keep-case className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <RecipientField
            label="To:"
            values={to}
            onChange={setTo}
            contacts={contacts}
            autoFocus={!init.to.length}
            trailing={
              showCc ? null : (
                <button type="button" className="shrink-0 pt-1.5 text-sm text-amber-700 hover:underline" onClick={() => setShowCc(true)}>
                  Cc/Bcc
                </button>
              )
            }
          />
          {showCc ? (
            <>
              <RecipientField label="Cc:" values={cc} onChange={setCc} contacts={contacts} />
              <RecipientField label="Bcc:" values={bcc} onChange={setBcc} contacts={contacts} />
            </>
          ) : null}
          <div className="flex items-center gap-2 border-b border-stone-200 px-4 py-1">
            <span className={cn(rowLabel, 'pt-0')}>Subject:</span>
            <input
              value={subject}
              aria-label="Subject"
              maxLength={500}
              className="mail-plain-field h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-sm font-medium text-foreground outline-none focus:ring-0"
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2 border-b border-stone-200 px-4 py-1.5 text-sm">
            <span className={cn(rowLabel, 'pt-0')}>From:</span>
            <span className="min-w-0 truncate text-muted-foreground">{fromLabel}</span>
          </div>

          <textarea
            value={text}
            aria-label="Message"
            autoFocus={init.to.length > 0}
            placeholder="Write Your Message…"
            className="mail-plain-field min-h-[12rem] w-full flex-1 resize-none border-0 bg-transparent px-4 py-3 text-sm leading-relaxed text-foreground outline-none focus:ring-0"
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => {
              // A new message or a reply starts at the very top, above the signature.
              if (e.target.value === init.text && !init.draftUid) e.target.setSelectionRange(0, 0)
            }}
          />

          {kept.length || uploads.length ? (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-stone-200 px-4 py-2">
              {kept.map((a) => (
                <span key={`kept-${a.index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-foreground">
                  <Paperclip size={12} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{a.filename}</span>
                  <span className="shrink-0 text-muted-foreground">{formatSize(a.size)}</span>
                  <button type="button" className="shrink-0 text-muted-foreground hover:text-red-700" aria-label={`Remove ${a.filename}`} onClick={() => setKeptIndexes((list) => list.filter((i) => i !== a.index))}>
                    <X size={12} />
                  </button>
                </span>
              ))}
              {uploads.map((u, index) => (
                <span key={`up-${index}-${u.filename}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-foreground">
                  <Paperclip size={12} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{u.filename}</span>
                  <span className="shrink-0 text-muted-foreground">{formatSize(u.size)}</span>
                  <button type="button" className="shrink-0 text-muted-foreground hover:text-red-700" aria-label={`Remove ${u.filename}`} onClick={() => setUploads((list) => list.filter((_, i) => i !== index))}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {init.quote ? (
            <div className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-2 text-xs text-muted-foreground">
              {init.quote.mode === 'forward' ? <Forward size={14} className="shrink-0" aria-hidden /> : <CornerUpLeft size={14} className="shrink-0" aria-hidden />}
              {withQuote ? (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    {init.quote.mode === 'forward' ? 'The Forwarded Mail Is Added Below Your Message: ' : 'The Original Mail Is Quoted Below Your Message: '}
                    <span className="text-foreground">{init.quoteLabel}</span>
                  </span>
                  <button type="button" className="shrink-0 text-amber-700 hover:underline" onClick={() => setWithQuote(false)}>
                    Remove
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate">The Original Mail Is Not Included.</span>
                  <button type="button" className="shrink-0 text-amber-700 hover:underline" onClick={() => setWithQuote(true)}>
                    Include It
                  </button>
                </>
              )}
            </div>
          ) : null}

          {init.quote && withQuote && original !== null ? (
            <div className="shrink-0 border-t border-stone-200 pb-3">
              {original === undefined ? (
                <p className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
                  <Loader2 size={13} className="animate-spin" aria-hidden /> Loading the Original Mail…
                </p>
              ) : (
                <>
                  <div className="px-4 pt-2.5 text-xs leading-relaxed text-muted-foreground">
                    {init.quote.mode === 'forward' ? (
                      <>
                        <p>---------- Forwarded message ----------</p>
                        <p>From: {original.from.map(fullAddress).join(', ') || 'Unknown sender'}</p>
                        {original.date ? <p>Date: {formatFullDate(original.date)}</p> : null}
                        <p>Subject: {original.subject}</p>
                        {original.to.length ? <p>To: {addressLine(original.to)}</p> : null}
                      </>
                    ) : (
                      <p>
                        On {original.date ? formatFullDate(original.date) : 'an earlier date'}, {original.from.map(fullAddress).join(', ') || 'Unknown sender'} wrote:
                      </p>
                    )}
                  </div>
                  <div className={cn('mx-4 mt-1.5', init.quote.mode === 'reply' && 'border-l-2 border-stone-300')}>
                    {original.html ? (
                      <MailHtmlFrame html={original.html} loadRemote={autoPictures} onMailto={() => undefined} />
                    ) : (
                      <p className="whitespace-pre-wrap break-words px-3 py-2 text-sm leading-relaxed text-foreground/80">{original.text}</p>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : null}
        </div>

        {error ? <p className="shrink-0 border-t border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p> : null}
      </DialogContent>
    </Dialog>
  )
}
