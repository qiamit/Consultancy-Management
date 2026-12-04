import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { CornerUpLeft, Forward, Loader2, Paperclip, Send, Trash2, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { blobToBase64 } from '@/lib/sendAppEmail'
import { cn } from '@/lib/utils'
import { deleteMessages, fetchMessage, saveDraft, sendMail, type MailAttachment, type MailDraftInput, type MailMessage, type MailQuoteRef, type MailUpload } from './mailApi'
import { MailEditor } from './MailEditor'
import { addressLine, addressOf, EMAIL_PATTERN, formatFullDate, formatSize, fullAddress } from './mailFormat'
import { MailHtmlFrame } from './MailHtmlFrame'
import { useLoadPictures } from './mailPrefs'

const MAX_ATTACH_BYTES = 20 * 1024 * 1024
const MAX_ATTACH_FILES = 20
const MAX_SUGGESTIONS = 6
// The draft saves itself this long after the typing pauses, or this long into typing that does not pause; never
// more often than the gap (a longer one while large files travel with every save).
const AUTOSAVE_IDLE_MS = 4000
const AUTOSAVE_TYPING_MS = 45_000
const AUTOSAVE_GAP_MS = 20_000
const AUTOSAVE_GAP_HEAVY_MS = 60_000
const HEAVY_BYTES = 2 * 1024 * 1024

/** What a new message window starts from: blank, a reply / forward of a mail, or a saved draft. */
export type ComposeInit = {
  title: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  /** The writing box's first content: the signature, or the saved draft's own formatted text. */
  html: string
  /** The mail quoted under the message (reply / forward), and one line to describe it. */
  quote?: MailQuoteRef
  quoteLabel?: string
  /** Files already in the mailbox that travel with this message (a forwarded mail's, or the saved draft's own). */
  kept?: { folder: string; uid: number; attachments: MailAttachment[] }
  draftUid?: number
  draftFolder?: string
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

type Kept = { folder: string; uid: number; attachments: MailAttachment[] }

/** Everything the message holds while it is being written. */
type Model = {
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  html: string
  text: string
  uploads: MailUpload[]
  kept: Kept | undefined
  keptIndexes: number[]
  withQuote: boolean
  /** The saved draft this message is, once there is one. */
  draftUid: number | undefined
  draftFolder: string | undefined
}

const isBlank = (m: Model) =>
  !m.to.length && !m.cc.length && !m.bcc.length && !m.subject.trim() && !m.text.trim() && !m.uploads.length && !m.keptIndexes.length

const clock = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()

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
  /** A draft was saved or deleted, or a mail was sent: the lists behind should refresh. */
  onChanged: (what: 'sent' | 'draft') => void
}) {
  const [start] = useState<Model>(() => ({
    to: init.to,
    cc: init.cc,
    bcc: init.bcc,
    subject: init.subject,
    html: init.html,
    text: '',
    uploads: [],
    kept: init.kept,
    keptIndexes: init.kept?.attachments.map((a) => a.index) ?? [],
    withQuote: Boolean(init.quote),
    draftUid: init.draftUid,
    draftFolder: init.draftFolder,
  }))
  // The message as it is this instant (a save or a send that had to wait reads it here), and the copy on screen.
  const model = useRef(start)
  const [view, setView] = useState(start)
  // Every change by the user counts one up; a save remembers the count it saved.
  const revRef = useRef(0)
  const savedRevRef = useRef(0)
  const [rev, setRev] = useState(0)
  const [savedRev, setSavedRev] = useState(0)
  const [failedRev, setFailedRev] = useState(-1)
  const dirtySince = useRef(0)
  const lastSaveAt = useRef(0)
  const saving = useRef<Promise<boolean> | null>(null)
  const [saveNote, setSaveNote] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'failed'; text: string }>({ kind: 'idle', text: '' })
  const [autosaveOff, setAutosaveOff] = useState(false)

  const [showCc, setShowCc] = useState(init.cc.length > 0 || init.bcc.length > 0)
  const busyRef = useRef<'send' | 'close' | 'discard' | null>(null)
  const [busy, setBusyState] = useState<'send' | 'close' | 'discard' | null>(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState<'discard' | 'unsaved' | null>(null)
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

  const setBusy = (next: 'send' | 'close' | 'discard' | null) => {
    busyRef.current = next
    setBusyState(next)
  }

  /** `touch` is false for what is not the user's change (the box reporting its start, a save moving the files). */
  const update = (patch: Partial<Model>, touch = true) => {
    model.current = { ...model.current, ...patch }
    setView(model.current)
    if (!touch) return
    if (revRef.current === savedRevRef.current) dirtySince.current = Date.now()
    revRef.current += 1
    setRev(revRef.current)
  }

  const kept = (view.kept?.attachments ?? []).filter((a) => view.keptIndexes.includes(a.index))
  const attachedBytes = view.uploads.reduce((sum, u) => sum + u.size, 0) + kept.reduce((sum, a) => sum + a.size, 0)

  const payload = (): MailDraftInput => {
    const m = model.current
    return {
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      subject: m.subject,
      text: m.text,
      html: m.html,
      attachments: m.uploads.map(({ filename, contentType, content }) => ({ filename, contentType, content })),
      keep: m.kept && m.keptIndexes.length ? { folder: m.kept.folder, uid: m.kept.uid, indexes: m.keptIndexes } : undefined,
      quote: m.withQuote ? init.quote : undefined,
      draftUid: m.draftUid,
    }
  }

  const runSave = async (): Promise<boolean> => {
    const sent = model.current
    const atRev = revRef.current
    const sentKept = (sent.kept?.attachments ?? []).filter((a) => sent.keptIndexes.includes(a.index))
    setSaveNote({ kind: 'saving', text: 'Saving Draft…' })
    lastSaveAt.current = Date.now()
    try {
      const result = await saveDraft(payload())
      const now = model.current
      if (result.uid) {
        // The files are in the saved draft now: from here on they are carried from it, not uploaded again.
        const files = result.attachments
        const matched = files.length === sent.uploads.length + sentKept.length
        const stillWanted = (index: number) =>
          index < sent.uploads.length ? now.uploads.includes(sent.uploads[index]) : now.keptIndexes.includes(sentKept[index - sent.uploads.length].index)
        update(
          {
            draftUid: result.uid,
            draftFolder: result.folder,
            kept: files.length ? { folder: result.folder, uid: result.uid, attachments: files } : undefined,
            // A file removed while the save was on its way stays removed; one added meanwhile is still to upload.
            keptIndexes: files.filter((_, index) => !matched || stillWanted(index)).map((a) => a.index),
            uploads: now.uploads.filter((u) => !sent.uploads.includes(u)),
          },
          false,
        )
      } else {
        // The mailbox did not say where the draft went, so it cannot be replaced: saved once more only on Close.
        update({ draftUid: undefined }, false)
        setAutosaveOff(true)
      }
      savedRevRef.current = atRev
      setSavedRev(atRev)
      if (revRef.current !== atRev) dirtySince.current = Date.now()
      lastSaveAt.current = Date.now()
      setSaveNote({ kind: 'saved', text: `Draft Saved at ${clock()}` })
      onChanged('draft')
      return true
    } catch (err) {
      setFailedRev(atRev)
      setSaveNote({ kind: 'failed', text: err instanceof Error && err.message ? err.message : 'The Draft Was Not Saved.' })
      return false
    }
  }

  /** One save at a time: a second caller waits for the one on its way. */
  const saveNow = (): Promise<boolean> => {
    if (!saving.current) {
      saving.current = runSave().finally(() => {
        saving.current = null
      })
    }
    return saving.current
  }

  // The draft saves itself (owner, 4 Dec 2026): a few seconds after the typing pauses, and now and then while it
  // goes on. Not more often than the gap below, so the mailbox is not asked on every pause.
  const autosave = useRef(saveNow)
  useEffect(() => {
    autosave.current = saveNow
  })
  const heavy = attachedBytes > HEAVY_BYTES
  const nothingToSave = isBlank(view) && !view.draftUid
  useEffect(() => {
    if (rev === savedRev || rev === failedRev || busy || autosaveOff || nothingToSave || saveNote.kind === 'saving') return
    const now = Date.now()
    const earliest = lastSaveAt.current + (heavy ? AUTOSAVE_GAP_HEAVY_MS : AUTOSAVE_GAP_MS)
    const whenIdle = Math.max(now + AUTOSAVE_IDLE_MS, earliest)
    const whenTyping = Math.max(dirtySince.current + AUTOSAVE_TYPING_MS, earliest)
    const timer = window.setTimeout(() => {
      if (!busyRef.current) void autosave.current()
    }, Math.max(0, Math.min(whenIdle, whenTyping) - now))
    return () => window.clearTimeout(timer)
  }, [rev, savedRev, failedRev, busy, autosaveOff, nothingToSave, saveNote.kind, heavy])

  const addFiles = async (files: File[]) => {
    if (!files.length) return
    setError('')
    const added: MailUpload[] = []
    let count = model.current.uploads.length + model.current.keptIndexes.length
    let total = attachedBytes
    for (const file of files) {
      if (count >= MAX_ATTACH_FILES) {
        setError(`At Most ${MAX_ATTACH_FILES} Attachments.`)
        break
      }
      if (total + file.size > MAX_ATTACH_BYTES) {
        setError('Attachments Can Be 20 MB Together at Most.')
        break
      }
      total += file.size
      count += 1
      added.push({ filename: file.name || 'attachment', contentType: file.type || 'application/octet-stream', content: await blobToBase64(file), size: file.size })
    }
    if (added.length) update({ uploads: [...model.current.uploads, ...added] })
    if (fileRef.current) fileRef.current.value = ''
  }

  const send = async () => {
    if (busyRef.current) return
    const m = model.current
    const everyone = [...m.to, ...m.cc, ...m.bcc]
    if (!everyone.length) {
      setError('Add at Least One Recipient.')
      return
    }
    const bad = everyone.find((a) => !EMAIL_PATTERN.test(a))
    if (bad) {
      setError(`Check This Email Address: ${bad}`)
      return
    }
    if (!m.subject.trim() && !m.text.trim() && !m.withQuote) {
      setError('Write a Subject or a Message First.')
      return
    }
    setBusy('send')
    setError('')
    setAsking(null)
    try {
      // A save on its way finishes first, so the mail takes the draft it leaves with it.
      if (saving.current) await saving.current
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

  /** Closing keeps what was written: whatever is not saved yet is saved to Drafts first. */
  const requestClose = async () => {
    if (busyRef.current) return
    const saved = () => revRef.current === savedRevRef.current || (isBlank(model.current) && !model.current.draftUid)
    if (saved() && !saving.current) {
      onClose()
      return
    }
    setBusy('close')
    setError('')
    setAsking(null)
    if (saving.current) await saving.current
    const ok = saved() || (await saveNow())
    setBusy(null)
    if (!ok) {
      setAsking('unsaved')
      return
    }
    if (model.current.draftUid) toast.success('Saved to Drafts.')
    onClose()
  }

  const discard = async () => {
    if (busyRef.current) return
    setBusy('discard')
    setAsking(null)
    if (saving.current) await saving.current
    const m = model.current
    if (m.draftUid && m.draftFolder) {
      try {
        await deleteMessages(m.draftFolder, [m.draftUid])
        onChanged('draft')
      } catch {
        toast.warning('The Draft Could Not Be Deleted. It Is Still in Drafts.')
      }
    }
    setBusy(null)
    onClose()
  }

  const askDiscard = () => {
    if (busyRef.current) return
    if (revRef.current === 0 && !model.current.draftUid && !saving.current) onClose()
    else setAsking('discard')
  }

  const primaryBtn = 'inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-600 px-3 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50'

  return (
    <Dialog open onOpenChange={(next) => !next && void requestClose()}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        persistOnFocusLoss
        onInteractOutside={(e) => e.preventDefault()}
        className="flex h-[min(46rem,92dvh)] w-[min(52rem,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden bg-card p-0"
      >
        <div className="flex shrink-0 items-center gap-1 border-b border-stone-200 bg-stone-50 px-2 py-1.5">
          <button type="button" className={toolBtn} title="Close (What You Wrote Is Kept in Drafts)" onClick={() => void requestClose()} disabled={busy !== null}>
            {busy === 'close' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Close
          </button>
          <DialogTitle className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-foreground">{view.subject.trim() || init.title}</DialogTitle>
          <button type="button" className={cn(toolBtn, 'px-2 text-stone-600 hover:bg-red-50 hover:text-red-700')} title="Discard This Message" aria-label="Discard This Message" onClick={askDiscard} disabled={busy !== null}>
            <Trash2 size={16} aria-hidden />
          </button>
          <button type="button" className={toolBtn} title="Attach Files" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
            <Paperclip size={16} aria-hidden /> <span className="hidden sm:inline">Attach</span>
          </button>
          <button type="button" className={primaryBtn} onClick={() => void send()} disabled={busy !== null}>
            {busy === 'send' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Send size={15} aria-hidden />} Send
          </button>
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => void addFiles(Array.from(e.target.files ?? []))} />
        </div>

        {asking === 'discard' ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-foreground">
            <span className="mr-auto font-medium">{view.draftUid ? 'Discard This Message? Its Draft Is Deleted Too.' : 'Discard This Message?'}</span>
            <button type="button" className={toolBtn} onClick={() => setAsking(null)}>
              Keep Writing
            </button>
            <button type="button" className={cn(toolBtn, 'text-red-700 hover:bg-red-50')} onClick={() => void discard()}>
              Discard
            </button>
          </div>
        ) : null}
        {asking === 'unsaved' ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-foreground">
            <span className="mr-auto font-medium">The Draft Could Not Be Saved{saveNote.kind === 'failed' ? `: ${saveNote.text}` : '.'}</span>
            <button type="button" className={toolBtn} onClick={() => setAsking(null)}>
              Keep Writing
            </button>
            <button type="button" className={cn(toolBtn, 'text-red-700 hover:bg-red-100')} onClick={onClose}>
              Close Without Saving
            </button>
          </div>
        ) : null}

        {/* What the user typed and file names stay exactly as written (the app otherwise Title-Cases button text). */}
        <div data-keep-case className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <RecipientField
            label="To:"
            values={view.to}
            onChange={(to) => update({ to })}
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
              <RecipientField label="Cc:" values={view.cc} onChange={(cc) => update({ cc })} contacts={contacts} />
              <RecipientField label="Bcc:" values={view.bcc} onChange={(bcc) => update({ bcc })} contacts={contacts} />
            </>
          ) : null}
          <div className="flex items-center gap-2 border-b border-stone-200 px-4 py-1">
            <span className={cn(rowLabel, 'pt-0')}>Subject:</span>
            <input
              value={view.subject}
              aria-label="Subject"
              maxLength={500}
              className="mail-plain-field h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-sm font-medium text-foreground outline-none focus:ring-0"
              onChange={(e) => update({ subject: e.target.value })}
            />
          </div>
          <div className="flex items-center gap-2 border-b border-stone-200 px-4 py-1.5 text-sm">
            <span className={cn(rowLabel, 'pt-0')}>From:</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{fromLabel}</span>
            {saveNote.kind !== 'idle' ? (
              <span className={cn('shrink-0 text-xs', saveNote.kind === 'failed' ? 'text-red-700' : 'text-muted-foreground')} title={saveNote.text} aria-live="polite">
                {saveNote.kind === 'failed' ? 'Draft Not Saved' : saveNote.text}
              </span>
            ) : null}
          </div>

          <MailEditor
            initialHtml={init.html}
            autoFocus={init.to.length > 0}
            onReady={(value) => update(value, false)}
            onChange={(value) => update(value)}
            onFiles={(files) => void addFiles(files)}
          />

          {kept.length || view.uploads.length ? (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-stone-200 px-4 py-2">
              {kept.map((a) => (
                <span key={`kept-${a.index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-foreground">
                  <Paperclip size={12} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{a.filename}</span>
                  <span className="shrink-0 text-muted-foreground">{formatSize(a.size)}</span>
                  <button
                    type="button"
                    className="shrink-0 text-muted-foreground hover:text-red-700"
                    aria-label={`Remove ${a.filename}`}
                    onClick={() => update({ keptIndexes: model.current.keptIndexes.filter((i) => i !== a.index) })}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
              {view.uploads.map((u, index) => (
                <span key={`up-${index}-${u.filename}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-foreground">
                  <Paperclip size={12} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{u.filename}</span>
                  <span className="shrink-0 text-muted-foreground">{formatSize(u.size)}</span>
                  <button type="button" className="shrink-0 text-muted-foreground hover:text-red-700" aria-label={`Remove ${u.filename}`} onClick={() => update({ uploads: model.current.uploads.filter((file) => file !== u) })}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {init.quote ? (
            <div className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-2 text-xs text-muted-foreground">
              {init.quote.mode === 'forward' ? <Forward size={14} className="shrink-0" aria-hidden /> : <CornerUpLeft size={14} className="shrink-0" aria-hidden />}
              {view.withQuote ? (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    {init.quote.mode === 'forward' ? 'The Forwarded Mail Is Added Below Your Message: ' : 'The Original Mail Is Quoted Below Your Message: '}
                    <span className="text-foreground">{init.quoteLabel}</span>
                  </span>
                  <button type="button" className="shrink-0 text-amber-700 hover:underline" onClick={() => update({ withQuote: false })}>
                    Remove
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate">The Original Mail Is Not Included.</span>
                  <button type="button" className="shrink-0 text-amber-700 hover:underline" onClick={() => update({ withQuote: true })}>
                    Include It
                  </button>
                </>
              )}
            </div>
          ) : null}

          {init.quote && view.withQuote && original !== null ? (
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
