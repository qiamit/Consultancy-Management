import http from 'node:http'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createQiAssistantHandler } from './qiAssistant.mjs'
import { createRenewalReminders } from './renewalReminders.mjs'
import { createOfficeRenewalReminder } from './officeRenewalReminder.mjs'
import { startAssistantScheduler } from './assistantScheduler.mjs'
import { createAssistantMail } from './assistantMail.mjs'
import { createMailApi } from './mailApi.mjs'
import { createStandardsFiles } from './standardsFiles.mjs'
import { createLibraryApi } from './libraryApi.mjs'

const PORT = Number(process.env.PORT || 8080)
const MANAK_TTL_MS = 45 * 60 * 1000
const REST_URL = (process.env.REST_URL || 'http://rest.railway.internal:3000').replace(/\/$/, '')
const STORAGE_URL = (process.env.STORAGE_URL || 'http://storage:5000').replace(/\/$/, '')
const AUTH_URL = (process.env.AUTH_URL || 'http://auth.railway.internal:9999').replace(/\/$/, '')
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const RESEND_API_KEY = process.env.RESEND_API_KEY || ''
const RESEND_API_URL = process.env.RESEND_API_URL || 'https://api.resend.com/emails' // override only for local tests
const EMAIL_FROM =
  process.env.RESEND_FROM_EMAIL || process.env.MRM_EMAIL_FROM || 'Q Engineering <info@qengineering.in>'

// Same origins as the gateway Caddyfile, which strips this service's CORS headers and sets its
// own. Kept here too so a direct call to this service never gets "*" (Batch D L7).
// Localhost Vite origins only while ALLOW_LOCALHOST_ORIGINS is not 0 (the owner tests from localhost).
const ALLOW_LOCALHOST_ORIGINS = String(process.env.ALLOW_LOCALHOST_ORIGINS ?? '1').trim() !== '0'
const CORS_ORIGIN_PATTERNS = [
  /^https:\/\/(www\.)?qengineering\.in$/,
  ...(ALLOW_LOCALHOST_ORIGINS ? [/^https?:\/\/(localhost|127\.0\.0\.1):(3000|517[3-9]|518[0-5])$/] : []),
  /^https:\/\/frontend-production-[a-z0-9]+\.up\.railway\.app$/,
  /^https:\/\/consultancy-[a-z0-9-]+\.up\.railway\.app$/,
]

/** The request Origin when it is allowed, else the production site (the browser then blocks it). */
function corsOriginFor(origin) {
  const value = String(origin ?? '').trim()
  return CORS_ORIGIN_PATTERNS.some((re) => re.test(value)) ? value : 'https://qengineering.in'
}

function corsHeaders(res, methods = 'GET, POST, OPTIONS') {
  return {
    'Access-Control-Allow-Origin': res.qeCorsOrigin || 'https://qengineering.in',
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, X-User-Jwt, x-user-jwt, X-Client-Info',
    Vary: 'Origin',
  }
}

/** Admin = Access role 'admin' only (decision #45; matches public.app_is_admin()). */
function isAdminRole(role) {
  return String(role ?? '').trim().toLowerCase() === 'admin'
}

function corsJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...corsHeaders(res),
  })
  res.end(payload)
}

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

// ── Manak PDF inbox ─────────────────────────────────────────────────────────────────────────────
// The app registers a one-time hand-off token (signed-in user + OSL sample), the QE extension uploads the
// captured Test Request PDF in base64 chunks against that token (no session — the token is the secret), and
// the app collects it with GET ?token=. Each token lives in its own folder MANAK_PDF_DIR/<sha256(token)>/
// (entry.json, chunk files, the assembled document.pdf), so nothing from a request ever becomes a path.
const MANAK_BODY_LIMIT = 1024 * 1024
const MANAK_CHUNK_MAX = 200_000 // the extension sends 120 000 base64 characters per chunk
const MANAK_CHUNKS_MAX = 300 // about 45 MB of PDF
const MANAK_TOKEN_RE = /^[\w-]{32,128}$/
const MANAK_SAMPLE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const MANAK_PDF_DIR = process.env.MANAK_PDF_DIR || path.join(os.tmpdir(), 'qe-manak-inbox')
const MANAK_TOKENS_PER_USER = 5
const MANAK_INBOX_MAX_BYTES = Number(process.env.MANAK_INBOX_MAX_BYTES || 500 * 1024 * 1024)
const MANAK_SWEEP_EVERY_MS = 30_000

function manakTokenDir(token) {
  return path.join(MANAK_PDF_DIR, crypto.createHash('sha256').update(token).digest('hex'))
}

function manakSafePdfName(value) {
  const name = String(value || 'Test_Request.pdf')
    .replace(/[^\w.\-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120)
  return name || 'Test_Request.pdf'
}

/** Size of every file under dir (one level of sub-folders is enough for this inbox). */
async function manakDirBytes(dir) {
  let total = 0
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    const st = await fsp.stat(path.join(dir, name)).catch(() => null)
    if (st?.isFile()) total += st.size
  }
  return total
}

let manakInboxBytes = 0
let manakLastSweep = 0

/**
 * Drops expired token folders and recounts the inbox size. Returns the live entries (for the per-user cap).
 * Runs at most every MANAK_SWEEP_EVERY_MS unless forced.
 */
async function sweepManakInbox(force = false) {
  const now = Date.now()
  if (!force && now - manakLastSweep < MANAK_SWEEP_EVERY_MS) return null
  manakLastSweep = now
  await fsp.mkdir(MANAK_PDF_DIR, { recursive: true, mode: 0o700 })
  const live = []
  let bytes = 0
  for (const name of await fsp.readdir(MANAK_PDF_DIR).catch(() => [])) {
    const dir = path.join(MANAK_PDF_DIR, name)
    const entry = await readManakEntryFile(dir)
    if (!entry || now - Number(entry.updatedAt || entry.createdAt || 0) > MANAK_TTL_MS) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      continue
    }
    bytes += (await manakDirBytes(dir)) + (await manakDirBytes(path.join(dir, 'chunks')))
    live.push({ dir, entry })
  }
  manakInboxBytes = bytes
  return live
}

async function readManakEntryFile(dir) {
  try {
    const entry = JSON.parse(await fsp.readFile(path.join(dir, 'entry.json'), 'utf8'))
    return entry && typeof entry === 'object' ? entry : null
  } catch {
    return null
  }
}

async function readManakEntry(token) {
  const dir = manakTokenDir(token)
  const entry = await readManakEntryFile(dir)
  if (!entry || entry.token !== token) return null
  if (Date.now() - Number(entry.updatedAt || entry.createdAt || 0) > MANAK_TTL_MS) return null
  return entry
}

async function writeManakEntry(entry) {
  const dir = manakTokenDir(entry.token)
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `entry.${process.pid}.${crypto.randomUUID()}.tmp`)
  await fsp.writeFile(tmp, JSON.stringify(entry), { mode: 0o600 })
  await fsp.rename(tmp, path.join(dir, 'entry.json'))
}

async function handleManakPdf(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(res))
    res.end()
    return
  }

  const url = new URL(req.url || '/', 'http://functions.local')

  if (req.method === 'GET') {
    const token = String(url.searchParams.get('token') || '').trim()
    if (!token) return corsJson(res, 400, { ready: false, error: 'token required' })
    if (!MANAK_TOKEN_RE.test(token)) return corsJson(res, 400, { ready: false, error: 'Invalid token' })
    let caller
    try {
      caller = await requireActiveUser(req)
    } catch (err) {
      const status = Number(err?.statusCode) || 401
      return corsJson(res, status, { ready: false, error: status === 403 ? 'Forbidden' : 'Unauthorized' })
    }
    const entry = await readManakEntry(token)
    if (!entry) return corsJson(res, 200, { ready: false })
    // Only the user who opened the Test Request may collect the PDF.
    if (!entry.userId || entry.userId !== String(caller?.id ?? '')) {
      return corsJson(res, 403, { ready: false, error: 'Forbidden' })
    }
    if (!entry.ref) return corsJson(res, 200, { ready: false, sampleId: entry.sampleId })
    let pdfBase64 = ''
    try {
      pdfBase64 = (await fsp.readFile(path.join(manakTokenDir(token), 'document.pdf'))).toString('base64')
    } catch {
      /* swept or missing — the app falls back to the extension bridge copy */
    }
    return corsJson(res, 200, {
      ready: true,
      sampleId: entry.sampleId,
      sample_code: entry.sample_code || '',
      ref: entry.ref,
      pdfName: entry.pdfName || 'Test_Request.pdf',
      pdfBase64,
    })
  }

  if (req.method !== 'POST') {
    return corsJson(res, 405, { ok: false, error: 'Method not allowed' })
  }

  let body = {}
  try {
    body = await readBody(req, MANAK_BODY_LIMIT)
  } catch (err) {
    const status = Number(err?.statusCode) === 413 ? 413 : 400
    return corsJson(res, status, { ok: false, error: status === 413 ? 'Request too large' : 'Invalid JSON' })
  }

  const action = String(body.action || '').trim()
  const token = String(body.token || '').trim()
  if (!token) return corsJson(res, 400, { ok: false, error: 'token required' })
  if (!MANAK_TOKEN_RE.test(token)) return corsJson(res, 400, { ok: false, error: 'Invalid token' })

  if (action === 'register') {
    let caller
    try {
      caller = await requireActiveUser(req)
    } catch (err) {
      const status = Number(err?.statusCode) || 401
      return corsJson(res, status, { ok: false, error: status === 403 ? 'Forbidden' : 'Unauthorized' })
    }
    const sampleId = String(body.sampleId || '').trim()
    if (!sampleId) return corsJson(res, 400, { ok: false, error: 'sampleId required' })
    if (!MANAK_SAMPLE_ID_RE.test(sampleId)) return corsJson(res, 400, { ok: false, error: 'Invalid sampleId' })
    const userId = String(caller?.id ?? '')
    try {
      const live = (await sweepManakInbox(true)) || []
      // A token belongs to whoever registered it first.
      const existing = await readManakEntry(token)
      if (existing && existing.userId !== userId) return corsJson(res, 403, { ok: false, error: 'Forbidden' })
      // At most MANAK_TOKENS_PER_USER open hand-offs per user: the oldest ones make room.
      const mine = live
        .filter((item) => item.entry.userId === userId && item.entry.token !== token)
        .sort((a, b) => Number(a.entry.createdAt || 0) - Number(b.entry.createdAt || 0))
      for (const item of mine.slice(0, Math.max(0, mine.length - (MANAK_TOKENS_PER_USER - 1)))) {
        await fsp.rm(item.dir, { recursive: true, force: true })
      }
      await fsp.rm(manakTokenDir(token), { recursive: true, force: true })
      const now = Date.now()
      await writeManakEntry({ token, userId, sampleId, createdAt: now, updatedAt: now, chunkTotal: 0 })
    } catch (err) {
      console.error('[manak-pdf] register failed', err)
      return corsJson(res, 500, { ok: false, error: 'Inbox unavailable. Try again.' })
    }
    return corsJson(res, 200, { ok: true })
  }

  if (action === 'chunk') {
    const entry = await readManakEntry(token)
    if (!entry) {
      return corsJson(res, 404, {
        ok: false,
        error: 'Unknown token. Open Test Request from the app again.',
      })
    }
    const total = Number(body.total)
    const index = Number(body.index)
    const chunk = String(body.chunk || '')
    if (!Number.isInteger(total) || total < 1 || total > MANAK_CHUNKS_MAX) {
      return corsJson(res, 400, { ok: false, error: 'Invalid chunk total' })
    }
    if (!Number.isInteger(index) || index < 0 || index >= total) {
      return corsJson(res, 400, { ok: false, error: 'Invalid chunk index' })
    }
    if (!chunk || chunk.length > MANAK_CHUNK_MAX || !/^[A-Za-z0-9+/=]+$/.test(chunk)) {
      return corsJson(res, 400, { ok: false, error: 'Invalid chunk' })
    }
    if (entry.chunkTotal && entry.chunkTotal !== total) {
      return corsJson(res, 400, { ok: false, error: 'Chunk total changed' })
    }
    try {
      await sweepManakInbox()
      if (manakInboxBytes + chunk.length > MANAK_INBOX_MAX_BYTES) {
        console.warn('[manak-pdf] inbox full', manakInboxBytes)
        return corsJson(res, 503, { ok: false, error: 'Inbox is full. Try again later.' })
      }
      const chunkDir = path.join(manakTokenDir(token), 'chunks')
      await fsp.mkdir(chunkDir, { recursive: true, mode: 0o700 })
      const chunkFile = path.join(chunkDir, `${index}.b64`)
      const previous = await fsp.stat(chunkFile).catch(() => null)
      await fsp.writeFile(chunkFile, chunk, { mode: 0o600 })
      manakInboxBytes += chunk.length - (previous?.size || 0)
      entry.chunkTotal = total
      entry.updatedAt = Date.now()
      await writeManakEntry(entry)
    } catch (err) {
      console.error('[manak-pdf] chunk write failed', err)
      return corsJson(res, 500, { ok: false, error: 'Inbox unavailable. Try again.' })
    }
    return corsJson(res, 200, { ok: true })
  }

  if (action === 'finish') {
    const entry = await readManakEntry(token)
    if (!entry) return corsJson(res, 404, { ok: false, error: 'Unknown token.' })
    const dir = manakTokenDir(token)
    const chunkDir = path.join(dir, 'chunks')
    const total = Number(entry.chunkTotal || 0)
    const parts = []
    if (total) {
      for (let i = 0; i < total; i += 1) {
        const part = await fsp.readFile(path.join(chunkDir, `${i}.b64`), 'utf8').catch(() => null)
        if (part == null) break
        parts.push(part)
      }
    }
    if (!total || parts.length < total) {
      return corsJson(res, 400, { ok: false, error: 'PDF chunks are incomplete.' })
    }
    const bin = Buffer.from(parts.join(''), 'base64')
    if (bin.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return corsJson(res, 400, { ok: false, error: 'The upload is not a PDF.' })
    }
    const pdfName = manakSafePdfName(body.pdfName || entry.pdfName)
    // Always the sample the app registered, never one from the (unauthenticated) request body.
    const ref = `osl-sample-test-requests/${entry.sampleId}/${Date.now()}-${pdfName}`
    try {
      const tmp = path.join(dir, `document.${crypto.randomUUID()}.tmp`)
      await fsp.writeFile(tmp, bin, { mode: 0o600 })
      await fsp.rename(tmp, path.join(dir, 'document.pdf'))
      await fsp.rm(chunkDir, { recursive: true, force: true })
      manakLastSweep = 0 // recount the inbox size on the next upload
      entry.ref = ref
      entry.pdfName = pdfName
      entry.sample_code = String(body.sample_code || entry.sample_code || '').slice(0, 120)
      // Reset the chunk state, so a later upload for this token starts clean (a new total is allowed).
      entry.chunkTotal = 0
      entry.updatedAt = Date.now()
      await writeManakEntry(entry)
    } catch (err) {
      console.error('[manak-pdf] finish failed', err)
      return corsJson(res, 500, { ok: false, error: 'PDF could not be saved. Try again.' })
    }
    return corsJson(res, 200, { ok: true, ref, pdfName })
  }

  return corsJson(res, 400, { ok: false, error: 'Unknown action' })
}

const handleQiAssistant = createQiAssistantHandler({
  requireUser: requireActiveUser,
  requireAdmin: requireFullAccess,
  userRestFor: (req) => userRestFor(callerJwt(req)),
  storageFor: (req) => storageReaderFor(callerJwt(req)),
  rest,
  readBody,
  corsJson,
})

/** Reads a stored file as the caller (their own JWT, so storage policies apply). Returns its bytes. */
function storageReaderFor(jwt) {
  return async function readStorage(bucket, path) {
    const objectPath = String(path).split('/').map(encodeURIComponent).join('/')
    const res = await fetch(`${STORAGE_URL}/object/authenticated/${encodeURIComponent(bucket)}/${objectPath}`, {
      signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${jwt}` },
    })
    if (!res.ok) throw new Error(`The file could not be read from storage (${res.status}).`)
    return res.arrayBuffer()
  }
}

/** PostgREST as the caller (their own JWT, so RLS applies). Returns { data, total } (total with Prefer count=exact). */
function userRestFor(jwt) {
  return async function userRest(path, init = {}) {
    const res = await fetch(`${REST_URL}${path}`, {
      method: init.method || 'GET',
      body: init.body,
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    if (!res.ok) {
      const message = data && typeof data === 'object' && 'message' in data ? String(data.message) : `REST ${res.status}`
      throw new Error(message)
    }
    const range = String(res.headers.get('content-range') || '')
    const total = /\/(\d+)$/.test(range) ? Number(range.split('/').pop()) : null
    return { data, total }
  }
}

const BODY_LIMIT_DEFAULT = 25 * 1024 * 1024

/** JSON body, refused with 413 once it passes maxBytes (the request is not buffered further). */
function readBody(req, maxBytes = BODY_LIMIT_DEFAULT) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (c) => {
      if (tooLarge) return
      size += c.length
      if (size > maxBytes) {
        tooLarge = true
        chunks.length = 0
        const err = new Error('Request body is too large')
        err.statusCode = 413
        reject(err)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (tooLarge) return
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        const err = new Error('Invalid JSON body')
        err.statusCode = 400
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function callerJwt(req) {
  const userJwt = String(req.headers['x-user-jwt'] || '').trim()
  if (userJwt) return userJwt
  const auth = String(req.headers.authorization || '')
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return ''
}

async function rest(path, init = {}) {
  const res = await fetch(`${REST_URL}${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init.headers || {}),
    },
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String(data.message)
        : `REST ${res.status}`
    throw new Error(message)
  }
  return data
}

async function requireUser(req) {
  const token = callerJwt(req)
  if (!token) {
    const err = new Error('Missing caller session')
    err.statusCode = 401
    throw err
  }
  let res
  try {
    res = await fetch(`${AUTH_URL}/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SERVICE_ROLE_KEY },
      signal: AbortSignal.timeout(10_000),
    })
  } catch (cause) {
    console.error('[auth] session check failed', cause)
    const err = new Error('Sign-in check is unavailable. Try again shortly.')
    err.statusCode = 503
    throw err
  }
  if (!res.ok) {
    const err = new Error('Invalid caller session')
    err.statusCode = 401
    throw err
  }
  return res.json()
}

/** Recently confirmed active users (user id -> expiry), so busy endpoints do not hit REST every call. */
const activeUserCache = new Map()
const ACTIVE_USER_CACHE_MS = 30_000

/**
 * A valid session AND an active user_profiles row. Deactivated users keep a valid JWT until it expires,
 * so every user-facing endpoint checks the profile too (requireFullAccess does the same for admins).
 */
async function requireActiveUser(req) {
  const caller = await requireUser(req)
  const callerId = String(caller?.id ?? '')
  const now = Date.now()
  if ((activeUserCache.get(callerId) ?? 0) > now) return caller
  let row = null
  try {
    const rows = await rest(`/user_profiles?id=eq.${encodeURIComponent(callerId)}&select=status`)
    row = Array.isArray(rows) ? rows[0] ?? null : null
  } catch (cause) {
    console.error('[auth] profile status check failed', callerId, cause)
    const err = new Error('Account check is unavailable. Try again shortly.')
    err.statusCode = 503
    throw err
  }
  if (!callerId || !row || !isActiveStatus(row.status)) {
    activeUserCache.delete(callerId)
    const err = new Error('Your account is inactive. Contact the administrator.')
    err.statusCode = 403
    throw err
  }
  if (activeUserCache.size > 5_000) activeUserCache.clear()
  activeUserCache.set(callerId, now + ACTIVE_USER_CACHE_MS)
  return caller
}

/**
 * The aal claim of a caller JWT. Only call after GoTrue /user accepted the token (signature and expiry
 * are checked there); this just reads the payload.
 */
function jwtAal(token) {
  try {
    const part = String(token || '').split('.')[1] || ''
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return typeof payload?.aal === 'string' ? payload.aal : ''
  } catch {
    return ''
  }
}

/**
 * Admin endpoints: active admin profile AND a session that passed Two-Step Login (JWT aal = aal2),
 * same rule as public.app_is_admin().
 */
async function requireFullAccess(req) {
  const caller = await requireUser(req)
  const callerId = String(caller?.id ?? '')
  let role = ''
  let status = ''
  let found = false
  try {
    const profiles = await rest(
      `/user_profiles?id=eq.${encodeURIComponent(callerId)}&select=role,status`,
    )
    const row = Array.isArray(profiles) ? profiles[0] : null
    if (row) {
      found = true
      role = String(row.role ?? '')
      status = row.status == null ? '' : String(row.status)
    }
  } catch {
    const err = new Error('Forbidden')
    err.statusCode = 403
    throw err
  }
  const statusNorm = status.trim().toLowerCase()
  const active = found && (statusNorm === '' || statusNorm === 'active')
  if (!active || !isAdminRole(role)) {
    const err = new Error('Forbidden')
    err.statusCode = 403
    throw err
  }
  if (jwtAal(callerJwt(req)) !== 'aal2') {
    const err = new Error('Admin Actions Need Two-Step Login. Log Out and Sign In Again With Your Authenticator Code.')
    err.statusCode = 403
    throw err
  }
  return caller
}

async function authAdmin(path, init = {}) {
  const res = await fetch(`${AUTH_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      apikey: SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { ok: res.ok, status: res.status, data }
}

function authErrorMessage(payload, fallback) {
  if (payload && typeof payload === 'object') {
    if ('msg' in payload && payload.msg) return String(payload.msg)
    if ('message' in payload && payload.message) return String(payload.message)
    if ('error_description' in payload && payload.error_description) {
      return String(payload.error_description)
    }
    if ('error' in payload && payload.error) return String(payload.error)
  }
  return fallback
}

function normalizeEmailList(raw) {
  if (raw == null || raw === '') return []
  const list = Array.isArray(raw)
    ? raw
    : String(raw)
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
  return list.map((s) => String(s).trim()).filter(Boolean)
}

async function sendResendEmail({ to, subject, html, text, attachments, cc, bcc }) {
  if (!RESEND_API_KEY) {
    const err = new Error('Email service not configured. Set RESEND_API_KEY on the functions service.')
    err.statusCode = 503
    throw err
  }
  const toList = normalizeEmailList(to)
  const ccList = normalizeEmailList(cc)
  const bccList = normalizeEmailList(bcc)
  if (toList.length === 0) {
    const err = new Error('At least one recipient (to) is required')
    err.statusCode = 400
    throw err
  }
  const payloadBody = {
    from: EMAIL_FROM,
    to: toList,
    subject,
    html,
    ...(text ? { text } : {}),
    ...(ccList.length > 0 ? { cc: ccList } : {}),
    ...(bccList.length > 0 ? { bcc: bccList } : {}),
    ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
  }
  const res = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payloadBody),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message =
      payload && typeof payload === 'object' && 'message' in payload
        ? String(payload.message)
        : `Resend error ${res.status}`
    const err = new Error(message)
    err.statusCode = 400
    throw err
  }
  return payload
}

function normalizeAttachments(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return []
  if (raw.length > 4) {
    const err = new Error('Too many email attachments')
    err.statusCode = 400
    throw err
  }
  return raw.map((item) => {
    const filename = String(item?.filename ?? '').trim()
    const content = String(item?.content ?? '').replace(/\s+/g, '')
    const contentType = String(item?.contentType ?? item?.content_type ?? '').trim()
    if (!filename || !content) {
      const err = new Error('Each attachment needs filename and content')
      err.statusCode = 400
      throw err
    }
    if (content.length > 12_000_000) {
      const err = new Error(`Attachment ${filename} is too large`)
      err.statusCode = 400
      throw err
    }
    return {
      filename,
      content,
      ...(contentType ? { content_type: contentType } : {}),
    }
  })
}

const EMAIL_BODY_LIMIT = 55 * 1024 * 1024 // 4 attachments x 12 MB of base64, plus the HTML
const EMAIL_MAX_RECIPIENTS = 20
const EMAIL_LIMIT_HOUR = 60
const EMAIL_LIMIT_DAY = 300

/** Module path the email is sent from, e.g. /finance/sale/invoice. '' when missing or malformed. */
function normalizeSourcePath(raw) {
  const value = String(raw ?? '').trim().split(/[?#]/)[0].replace(/\/+$/, '')
  if (!value.startsWith('/') || value.length > 200 || !/^[\w\-/]+$/.test(value)) return ''
  return value
}

/** The caller's own Module Access level for a path (RLS-side app_module_level, run with their JWT). */
async function callerModuleLevel(req, modulePath) {
  const res = await fetch(`${REST_URL}/rpc/app_module_level`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${callerJwt(req)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_path: modulePath }),
  })
  if (!res.ok) return 'none'
  const level = await res.json().catch(() => 'none')
  return typeof level === 'string' ? level : 'none'
}

/** email_send_log row. Best effort: a failed log write never changes the response. */
async function logEmail(entry) {
  try {
    await rest('/email_send_log', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: entry.userId || null,
        source_path: entry.sourcePath || null,
        to_addrs: entry.to ?? [],
        cc_addrs: entry.cc ?? [],
        bcc_addrs: entry.bcc ?? [],
        subject: String(entry.subject ?? '').slice(0, 500),
        attachment_count: entry.attachmentCount ?? 0,
        attachment_bytes: entry.attachmentBytes ?? 0,
        status: entry.status,
        error: entry.error ? String(entry.error).slice(0, 1000) : null,
        resend_id: entry.resendId ?? null,
      }),
    })
  } catch (err) {
    console.error('[email] email_send_log write failed', err)
  }
}

async function handleSendEmail(req, res) {
  const caller = await requireActiveUser(req)
  const body = await readBody(req, EMAIL_BODY_LIMIT)
  const userId = String(caller?.id ?? '')
  const to = normalizeEmailList(body.to)
  const cc = normalizeEmailList(body.cc)
  const bcc = normalizeEmailList(body.bcc)
  const subject = String(body.subject ?? '').trim()
  const html = String(body.html ?? body.text ?? '').trim()
  const sourcePath = normalizeSourcePath(body.source_path)
  if (to.length === 0 || !subject || !html) {
    json(res, 400, { error: 'to, subject, and html are required' })
    return
  }
  const attachments = normalizeAttachments(body.attachments)
  const logBase = {
    userId,
    sourcePath,
    to,
    cc,
    bcc,
    subject,
    attachmentCount: attachments.length,
    // base64 length -> approximate decoded bytes
    attachmentBytes: attachments.reduce((sum, a) => sum + Math.floor((a.content.length * 3) / 4), 0),
  }
  const block = async (status, error) => {
    console.warn(`[email] blocked user=${userId} recipients=${to.length + cc.length + bcc.length} source=${sourcePath}: ${error}`)
    await logEmail({ ...logBase, status: 'blocked', error })
    json(res, status, { error })
  }

  if (!sourcePath) {
    await block(400, 'Email must be sent from an app module. Reload the page and try again.')
    return
  }
  if ((await callerModuleLevel(req, sourcePath)) !== 'edit') {
    await block(403, 'You need edit access to this module to send email from it.')
    return
  }
  if (to.length + cc.length + bcc.length > EMAIL_MAX_RECIPIENTS) {
    await block(400, `An email can have at most ${EMAIL_MAX_RECIPIENTS} recipients (to, cc and bcc together).`)
    return
  }
  let quota = { hour: 0, day: 0 }
  try {
    quota = (await rest('/rpc/app_email_quota', {
      method: 'POST',
      body: JSON.stringify({ p_user_id: userId }),
    })) ?? quota
  } catch (err) {
    console.error('[email] quota check failed', err)
    json(res, 503, { error: 'Email limit check is unavailable. Try again shortly.' })
    return
  }
  if (Number(quota.hour) >= EMAIL_LIMIT_HOUR) {
    await block(429, `Email limit reached: ${EMAIL_LIMIT_HOUR} emails per hour. Try again later.`)
    return
  }
  if (Number(quota.day) >= EMAIL_LIMIT_DAY) {
    await block(429, `Email limit reached: ${EMAIL_LIMIT_DAY} emails per day. Try again tomorrow.`)
    return
  }

  const recipientCount = to.length + cc.length + bcc.length
  let sent
  try {
    sent = await sendResendEmail({ to, cc, bcc, subject, html, text: body.text, attachments })
  } catch (err) {
    console.warn(`[email] failed user=${userId} recipients=${recipientCount} source=${sourcePath}: ${err instanceof Error ? err.message : err}`)
    await logEmail({ ...logBase, status: 'failed', error: err instanceof Error ? err.message : 'Send failed' })
    throw err
  }
  console.log(`[email] sent user=${userId} email=${String(caller?.email ?? '')} recipients=${recipientCount} attachments=${attachments.length} source=${sourcePath} id=${sent.id ?? ''}`)
  await logEmail({ ...logBase, status: 'sent', resendId: sent.id ?? null })
  json(res, 200, { ok: true, id: sent.id ?? null })
}

const ACCESS_ROLES = new Set(['admin', 'staff', 'viewer'])
const PASSWORD_MIN = 8
const PASSWORD_MAX = 72 // bcrypt ignores anything longer

/** Returns an error message, or '' when the password is acceptable. Passwords are never trimmed. */
function passwordProblem(password) {
  if (typeof password !== 'string' || !password) return 'Password is required'
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters`
  if (password.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters`
  if (password.trim() !== password) return 'Password cannot start or end with a space'
  return ''
}

/** Service-role REST call that records the calling admin as audit_log.changed_by. */
function restAs(actorId, path, init = {}) {
  return rest(path, { ...init, headers: { 'X-Actor-Id': actorId, ...(init.headers || {}) } })
}

/** audit_log row for a GoTrue-side event. Best effort: a failed audit write never undoes the action. */
async function auditUserEvent(actorId, userId, action, event, data = {}) {
  try {
    await rest('/rpc/app_audit_user_event', {
      method: 'POST',
      body: JSON.stringify({
        p_actor: actorId,
        p_user_id: userId,
        p_action: action,
        p_event: event,
        p_data: data,
      }),
    })
  } catch (err) {
    console.error('[audit] app_audit_user_event failed', event, userId, err)
  }
}

async function fetchProfile(userId) {
  const rows = await rest(
    `/user_profiles?id=eq.${encodeURIComponent(userId)}&select=id,email,full_name,designation,role,status`,
  )
  return Array.isArray(rows) ? rows[0] ?? null : null
}

function isActiveStatus(status) {
  const s = String(status ?? '').trim().toLowerCase()
  return s === '' || s === 'active'
}

async function handleCreateUser(req, res) {
  const caller = await requireFullAccess(req)
  const body = await readBody(req)

  const email = String(body.email ?? '').trim()
  const password = typeof body.password === 'string' ? body.password : ''
  if (!email || !password) {
    json(res, 400, { error: 'email and password are required' })
    return
  }
  const problem = passwordProblem(password)
  if (problem) {
    json(res, 400, { error: problem })
    return
  }
  const role = String(body.role ?? 'staff').trim().toLowerCase()
  if (!ACCESS_ROLES.has(role)) {
    json(res, 400, { error: 'role must be admin, staff or viewer' })
    return
  }

  const mobileRaw = String(body.mobile ?? '')
  const fullName = String(body.full_name ?? '')
  const designation = String(body.designation ?? '')
  const departmentName = String(body.department_name ?? '')
  const division = String(body.division ?? '')
  const status = String(body.status ?? 'Active')
  const callerId = String(caller?.id ?? '')

  const createResult = await authAdmin('/admin/users', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        mobile: mobileRaw,
        designation,
        department_name: departmentName,
        division,
        status,
        created_by: callerId,
      },
    }),
  })

  if (!createResult.ok) {
    json(res, 400, {
      error: authErrorMessage(createResult.data, `Auth ${createResult.status}`),
    })
    return
  }

  const createdUser = createResult.data?.user ?? createResult.data
  const userId = String(createdUser?.id ?? '')
  if (userId) {
    try {
      await restAs(callerId, '/user_profiles?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          id: userId,
          email,
          full_name: fullName,
          mobile: mobileRaw,
          designation,
          department_name: departmentName,
          division,
          status,
          role,
          must_change_password: true,
        }),
      })
    } catch (err) {
      // No login without a profile: undo the GoTrue user.
      await authAdmin(`/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' })
      json(res, 400, { error: err instanceof Error ? err.message : 'Profile upsert failed' })
      return
    }
    await auditUserEvent(callerId, userId, 'I', 'user_created', { email, role })
  }

  json(res, 200, { user: createdUser })
}

async function handleSetUserPassword(req, res) {
  const caller = await requireFullAccess(req)
  const body = await readBody(req)
  const userId = String(body.user_id ?? '').trim()
  const password = typeof body.password === 'string' ? body.password : ''
  const callerId = String(caller?.id ?? '')

  if (!userId) {
    json(res, 400, { error: 'user_id is required' })
    return
  }
  const problem = passwordProblem(password)
  if (problem) {
    json(res, 400, { error: problem })
    return
  }
  const isSelf = userId === callerId
  const mustChange = isSelf ? false : body.must_change !== false

  const profile = await fetchProfile(userId)
  if (!profile) {
    json(res, 404, { error: 'User not found' })
    return
  }

  const updateResult = await authAdmin(`/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: JSON.stringify({ password }),
  })
  if (!updateResult.ok) {
    json(res, 400, {
      error: authErrorMessage(updateResult.data, `Auth ${updateResult.status}`),
    })
    return
  }

  try {
    await restAs(callerId, `/user_profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ must_change_password: mustChange }),
    })
  } catch (err) {
    console.error('[set-user-password] must_change_password update failed', userId, err)
  }

  let sessionsRevoked = 0
  if (!isSelf) {
    try {
      const revoked = await rest('/rpc/app_revoke_user_sessions', {
        method: 'POST',
        body: JSON.stringify({ p_user_id: userId }),
      })
      sessionsRevoked = Number(revoked) || 0
    } catch (err) {
      console.error('[set-user-password] session revoke failed', userId, err)
    }
  }

  await auditUserEvent(callerId, userId, 'U', 'password_set_by_admin', {
    email: profile.email ?? '',
    must_change_password: mustChange,
    sessions_revoked: sessionsRevoked,
  })

  json(res, 200, { ok: true, must_change_password: mustChange })
}

/** Postgres FK violation text GoTrue passes through when the profile is still referenced. */
function looksLikeReferenceError(message) {
  const m = String(message || '').toLowerCase()
  return m.includes('foreign key') || m.includes('violates') || m.includes('database error deleting user')
}

// ── Customer Portal invites ─────────────────────────────────────────────────────────────────────
// Invite only: an admin picks a client, its licences and an email. The login gets role 'customer' (locked out of
// every table; it reads only through the portal_* functions) and a set-password link by email. Off until
// CUSTOMER_PORTAL_INVITES=1, so no customer can be invited before the portal is opened.
const APP_URL = (process.env.APP_URL || 'https://www.qengineering.in').replace(/\/$/, '')
const AUTH_PUBLIC_URL = (process.env.AUTH_PUBLIC_URL || 'https://api.qengineering.in/auth/v1').replace(/\/$/, '')
const CUSTOMER_PORTAL_INVITES = String(process.env.CUSTOMER_PORTAL_INVITES ?? '0').trim() === '1'

function httpError(status, message) {
  const err = new Error(message)
  err.statusCode = status
  return err
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
}

/** One-time set-password link (GoTrue recovery link) that lands on the app's /auth/reset page. */
async function customerSetPasswordLink(email) {
  const result = await authAdmin('/admin/generate_link', {
    method: 'POST',
    body: JSON.stringify({ type: 'recovery', email, redirect_to: `${APP_URL}/auth/reset` }),
  })
  const link = result.data?.action_link ?? result.data?.properties?.action_link
  if (!result.ok || !link) throw httpError(400, authErrorMessage(result.data, 'Could not create the invite link'))
  // GoTrue may build the link on the bare API host (https://api…/verify); the public path is behind /auth/v1.
  const url = new URL(String(link))
  const base = new URL(AUTH_PUBLIC_URL)
  if (url.host === base.host && !url.pathname.startsWith(`${base.pathname}/`)) {
    url.pathname = `${base.pathname}${url.pathname}`
  }
  return url.toString()
}

async function sendCustomerInviteEmail({ email, name, companyName, link }) {
  const hello = name ? `Dear ${escapeHtml(name)},` : 'Dear Sir / Madam,'
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1c1917;line-height:1.55">
<p>${hello}</p>
<p>Q Engineering has opened a <b>Customer Portal</b> login for <b>${escapeHtml(companyName)}</b>. In the portal you can see your BIS licences, their validity, scope, plant &amp; machinery and the licence documents we share with you.</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#b45309;color:#fff;padding:10px 18px;text-decoration:none;font-weight:bold">Set Your Password</a></p>
<p>After setting the password you will be asked to set up Two-Step Login with an authenticator app (Google Authenticator / Microsoft Authenticator). This keeps your licence data safe.</p>
<p>The link works once and expires soon. If it has expired, ask us to send a new invite.</p>
<p>Regards,<br/>Q Engineering<br/>info@qengineering.in</p>
</div>`
  await sendResendEmail({ to: email, subject: 'Your Q Engineering Customer Portal Login', html })
}

async function handleInviteCustomer(req, res) {
  const caller = await requireFullAccess(req)
  if (!CUSTOMER_PORTAL_INVITES) throw httpError(503, 'The Customer Portal is not open yet. Invites start after it is opened.')
  const body = await readBody(req, 64 * 1024)
  const email = String(body.email ?? '').trim().toLowerCase()
  const fullName = String(body.full_name ?? '').trim().slice(0, 120)
  const mobile = String(body.mobile ?? '').trim()
  const clientId = String(body.client_id ?? '').trim()
  const projectIds = Array.isArray(body.project_ids) ? body.project_ids.map((v) => String(v).trim()) : []
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email')
  if (!/^\+?[0-9][0-9 -]{6,18}$/.test(mobile)) throw httpError(400, 'Enter a valid mobile number')
  if (!UUID_RE.test(clientId)) throw httpError(400, 'Client is required')
  if (projectIds.length === 0 || projectIds.some((id) => !UUID_RE.test(id))) throw httpError(400, 'Select at least one licence')

  const clients = await rest(`/clients?id=eq.${clientId}&select=id,company_name`)
  const client = Array.isArray(clients) ? clients[0] : null
  if (!client) throw httpError(400, 'Client not found')
  const licences = await rest(`/bis_projects?id=in.(${projectIds.join(',')})&client_id=eq.${clientId}&select=id`)
  if (!Array.isArray(licences) || licences.length !== new Set(projectIds).size) {
    throw httpError(400, 'Every licence must belong to this client')
  }
  const existing = await rest(`/user_profiles?email=eq.${encodeURIComponent(email)}&select=id,role`)
  if (Array.isArray(existing) && existing.length > 0) {
    throw httpError(400, existing[0].role === 'customer'
      ? 'This email already has a customer login. Use Resend Invite.'
      : 'This email belongs to a staff login and cannot be a customer.')
  }

  const callerId = String(caller?.id ?? '')
  const created = await authAdmin('/admin/users', {
    method: 'POST',
    body: JSON.stringify({
      email,
      // Nobody knows this password; the customer sets their own through the emailed link.
      password: crypto.randomBytes(36).toString('base64url'),
      email_confirm: true,
      user_metadata: { full_name: fullName, mobile, status: 'Active', created_by: callerId, portal: 'customer' },
    }),
  })
  if (!created.ok) throw httpError(400, authErrorMessage(created.data, `Auth ${created.status}`))
  const userId = String((created.data?.user ?? created.data)?.id ?? '')
  if (!userId) throw httpError(500, 'Login was not created')

  try {
    await restAs(callerId, '/user_profiles?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: userId, email, full_name: fullName, mobile, status: 'Active', role: 'customer', must_change_password: false }),
    })
    await restAs(callerId, '/portal_customers', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: userId, client_id: clientId, invited_by: callerId }),
    })
    await restAs(callerId, '/portal_licence_access', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify([...new Set(projectIds)].map((id) => ({ user_id: userId, project_id: id, granted_by: callerId }))),
    })
    const link = await customerSetPasswordLink(email)
    await sendCustomerInviteEmail({ email, name: fullName, companyName: client.company_name, link })
  } catch (err) {
    // No half-made customer: remove the login (its profile and access rows go with it).
    await authAdmin(`/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' })
    throw err
  }
  await auditUserEvent(callerId, userId, 'I', 'customer_invited', { email, client_id: clientId, licences: projectIds.length })
  json(res, 200, { ok: true, user_id: userId })
}

async function handleResendCustomerInvite(req, res) {
  const caller = await requireFullAccess(req)
  if (!CUSTOMER_PORTAL_INVITES) throw httpError(503, 'The Customer Portal is not open yet.')
  const body = await readBody(req, 16 * 1024)
  const userId = String(body.user_id ?? '').trim()
  if (!UUID_RE.test(userId)) throw httpError(400, 'Customer login is required')
  const rows = await rest(`/portal_customers?user_id=eq.${userId}&select=user_id,client:clients(company_name)`)
  const row = Array.isArray(rows) ? rows[0] : null
  const profile = row ? await fetchProfile(userId) : null
  if (!row || profile?.role !== 'customer') throw httpError(404, 'Customer login not found')
  if (!isActiveStatus(profile.status)) throw httpError(400, 'This login is switched off. Switch it on first.')
  const link = await customerSetPasswordLink(profile.email)
  await sendCustomerInviteEmail({ email: profile.email, name: profile.full_name, companyName: row.client?.company_name, link })
  await auditUserEvent(String(caller?.id ?? ''), userId, 'U', 'customer_invite_resent', {})
  json(res, 200, { ok: true })
}

async function handleDeleteUser(req, res) {
  const caller = await requireFullAccess(req)
  const body = await readBody(req)
  const userId = String(body.user_id ?? '').trim()

  if (!userId) {
    json(res, 400, { error: 'user_id is required' })
    return
  }

  const callerId = String(caller?.id ?? '')
  if (userId === callerId) {
    json(res, 400, { error: 'You cannot delete your own account.' })
    return
  }

  const profile = await fetchProfile(userId)
  if (profile && isActiveStatus(profile.status)) {
    json(res, 400, { error: 'Deactivate the user before deleting them permanently.' })
    return
  }

  // GoTrue first: auth.users -> user_profiles is ON DELETE CASCADE, so the profile goes in the
  // same transaction. If anything still references the profile (or it is the last admin), the
  // whole delete fails and the login and profile both stay as they were.
  const deleteResult = await authAdmin(`/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  })
  if (!deleteResult.ok && deleteResult.status !== 404) {
    const message = authErrorMessage(deleteResult.data, `Auth ${deleteResult.status}`)
    json(res, 400, {
      error: looksLikeReferenceError(message)
        ? 'This user is linked to existing records (for example equipment or projects), so they cannot be deleted. Keep them Inactive instead.'
        : message,
    })
    return
  }
  if (!profile && deleteResult.status === 404) {
    json(res, 404, { error: 'User not found' })
    return
  }

  if (profile && deleteResult.status === 404) {
    // 404 = no GoTrue user (an old orphan profile); the cascade did not run, so remove it here.
    try {
      await restAs(callerId, `/user_profiles?id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' })
    } catch (err) {
      json(res, 400, { error: err instanceof Error ? err.message : 'Profile delete failed' })
      return
    }
  }

  await auditUserEvent(callerId, userId, 'D', 'user_deleted', {
    email: profile?.email ?? '',
    full_name: profile?.full_name ?? '',
    designation: profile?.designation ?? '',
    role: profile?.role ?? '',
  })

  json(res, 200, { ok: true })
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Admin: "Reset Two-Step Login" for another user (lost or replaced phone). Removes every MFA factor of
 * the user through the GoTrue admin API and signs them out everywhere; on the next sign-in they set up
 * the authenticator again (admins are forced to). An admin manages their own factor from their profile.
 */
async function handleResetUserMfa(req, res) {
  const caller = await requireFullAccess(req)
  const body = await readBody(req)
  const userId = String(body.user_id ?? '').trim()
  const callerId = String(caller?.id ?? '')

  if (!UUID_RE.test(userId)) {
    json(res, 400, { error: 'user_id is required' })
    return
  }
  if (userId === callerId) {
    json(res, 400, { error: 'Manage Your Own Two-Step Login From Your Profile Menu.' })
    return
  }
  const profile = await fetchProfile(userId)
  if (!profile) {
    json(res, 404, { error: 'User not found' })
    return
  }

  const listed = await authAdmin(`/admin/users/${encodeURIComponent(userId)}/factors`)
  if (!listed.ok) {
    json(res, 400, { error: authErrorMessage(listed.data, `Auth ${listed.status}`) })
    return
  }
  const factors = Array.isArray(listed.data) ? listed.data : []
  let removed = 0
  for (const factor of factors) {
    const factorId = String(factor?.id ?? '')
    if (!UUID_RE.test(factorId)) continue
    const deleted = await authAdmin(
      `/admin/users/${encodeURIComponent(userId)}/factors/${encodeURIComponent(factorId)}`,
      { method: 'DELETE' },
    )
    if (!deleted.ok && deleted.status !== 404) {
      json(res, 400, { error: authErrorMessage(deleted.data, `Auth ${deleted.status}`) })
      return
    }
    removed += 1
  }

  let sessionsRevoked = 0
  if (removed > 0) {
    try {
      const revoked = await rest('/rpc/app_revoke_user_sessions', {
        method: 'POST',
        body: JSON.stringify({ p_user_id: userId }),
      })
      sessionsRevoked = Number(revoked) || 0
    } catch (err) {
      console.error('[reset-user-mfa] session revoke failed', userId, err)
    }
  }

  await auditUserEvent(callerId, userId, 'U', 'mfa_reset_by_admin', {
    email: profile.email ?? '',
    factors_removed: removed,
    sessions_revoked: sessionsRevoked,
  })

  json(res, 200, { ok: true, factors_removed: removed })
}

const renewalReminders = createRenewalReminders({ rest, sendResendEmail, logEmail })
const officeRenewalReminder = createOfficeRenewalReminder({ rest, sendResendEmail, logEmail, appUrl: APP_URL })
const RENEWALS_PATH = '/bis/license-renewals'

/** Today's renewal reminder plan: who gets which reminder, and why others are skipped. */
async function handleRenewalRemindersPreview(req, res) {
  await requireActiveUser(req)
  const level = await callerModuleLevel(req, RENEWALS_PATH)
  if (level !== 'view' && level !== 'edit') {
    json(res, 403, { error: 'You need access to BIS License Renewals.' })
    return
  }
  const [plan, office] = await Promise.all([renewalReminders.plan(renewalReminders.istNow().date), officeRenewalReminder.settings()])
  // True when this server's automatic run is switched off by RENEWAL_REMINDERS_DISABLED, whatever the setting says.
  json(res, 200, { ...plan, schedulerDisabledByServer: renewalReminders.schedulerDisabledByServer(), office })
}

/** Send the renewal reminder for one licence now (to the client, or to the given address). */
async function handleRenewalReminderSend(req, res) {
  const caller = await requireActiveUser(req)
  if ((await callerModuleLevel(req, RENEWALS_PATH)) !== 'edit') {
    json(res, 403, { error: 'You need edit access to BIS License Renewals to send reminders.' })
    return
  }
  const body = await readBody(req, 64 * 1024)
  const projectId = String(body.projectId ?? '').trim()
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) {
    json(res, 400, { error: 'projectId is required' })
    return
  }
  const result = await renewalReminders.sendNow(projectId, { to: body.to, userId: String(caller?.id ?? '') })
  json(res, 200, { ok: true, ...result })
}

/** Admin: turn automatic reminders on without mailing today's backlog. */
async function handleRenewalRemindersEnable(req, res) {
  const caller = await requireFullAccess(req)
  const result = await renewalReminders.enable(String(caller?.id ?? ''))
  json(res, 200, { ok: true, ...result })
}

/** Admin: email the office its full renewal list now. */
async function handleOfficeReminderSend(req, res) {
  const caller = await requireFullAccess(req)
  json(res, 200, { ok: true, ...(await officeRenewalReminder.sendNow(String(caller?.id ?? ''))) })
}

const assistantMail = createAssistantMail({ rest })

/** Admin: sync the caller's connected mailbox now (also checks the saved details). */
async function handleAssistantMailSync(req, res) {
  const caller = await requireFullAccess(req)
  const account = await assistantMail.accountFor(String(caller?.id ?? ''))
  if (!account) {
    json(res, 400, { error: 'Save the mailbox details first.' })
    return
  }
  const result = await assistantMail.syncAccount(account)
  json(res, 200, { ok: true, ...result })
}

/** Admin: send a mail the admin confirmed in QE Assistant, from their own mailbox. */
async function handleAssistantMailSend(req, res) {
  const caller = await requireFullAccess(req)
  const body = await readBody(req, 256 * 1024)
  const result = await assistantMail.send(String(caller?.id ?? ''), body)
  json(res, 200, { ok: true, ...result })
}

/**
 * Email Assistant's own gate (owner, 4 Dec 2026): an active user whose Module Access to /mail is View or Edit.
 * An admin has Edit on every module (with Two-Step Login, same rule as every other module).
 */
async function mailAccessOf(req) {
  const caller = await requireActiveUser(req)
  const userId = String(caller?.id ?? '')
  const level = await callerModuleLevel(req, '/mail')
  if (level !== 'view' && level !== 'edit') {
    const err = new Error('Email Assistant is not open for your login. Ask an admin to give access in Settings → Module Access. (An admin needs Two-Step Login.)')
    err.statusCode = 403
    throw err
  }
  let admin = false
  try {
    const rows = await rest(`/user_profiles?id=eq.${encodeURIComponent(userId)}&select=role`)
    admin = isAdminRole(Array.isArray(rows) ? rows[0]?.role : '')
  } catch {
    admin = false
  }
  return { userId, level, admin }
}

// Email Assistant: the connected mailbox, live over IMAP / SMTP (folders, reading, drafts, sending).
const mailApi = createMailApi({ rest, mailAccessOf, logEmail, readBody, json })

// Standards Library PDFs (read-only mount of the synced "Oracle Database" folder): open in a tab or download.
const standardsFiles = createStandardsFiles({
  root: process.env.STANDARDS_LIBRARY_DIR || '/library',
  secret: SERVICE_ROLE_KEY,
  requireActiveUser,
  userRestFor,
  callerJwt,
  readBody,
  corsJson,
  corsHeaders,
})

// Library API for the owner's own apps (qirlpl.com): API key from Settings -> API Keys; passages + PDF links only.
const libraryApi = createLibraryApi({
  rest,
  readBody,
  json,
  standardsFiles,
  publicFunctionsUrl: AUTH_PUBLIC_URL.replace(/\/auth\/v1$/, '/functions/v1'),
})

const routes = {
  'POST /library/search': libraryApi.handleSearch,
  'POST /library/documents': libraryApi.handleDocuments,
  'POST /library/standards': libraryApi.handleStandards,
  'POST /library/file-link': libraryApi.handleFileLink,
  'POST /standards/file-link': standardsFiles.handleLink,
  'GET /standards/file': standardsFiles.handleFile,
  'POST /standards/search': standardsFiles.handleSearch,
  'POST /standards/pages': standardsFiles.handlePages,
  'GET /health': async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('ok')
  },
  'POST /send-email': handleSendEmail,
  'GET /renewal-reminders/preview': handleRenewalRemindersPreview,
  'POST /renewal-reminders/send': handleRenewalReminderSend,
  'POST /renewal-reminders/enable': handleRenewalRemindersEnable,
  'POST /renewal-reminders/office-send': handleOfficeReminderSend,
  'POST /create-user': handleCreateUser,
  'POST /delete-user': handleDeleteUser,
  'POST /set-user-password': handleSetUserPassword,
  'POST /reset-user-mfa': handleResetUserMfa,
  'POST /portal-invite-customer': handleInviteCustomer,
  'POST /portal-resend-invite': handleResendCustomerInvite,
  'POST /assistant-mail/sync': handleAssistantMailSync,
  'POST /assistant-mail/send': handleAssistantMailSend,
  ...mailApi.routes,
  'POST /qi-assistant': handleQiAssistant,
  'OPTIONS /qi-assistant': handleQiAssistant,
  'GET /osl/manak-pdf': handleManakPdf,
  'POST /osl/manak-pdf': handleManakPdf,
  'OPTIONS /osl/manak-pdf': handleManakPdf,
  'GET /api/osl/manak-pdf': handleManakPdf,
  'POST /api/osl/manak-pdf': handleManakPdf,
  'OPTIONS /api/osl/manak-pdf': handleManakPdf,
}

const server = http.createServer(async (req, res) => {
  res.qeCorsOrigin = corsOriginFor(req.headers.origin)
  const requestId = crypto.randomUUID()
  res.setHeader('X-Request-Id', requestId)
  const url = new URL(req.url || '/', 'http://functions.local')
  const pathname = url.pathname.replace(/\/$/, '') || '/'
  const key = `${req.method} ${pathname}`
  const handler =
    routes[key] ||
    (key === 'GET /' ? routes['GET /health'] : null) ||
    (pathname.endsWith('/osl/manak-pdf') || pathname.endsWith('/api/osl/manak-pdf')
      ? handleManakPdf
      : null)
  if (!handler) {
    json(res, 404, { error: 'Not Found' })
    return
  }
  try {
    await handler(req, res)
  } catch (err) {
    const status = Number(err?.statusCode) || 500
    // Our own 4xx / 503 errors carry a message meant for the user; anything else (REST, provider, bugs)
    // is logged here and answered with a generic message and the request id.
    const own = Number.isInteger(err?.statusCode) && (status < 500 || status === 503)
    if (!own) console.error(`[functions] ${requestId} ${key} failed`, err)
    if (res.headersSent) {
      res.destroy()
      return
    }
    corsJson(res, status, {
      error: own && err instanceof Error ? err.message : `Something went wrong. Reference: ${requestId}`,
      requestId,
    })
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`functions listening on ${PORT}`)
  renewalReminders.startScheduler()
  officeRenewalReminder.startScheduler()
  // QE Assistant scheduled tasks: read-only runs as the service, results emailed (ASSISTANT_TASKS_DISABLED=1 stops it).
  startAssistantScheduler({
    rest,
    serviceRest: userRestFor(SERVICE_ROLE_KEY),
    sendEmail: sendResendEmail,
    syncMail: () => assistantMail.syncAll(),
  })
})
