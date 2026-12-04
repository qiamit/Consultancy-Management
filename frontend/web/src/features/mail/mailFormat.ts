import type { MailAddress, MailFolder, MailRole } from './mailApi'

const IST = 'Asia/Kolkata'
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: IST })

/** List rows, like a mail app: the time for today, "Yesterday", the weekday this week, else the date. */
export function formatListDate(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (dayKey(date) === dayKey(now)) return date.toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()
  if (dayKey(date) === dayKey(new Date(now.getTime() - 86_400_000))) return 'Yesterday'
  if (now.getTime() - date.getTime() < 6 * 86_400_000 && date < now) return date.toLocaleDateString('en-IN', { timeZone: IST, weekday: 'long' })
  return date.toLocaleDateString('en-GB', { timeZone: IST, day: '2-digit', month: '2-digit', year: '2-digit' })
}

export function formatFullDate(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date
    .toLocaleString('en-IN', { timeZone: IST, day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\b(am|pm)\b/, (half) => half.toUpperCase())
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const displayName = (a: MailAddress | undefined | null) => (a?.name && a.name !== a.address ? a.name : a?.address || 'Unknown Sender')

export const addressLine = (list: MailAddress[]) => list.map((a) => displayName(a)).join(', ')

export const fullAddress = (a: MailAddress) => (a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address)

export function initials(a: MailAddress | undefined | null): string {
  const words = displayName(a).replace(/[^\p{L}\p{N}\s@.]/gu, ' ').split(/[\s@.]+/).filter(Boolean)
  const first = Array.from(words[0] ?? '?')[0] ?? '?'
  const second = words.length > 1 ? (Array.from(words[1])[0] ?? '') : ''
  return `${first}${second}`.toUpperCase()
}

/** A steady colour per sender for the round avatar (no violet: owner's theme rule). */
const AVATAR_COLOURS = ['#0a84ff', '#30a46c', '#f59e0b', '#ef4444', '#06b6d4', '#64748b', '#d97706', '#0f766e']
export function avatarColour(a: MailAddress | undefined | null): string {
  const key = (a?.address || a?.name || '').toLowerCase()
  let sum = 0
  for (let i = 0; i < key.length; i += 1) sum = (sum * 31 + key.charCodeAt(i)) >>> 0
  return AVATAR_COLOURS[sum % AVATAR_COLOURS.length]
}

export const EMAIL_PATTERN = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

/** "Name <a@b.in>" or a bare address → the address, lower case. */
export function addressOf(entry: string): string {
  return (entry.match(/<([^<>]+)>\s*$/)?.[1] ?? entry).trim().toLowerCase()
}

export function withPrefix(prefix: 'Re' | 'Fwd', subject: string): string {
  const clean = subject === '(No Subject)' ? '' : subject.trim()
  const already = prefix === 'Re' ? /^re\s*:/i : /^(fwd?|fw)\s*:/i
  return already.test(clean) ? clean : `${prefix}: ${clean}`
}

export const ROLE_LABEL: Record<MailRole, string> = {
  inbox: 'Inbox',
  drafts: 'Drafts',
  sent: 'Sent',
  archive: 'Archive',
  junk: 'Junk',
  trash: 'Trash',
}

export const folderLabel = (folder: MailFolder) => (folder.role ? ROLE_LABEL[folder.role] : folder.name)

/** Files the app shows in its own viewer; everything else is only downloaded. */
export function canPreview(contentType: string): boolean {
  return /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/i.test(contentType.trim())
}

/** http(s) links and mail addresses in plain text, as parts to render. */
export function linkParts(text: string): Array<{ text: string; href?: string }> {
  const parts: Array<{ text: string; href?: string }> = []
  const pattern = /(https?:\/\/[^\s<>"')\]]+)|([^\s<>()[\],;:"]+@[^\s<>()[\],;:"]+\.[a-z]{2,})/gi
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) parts.push({ text: text.slice(last, at) })
    const found = match[0].replace(/[.,;:!?]+$/, '')
    parts.push({ text: found, href: match[1] ? found : `mailto:${found}` })
    last = at + found.length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

/** Whether a mail's HTML asks for anything from the internet (pictures, mostly); those wait for "Load Pictures". */
export function hasRemoteContent(html: string): boolean {
  return /<img[^>]+src\s*=\s*["']?\s*(https?:)?\/\//i.test(html) || /url\(\s*["']?\s*(https?:)?\/\//i.test(html) || /<[^>]+\sbackground\s*=\s*["']?\s*https?:/i.test(html)
}

/** The app's viewer tells a picture from a PDF by the file name; a picture without an extension gets one. */
export function viewerName(file: { filename: string; contentType: string }): string {
  const image = file.contentType.trim().toLowerCase().match(/^image\/(png|jpe?g|gif|webp)$/)
  if (!image) return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.filename) ? `${file.filename}.pdf` : file.filename
  return /\.(png|jpe?g|gif|webp)$/i.test(file.filename) ? file.filename : `${file.filename}.${image[1]}`
}
