import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react'
import { toast } from 'sonner'
import {
  Archive,
  CheckCheck,
  ChevronLeft,
  Circle,
  CircleCheck,
  FileText,
  Flag,
  Folder,
  FolderInput,
  Inbox,
  ListFilter,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  Reply,
  RotateCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  SquarePen,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { useIsLaboratoryDirector } from '@/components/lims/LaboratoryDirectorOnly'
import { useModuleAccessOptional } from '@/features/settings/module-access/ModuleAccessProvider'
import { cn } from '@/lib/utils'
import {
  deleteMessages,
  fetchFolders,
  fetchMailAccess,
  fetchMessage,
  fetchMessages,
  fetchThread,
  getMailAccount,
  markAllRead,
  moveMessages,
  setFlags,
  type MailAccount,
  type MailAddress,
  type MailFolder,
  type MailIdentity,
  type MailListFilter,
  type MailMessage,
  type MailRole,
  type MailSummary,
  type MailThreadItem,
} from './mailApi'
import { addressLine, displayName, EMAIL_PATTERN, folderLabel, formatListDate, fullAddress, withPrefix } from './mailFormat'
import { MailCompose, type ComposeInit } from './MailCompose'
import { MailMessageView, type ReaderAction } from './MailMessageView'
import { draftBodyHtml, signatureHtml } from './mailHtml'
import { setLoadPictures, useLoadPictures } from './mailPrefs'
import { MailRowMenu, type RowAction } from './MailRowMenu'
import { MailSettingsDialog } from './MailSettingsDialog'
import { setMailUnread } from './mailUnreadStore'
import './mail.css'

const PAGE = 50
const REFRESH_MS = 60 * 1000
const SEARCH_DELAY_MS = 350
// The mail service takes at most 500 mails in one call.
const BULK_CHUNK = 400
const COMPACT = '(max-width: 1023px)'

const ROLE_ICON: Record<MailRole, LucideIcon> = { inbox: Inbox, drafts: FileText, sent: Send, archive: Archive, junk: ShieldAlert, trash: Trash2 }
const FILTER_LABEL: Record<MailListFilter, string> = { all: 'All Mail', unread: 'Unread', flagged: 'Flagged' }

const subscribeCompact = (onChange: () => void) => {
  const query = window.matchMedia(COMPACT)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback)

const paneBtn =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 hover:text-foreground disabled:opacity-35 disabled:hover:bg-transparent'

type ListResult = { key: string; messages: MailSummary[]; total: number }
/** A mail an action is for: the open one, or a row of the list (always of the open folder). */
type Target = { folder: string; uid: number }

/** What can be done to several chosen mails at once. */
type BulkAction = 'read' | 'unread' | 'flag' | 'archive' | 'junk' | 'notJunk' | 'trash'

const inChunks = async (uids: number[], call: (part: number[]) => Promise<unknown>) => {
  for (let at = 0; at < uids.length; at += BULK_CHUNK) await call(uids.slice(at, at + BULK_CHUNK))
}

const rowBtn =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-stone-600 hover:bg-stone-200 hover:text-foreground disabled:opacity-35 disabled:hover:bg-transparent'

/**
 * Email Assistant (owner, 4 Dec 2026): the admin's mailbox as a mail app of its own, laid out like Apple Mail:
 * mailboxes, the message list, and the reading pane. It works on the mailbox itself (IMAP / SMTP), so it always
 * matches Zoho Mail and the phone's mail app.
 */
export default function MailPage() {
  const isAdmin = useIsLaboratoryDirector()
  // Who may open this screen is the admin's choice in Settings → Module Access: View reads, Edit also writes and
  // sends. The mail service checks the same level again on every call.
  const moduleAccess = useModuleAccessOptional()
  const canEdit = isAdmin || moduleAccess?.accessLevelFor('/mail') === 'edit'
  const compact = useSyncExternalStore(subscribeCompact, () => window.matchMedia(COMPACT).matches)
  const [confirm, confirmDialog] = useConfirmDialog()

  // An admin works in the mailbox they connected (and can change its settings); anyone else the admin let in works
  // in the company mailbox and only learns its address, name and signature.
  const [account, setAccount] = useState<MailAccount | null | undefined>(undefined)
  const [shared, setShared] = useState<MailIdentity | null | undefined>(undefined)
  const [folders, setFolders] = useState<MailFolder[]>([])
  const [mailboxError, setMailboxError] = useState('')
  const [folderPath, setFolderPath] = useState('INBOX')
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<MailListFilter>('all')
  const [results, setResults] = useState<ListResult>({ key: '', messages: [], total: 0 })
  const [listError, setListError] = useState<{ key: string; text: string }>({ key: '', text: '' })
  const [moreBusy, setMoreBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedUid, setSelectedUid] = useState<number | null>(null)
  const [message, setMessage] = useState<MailMessage | null>(null)
  const [messageState, setMessageState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [messageError, setMessageError] = useState('')
  const [compose, setCompose] = useState<{ key: number; init: ComposeInit; contacts: string[] } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // The chain of replies of the open mail; it arrives a moment after the mail itself.
  const [thread, setThread] = useState<{ key: string; items: MailThreadItem[] }>({ key: '', items: [] })
  const [rowMenu, setRowMenu] = useState<{ at: { x: number; y: number }; row: MailSummary; uids: number[] } | null>(null)
  // Several mails chosen at once (owner, 4 Dec 2026): by the Select button, or Ctrl / Cmd / Shift + click. It
  // belongs to the list it was made in, so another folder, search or filter starts with nothing chosen.
  const [picked, setPicked] = useState<{ key: string; on: boolean; uids: number[] }>({ key: '', on: false, uids: [] })
  const pickAnchor = useRef<number | null>(null)
  const autoPictures = useLoadPictures()
  const closeRowMenu = useCallback(() => setRowMenu(null), [])
  const [pane, setPane] = useState<'folders' | 'list' | 'reader'>('list')

  const listSeq = useRef(0)
  const messageSeq = useRef(0)
  const composeSeq = useRef(0)
  const mutating = useRef(0)
  const contacts = useRef(new Map<string, string>())
  const listRef = useRef<HTMLDivElement | null>(null)

  const identity: MailIdentity | null | undefined = isAdmin ? account : shared
  const ready = Boolean(identity?.password_set && identity.enabled)
  const listKey = `${folderPath}\n${search}\n${filter}`
  const current = results.key === listKey ? results : null
  const messages = current?.messages ?? []
  const total = current?.total ?? 0
  const listFailed = listError.key === listKey ? listError.text : ''
  const listLoading = ready && !current && !listFailed
  const folder = folders.find((f) => f.path === folderPath) ?? null
  const role: MailRole | '' = folder?.role ?? (folderPath.toUpperCase() === 'INBOX' ? 'inbox' : '')
  const selfEmail = (identity?.email ?? '').toLowerCase()
  const chosen = picked.key === listKey ? picked.uids.filter((uid) => messages.some((m) => m.uid === uid)) : []
  const selecting = canEdit && picked.key === listKey && (picked.on || chosen.length > 0)
  const chosenRows = messages.filter((m) => chosen.includes(m.uid))

  const rememberContacts = (list: MailAddress[]) => {
    for (const a of list) {
      const address = a.address.toLowerCase()
      if (EMAIL_PATTERN.test(address) && address !== selfEmail) contacts.current.set(address, fullAddress(a))
    }
  }

  const loadFolders = useCallback(async () => {
    try {
      const result = await fetchFolders()
      setFolders(result.folders)
      setMailboxError('')
    } catch (err) {
      setMailboxError(errorText(err, 'Could Not Open the Mailbox.'))
    }
  }, [])

  const loadList = useCallback(async (target: { folder: string; search: string; filter: MailListFilter }, silent = false) => {
    const key = `${target.folder}\n${target.search}\n${target.filter}`
    const seq = (listSeq.current += 1)
    try {
      const result = await fetchMessages({ ...target, limit: PAGE })
      if (seq !== listSeq.current) return
      for (const row of result.messages) {
        const list = [row.from, ...row.to]
        for (const a of list) {
          const address = a.address.toLowerCase()
          if (EMAIL_PATTERN.test(address)) contacts.current.set(address, fullAddress(a))
        }
      }
      setResults({ key, messages: result.messages, total: result.total })
      setListError({ key: '', text: '' })
    } catch (err) {
      if (seq !== listSeq.current || silent) return
      setListError({ key, text: errorText(err, 'Could Not Load the Mails.') })
    }
  }, [])

  // The connector row first; the mailbox is only asked once it is connected and switched on.
  useEffect(() => {
    let cancelled = false
    const failed = (err: unknown) => {
      if (cancelled) return
      if (isAdmin) setAccount(null)
      else setShared(null)
      setMailboxError(errorText(err, 'Could Not Load the Mail Account.'))
    }
    if (isAdmin) {
      getMailAccount()
        .then((found) => {
          if (!cancelled) setAccount(found)
        })
        .catch(failed)
    } else {
      fetchMailAccess()
        .then((found) => {
          if (!cancelled) setShared(found.mailbox)
        })
        .catch(failed)
    }
    return () => {
      cancelled = true
    }
  }, [isAdmin])

  // Both loads start a tick later, so a quick change of folder or filter asks the mailbox only once.
  useEffect(() => {
    if (!ready) return
    const timer = window.setTimeout(() => void loadFolders(), 0)
    return () => window.clearTimeout(timer)
  }, [ready, loadFolders])

  useEffect(() => {
    if (!ready) return
    const timer = window.setTimeout(() => void loadList({ folder: folderPath, search, filter }), 0)
    return () => window.clearTimeout(timer)
  }, [ready, folderPath, search, filter, loadList])

  // The header's Email Assistant badge follows the Inbox count shown here.
  const inboxUnread = folders.find((f) => f.role === 'inbox')?.unread
  useEffect(() => {
    if (ready && inboxUnread !== undefined) setMailUnread(inboxUnread)
  }, [ready, inboxUnread])

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchText.trim()), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [searchText])

  // New mail shows by itself: the folders' counts and the first page are checked again every minute.
  const latest = useRef({ folderPath, search, filter, count: 0 })
  useEffect(() => {
    latest.current = { folderPath, search, filter, count: messages.length }
  })
  useEffect(() => {
    if (!ready) return
    const check = () => {
      if (document.visibilityState !== 'visible' || mutating.current > 0) return
      void loadFolders()
      const now = latest.current
      if (now.count <= PAGE) void loadList({ folder: now.folderPath, search: now.search, filter: now.filter }, true)
    }
    const timer = window.setInterval(check, REFRESH_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [ready, loadFolders, loadList])

  const patchRow = (uid: number, patch: Partial<MailSummary>) =>
    setResults((prev) => ({ ...prev, messages: prev.messages.map((m) => (m.uid === uid ? { ...m, ...patch } : m)) }))

  const bumpUnread = (path: string, delta: number) =>
    setFolders((prev) => prev.map((f) => (f.path === path ? { ...f, unread: Math.max(0, f.unread + delta) } : f)))

  const closeMessage = () => {
    messageSeq.current += 1
    setSelectedUid(null)
    setMessage(null)
    setMessageState('idle')
    setMessageError('')
  }

  const selectFolder = (path: string) => {
    closeMessage()
    setFolderPath(path)
    setSearchText('')
    setSearch('')
    setFilter('all')
    setPane('list')
    listRef.current?.scrollTo({ top: 0 })
  }

  const openCompose = (init: ComposeInit) => {
    composeSeq.current += 1
    setCompose({ key: composeSeq.current, init, contacts: [...contacts.current.values()].sort((a, b) => a.localeCompare(b)) })
  }

  const startHtml = () => signatureHtml(identity?.signature)

  const composeNew = (to: string[] = []) =>
    openCompose({ title: 'New Message', to, cc: [], bcc: [], subject: '', html: startHtml() })

  const composeFromDraft = (draft: MailMessage) =>
    openCompose({
      title: 'Draft',
      to: draft.to.map((a) => a.address.toLowerCase()),
      cc: draft.cc.map((a) => a.address.toLowerCase()),
      bcc: draft.bcc.map((a) => a.address.toLowerCase()),
      subject: draft.subject === '(No Subject)' ? '' : draft.subject,
      html: draftBodyHtml(draft),
      quote: draft.quote ?? undefined,
      quoteLabel: draft.quote ? 'Saved With This Draft' : undefined,
      kept: draft.attachments.length ? { folder: draft.folder, uid: draft.uid, attachments: draft.attachments } : undefined,
      draftUid: draft.uid,
      draftFolder: draft.folder,
    })

  const composeReply = (mail: MailMessage, mode: 'reply' | 'replyAll' | 'forward') => {
    const quoteLabel = `${displayName(mail.from[0])} — ${mail.subject}`
    if (mode === 'forward') {
      openCompose({
        title: 'Forward',
        to: [],
        cc: [],
        bcc: [],
        subject: withPrefix('Fwd', mail.subject),
        html: startHtml(),
        quote: { folder: mail.folder, uid: mail.uid, mode: 'forward' },
        quoteLabel,
        kept: mail.attachments.length ? { folder: mail.folder, uid: mail.uid, attachments: mail.attachments } : undefined,
      })
      return
    }
    const addresses = (list: MailAddress[]) => list.map((a) => a.address.toLowerCase()).filter((a) => EMAIL_PATTERN.test(a))
    const own = addresses(mail.from).includes(selfEmail)
    // A reply to my own sent mail goes to the people it was sent to.
    const first = own ? addresses(mail.to) : addresses(mail.replyTo.length ? mail.replyTo : mail.from)
    const to = [...new Set(mode === 'replyAll' && !own ? [...first, ...addresses(mail.to)] : first)].filter((a) => a !== selfEmail)
    const cc = mode === 'replyAll' ? [...new Set(addresses(mail.cc))].filter((a) => a !== selfEmail && !to.includes(a)) : []
    openCompose({
      title: 'Reply',
      to: to.length ? to : first,
      cc,
      bcc: [],
      subject: withPrefix('Re', mail.subject),
      html: startHtml(),
      quote: { folder: mail.folder, uid: mail.uid, mode: 'reply' },
      quoteLabel,
    })
  }

  const openMessage = async (row: MailSummary) => {
    const path = folderPath
    const seq = (messageSeq.current += 1)
    if (role === 'drafts' && canEdit) {
      // A draft opens for writing, not for reading.
      setSelectedUid(row.uid)
      try {
        const draft = await fetchMessage(path, row.uid, false)
        if (seq === messageSeq.current) composeFromDraft(draft)
      } catch (err) {
        toast.error(errorText(err, 'Could Not Open the Draft.'))
      } finally {
        if (seq === messageSeq.current) setSelectedUid(null)
      }
      return
    }
    setSelectedUid(row.uid)
    setMessage(null)
    setMessageError('')
    setMessageState('loading')
    setPane('reader')
    try {
      const opened = await fetchMessage(path, row.uid)
      if (seq !== messageSeq.current) return
      rememberContacts([...opened.from, ...opened.to, ...opened.cc])
      setMessage(opened)
      setMessageState('idle')
      // The rest of the conversation (earlier mails, my own replies in Sent) follows; the mail does not wait for it.
      fetchThread(path, row.uid)
        .then((items) => {
          if (seq === messageSeq.current) setThread({ key: `${path}|${row.uid}`, items })
        })
        .catch(() => undefined)
      // A view-only reader leaves the mail unread for the people who answer it.
      if (!row.seen && canEdit) {
        patchRow(row.uid, { seen: true })
        bumpUnread(path, -1)
      }
    } catch (err) {
      if (seq !== messageSeq.current) return
      setMessageError(errorText(err, 'Could Not Open the Mail.'))
      setMessageState('error')
    }
  }

  /** Takes mails out of the list (they were moved or deleted); when one was the open mail, the next one opens. */
  const removeFromList = (uids: number[]) => {
    const gone = new Set(uids)
    const index = selectedUid === null ? -1 : messages.findIndex((m) => m.uid === selectedUid)
    const next = index >= 0 ? (messages.slice(index + 1).find((m) => !gone.has(m.uid)) ?? messages.slice(0, index).reverse().find((m) => !gone.has(m.uid)) ?? null) : null
    setResults((prev) => {
      const left = prev.messages.filter((m) => !gone.has(m.uid))
      return { ...prev, messages: left, total: Math.max(0, prev.total - (prev.messages.length - left.length)) }
    })
    if (selectedUid === null || !gone.has(selectedUid)) return
    // After one mail the next opens by itself; after a group nothing is opened (and so nothing marked read).
    if (next && !compact && uids.length === 1) void openMessage(next)
    else {
      closeMessage()
      setPane('list')
    }
  }

  const runRemoval = async (folderOf: string, uids: number[], call: () => Promise<unknown>, failed: string) => {
    const unread = messages.filter((m) => uids.includes(m.uid) && !m.seen).length
    mutating.current += 1
    if (unread) bumpUnread(folderOf, -unread)
    removeFromList(uids)
    try {
      await call()
    } catch (err) {
      toast.error(errorText(err, failed))
      void loadList({ folder: folderPath, search, filter }, true)
    } finally {
      mutating.current -= 1
      void loadFolders()
    }
  }

  const moveTo = (target: Target, to: MailFolder) => {
    void runRemoval(target.folder, [target.uid], () => moveMessages(target.folder, [target.uid], { toPath: to.path }), 'The Mail Was Not Moved.')
  }

  const isOpen = (target: Target) => Boolean(message && message.uid === target.uid && message.folder === target.folder)

  const setSeen = async (target: Target, seen: boolean) => {
    const row = messages.find((m) => m.uid === target.uid)
    try {
      await setFlags(target.folder, [target.uid], { seen })
      patchRow(target.uid, { seen })
      if (row ? row.seen !== seen : !seen) bumpUnread(target.folder, seen ? -1 : 1)
      // An open mail that is marked unread closes, or it would be read again at once.
      if (!seen && isOpen(target)) {
        closeMessage()
        setPane('list')
      }
    } catch (err) {
      toast.error(errorText(err, seen ? 'Could Not Mark the Mail as Read.' : 'Could Not Mark the Mail as Unread.'))
    }
  }

  const setFlagged = async (target: Target, flagged: boolean) => {
    const apply = (value: boolean) => {
      patchRow(target.uid, { flagged: value })
      setMessage((prev) => (prev && prev.uid === target.uid && prev.folder === target.folder ? { ...prev, flagged: value } : prev))
    }
    apply(flagged)
    try {
      await setFlags(target.folder, [target.uid], { flagged })
    } catch (err) {
      toast.error(errorText(err, 'The Flag Was Not Changed.'))
      apply(!flagged)
    }
  }

  /** One action on one mail: the reader's toolbar, a row's quick buttons, or its right-click menu. */
  const actOn = async (target: Target & { flagged: boolean }, action: RowAction) => {
    if (action === 'reply' || action === 'replyAll' || action === 'forward') {
      if (message && isOpen(target)) {
        composeReply(message, action)
        return
      }
      try {
        // Not opened for reading, so it stays unread until it is.
        composeReply(await fetchMessage(target.folder, target.uid, false), action)
      } catch (err) {
        toast.error(errorText(err, 'Could Not Open the Mail.'))
      }
      return
    }
    if (action === 'flag') return setFlagged(target, !target.flagged)
    if (action === 'unread' || action === 'read') return setSeen(target, action === 'read')
    if (action === 'trash') {
      const permanent = role === 'trash' || role === 'junk'
      if (permanent && !(await confirm('Delete this mail for good? It cannot be brought back.', { title: 'Delete Mail', confirmLabel: 'Delete' }))) return
      void runRemoval(target.folder, [target.uid], () => deleteMessages(target.folder, [target.uid]), 'The Mail Was Not Deleted.')
      return
    }
    const toRole: MailRole = action === 'archive' ? 'archive' : action === 'junk' ? 'junk' : 'inbox'
    void runRemoval(target.folder, [target.uid], () => moveMessages(target.folder, [target.uid], { toRole }), 'The Mail Was Not Moved.')
  }

  const act = (action: ReaderAction) => {
    if (message) void actOn({ folder: message.folder, uid: message.uid, flagged: message.flagged }, action)
  }

  const actOnRow = (row: MailSummary, action: RowAction) => void actOn({ folder: folderPath, uid: row.uid, flagged: row.flagged }, action)

  const setChosen = (uids: number[], on = true) => setPicked({ key: listKey, on, uids })

  const stopSelecting = () => {
    pickAnchor.current = null
    setPicked({ key: '', on: false, uids: [] })
  }

  const toggleChosen = (uid: number) => {
    pickAnchor.current = uid
    setChosen(chosen.includes(uid) ? chosen.filter((u) => u !== uid) : [...chosen, uid], picked.key === listKey && picked.on)
  }

  /** A click on a mail: it opens, or (with Ctrl / Cmd / Shift, or while selecting) it is chosen. */
  const onRowClick = (event: MouseEvent, row: MailSummary) => {
    if (!canEdit) {
      void openMessage(row)
      return
    }
    const from = pickAnchor.current ?? (role === 'drafts' ? null : selectedUid)
    if (event.shiftKey && from !== null && from !== row.uid) {
      const a = messages.findIndex((m) => m.uid === from)
      const b = messages.findIndex((m) => m.uid === row.uid)
      if (a >= 0 && b >= 0) {
        const range = messages.slice(Math.min(a, b), Math.max(a, b) + 1).map((m) => m.uid)
        setChosen([...new Set([...chosen, ...range])], picked.key === listKey && picked.on)
        return
      }
    }
    if (event.metaKey || event.ctrlKey) {
      // The first Ctrl / Cmd click keeps the open mail in the group, as Apple Mail does.
      if (!chosen.length && selectedUid !== null && selectedUid !== row.uid && role !== 'drafts') {
        pickAnchor.current = row.uid
        setChosen([selectedUid, row.uid], false)
      } else toggleChosen(row.uid)
      return
    }
    if (selecting) {
      toggleChosen(row.uid)
      return
    }
    pickAnchor.current = row.uid
    void openMessage(row)
  }

  /** One action on every chosen mail. Marks and flags keep the group chosen; a move or a delete ends it. */
  const actOnMany = async (uids: number[], action: BulkAction | { moveTo: MailFolder }) => {
    if (!uids.length) return
    const path = folderPath
    const rows = messages.filter((m) => uids.includes(m.uid))
    const many = uids.length > 1
    if (action === 'read' || action === 'unread') {
      const seen = action === 'read'
      try {
        await inChunks(uids, (part) => setFlags(path, part, { seen }))
        const changed = rows.filter((m) => m.seen !== seen).length
        setResults((prev) => ({ ...prev, messages: prev.messages.map((m) => (uids.includes(m.uid) ? { ...m, seen } : m)) }))
        if (changed) bumpUnread(path, seen ? -changed : changed)
        if (!seen && message && message.folder === path && uids.includes(message.uid)) {
          closeMessage()
          setPane('list')
        }
      } catch (err) {
        toast.error(errorText(err, seen ? 'Could Not Mark the Mails as Read.' : 'Could Not Mark the Mails as Unread.'))
        void loadList({ folder: path, search, filter }, true)
      }
      return
    }
    if (action === 'flag') {
      // A group that is flagged all through loses its flags; otherwise every mail of it gets one.
      const flagged = !rows.every((m) => m.flagged)
      try {
        await inChunks(uids, (part) => setFlags(path, part, { flagged }))
        setResults((prev) => ({ ...prev, messages: prev.messages.map((m) => (uids.includes(m.uid) ? { ...m, flagged } : m)) }))
        setMessage((prev) => (prev && prev.folder === path && uids.includes(prev.uid) ? { ...prev, flagged } : prev))
      } catch (err) {
        toast.error(errorText(err, 'The Flags Were Not Changed.'))
        void loadList({ folder: path, search, filter }, true)
      }
      return
    }
    if (action === 'trash') {
      const permanent = role === 'trash' || role === 'junk' || role === 'drafts'
      const what = role === 'drafts' ? (many ? `these ${uids.length} drafts` : 'this draft') : many ? `these ${uids.length} mails` : 'this mail'
      if (permanent && !(await confirm(`Delete ${what} for good? ${many ? 'They' : 'It'} cannot be brought back.`, { title: many ? 'Delete Mails' : 'Delete Mail', confirmLabel: 'Delete' }))) return
      stopSelecting()
      void runRemoval(path, uids, () => inChunks(uids, (part) => deleteMessages(path, part)), many ? 'The Mails Were Not Deleted.' : 'The Mail Was Not Deleted.')
      return
    }
    const target = typeof action === 'object' ? { toPath: action.moveTo.path } : { toRole: (action === 'archive' ? 'archive' : action === 'junk' ? 'junk' : 'inbox') as MailRole }
    stopSelecting()
    void runRemoval(path, uids, () => inChunks(uids, (part) => moveMessages(path, part, target)), many ? 'The Mails Were Not Moved.' : 'The Mail Was Not Moved.')
  }

  const openRowMenu = (event: MouseEvent, row: MailSummary) => {
    if (!canEdit || role === 'drafts') return
    event.preventDefault()
    // On one of several chosen mails the menu is for all of them; on any other mail it is for that mail alone.
    const group = chosen.length > 1 && chosen.includes(row.uid) ? chosen : [row.uid]
    if (group.length === 1 && chosen.length) stopSelecting()
    setRowMenu({ at: { x: event.clientX, y: event.clientY }, row, uids: group })
  }

  const markFolderRead = async () => {
    const path = folderPath
    if (!(await confirm(`Mark every mail in ${folder ? folderLabel(folder) : 'this mailbox'} as read?`, { title: 'Mark All as Read', confirmLabel: 'Mark All as Read' }))) return
    mutating.current += 1
    try {
      await markAllRead(path)
      setResults((prev) => ({ ...prev, messages: prev.messages.map((m) => ({ ...m, seen: true })) }))
      setFolders((prev) => prev.map((f) => (f.path === path ? { ...f, unread: 0 } : f)))
    } catch (err) {
      toast.error(errorText(err, 'The Mails Were Not Marked as Read.'))
    } finally {
      mutating.current -= 1
      void loadFolders()
    }
  }

  const deleteDraft = async (row: MailSummary) => {
    if (!(await confirm('Delete this draft? It cannot be brought back.', { title: 'Delete Draft', confirmLabel: 'Delete' }))) return
    mutating.current += 1
    setResults((prev) => ({ ...prev, messages: prev.messages.filter((m) => m.uid !== row.uid), total: Math.max(0, prev.total - 1) }))
    try {
      await deleteMessages(folderPath, [row.uid])
    } catch (err) {
      toast.error(errorText(err, 'The Draft Was Not Deleted.'))
      void loadList({ folder: folderPath, search, filter }, true)
    } finally {
      mutating.current -= 1
      void loadFolders()
    }
  }

  const loadMore = async () => {
    if (moreBusy || !current) return
    const key = listKey
    setMoreBusy(true)
    try {
      const result = await fetchMessages({ folder: folderPath, search, filter, limit: PAGE, offset: messages.length })
      setResults((prev) => {
        if (prev.key !== key) return prev
        const have = new Set(prev.messages.map((m) => m.uid))
        return { ...prev, total: result.total, messages: [...prev.messages, ...result.messages.filter((m) => !have.has(m.uid))] }
      })
    } catch (err) {
      toast.error(errorText(err, 'Could Not Load More Mails.'))
    } finally {
      setMoreBusy(false)
    }
  }

  const refreshNow = async () => {
    if (refreshing) return
    setRefreshing(true)
    await Promise.all([loadFolders(), loadList({ folder: folderPath, search, filter }, true)])
    setRefreshing(false)
  }

  const reloadAccount = async () => {
    try {
      const found = await getMailAccount()
      setAccount(found)
      setMailboxError('')
      if (found?.password_set && found.enabled) {
        void loadFolders()
        void loadList({ folder: folderPath, search, filter })
      } else {
        setFolders([])
        setResults({ key: '', messages: [], total: 0 })
        setMailUnread(null)
        closeMessage()
      }
    } catch (err) {
      setMailboxError(errorText(err, 'Could Not Load the Mail Account.'))
    }
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && selecting) {
      event.preventDefault()
      stopSelecting()
      return
    }
    if ((event.key === 'a' || event.key === 'A') && (event.metaKey || event.ctrlKey) && canEdit && messages.length) {
      event.preventDefault()
      setChosen(messages.map((m) => m.uid))
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && chosen.length) {
      event.preventDefault()
      void actOnMany(chosen, 'trash')
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && canEdit && message && role !== 'drafts') {
      event.preventDefault()
      act('trash')
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const index = messages.findIndex((m) => m.uid === selectedUid)
    const next = messages[event.key === 'ArrowDown' ? index + 1 : index - 1]
    if (!next || role === 'drafts') return
    event.preventDefault()
    void openMessage(next)
    listRef.current?.querySelector<HTMLElement>(`[data-uid="${next.uid}"]`)?.focus()
  }

  const dialogs = (
    <>
      {compose ? (
        <MailCompose
          key={compose.key}
          init={compose.init}
          contacts={compose.contacts}
          fromLabel={identity?.display_name ? `${identity.display_name} <${identity.email}>` : (identity?.email ?? '')}
          onClose={() => setCompose(null)}
          onChanged={(what) => {
            void loadFolders()
            const replied = compose.init.quote
            if (role === 'drafts' || role === 'sent') void loadList({ folder: folderPath, search, filter }, true)
            else if (what === 'sent' && replied?.mode === 'reply' && replied.folder === folderPath) patchRow(replied.uid, { answered: true })
          }}
        />
      ) : null}
      {settingsOpen ? <MailSettingsDialog account={account ?? null} onClose={() => setSettingsOpen(false)} onSaved={() => void reloadAccount()} /> : null}
      {confirmDialog}
    </>
  )

  if (identity === undefined) {
    return (
      <div className="mail-fit flex min-h-0 flex-1 items-center justify-center bg-card text-sm text-muted-foreground">
        <Loader2 size={16} className="mr-2 animate-spin" aria-hidden /> Opening Email Assistant…
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="mail-fit flex min-h-0 flex-1 items-center justify-center bg-card p-6">
        <div className="max-w-sm text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-600 text-white">
            <Mail size={28} aria-hidden />
          </span>
          <h1 className="mt-3 text-lg font-semibold text-foreground">Email Assistant</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {!isAdmin
              ? 'The Company Mailbox Is Not Connected Yet. Ask an Admin to Connect It in Email Assistant.'
              : account && !account.enabled
                ? `The Mailbox ${account.email} Is Switched Off. Switch It On in the Mail Account Settings.`
                : 'Connect Your Mailbox to Read, Write and Send Mail From Here. It Stays in Step With Zoho Mail and Your Phone.'}
          </p>
          {mailboxError ? <p className="mt-2 text-sm text-red-700">{mailboxError}</p> : null}
          {isAdmin ? (
            <button
              type="button"
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-md bg-amber-600 px-4 text-sm font-semibold text-white hover:bg-amber-700"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={15} aria-hidden /> {account ? 'Mail Account Settings' : 'Connect Mailbox'}
            </button>
          ) : null}
        </div>
        {dialogs}
      </div>
    )
  }

  const showFolders = !compact || pane === 'folders'
  const showList = !compact || pane === 'list'
  const showReader = !compact || pane === 'reader'
  const fromSelf = role === 'sent' || role === 'drafts'

  return (
    <div className="mail-fit flex min-h-0 min-w-0 flex-1 bg-card text-foreground">
      {showFolders ? (
        <nav className={cn('flex min-h-0 shrink-0 flex-col border-r border-stone-200 bg-stone-50', compact ? 'w-full' : 'w-56')} aria-label="Mailboxes">
          <div className="flex h-12 shrink-0 items-center px-4">
            <h1 className="text-[15px] font-semibold text-foreground">Mailboxes</h1>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {folders.map((f, index) => {
              const Icon = f.role ? ROLE_ICON[f.role] : Folder
              const count = f.role === 'drafts' ? f.total : f.unread
              const active = f.path === folderPath
              const firstCustom = !f.role && (index === 0 || Boolean(folders[index - 1].role))
              return (
                <div key={f.path}>
                  {firstCustom ? <p className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{identity?.email}</p> : null}
                  <button
                    type="button"
                    className={cn(
                      'flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-sm',
                      active ? 'bg-amber-600 font-medium text-white' : 'text-foreground hover:bg-stone-200/70',
                    )}
                    style={{ paddingLeft: `${0.5 + (f.role ? 0 : f.depth) * 0.9}rem` }}
                    aria-current={active ? 'page' : undefined}
                    data-keep-case={f.role ? undefined : true}
                    onClick={() => selectFolder(f.path)}
                  >
                    <Icon size={16} className={cn('shrink-0', active ? 'text-white' : 'text-amber-700')} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{folderLabel(f)}</span>
                    {count > 0 ? <span className={cn('shrink-0 text-xs tabular-nums', active ? 'text-white' : 'text-muted-foreground')}>{count}</span> : null}
                  </button>
                </div>
              )
            })}
            {!folders.length && !mailboxError ? (
              <p className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                <Loader2 size={14} className="animate-spin" aria-hidden /> Loading…
              </p>
            ) : null}
            {mailboxError ? <p className="px-2 py-3 text-xs text-red-700">{mailboxError}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-stone-200 px-2 py-1.5">
            <p className="flex h-8 min-w-0 flex-1 items-center truncate px-1 text-xs text-muted-foreground" title={identity?.email}>
              {identity?.email}
              {canEdit ? '' : ' · View Only'}
            </p>
            {isAdmin ? (
              <button type="button" className={paneBtn} title="Mail Account Settings" aria-label="Mail Account Settings" onClick={() => setSettingsOpen(true)}>
                <Settings size={16} aria-hidden />
              </button>
            ) : null}
          </div>
        </nav>
      ) : null}

      {showList ? (
        <section className={cn('flex min-h-0 shrink-0 flex-col border-r border-stone-200 bg-card', compact ? 'w-full' : 'w-[22rem]')} aria-label="Messages">
          <div className="shrink-0 border-b border-stone-200 px-3 pb-2 pt-1.5">
            <div className="flex items-center gap-0.5">
              {compact ? (
                <button type="button" className={cn(paneBtn, 'w-auto gap-0.5 px-1 text-amber-700')} onClick={() => setPane('folders')}>
                  <ChevronLeft size={18} aria-hidden /> <span className="text-sm">Mailboxes</span>
                </button>
              ) : null}
              <div className="min-w-0 flex-1 px-1">
                <h2 className="truncate text-[15px] font-semibold leading-tight text-foreground">{folder ? folderLabel(folder) : 'Inbox'}</h2>
                <p className="truncate text-[11px] leading-tight text-muted-foreground">
                  {listLoading
                    ? 'Loading…'
                    : search || filter !== 'all'
                      ? `${total} Found`
                      : `${total} Message${total === 1 ? '' : 's'}${folder && folder.unread > 0 && role !== 'drafts' ? `, ${folder.unread} Unread` : ''}`}
                </p>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={cn(paneBtn, filter !== 'all' && 'bg-amber-600 text-white hover:bg-amber-600 hover:text-white')} title={`Filter and Options (Showing: ${FILTER_LABEL[filter]})`} aria-label="Filter and Options">
                    <ListFilter size={16} aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup value={filter} onValueChange={(value) => setFilter(value as MailListFilter)}>
                    {(Object.keys(FILTER_LABEL) as MailListFilter[]).map((value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {FILTER_LABEL[value]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem checked={autoPictures} onCheckedChange={(checked) => setLoadPictures(Boolean(checked))}>
                    Load Pictures in Mails
                  </DropdownMenuCheckboxItem>
                  {canEdit && role !== 'drafts' ? (
                    <DropdownMenuItem inset disabled={!folder || folder.unread === 0} onSelect={() => void markFolderRead()}>
                      Mark All as Read
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
              {canEdit ? (
                <button
                  type="button"
                  className={cn(paneBtn, selecting && 'bg-amber-600 text-white hover:bg-amber-600 hover:text-white')}
                  title={selecting ? 'Stop Selecting' : 'Select Mails'}
                  aria-label={selecting ? 'Stop Selecting' : 'Select Mails'}
                  aria-pressed={selecting}
                  disabled={!messages.length}
                  onClick={() => (selecting ? stopSelecting() : setChosen([]))}
                >
                  <CircleCheck size={16} aria-hidden />
                </button>
              ) : null}
              <button type="button" className={paneBtn} title="Get New Mail" aria-label="Get New Mail" disabled={refreshing} onClick={() => void refreshNow()}>
                <RotateCw size={16} className={refreshing ? 'animate-spin' : undefined} aria-hidden />
              </button>
              {canEdit ? (
                <button type="button" className={cn(paneBtn, 'text-amber-700')} title="New Message" aria-label="New Message" onClick={() => composeNew()}>
                  <SquarePen size={17} aria-hidden />
                </button>
              ) : null}
            </div>
            {selecting ? (
              <div className="mt-1.5 flex h-8 items-center gap-0.5 rounded-lg bg-stone-100 pl-2.5 pr-1">
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{chosen.length} Selected</span>
                <button
                  type="button"
                  className={rowBtn}
                  title={chosen.length === messages.length ? 'Select None' : 'Select All'}
                  aria-label={chosen.length === messages.length ? 'Select None' : 'Select All'}
                  onClick={() => setChosen(chosen.length === messages.length ? [] : messages.map((m) => m.uid))}
                >
                  <CheckCheck size={15} aria-hidden />
                </button>
                {role === 'drafts' ? null : (
                  <>
                    <button
                      type="button"
                      className={rowBtn}
                      disabled={!chosen.length}
                      title={chosenRows.some((m) => !m.seen) ? 'Mark as Read' : 'Mark as Unread'}
                      aria-label={chosenRows.some((m) => !m.seen) ? 'Mark as Read' : 'Mark as Unread'}
                      onClick={() => void actOnMany(chosen, chosenRows.some((m) => !m.seen) ? 'read' : 'unread')}
                    >
                      {chosenRows.some((m) => !m.seen) ? <MailOpen size={15} aria-hidden /> : <Mail size={15} aria-hidden />}
                    </button>
                    <button type="button" className={rowBtn} disabled={!chosen.length} title="Flag" aria-label="Flag" onClick={() => void actOnMany(chosen, 'flag')}>
                      <Flag size={15} aria-hidden />
                    </button>
                    {role === 'archive' ? null : (
                      <button type="button" className={rowBtn} disabled={!chosen.length} title="Archive" aria-label="Archive" onClick={() => void actOnMany(chosen, 'archive')}>
                        <Archive size={15} aria-hidden />
                      </button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" className={rowBtn} disabled={!chosen.length} title="Move to a Folder" aria-label="Move to a Folder">
                          <FolderInput size={15} aria-hidden />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                        {folders
                          .filter((f) => f.path !== folderPath && f.role !== 'drafts' && f.role !== 'trash')
                          .map((f) => (
                            <DropdownMenuItem key={f.path} data-keep-case={f.role ? undefined : true} onSelect={() => void actOnMany(chosen, { moveTo: f })}>
                              <span style={{ paddingLeft: `${(f.role ? 0 : f.depth) * 0.9}rem` }}>{folderLabel(f)}</span>
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}
                <button
                  type="button"
                  className={cn(rowBtn, 'hover:bg-red-100 hover:text-red-700')}
                  disabled={!chosen.length}
                  title={role === 'trash' || role === 'junk' || role === 'drafts' ? 'Delete for Good' : 'Move to Trash'}
                  aria-label="Delete"
                  onClick={() => void actOnMany(chosen, 'trash')}
                >
                  <Trash2 size={15} aria-hidden />
                </button>
                <button type="button" className="ml-1 h-6 shrink-0 rounded px-1.5 text-sm font-semibold text-amber-700 hover:bg-stone-200" onClick={stopSelecting}>
                  Done
                </button>
              </div>
            ) : (
              <div className="relative mt-1.5 text-muted-foreground">
                <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2" aria-hidden />
                <input
                  value={searchText}
                  aria-label="Search This Mailbox"
                  placeholder="Search"
                  className="h-8 w-full rounded-lg border-0 bg-stone-100 pl-8 pr-8 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-amber-500"
                  onChange={(e) => setSearchText(e.target.value)}
                />
                {searchText ? (
                  <button type="button" className="absolute right-2 top-1/2 z-10 -translate-y-1/2 hover:text-foreground" aria-label="Clear Search" onClick={() => setSearchText('')}>
                    <X size={14} />
                  </button>
                ) : null}
              </div>
            )}
          </div>

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" onKeyDown={onListKeyDown}>
            {listLoading ? (
              <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <Loader2 size={15} className="animate-spin" aria-hidden /> Loading Mails…
              </p>
            ) : listFailed ? (
              <div className="space-y-2 p-4 text-center">
                <p className="text-sm text-red-700">{listFailed}</p>
                <div className="flex justify-center gap-2">
                  <button type="button" className="text-sm font-medium text-amber-700 hover:underline" onClick={() => void loadList({ folder: folderPath, search, filter })}>
                    Try Again
                  </button>
                  {isAdmin ? (
                    <button type="button" className="text-sm font-medium text-amber-700 hover:underline" onClick={() => setSettingsOpen(true)}>
                      Mail Account Settings
                    </button>
                  ) : null}
                </div>
              </div>
            ) : !messages.length ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{search || filter !== 'all' ? 'No Mails Found.' : 'No Mail.'}</p>
            ) : (
              <>
                {messages.map((row) => {
                  const isChosen = chosen.includes(row.uid)
                  // While mails are being chosen, the chosen ones stand out, not the open one.
                  const active = row.uid === selectedUid && !selecting
                  const who = fromSelf ? addressLine(row.to) || '(No Recipient)' : displayName(row.from)
                  return (
                    <div key={row.uid} className={cn('group relative border-b border-stone-200', active ? 'bg-amber-600 text-white' : isChosen ? 'bg-amber-100' : 'hover:bg-stone-50')} onContextMenu={(e) => openRowMenu(e, row)}>
                      <button
                        type="button"
                        data-uid={row.uid}
                        data-keep-case
                        aria-pressed={selecting ? isChosen : undefined}
                        className="flex w-full gap-1.5 py-2 pl-2 pr-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500"
                        onClick={(e) => onRowClick(e, row)}
                      >
                        {selecting ? (
                          <span className="flex shrink-0 pt-0.5" aria-hidden>
                            {isChosen ? <CircleCheck size={18} className="fill-amber-600 text-white" /> : <Circle size={18} className="text-stone-400" />}
                          </span>
                        ) : null}
                        <span className="flex w-3.5 shrink-0 justify-center pt-1.5" aria-hidden>
                          {!row.seen && !row.draft ? (
                            <span className={cn('h-2.5 w-2.5 rounded-full', active ? 'bg-white' : 'bg-amber-600')} />
                          ) : row.answered ? (
                            <Reply size={12} className={active ? 'text-white/80' : 'text-muted-foreground'} />
                          ) : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-2">
                            <span className={cn('min-w-0 flex-1 truncate text-sm', !row.seen && !row.draft ? 'font-bold' : 'font-semibold')}>{who}</span>
                            <span className={cn('shrink-0 text-xs', active ? 'text-white/85' : 'text-muted-foreground')}>{formatListDate(row.date)}</span>
                          </span>
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-[13px]">{row.subject}</span>
                            {row.hasAttachments ? <Paperclip size={12} className={cn('shrink-0', active ? 'text-white/85' : 'text-muted-foreground')} aria-label="Has Attachments" /> : null}
                            {row.flagged ? <Flag size={12} className={cn('shrink-0', active ? 'fill-white text-white' : 'fill-orange-500 text-orange-500')} aria-label="Flagged" /> : null}
                          </span>
                          <span className={cn('line-clamp-2 text-[13px] leading-snug', active ? 'text-white/85' : 'text-muted-foreground')}>{row.preview || ' '}</span>
                        </span>
                      </button>
                      {canEdit && role !== 'drafts' && !selecting ? (
                        // Quick actions, over the date while the pointer is on the mail.
                        <div className="absolute right-1.5 top-1 hidden items-center gap-0.5 rounded-md border border-stone-200 bg-card p-0.5 shadow-sm group-hover:flex">
                          <button type="button" className={rowBtn} title="Reply" aria-label="Reply" onClick={() => actOnRow(row, 'reply')}>
                            <Reply size={14} aria-hidden />
                          </button>
                          {role === 'archive' ? null : (
                            <button type="button" className={rowBtn} title="Archive" aria-label="Archive" onClick={() => actOnRow(row, 'archive')}>
                              <Archive size={14} aria-hidden />
                            </button>
                          )}
                          <button type="button" className={rowBtn} title={row.flagged ? 'Remove Flag' : 'Flag'} aria-label={row.flagged ? 'Remove Flag' : 'Flag'} onClick={() => actOnRow(row, 'flag')}>
                            <Flag size={14} className={row.flagged ? 'fill-orange-500 text-orange-500' : undefined} aria-hidden />
                          </button>
                          <button type="button" className={rowBtn} title={row.seen ? 'Mark as Unread' : 'Mark as Read'} aria-label={row.seen ? 'Mark as Unread' : 'Mark as Read'} onClick={() => actOnRow(row, row.seen ? 'unread' : 'read')}>
                            {row.seen ? <Mail size={14} aria-hidden /> : <MailOpen size={14} aria-hidden />}
                          </button>
                          <button type="button" className={cn(rowBtn, 'hover:bg-red-100 hover:text-red-700')} title={role === 'trash' || role === 'junk' ? 'Delete for Good' : 'Move to Trash'} aria-label="Delete" onClick={() => actOnRow(row, 'trash')}>
                            <Trash2 size={14} aria-hidden />
                          </button>
                        </div>
                      ) : null}
                      {role === 'drafts' && canEdit && !selecting ? (
                        <button
                          type="button"
                          className="absolute bottom-1.5 right-2 hidden h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-red-50 hover:text-red-700 group-hover:flex"
                          title="Delete Draft"
                          aria-label="Delete Draft"
                          onClick={() => void deleteDraft(row)}
                        >
                          <Trash2 size={14} aria-hidden />
                        </button>
                      ) : null}
                    </div>
                  )
                })}
                {messages.length < total ? (
                  <button type="button" className="flex h-10 w-full items-center justify-center gap-2 text-sm font-medium text-amber-700 hover:bg-stone-50 disabled:opacity-60" disabled={moreBusy} onClick={() => void loadMore()}>
                    {moreBusy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null} Load More ({messages.length} of {total})
                  </button>
                ) : null}
              </>
            )}
          </div>
        </section>
      ) : null}

      {showReader ? (
        <MailMessageView
          message={message}
          thread={message && thread.key === `${message.folder}|${message.uid}` ? thread.items : []}
          loading={messageState === 'loading'}
          error={messageState === 'error' ? messageError : ''}
          folderRole={role}
          folders={folders}
          canEdit={canEdit}
          showBack={compact}
          onBack={() => {
            closeMessage()
            setPane('list')
          }}
          onAction={(action) => void act(action)}
          onMove={(to) => {
            if (message) moveTo({ folder: message.folder, uid: message.uid }, to)
          }}
          onReplyTo={(mail, mode) => composeReply(mail, mode)}
          onThreadSeen={(item) => {
            // A view-only reader does not mark mail read (the mail service leaves it unread too).
            if (!canEdit) return
            setThread((prev) => ({ ...prev, items: prev.items.map((t) => (t.folder === item.folder && t.uid === item.uid ? { ...t, seen: true } : t)) }))
            if (item.folder === folderPath) patchRow(item.uid, { seen: true })
            bumpUnread(item.folder, -1)
          }}
          onComposeTo={(address) => {
            if (canEdit) composeNew([address.toLowerCase()])
          }}
        />
      ) : null}
      {rowMenu ? (
        <MailRowMenu
          at={rowMenu.at}
          row={messages.find((m) => m.uid === rowMenu.row.uid) ?? rowMenu.row}
          group={rowMenu.uids.length > 1 ? messages.filter((m) => rowMenu.uids.includes(m.uid)) : undefined}
          folderRole={role}
          folderPath={folderPath}
          folders={folders}
          onAction={(action) => {
            if (rowMenu.uids.length === 1) actOnRow(rowMenu.row, action)
            else if (action !== 'reply' && action !== 'replyAll' && action !== 'forward') void actOnMany(rowMenu.uids, action)
          }}
          onMove={(to) => {
            if (rowMenu.uids.length === 1) moveTo({ folder: folderPath, uid: rowMenu.row.uid }, to)
            else void actOnMany(rowMenu.uids, { moveTo: to })
          }}
          onClose={closeRowMenu}
        />
      ) : null}
      {dialogs}
    </div>
  )
}
