// Email Assistant (the app's own mail screen): live IMAP / SMTP on the admin's connected mailbox
// (assistant_mail_accounts, the same connector QE Assistant used). Folders, lists, reading, flags, moving, drafts and
// sending all happen on the mail server itself, so Zoho Mail / Apple Mail and this screen always show the same
// mailbox. Passwords are read only through the service-only RPC assistant_mail_password_for_service and are never
// logged or returned.

import crypto from 'node:crypto'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'

const PAGE_DEFAULT = 50
const PAGE_MAX = 100
const PREVIEW_BYTES = 1536
const PREVIEW_BYTES_HTML = 8192
const PREVIEW_CHARS = 180
const PREVIEW_CACHE_MAX = 6000
const MAX_SOURCE_BYTES = 30 * 1024 * 1024
const MAX_HTML_CHARS = 6 * 1024 * 1024
const SOURCE_CACHE_BYTES = 60 * 1024 * 1024
const MAX_ATTACH_BYTES = 20 * 1024 * 1024
const MAX_ATTACH_FILES = 20
const MAX_RECIPIENTS = 50
const MAX_TEXT_CHARS = 200_000
const MAX_BODY_HTML_CHARS = 600_000
const SEND_LIMIT_HOUR = 60
const IDLE_CLOSE_MS = 3 * 60 * 1000
const FOLDER_CACHE_MS = 60 * 1000
const SENT_COPY_WAIT_MS = 2500
const THREAD_MAX_IDS = 12
const THREAD_MAX_MAILS = 40
const BODY_LIMIT_SMALL = 64 * 1024
const BODY_LIMIT_COMPOSE = 30 * 1024 * 1024
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

const ROLE_BY_FLAG = {
  '\\Inbox': 'inbox',
  '\\Sent': 'sent',
  '\\Drafts': 'drafts',
  '\\Trash': 'trash',
  '\\Junk': 'junk',
  '\\Archive': 'archive',
}
const ROLE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']
const ROLE_NEW_FOLDER = { archive: 'Archive', trash: 'Trash', junk: 'Spam', drafts: 'Drafts', sent: 'Sent' }

function httpError(status, message) {
  return Object.assign(new Error(message), { statusCode: status })
}

/** A connection error without anything secret, short enough to show in the app. */
function safeError(err) {
  const text = String(err?.responseText || err?.response || err?.message || err || 'Unknown error')
  if (/auth|login|credential|password/i.test(text)) {
    return 'Mailbox sign-in failed. Check the user name and the App Password in Email Assistant settings (and that IMAP is on in the mail account).'
  }
  return text.replace(/\s+/g, ' ').slice(0, 300)
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n)
      return code > 31 && code < 0x10ffff ? String.fromCodePoint(code) : ' '
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

/** What the user typed, as HTML: escaped, links clickable, line breaks kept. */
function textToHtml(text) {
  return escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>')
    .replace(/\r?\n/g, '<br>\n')
}

/**
 * The formatted message from the new-message window (bold, colour, lists, links). The window already cleans it to a
 * short list of formatting tags; this is the second check before it goes into a mail: nothing that runs or loads.
 */
function composeHtml(html) {
  let out = String(html || '')
  let before
  do {
    before = out
    out = out
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|iframe|object|embed|form|svg|math|template|noscript|title|head|textarea|select)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<\/?(script|style|iframe|object|embed|form|svg|math|template|noscript|title|head|html|body|meta|link|base|input|button|textarea|select|img|picture|source|video|audio)\b[^>]*>?/gi, '')
      // Only inside a tag, so the same letters in the message's own words are left alone.
      .replace(/<[a-z][^>]*>/gi, (tag) =>
        tag
          .replace(/\s(on[a-z]+|srcdoc|formaction|background)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
          .replace(/(href|src|action)\s*=\s*(["']?)\s*(javascript|vbscript|data)\s*:/gi, '$1=$2#blocked:'),
      )
  } while (out !== before)
  return out
}

function decodeTransfer(buffer, encoding) {
  const kind = String(encoding || '').toLowerCase()
  if (kind === 'base64') {
    // Padding and line breaks out; a cut-off tail still decodes (only a lone last character cannot).
    const clean = buffer.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '')
    return Buffer.from(clean.length % 4 === 1 ? clean.slice(0, -1) : clean, 'base64')
  }
  if (kind === 'quoted-printable') {
    const text = buffer
      .toString('latin1')
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    return Buffer.from(text, 'latin1')
  }
  return buffer
}

function decodeCharset(buffer, charset) {
  const label = String(charset || 'utf-8').trim().toLowerCase()
  try {
    return new TextDecoder(label, { fatal: false }).decode(buffer)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer)
  }
}

function address(a) {
  return { name: String(a?.name ?? '').trim(), address: String(a?.address ?? '').trim() }
}

function envelopeList(list) {
  return (Array.isArray(list) ? list : []).filter((a) => a?.address || a?.name).map(address)
}

/** mailparser address objects ({ value: [...] }, or an array of them) as a flat list. */
function parsedList(field) {
  return [].concat(field || []).flatMap((group) => (group?.value || []).flatMap((a) => (a.group ? a.group : [a]))).filter((a) => a?.address || a?.name).map(address)
}

function addressText(list) {
  return list.map((a) => (a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address)).join(', ')
}

function roleOf(box) {
  if (String(box.path).toUpperCase() === 'INBOX') return 'inbox'
  if (box.specialUse && ROLE_BY_FLAG[box.specialUse]) return ROLE_BY_FLAG[box.specialUse]
  // Only top-level folders are guessed by name; a sub-folder called "Sent" is the user's own.
  if (box.parentPath) return ''
  const name = String(box.name || '').trim().toLowerCase()
  if (/^sent( items| mail| messages)?$/.test(name)) return 'sent'
  if (/^drafts?$/.test(name)) return 'drafts'
  if (/^(trash|bin|deleted( items| messages)?)$/.test(name)) return 'trash'
  if (/^(spam|junk|junk e-?mail|bulk mail)$/.test(name)) return 'junk'
  if (/^archives?$/.test(name)) return 'archive'
  return ''
}

/** The body part a preview line is read from, and whether the mail carries attachments. */
function inspectStructure(root) {
  let plain = null
  let html = null
  let attachments = false
  const walk = (node) => {
    if (!node) return
    const type = String(node.type || '').toLowerCase()
    if (Array.isArray(node.childNodes) && node.childNodes.length) {
      node.childNodes.forEach(walk)
      return
    }
    const disposition = String(node.disposition || '').toLowerCase()
    const named = Boolean(node.dispositionParameters?.filename || node.parameters?.name)
    if (disposition === 'attachment' || (named && !node.id) || (!type.startsWith('text/') && disposition !== 'inline' && !node.id)) {
      attachments = true
      return
    }
    if (type === 'text/plain' && !plain) plain = node
    if (type === 'text/html' && !html) html = node
  }
  walk(root)
  const node = plain || html
  return {
    attachments,
    preview: node
      ? { part: node.part || '1', encoding: node.encoding, charset: node.parameters?.charset, html: node === html }
      : null,
  }
}

function cleanList(value) {
  const list = (Array.isArray(value) ? value : String(value ?? '').split(/[,;\n]/)).map((s) => String(s ?? '').trim()).filter(Boolean)
  // "Name <a@b.in>" or a bare address; only the address is kept.
  return [...new Set(list.map((entry) => (entry.match(/<([^<>]+)>\s*$/)?.[1] ?? entry).trim().toLowerCase()))]
}

/** The files of a parsed mail the reader lists (pictures placed inside the mail's own text are left out). */
function attachmentList(parsed) {
  return (parsed.attachments || [])
    .map((a, index) => ({
      index,
      filename: String(a.filename || `attachment-${index + 1}`),
      contentType: String(a.contentType || 'application/octet-stream'),
      size: Number(a.size ?? a.content?.length ?? 0),
      inline: Boolean(a.related),
    }))
    .filter((a) => !a.inline)
}

function uidList(value) {
  const list = (Array.isArray(value) ? value : [value]).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
  if (!list.length || list.length > 500) throw httpError(400, 'Choose the mails first.')
  return [...new Set(list)]
}

function folderPath(value) {
  const path = String(value ?? '').trim()
  if (!path || path.length > 500 || /[\r\n\0]/.test(path)) throw httpError(400, 'Mailbox folder is missing.')
  return path
}

export function createMailApi({ rest, mailAccessOf, logEmail, readBody, json }) {
  /** accountId -> { key, client, ready, timer } */
  const pool = new Map()
  const folderCache = new Map()
  const previewCache = new Map()
  /** key -> Buffer of a mail's source, newest last; kept under SOURCE_CACHE_BYTES. */
  const sourceCache = new Map()
  let sourceCacheBytes = 0
  const sendLog = new Map()

  async function passwordFor(account) {
    const value = await rest('/rpc/assistant_mail_password_for_service', {
      method: 'POST',
      body: JSON.stringify({ p_account_id: account.id }),
    })
    const password = typeof value === 'string' ? value : ''
    if (!password) throw httpError(400, 'No app password is saved for this mailbox. Open Email Assistant settings.')
    return password
  }

  /**
   * The mailbox a caller works in (owner, 4 Dec 2026: the admin decides in Module Access who sees Email Assistant).
   * Their own connected mailbox when they have one (only an admin can connect one); anyone else the admin let in
   * works in the company mailbox, which is the oldest one an active admin has connected and switched on.
   */
  async function mailboxFor(userId) {
    const own = await rest(`/assistant_mail_accounts?user_id=eq.${encodeURIComponent(userId)}&select=*`)
    if (Array.isArray(own) && own[0]) return { account: own[0], own: true }
    const rows = await rest('/assistant_mail_accounts?enabled=is.true&password_set=is.true&select=*&order=created_at.asc')
    if (!Array.isArray(rows) || !rows.length) return { account: null, own: false }
    const ids = rows.map((r) => String(r.user_id)).filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    const owners = ids.length ? await rest(`/user_profiles?id=in.(${ids.join(',')})&select=id,role,status`) : []
    const admins = new Set(
      (Array.isArray(owners) ? owners : [])
        .filter((p) => String(p.role ?? '').trim().toLowerCase() === 'admin' && ['', 'active'].includes(String(p.status ?? '').trim().toLowerCase()))
        .map((p) => String(p.id)),
    )
    return { account: rows.find((r) => admins.has(String(r.user_id))) ?? null, own: false }
  }

  /** `need`: 'view' to read mail, 'edit' for anything that changes the mailbox or sends from it. */
  async function accountOf(req, need = 'view') {
    const access = await mailAccessOf(req)
    if (need === 'edit' && access.level !== 'edit') {
      throw httpError(403, 'Your Email Assistant access is view only. Ask an admin for Edit access in Settings → Module Access.')
    }
    const { account, own } = await mailboxFor(access.userId)
    if (!account || !account.password_set) {
      throw httpError(400, own || access.admin ? 'Connect your mailbox first (Email Assistant → Settings).' : 'The company mailbox is not connected yet. Ask an admin to connect it in Email Assistant.')
    }
    if (account.enabled === false) throw httpError(400, 'This mailbox is switched off. Turn it on in Email Assistant settings.')
    return { ...account, caller_id: access.userId, caller_level: access.level }
  }

  function dropClient(accountId) {
    const entry = pool.get(accountId)
    if (!entry) return
    pool.delete(accountId)
    clearTimeout(entry.timer)
    try {
      entry.client.close()
    } catch {
      // already closed
    }
  }

  async function clientFor(account) {
    const key = [account.imap_host, account.imap_port, account.username, account.updated_at].join('|')
    let entry = pool.get(account.id)
    if (entry && (entry.key !== key || (entry.connected && !entry.client.usable))) {
      dropClient(account.id)
      entry = null
    }
    if (!entry) {
      const pass = await passwordFor(account)
      const client = new ImapFlow({
        host: account.imap_host,
        port: Number(account.imap_port) || 993,
        secure: Number(account.imap_port) !== 143,
        auth: { user: account.username, pass },
        logger: false,
        socketTimeout: 5 * 60 * 1000,
      })
      const created = { key, client, connected: false, timer: null, ready: null }
      // A kept connection reports problems as events; without a listener they would stop the service.
      client.on('error', () => {
        if (pool.get(account.id) === created) dropClient(account.id)
      })
      client.on('close', () => {
        if (pool.get(account.id) === created) pool.delete(account.id)
      })
      created.ready = client.connect().then(() => {
        created.connected = true
      })
      pool.set(account.id, created)
      entry = created
    }
    try {
      await entry.ready
    } catch (err) {
      if (pool.get(account.id) === entry) dropClient(account.id)
      throw httpError(400, safeError(err))
    }
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      if (pool.get(account.id) !== entry) return
      pool.delete(account.id)
      entry.client.logout().catch(() => undefined)
    }, IDLE_CLOSE_MS)
    entry.timer.unref?.()
    return entry.client
  }

  /** Runs fn on the account's connection; a connection the server dropped meanwhile is reopened once. */
  async function withClient(account, fn) {
    for (let attempt = 0; ; attempt += 1) {
      const client = await clientFor(account)
      try {
        return await fn(client)
      } catch (err) {
        if (err?.statusCode) throw err
        const lost = !client.usable
        if (lost) dropClient(account.id)
        if (lost && attempt === 0) continue
        throw httpError(400, safeError(err))
      }
    }
  }

  function withFolder(account, path, fn, { readOnly = false } = {}) {
    return withClient(account, async (client) => {
      let lock
      try {
        lock = await client.getMailboxLock(path, { readOnly })
      } catch (err) {
        if (!client.usable) throw err
        throw httpError(404, `Mailbox folder “${path}” was not found. Refresh the mailboxes.`)
      }
      try {
        return await fn(client)
      } finally {
        lock.release()
      }
    })
  }

  async function loadFolders(account, client) {
    const boxes = await client.list({ statusQuery: { messages: true, unseen: true } })
    const taken = new Set()
    const folders = boxes
      .filter((box) => !(box.flags && box.flags.has('\\Noselect')))
      .map((box) => {
        let role = roleOf(box)
        if (role && taken.has(role)) role = ''
        if (role) taken.add(role)
        return {
          path: box.path,
          name: role === 'inbox' ? 'Inbox' : String(box.name || box.path),
          role,
          depth: box.delimiter ? String(box.path).split(box.delimiter).length - 1 : 0,
          total: Number(box.status?.messages ?? 0),
          unread: Number(box.status?.unseen ?? 0),
        }
      })
      .sort((a, b) => {
        const ra = a.role ? ROLE_ORDER.indexOf(a.role) : ROLE_ORDER.length
        const rb = b.role ? ROLE_ORDER.indexOf(b.role) : ROLE_ORDER.length
        return ra - rb || a.path.localeCompare(b.path, 'en', { sensitivity: 'base' })
      })
    folderCache.set(account.id, { at: Date.now(), folders })
    return folders
  }

  async function foldersOf(account, client) {
    const cached = folderCache.get(account.id)
    if (cached && Date.now() - cached.at < FOLDER_CACHE_MS) return cached.folders
    return loadFolders(account, client)
  }

  /** Path of the Sent / Drafts / Trash / Archive / Junk folder, created when the mailbox has none. */
  async function rolePath(account, client, role) {
    let folders = await foldersOf(account, client)
    let found = folders.find((f) => f.role === role)
    if (!found) {
      folders = await loadFolders(account, client)
      found = folders.find((f) => f.role === role)
    }
    if (found) return found.path
    const name = ROLE_NEW_FOLDER[role]
    if (!name) throw httpError(400, 'That mailbox folder does not exist.')
    const created = await client.mailboxCreate(name)
    folderCache.delete(account.id)
    return created?.path || name
  }

  async function roleOfPath(account, client, path) {
    const folders = await foldersOf(account, client)
    return folders.find((f) => f.path === path)?.role || ''
  }

  function rememberPreview(key, text) {
    if (previewCache.size >= PREVIEW_CACHE_MAX) previewCache.delete(previewCache.keys().next().value)
    previewCache.set(key, text)
  }

  function rememberSource(key, source) {
    const old = sourceCache.get(key)
    if (old) {
      sourceCacheBytes -= old.length
      sourceCache.delete(key)
    }
    if (source.length > SOURCE_CACHE_BYTES / 2) return
    sourceCache.set(key, source)
    sourceCacheBytes += source.length
    while (sourceCacheBytes > SOURCE_CACHE_BYTES && sourceCache.size > 1) {
      const first = sourceCache.keys().next().value
      sourceCacheBytes -= sourceCache.get(first).length
      sourceCache.delete(first)
    }
  }

  /** The raw mail (never marks it read). Must run inside withFolder(path). */
  async function sourceOf(account, client, path, uid) {
    const key = `${account.id}|${path}|${client.mailbox?.uidValidity ?? ''}|${uid}`
    const cached = sourceCache.get(key)
    if (cached) return { source: cached, flags: null }
    const msg = await client.fetchOne(String(uid), { uid: true, flags: true, size: true }, { uid: true })
    if (!msg) throw httpError(404, 'This mail is no longer in the folder. Refresh the list.')
    if ((msg.size ?? 0) > MAX_SOURCE_BYTES) throw httpError(413, 'This mail is too large to open here. Open it in the mail account itself.')
    const full = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true })
    if (!full?.source) throw httpError(404, 'This mail could not be read. Refresh the list.')
    rememberSource(key, full.source)
    return { source: full.source, flags: msg.flags || new Set() }
  }

  // ── Handlers ────────────────────────────────────────────────────────────────────────────────

  /** Who the caller is to Email Assistant: their level, and the mailbox they work in (no host, user name or password). */
  async function handleAccount(req, res) {
    const access = await mailAccessOf(req)
    await readBody(req, BODY_LIMIT_SMALL)
    const { account, own } = await mailboxFor(access.userId)
    json(res, 200, {
      ok: true,
      level: access.level,
      own,
      mailbox: account
        ? {
            email: String(account.email ?? ''),
            display_name: account.display_name ?? null,
            signature: account.signature ?? null,
            enabled: account.enabled !== false,
            password_set: Boolean(account.password_set),
          }
        : null,
    })
  }

  async function handleFolders(req, res) {
    const account = await accountOf(req)
    await readBody(req, BODY_LIMIT_SMALL)
    const folders = await withClient(account, (client) => loadFolders(account, client))
    json(res, 200, { ok: true, email: account.email, folders })
  }

  async function handleUnread(req, res) {
    const account = await accountOf(req)
    await readBody(req, BODY_LIMIT_SMALL)
    const status = await withClient(account, (client) => client.status('INBOX', { unseen: true, messages: true }))
    json(res, 200, { ok: true, unread: Number(status?.unseen ?? 0), total: Number(status?.messages ?? 0) })
  }

  /** The list rows of the mails in `range` of the open folder (newest first), each with its one-line preview. */
  async function summariesOf(account, client, path, range, byUid) {
    const validity = String(client.mailbox?.uidValidity ?? '')
    const rows = []
    for await (const msg of client.fetch(range, { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true }, { uid: byUid })) {
      const env = msg.envelope || {}
      const info = inspectStructure(msg.bodyStructure)
      const flags = msg.flags || new Set()
      const when = env.date || msg.internalDate || null
      rows.push({
        uid: Number(msg.uid),
        subject: String(env.subject || '').trim() || '(No Subject)',
        messageId: String(env.messageId || '').trim(),
        from: envelopeList(env.from)[0] || { name: '', address: '' },
        to: envelopeList(env.to),
        date: when ? new Date(when).toISOString() : null,
        seen: flags.has('\\Seen'),
        flagged: flags.has('\\Flagged'),
        answered: flags.has('\\Answered'),
        draft: flags.has('\\Draft'),
        size: Number(msg.size ?? 0),
        hasAttachments: info.attachments,
        preview: '',
        previewPart: info.preview,
      })
    }
    rows.sort((a, b) => b.uid - a.uid)

    // One preview line per mail: the first bytes of its text part, fetched in a few grouped commands.
    const groups = new Map()
    for (const row of rows) {
      const cached = previewCache.get(`${account.id}|${path}|${validity}|${row.uid}`)
      if (cached !== undefined) row.preview = cached
      else if (row.previewPart) {
        // HTML-only mails open with a long <head>; they get more bytes to reach the first words.
        const group = `${row.previewPart.html ? 'h' : 't'}${row.previewPart.part}`
        const list = groups.get(group) || []
        list.push(row)
        groups.set(group, list)
      }
    }
    for (const [group, list] of groups) {
      const part = group.slice(1)
      const maxLength = group.startsWith('h') ? PREVIEW_BYTES_HTML : PREVIEW_BYTES
      const byId = new Map(list.map((row) => [row.uid, row]))
      try {
        for await (const msg of client.fetch([...byId.keys()].join(','), { uid: true, bodyParts: [{ key: part, start: 0, maxLength }] }, { uid: true })) {
          const row = byId.get(Number(msg.uid))
          const chunk = msg.bodyParts ? [...msg.bodyParts.values()][0] : null
          if (!row || !chunk) continue
          let text = decodeCharset(decodeTransfer(Buffer.from(chunk), row.previewPart.encoding), row.previewPart.charset)
          // The first bytes may end inside a <style> block, a tag or a character; none of that belongs in the line.
          if (row.previewPart.html) text = htmlToText(text.replace(/<(script|style|head|title)\b(?![\s\S]*<\/\1>)[\s\S]*$/i, '').replace(/<[^>]*$/, ''))
          row.preview = text.replace(/\uFFFD+$/, '').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS)
        }
      } catch (err) {
        // A preview is a nicety; the list still shows without it.
        if (!client.usable) throw err
      }
    }
    for (const row of rows) {
      rememberPreview(`${account.id}|${path}|${validity}|${row.uid}`, row.preview)
      delete row.previewPart
    }
    return rows
  }

  async function handleList(req, res) {
    const account = await accountOf(req)
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const limit = Math.min(PAGE_MAX, Math.max(1, Number(body.limit) || PAGE_DEFAULT))
    const offset = Math.max(0, Number(body.offset) || 0)
    const search = String(body.search ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 120)
    const filter = ['unread', 'flagged'].includes(body.filter) ? body.filter : 'all'

    const result = await withFolder(account, path, async (client) => {
      const exists = Number(client.mailbox?.exists ?? 0)
      let range = ''
      let byUid = false
      let total = exists
      if (search || filter !== 'all') {
        const query = {}
        if (search) query.text = search
        if (filter === 'unread') query.seen = false
        if (filter === 'flagged') query.flagged = true
        const found = ((await client.search(query, { uid: true })) || []).sort((a, b) => b - a)
        total = found.length
        const page = found.slice(offset, offset + limit)
        if (!page.length) return { total, messages: [] }
        range = page.join(',')
        byUid = true
      } else {
        const high = exists - offset
        if (high < 1) return { total, messages: [] }
        range = `${Math.max(1, high - limit + 1)}:${high}`
      }

      const rows = await summariesOf(account, client, path, range, byUid)
      return { total, messages: rows }
    }, { readOnly: true })

    json(res, 200, { ok: true, folder: path, offset, limit, ...result })
  }

  /**
   * The conversation a mail belongs to (owner, 4 Dec 2026: the whole chain of replies, as Apple Mail shows it):
   * the mails it answers and the mails that answer it, found by their Message-ID / References headers in this
   * folder, the Inbox, Sent and Archive. Oldest first. A mailbox that cannot search headers just gives no chain.
   */
  async function handleThread(req, res) {
    const account = await accountOf(req)
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const uid = uidList(body.uid)[0]

    const head = await withFolder(account, path, async (client) => {
      const msg = await client.fetchOne(String(uid), { uid: true, envelope: true, headers: ['references', 'in-reply-to'] }, { uid: true })
      if (!msg) throw httpError(404, 'This mail is no longer in the folder. Refresh the list.')
      const raw = (msg.headers ? Buffer.from(msg.headers).toString('latin1') : '').replace(/\r?\n[ \t]+/g, ' ')
      const idsOf = (name) => (raw.match(new RegExp(`^${name}:(.*)$`, 'im'))?.[1] || '').match(/<[^<>\s]+>/g) || []
      return { messageId: String(msg.envelope?.messageId || '').trim(), references: idsOf('references'), inReplyTo: idsOf('in-reply-to') }
    }, { readOnly: true })

    const ancestors = [...new Set([...head.references, ...head.inReplyTo])].filter((id) => id !== head.messageId)
    if (!head.messageId && !ancestors.length) {
      json(res, 200, { ok: true, messages: [] })
      return
    }
    const terms = []
    for (const id of [head.messageId, ...ancestors.slice(-THREAD_MAX_IDS)].filter(Boolean)) terms.push({ header: { 'message-id': id } })
    // Every mail of a chain names the first one in its References, so one search finds the later replies too.
    for (const id of new Set([head.references[0] || ancestors[0] || head.messageId, head.messageId].filter(Boolean))) {
      terms.push({ header: { references: id } })
      terms.push({ header: { 'in-reply-to': id } })
    }

    const folders = await withClient(account, (client) => foldersOf(account, client))
    const places = [path, ...folders.filter((f) => ['inbox', 'sent', 'archive'].includes(f.role)).map((f) => f.path)]
    const byId = new Map()
    for (const place of [...new Set(places)]) {
      let rows = []
      try {
        rows = await withFolder(account, place, async (client) => {
          const found = ((await client.search({ or: terms }, { uid: true })) || []).sort((a, b) => b - a).slice(0, THREAD_MAX_MAILS)
          return found.length ? summariesOf(account, client, place, found.join(','), true) : []
        }, { readOnly: true })
      } catch {
        rows = []
      }
      const role = folders.find((f) => f.path === place)?.role || ''
      for (const row of rows) {
        const key = row.messageId || `${place}|${row.uid}`
        // The same mail can sit in two folders (a copy to myself): the one in the open folder is the one shown.
        if (!byId.has(key)) byId.set(key, { ...row, folder: place, folderRole: role })
      }
    }
    const messages = [...byId.values()].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).slice(-THREAD_MAX_MAILS)
    json(res, 200, { ok: true, messages })
  }

  async function handleMessage(req, res) {
    const account = await accountOf(req)
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const uid = uidList(body.uid)[0]
    // Opening a mail marks it read for everyone on the mailbox, so a view-only reader never does.
    const markRead = body.markRead !== false && account.caller_level === 'edit'

    const message = await withFolder(account, path, async (client) => {
      const { source } = await sourceOf(account, client, path, uid)
      const meta = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true })
      if (!meta) throw httpError(404, 'This mail is no longer in the folder. Refresh the list.')
      const flags = meta.flags || new Set()
      const parsed = await simpleParser(source)
      if (markRead && !flags.has('\\Seen') && !flags.has('\\Draft')) {
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }).catch(() => undefined)
        flags.add('\\Seen')
      }
      const html = typeof parsed.html === 'string' ? parsed.html : ''
      const text = parsed.text || (html ? htmlToText(html) : '')
      let quote = null
      try {
        const raw = parsed.headers?.get('x-qe-quote')
        if (raw) quote = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'))
      } catch {
        quote = null
      }
      const references = [].concat(parsed.references || []).map(String).filter(Boolean)
      return {
        uid,
        folder: path,
        subject: String(parsed.subject || '').trim() || '(No Subject)',
        from: parsedList(parsed.from),
        to: parsedList(parsed.to),
        cc: parsedList(parsed.cc),
        bcc: parsedList(parsed.bcc),
        replyTo: parsedList(parsed.replyTo),
        date: parsed.date ? new Date(parsed.date).toISOString() : null,
        messageId: parsed.messageId || null,
        inReplyTo: parsed.inReplyTo || null,
        references,
        html: html.length <= MAX_HTML_CHARS ? html : '',
        text: text.slice(0, MAX_TEXT_CHARS),
        htmlDropped: html.length > MAX_HTML_CHARS,
        attachments: attachmentList(parsed),
        seen: flags.has('\\Seen'),
        flagged: flags.has('\\Flagged'),
        answered: flags.has('\\Answered'),
        draft: flags.has('\\Draft'),
        quote: quote && typeof quote === 'object' ? quote : null,
      }
    })
    json(res, 200, { ok: true, message })
  }

  async function handleAttachment(req, res) {
    const account = await accountOf(req)
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const uid = uidList(body.uid)[0]
    const index = Number(body.index)
    const file = await withFolder(account, path, async (client) => {
      const { source } = await sourceOf(account, client, path, uid)
      const parsed = await simpleParser(source)
      const found = (parsed.attachments || [])[index]
      if (!found?.content) throw httpError(404, 'That attachment was not found in the mail.')
      return found
    }, { readOnly: true })
    const name = String(file.filename || `attachment-${index + 1}`)
    // Always a download: the app decides what is safe to show (PDF / images) from the type it already knows.
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': file.content.length,
      'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    res.end(file.content)
  }

  async function handleFlags(req, res) {
    const account = await accountOf(req, 'edit')
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    // `all` is "Mark All as Read": every mail of the folder, not only the ones the screen has loaded.
    const all = body.all === true
    const range = all ? '1:*' : uidList(body.uids).join(',')
    await withFolder(account, path, async (client) => {
      if (all && !Number(client.mailbox?.exists ?? 0)) return
      if (typeof body.seen === 'boolean') {
        if (body.seen) await client.messageFlagsAdd(range, ['\\Seen'], { uid: true })
        else await client.messageFlagsRemove(range, ['\\Seen'], { uid: true })
      }
      if (typeof body.flagged === 'boolean') {
        if (body.flagged) await client.messageFlagsAdd(range, ['\\Flagged'], { uid: true })
        else await client.messageFlagsRemove(range, ['\\Flagged'], { uid: true })
      }
    })
    json(res, 200, { ok: true })
  }

  async function handleMove(req, res) {
    const account = await accountOf(req, 'edit')
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const uids = uidList(body.uids)
    const role = String(body.toRole ?? '').trim().toLowerCase()
    const target = await withClient(account, async (client) => {
      if (role) {
        if (!ROLE_ORDER.includes(role)) throw httpError(400, 'That mailbox folder does not exist.')
        return rolePath(account, client, role)
      }
      return folderPath(body.toPath)
    })
    if (target === path) throw httpError(400, 'The mail is already in that folder.')
    await withFolder(account, path, (client) => client.messageMove(uids.join(','), target, { uid: true }))
    json(res, 200, { ok: true, to: target })
  }

  /** Trash, Junk and Drafts delete for good; every other folder moves to Trash. */
  async function handleDelete(req, res) {
    const account = await accountOf(req, 'edit')
    const body = await readBody(req, BODY_LIMIT_SMALL)
    const path = folderPath(body.folder)
    const uids = uidList(body.uids)
    const plan = await withClient(account, async (client) => {
      const role = await roleOfPath(account, client, path)
      if (['trash', 'junk', 'drafts'].includes(role)) return { permanent: true, target: '' }
      return { permanent: false, target: await rolePath(account, client, 'trash') }
    })
    await withFolder(account, path, (client) =>
      plan.permanent ? client.messageDelete(uids.join(','), { uid: true }) : client.messageMove(uids.join(','), plan.target, { uid: true }),
    )
    json(res, 200, { ok: true, permanent: plan.permanent })
  }

  /** The reply / forward block built from the original mail, plus its threading headers and inline images. */
  async function quoteOf(account, quote) {
    const mode = quote.mode === 'forward' ? 'forward' : 'reply'
    const path = folderPath(quote.folder)
    const uid = uidList(quote.uid)[0]
    let parsed
    try {
      parsed = await withFolder(account, path, async (client) => {
        const { source } = await sourceOf(account, client, path, uid)
        // cid: links stay as they are; the images travel with the new mail under the same ids.
        return simpleParser(source, { skipImageLinks: true })
      }, { readOnly: true })
    } catch (err) {
      if (err?.statusCode === 404) {
        throw httpError(409, 'The original mail was moved or deleted. Remove the quoted mail from this message, then try again.')
      }
      throw err
    }
    const from = addressText(parsedList(parsed.from)) || 'Unknown sender'
    const to = addressText(parsedList(parsed.to))
    const cc = addressText(parsedList(parsed.cc))
    const when = parsed.date
      ? new Date(parsed.date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
      : ''
    const subject = String(parsed.subject || '')
    const originalText = parsed.text || htmlToText(parsed.html || '')
    let originalHtml = typeof parsed.html === 'string' && parsed.html ? parsed.html : `<div>${textToHtml(originalText)}</div>`
    const styles = (originalHtml.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n')
    const inner = originalHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i)
    if (inner) originalHtml = `${styles}${inner[1]}`
    originalHtml = originalHtml.replace(/<script[\s\S]*?<\/script>/gi, '')

    let html
    let text
    if (mode === 'reply') {
      const intro = `On ${when || 'an earlier date'}, ${from} wrote:`
      html = `<br><div>${escapeHtml(intro)}</div><blockquote type="cite" style="margin:0 0 0 .8ex;border-left:2px solid #c7c7cc;padding-left:1ex">${originalHtml}</blockquote>`
      text = `\n\n${intro}\n${originalText.split(/\r?\n/).map((line) => `> ${line}`).join('\n')}`
    } else {
      const lines = [`From: ${from}`, when ? `Date: ${when}` : '', `Subject: ${subject}`, to ? `To: ${to}` : '', cc ? `Cc: ${cc}` : ''].filter(Boolean)
      html = `<br><div>---------- Forwarded message ----------<br>${lines.map(escapeHtml).join('<br>')}</div><br>${originalHtml}`
      text = `\n\n---------- Forwarded message ----------\n${lines.join('\n')}\n\n${originalText}`
    }
    const inline = (parsed.attachments || [])
      .filter((a) => a.related && a.cid && a.content)
      .map((a) => ({ filename: a.filename || 'image', content: a.content, contentType: a.contentType, cid: a.cid, contentDisposition: 'inline' }))
    const references = [].concat(parsed.references || []).map(String).filter(Boolean)
    return {
      mode,
      path,
      uid,
      html,
      text,
      inline,
      inReplyTo: mode === 'reply' ? parsed.messageId || null : null,
      references: mode === 'reply' && parsed.messageId ? [...references, parsed.messageId].slice(-30) : [],
    }
  }

  /** Attachments carried over from a mail already in the mailbox (a forwarded mail, or the draft being edited). */
  async function keptAttachments(account, keep) {
    if (!keep || !Array.isArray(keep.indexes) || !keep.indexes.length) return []
    const path = folderPath(keep.folder)
    const uid = uidList(keep.uid)[0]
    const wanted = new Set(keep.indexes.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0))
    return withFolder(account, path, async (client) => {
      const { source } = await sourceOf(account, client, path, uid)
      const parsed = await simpleParser(source)
      return (parsed.attachments || [])
        .map((a, index) => ({ a, index }))
        .filter(({ a, index }) => wanted.has(index) && a.content)
        .map(({ a }) => ({ filename: a.filename || 'attachment', content: a.content, contentType: a.contentType || 'application/octet-stream' }))
    }, { readOnly: true }).catch((err) => {
      if (err?.statusCode === 404) throw httpError(409, 'The mail the attachments came from was moved or deleted. Attach the files again.')
      throw err
    })
  }

  /** Everything a draft or a sent mail is built from. `forSend` checks what a real send needs. */
  async function buildMail(account, body, { forSend }) {
    const to = cleanList(body.to)
    const cc = cleanList(body.cc)
    const bcc = cleanList(body.bcc)
    const everyone = [...to, ...cc, ...bcc]
    const subject = String(body.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500)
    const text = String(body.text ?? '').slice(0, MAX_TEXT_CHARS)
    const rich = typeof body.html === 'string' ? body.html : ''
    if (rich.length > MAX_BODY_HTML_CHARS) throw httpError(413, 'The message is too long. Shorten it and try again.')
    if (everyone.length > MAX_RECIPIENTS) throw httpError(400, `A mail can have at most ${MAX_RECIPIENTS} recipients.`)
    // A draft may hold a half-typed address (it is left out of the saved copy); a mail that is sent may not.
    const bad = everyone.find((a) => !EMAIL.test(a))
    if (bad && forSend) throw httpError(400, `Check this email address: ${bad.slice(0, 80)}`)
    if (forSend && !to.length && !cc.length && !bcc.length) throw httpError(400, 'Add at least one recipient.')
    if (forSend && !subject && !text.trim() && !body.quote) throw httpError(400, 'Write a subject or a message first.')

    const uploads = Array.isArray(body.attachments) ? body.attachments : []
    if (uploads.length > MAX_ATTACH_FILES) throw httpError(400, `At most ${MAX_ATTACH_FILES} attachments.`)
    const attachments = uploads.map((file) => ({
      filename: String(file?.filename ?? 'attachment').replace(/[\r\n\0/\\]/g, '_').slice(0, 200) || 'attachment',
      content: Buffer.from(String(file?.content ?? ''), 'base64'),
      contentType: /^[\w.+-]+\/[\w.+-]+$/.test(String(file?.contentType ?? '')) ? String(file.contentType) : 'application/octet-stream',
    }))
    attachments.push(...(await keptAttachments(account, body.keep)))
    if (attachments.length > MAX_ATTACH_FILES) throw httpError(400, `At most ${MAX_ATTACH_FILES} attachments.`)
    if (attachments.reduce((sum, a) => sum + a.content.length, 0) > MAX_ATTACH_BYTES) {
      throw httpError(413, 'Attachments are larger than 20 MB together. Remove some and try again.')
    }

    const quote = body.quote && typeof body.quote === 'object' ? await quoteOf(account, body.quote) : null
    const domain = String(account.email).split('@')[1] || 'localhost'
    const name = String(account.display_name ?? '').trim()
    const options = {
      from: name ? { name, address: account.email } : account.email,
      to: forSend ? to : to.filter((a) => EMAIL.test(a)),
      cc: forSend ? cc : cc.filter((a) => EMAIL.test(a)),
      bcc: forSend ? bcc : bcc.filter((a) => EMAIL.test(a)),
      subject,
      messageId: `<${crypto.randomUUID()}@${domain}>`,
      date: new Date(),
      // The id marks the user's own part, so a saved draft opens again with its formatting (and without the quote).
      html: `<div id="qe-compose-body" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5">${rich.trim() ? composeHtml(rich) : textToHtml(text)}</div>${quote ? quote.html : ''}`,
      attachments: [...attachments, ...(quote ? quote.inline : [])],
    }
    if (quote?.inReplyTo) {
      options.inReplyTo = quote.inReplyTo
      options.references = quote.references
    }
    return { options, text, quote, recipients: everyone }
  }

  async function rawOf(options, { keepBcc }) {
    const compiled = new MailComposer(options).compile()
    compiled.keepBcc = keepBcc
    return compiled.build()
  }

  async function handleDraft(req, res) {
    const account = await accountOf(req, 'edit')
    const body = await readBody(req, BODY_LIMIT_COMPOSE)
    const { options, text, quote } = await buildMail(account, body, { forSend: false })
    const headers = {}
    // What a draft needs to be opened again as the same reply / forward. The text part stays the user's own words.
    if (quote) headers['X-QE-Quote'] = Buffer.from(JSON.stringify({ folder: quote.path, uid: quote.uid, mode: quote.mode }), 'utf8').toString('base64url')
    const raw = await rawOf({ ...options, text, headers }, { keepBcc: true })
    const oldUid = body.draftUid ? uidList(body.draftUid)[0] : null
    const saved = await withClient(account, async (client) => {
      const drafts = await rolePath(account, client, 'drafts')
      const appended = await client.append(drafts, raw, ['\\Draft', '\\Seen'])
      let uid = appended?.uid ? Number(appended.uid) : null
      const lock = await client.getMailboxLock(drafts)
      try {
        if (!uid) {
          // A server that does not say where it put the draft: found again by its Message-ID.
          const found = (await client.search({ header: { 'message-id': options.messageId } }, { uid: true }).catch(() => [])) || []
          uid = found.length ? Math.max(...found) : null
        }
        if (oldUid && oldUid !== uid) await client.messageDelete(String(oldUid), { uid: true })
      } finally {
        lock.release()
      }
      return { folder: drafts, uid }
    })
    // The draft's files as the reader would list them: the window that keeps saving carries them on from this draft
    // instead of uploading them again.
    const files = options.attachments.length ? attachmentList(await simpleParser(raw)) : []
    json(res, 200, { ok: true, ...saved, attachments: files })
  }

  async function handleSend(req, res) {
    const account = await accountOf(req, 'edit')
    const body = await readBody(req, BODY_LIMIT_COMPOSE)
    const now = Date.now()
    const recent = (sendLog.get(account.user_id) || []).filter((t) => now - t < 3_600_000)
    if (recent.length >= SEND_LIMIT_HOUR) throw httpError(429, 'Too many emails this hour. Try again later.')

    const { options, text, quote, recipients } = await buildMail(account, body, { forSend: true })
    const full = { ...options, text: `${text}${quote ? quote.text : ''}` }
    // Email Log (Settings): who sent what from the mailbox, now that more than one person can work in it.
    const logBase = {
      userId: account.caller_id,
      sourcePath: '/mail',
      to: [].concat(full.to || []),
      cc: [].concat(full.cc || []),
      bcc: [].concat(full.bcc || []),
      subject: full.subject,
      attachmentCount: full.attachments.length,
      attachmentBytes: full.attachments.reduce((sum, a) => sum + (a.content?.length || 0), 0),
    }
    const transport = nodemailer.createTransport({
      host: account.smtp_host,
      port: Number(account.smtp_port) || 465,
      secure: Number(account.smtp_port) !== 587 && Number(account.smtp_port) !== 25,
      auth: { user: account.username, pass: await passwordFor(account) },
    })
    try {
      await transport.sendMail(full)
    } catch (err) {
      await logEmail({ ...logBase, status: 'failed', error: safeError(err) })
      throw httpError(400, `Not sent: ${safeError(err)}`)
    } finally {
      transport.close?.()
    }
    recent.push(now)
    sendLog.set(account.user_id, recent)
    await logEmail({ ...logBase, status: 'sent' })

    // After the mail has gone: the Sent copy, the draft, and the "replied" mark. None of these can undo the send,
    // so a failure here is only reported.
    const notes = []
    await withClient(account, async (client) => {
      const sent = await rolePath(account, client, 'sent')
      // Most providers (Zoho, Gmail) keep their own Sent copy of SMTP mail; add one only when they did not.
      await new Promise((resolve) => setTimeout(resolve, SENT_COPY_WAIT_MS))
      let already = false
      let lock = await client.getMailboxLock(sent, { readOnly: true })
      try {
        const found = await client.search({ header: { 'message-id': full.messageId } }, { uid: true })
        already = Array.isArray(found) && found.length > 0
      } catch {
        already = false
      } finally {
        lock.release()
      }
      if (!already) await client.append(sent, await rawOf(full, { keepBcc: true }), ['\\Seen'])

      const draftUid = body.draftUid ? uidList(body.draftUid)[0] : null
      if (draftUid) {
        const drafts = await rolePath(account, client, 'drafts')
        lock = await client.getMailboxLock(drafts)
        try {
          await client.messageDelete(String(draftUid), { uid: true })
        } finally {
          lock.release()
        }
      }
      if (quote) {
        lock = await client.getMailboxLock(quote.path)
        try {
          await client.messageFlagsAdd(String(quote.uid), [quote.mode === 'reply' ? '\\Answered' : '$Forwarded'], { uid: true })
        } catch {
          // Some servers refuse the $Forwarded keyword; the mail itself is sent.
        } finally {
          lock.release()
        }
      }
    }).catch((err) => {
      notes.push(`The mail was sent, but the mailbox could not be updated afterwards: ${err?.message || 'unknown error'}`)
    })
    console.log(`[mail] sent user=${account.caller_id} mailbox=${account.id} recipients=${recipients.length} attachments=${full.attachments.length}`)
    json(res, 200, { ok: true, sent: true, from: account.email, to: recipients, notes })
  }

  return {
    routes: {
      'POST /mail/account': handleAccount,
      'POST /mail/folders': handleFolders,
      'POST /mail/unread': handleUnread,
      'POST /mail/list': handleList,
      'POST /mail/message': handleMessage,
      'POST /mail/thread': handleThread,
      'POST /mail/attachment': handleAttachment,
      'POST /mail/flags': handleFlags,
      'POST /mail/move': handleMove,
      'POST /mail/delete': handleDelete,
      'POST /mail/draft': handleDraft,
      'POST /mail/send': handleSend,
    },
    /** For tests and a clean shutdown. */
    closeAll() {
      for (const id of [...pool.keys()]) dropClient(id)
    },
  }
}
