import { supabase } from '@/lib/supabaseClient'

/**
 * Email Assistant: the admin's own mailbox, live over IMAP / SMTP through the functions service (/mail/*).
 * Nothing is copied into the app: what is read, moved, deleted or sent here is the same in Zoho Mail and Apple Mail.
 */
export type MailRole = 'inbox' | 'drafts' | 'sent' | 'archive' | 'junk' | 'trash'

export type MailFolder = {
  path: string
  name: string
  role: MailRole | ''
  depth: number
  total: number
  unread: number
}

export type MailAddress = { name: string; address: string }

export type MailSummary = {
  uid: number
  subject: string
  from: MailAddress
  to: MailAddress[]
  date: string | null
  seen: boolean
  flagged: boolean
  answered: boolean
  draft: boolean
  size: number
  hasAttachments: boolean
  preview: string
}

/** One mail of a conversation: it can sit in another folder than the open one (my own reply is in Sent). */
export type MailThreadItem = MailSummary & { folder: string; folderRole: MailRole | '' }

export type MailAttachment = { index: number; filename: string; contentType: string; size: number }

/** The mail a reply or a forward is built on; the server quotes it. */
export type MailQuoteRef = { folder: string; uid: number; mode: 'reply' | 'forward' }

export type MailMessage = {
  uid: number
  folder: string
  subject: string
  from: MailAddress[]
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  replyTo: MailAddress[]
  date: string | null
  messageId: string | null
  html: string
  text: string
  htmlDropped: boolean
  attachments: MailAttachment[]
  seen: boolean
  flagged: boolean
  answered: boolean
  draft: boolean
  quote: MailQuoteRef | null
}

export type MailListFilter = 'all' | 'unread' | 'flagged'

export type MailUpload = { filename: string; contentType: string; content: string; size: number }

export type MailDraftInput = {
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  /** The message as plain text, and as the formatted text of the writing box. */
  text: string
  html?: string
  attachments: Array<Omit<MailUpload, 'size'>>
  /** Attachments carried over from a mail already in the mailbox (a forward, or the draft being edited). */
  keep?: { folder: string; uid: number; indexes: number[] }
  quote?: MailQuoteRef
  /** The saved draft this replaces. */
  draftUid?: number
}

/** The mailbox connector row (one per admin). The app password is set once and never read back. */
export type MailAccount = {
  id: string
  email: string
  username: string
  imap_host: string
  imap_port: number
  smtp_host: string
  smtp_port: number
  enabled: boolean
  password_set: boolean
  display_name: string | null
  signature: string | null
  last_error: string | null
}

/** What the mail screen needs to know of the mailbox it works in (no host, user name or password). */
export type MailIdentity = Pick<MailAccount, 'email' | 'display_name' | 'signature' | 'enabled' | 'password_set'>

export type MailAccess = {
  /** The caller's Module Access level for Email Assistant: View reads, Edit also writes and sends. */
  level: 'view' | 'edit'
  /** True when the mailbox is one the caller connected themself. */
  own: boolean
  mailbox: MailIdentity | null
}

export type MailAccountFields = Pick<
  MailAccount,
  'email' | 'username' | 'imap_host' | 'imap_port' | 'smtp_host' | 'smtp_port' | 'enabled' | 'display_name' | 'signature'
>

/** Development only: point the mail calls at a local test server. Never set in a build that is released. */
const devBase = import.meta.env.DEV ? String(import.meta.env.VITE_MAIL_API_URL ?? '').trim() : ''
const base = () => devBase || `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`

async function post(path: string, body: unknown): Promise<Response> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Session Expired. Please Log In Again.')
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string
  let res: Response
  try {
    res = await fetch(`${base()}/mail/${path}`, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'x-user-jwt': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    })
  } catch {
    throw new Error('Could Not Reach the Mail Service. Check the Internet Connection and Try Again.')
  }
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(String(payload?.error || `Request Failed (${res.status})`))
  }
  return res
}

async function call<T>(path: string, body: unknown = {}): Promise<T> {
  return (await (await post(path, body)).json()) as T
}

/** The mailbox this login works in. Someone the admin let in (Module Access) works in the company mailbox. */
export function fetchMailAccess(): Promise<MailAccess> {
  return call('account')
}

export function fetchFolders(): Promise<{ email: string; folders: MailFolder[] }> {
  return call('folders')
}

export function fetchUnread(): Promise<{ unread: number; total: number }> {
  return call('unread')
}

export function fetchMessages(input: {
  folder: string
  offset?: number
  limit?: number
  search?: string
  filter?: MailListFilter
}): Promise<{ total: number; messages: MailSummary[] }> {
  return call('list', input)
}

export async function fetchMessage(folder: string, uid: number, markRead = true): Promise<MailMessage> {
  const { message } = await call<{ message: MailMessage }>('message', { folder, uid, markRead })
  return message
}

/** The whole chain of replies the mail belongs to, oldest first (found in this folder, Inbox, Sent and Archive). */
export async function fetchThread(folder: string, uid: number): Promise<MailThreadItem[]> {
  const { messages } = await call<{ messages: MailThreadItem[] }>('thread', { folder, uid })
  return messages
}

/** The attachment as a file of its own type (the service always sends it as a plain download). */
export async function fetchAttachment(folder: string, uid: number, attachment: MailAttachment): Promise<Blob> {
  const res = await post('attachment', { folder, uid, index: attachment.index })
  return new Blob([await res.arrayBuffer()], { type: attachment.contentType || 'application/octet-stream' })
}

export function setFlags(folder: string, uids: number[], flags: { seen?: boolean; flagged?: boolean }): Promise<unknown> {
  return call('flags', { folder, uids, ...flags })
}

/** Every mail of the folder, also the ones the screen has not loaded yet. */
export function markAllRead(folder: string): Promise<unknown> {
  return call('flags', { folder, all: true, seen: true })
}

export function moveMessages(folder: string, uids: number[], target: { toRole: MailRole } | { toPath: string }): Promise<{ to: string }> {
  return call('move', { folder, uids, ...target })
}

export function deleteMessages(folder: string, uids: number[]): Promise<{ permanent: boolean }> {
  return call('delete', { folder, uids })
}

/** Answers with where the draft now is, and its files as a mail lists them (to carry on from, not upload again). */
export function saveDraft(input: MailDraftInput): Promise<{ folder: string; uid: number | null; attachments: MailAttachment[] }> {
  return call('draft', input)
}

export function sendMail(input: MailDraftInput): Promise<{ sent: boolean; to: string[]; notes: string[] }> {
  return call('send', input)
}

export async function getMailAccount(): Promise<MailAccount | null> {
  // Every column of the caller's own row (RLS); the password is not in this table.
  const { data, error } = await supabase.from('assistant_mail_accounts').select('*').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return null
  const row = data as Record<string, unknown>
  return {
    id: String(row.id),
    email: String(row.email ?? ''),
    username: String(row.username ?? ''),
    imap_host: String(row.imap_host ?? ''),
    imap_port: Number(row.imap_port ?? 993),
    smtp_host: String(row.smtp_host ?? ''),
    smtp_port: Number(row.smtp_port ?? 465),
    enabled: row.enabled !== false,
    password_set: row.password_set === true,
    display_name: row.display_name ? String(row.display_name) : null,
    signature: row.signature ? String(row.signature) : null,
    last_error: row.last_error ? String(row.last_error) : null,
  }
}

export async function saveMailAccount(existing: MailAccount | null, fields: MailAccountFields, password: string): Promise<void> {
  const write = existing
    ? supabase.from('assistant_mail_accounts').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', existing.id)
    : supabase.from('assistant_mail_accounts').insert(fields)
  const { error } = await write
  if (error) throw new Error(error.message)
  if (password) {
    const { error: pwError } = await supabase.rpc('assistant_mail_password_set', { p_password: password })
    if (pwError) throw new Error(pwError.message)
  }
}

export async function disconnectMailAccount(id: string): Promise<void> {
  const { error } = await supabase.from('assistant_mail_accounts').delete().eq('id', id)
  if (error) throw new Error(error.message)
}
