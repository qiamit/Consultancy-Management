/**
 * Railway Node QI Assistant (chat path). The old Deno version was removed on 2026-10-08; see git history at 4e28cc0.
 * Full Deno CRUD/PDF tooling is not ported yet — chat + generate (process description) work.
 * Admins get the Admin Agent (body.mode = 'agent'): tool calling over the app's data, see qiAgent.mjs.
 */

import dns from 'node:dns/promises'
import net from 'node:net'
import { AGENT_SYSTEM_PROMPT, runAgent } from './qiAgent.mjs'

const AI_SETTINGS_ID = '00000000-0000-0000-0000-000000000002'

/** Per-user QE Assistant limits (in memory, per functions instance). */
const QI_LIMIT_HOUR = Number(process.env.QI_ASSISTANT_LIMIT_HOUR || 60)
const QI_IMAGE_LIMIT_HOUR = Number(process.env.QI_ASSISTANT_IMAGE_LIMIT_HOUR || 20)
/** Ask AI's search step has its own, larger hourly allowance (it is not counted in QI_LIMIT_HOUR). */
const QI_SEARCH_LIMIT_HOUR = Number(process.env.QI_ASSISTANT_SEARCH_LIMIT_HOUR || 200)
const HOUR_MS = 60 * 60 * 1000
/** @type {Map<string, { all: number[]; images: number[]; search: number[] }>} */
const usage = new Map()

/**
 * Ask AI's small search step (owner, 21 Nov 2026: one question should count once): the search words / plan that
 * Library Ask and IS Files Ask ask for as JSON before the answer. Short, no pictures, no history, no context; anything
 * else on those pages (the answer itself) counts as usual.
 */
export function isAskSearchStep(body, imageCount = 0) {
  return (
    (body?.page === 'masters/is-files-ask' || body?.page === 'standards/library-ask') &&
    body?.responseFormat === 'json_object' &&
    imageCount === 0 &&
    String(body?.message || '').length <= 3000 &&
    !String(body?.context || '').trim() &&
    !(Array.isArray(body?.history) && body.history.length)
  )
}

/** Records one request; returns an error message when the user is over a limit (nothing is recorded then). */
function takeQuota(userId, withImages, searchStep = false) {
  const now = Date.now()
  const cutoff = now - HOUR_MS
  const entry = usage.get(userId) ?? { all: [], images: [], search: [] }
  entry.all = entry.all.filter((t) => t > cutoff)
  entry.images = entry.images.filter((t) => t > cutoff)
  entry.search = (entry.search ?? []).filter((t) => t > cutoff)
  usage.set(userId, entry)
  if (searchStep) {
    if (entry.search.length >= QI_SEARCH_LIMIT_HOUR) {
      return `QE Assistant limit reached: ${QI_SEARCH_LIMIT_HOUR} Ask AI searches per hour. Try again later.`
    }
    entry.search.push(now)
    return ''
  }
  if (entry.all.length >= QI_LIMIT_HOUR) {
    return `QE Assistant limit reached: ${QI_LIMIT_HOUR} requests per hour. Try again later.`
  }
  if (withImages && entry.images.length >= QI_IMAGE_LIMIT_HOUR) {
    return `QE Assistant limit reached: ${QI_IMAGE_LIMIT_HOUR} picture requests per hour. Try again later.`
  }
  entry.all.push(now)
  if (withImages) entry.images.push(now)
  if (usage.size > 10_000) {
    for (const [id, e] of usage) if (!e.all.some((t) => t > cutoff) && !e.search.some((t) => t > cutoff)) usage.delete(id)
  }
  return ''
}

/** True for loopback, private, link-local, CGNAT, unique-local and other non-public addresses. */
function isPrivateAddress(address) {
  const ip = String(address || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    )
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1])
    if (ip.startsWith('::ffff:')) return true
    return /^(fc|fd|fe[89ab]|ff)/.test(ip) || ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8:')
  }
  return true
}

const BASE_URL_ERROR =
  "The AI model's API Base URL must be a public https:// address. Fix it in Settings → AI Settings → AI Models."

/**
 * A custom api_base_url must be https on a public host (no localhost, private, link-local or internal names,
 * also after DNS). Throws an Error with a user-facing message otherwise.
 */
async function assertPublicHttpsBase(base) {
  let u
  try {
    u = new URL(base)
  } catch {
    throw new Error(BASE_URL_ERROR)
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error(BASE_URL_ERROR)
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(BASE_URL_ERROR)
    return
  }
  if (!host.includes('.') || host === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) {
    throw new Error(BASE_URL_ERROR)
  }
  let addresses = []
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true })
  } catch {
    throw new Error("The AI model's API Base URL could not be found. Check it in Settings → AI Settings → AI Models.")
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error(BASE_URL_ERROR)
}

function resolveApiBase(provider, apiBaseUrl) {
  if (apiBaseUrl?.trim()) return apiBaseUrl.trim().replace(/\/$/, '')
  if (provider === 'openrouter') return 'https://openrouter.ai/api/v1'
  if (provider === 'google') return 'https://generativelanguage.googleapis.com/v1beta/openai'
  if (provider === 'deepseek') return 'https://api.deepseek.com/v1'
  // Anthropic's OpenAI-compatible endpoint (used only for picture requests; see below).
  if (provider === 'anthropic') return 'https://api.anthropic.com/v1'
  return 'https://api.openai.com/v1'
}

/** Pictures sent for vision models: count, size of each, and total (the server body limit is 25 MB). */
const MAX_IMAGES = 8
// Page data sent with a question (body.context). The largest real ones are Standards Library extracts and PDF text,
// far below this; a Customer Portal login only chats, so its limit is small.
const MAX_CONTEXT_CHARS = 2_000_000
const MAX_CUSTOMER_CONTEXT_CHARS = 20_000
const CUSTOMER_CLOSED_ERROR = 'QE Assistant is not open for the Customer Portal. Please contact Q Engineering.'
const MAX_IMAGE_CHARS = 6 * 1024 * 1024
const MAX_IMAGES_TOTAL_CHARS = 20 * 1024 * 1024
const IMAGE_DATA_URL = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/

const VISION_MISSING_ERROR =
  'Reading Photos Needs a Vision AI Model. Add Google Gemini or OpenAI GPT-4o in Settings → AI Settings → AI Models.'

/** OpenRouter / Custom model ids known to read pictures. */
const VISION_MODEL_HINT =
  /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5|chatgpt-4o|\bo[34]\b|gemini|gemma-?3|claude|vision|[-_/]vl\b|-vl-|qwen.*vl|pixtral|llava|llama-?4|grok-(?:2-vision|4)/i

/** True when the model can take image_url parts (by provider, and by model id where a provider mixes both kinds). */
function modelSupportsVision(model) {
  const provider = String(model?.provider ?? 'openai')
  const id = String(model?.model_id ?? '').toLowerCase()
  if (provider === 'google' || provider === 'anthropic') return true
  if (provider === 'openai') return !/gpt-3\.5|davinci|babbage|o1-mini|o3-mini|embedding|whisper|tts|audio/.test(id)
  if (provider === 'deepseek') return /vl/.test(id)
  return VISION_MODEL_HINT.test(id)
}

function modelHasKey(model) {
  return Boolean(String(model?.api_key || '').trim() || model?.api_key_set)
}

/** Validated picture data URLs from the request body (empty when none were sent). */
function readImages(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('images must be a list of picture data URLs')
  if (raw.length > MAX_IMAGES) throw new Error(`Send at most ${MAX_IMAGES} pictures at a time`)
  let total = 0
  return raw.map((url) => {
    const text = String(url ?? '')
    if (text.length > MAX_IMAGE_CHARS) throw new Error('A picture is too large (6 MB at most)')
    if (!IMAGE_DATA_URL.test(text)) throw new Error('Pictures must be JPG, PNG, WEBP or GIF data URLs')
    total += text.length
    if (total > MAX_IMAGES_TOTAL_CHARS) throw new Error('The pictures are too large together (20 MB at most)')
    return text
  })
}

function normalizeModelId(provider, modelId) {
  const id = String(modelId || '').trim()
  if (provider === 'google' && id.startsWith('models/')) return id.slice('models/'.length)
  return id
}

/**
 * The provider's own reason, safe to show in the app: one line, at most 300 characters, with anything that looks
 * like a key or token replaced. Empty when the provider gave no message of its own.
 */
export function providerReason(payload, status) {
  const raw = extractAiError(payload, status)
  if (!raw || raw === `AI request failed (${status})` || raw === 'AI request failed') return ''
  const oneLine = raw
    .replace(/\s+/g, ' ')
    .replace(/\b(?:sk|pk|rk|key|api|gsk|xai)[-_][A-Za-z0-9_-]{8,}/gi, '[hidden]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[hidden]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [hidden]')
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, '[hidden]')
    .trim()
  return oneLine.length > 300 ? `${oneLine.slice(0, 297)}...` : oneLine
}

/**
 * User-facing text for a failed provider call. For a request the provider refused as wrong (400, 422) the
 * provider's own reason is shown, since trying again will not help; the full message also goes to the log.
 */
export function providerErrorMessage(status, payload) {
  if (status === 401 || status === 403) {
    return 'The AI provider rejected the API key. Check Settings → AI Settings → AI Models.'
  }
  if (status === 404) return 'The AI provider does not know this model. Check Settings → AI Settings → AI Models.'
  if (status === 402) return 'The AI provider account has no credit left. Check the provider billing.'
  if (status === 413) return 'The request is too large for the AI provider. Send less text or fewer pictures.'
  if (status === 429) return 'The AI provider is busy or rate-limiting requests. Try again in a minute.'
  if (status === 400 || status === 422) {
    const reason = providerReason(payload, status)
    if (reason) {
      return `The AI provider refused the request (error ${status}): ${reason}${/[.!?]$/.test(reason) ? '' : '.'} Check Settings → AI Settings → AI Models.`
    }
  }
  return `The AI provider could not answer (error ${status}). Try again later.`
}

function extractAiError(payload, status) {
  if (typeof payload !== 'object' || !payload) return `AI request failed (${status})`
  const err = payload.error
  if (typeof err === 'object' && err && 'message' in err) {
    return String(err.message ?? 'AI request failed')
  }
  if (typeof err === 'string') return err
  if (typeof payload.message === 'string') return payload.message
  return `AI request failed (${status})`
}

/**
 * @param {{
 *   requireUser: (req: import('node:http').IncomingMessage) => Promise<unknown>
 *   rest: (path: string, init?: RequestInit) => Promise<unknown>
 *   readBody: (req: import('node:http').IncomingMessage) => Promise<Record<string, unknown>>
 *   corsJson: (res: import('node:http').ServerResponse, status: number, body: unknown) => void
 * }} deps
 */
/**
 * Claude 5 models and later reject the temperature setting ("temperature is deprecated for this model"); they are
 * called with their own default. Older Claude models and other providers still get it.
 */
export function acceptsTemperature(modelId) {
  const id = String(modelId || '')
  const m = /claude-[a-z]+-(\d+)/i.exec(id)
  if (m && Number(m[1]) >= 5) return false
  // Gemini 3 and later: Google asks to keep its default temperature (lower values can make it loop or answer worse).
  const g = /gemini-(\d+)/i.exec(id)
  return !(g && Number(g[1]) >= 3)
}

/**
 * Gemini always thinks before it answers (it cannot be turned off from Gemini 3), and the thinking is billed as
 * output. reasoning_effort keeps it short where the answer is read from the text given (owner, 24 Nov 2026: Gemini
 * replaces DeepSeek); a sample conformity judgement thinks a little more. Null for other providers.
 */
export function geminiReasoningEffort(provider, page) {
  if (provider !== 'google') return null
  return page === 'bis/sample-conformity' ? 'medium' : 'low'
}

/** Provider answers worth another try after a short wait: overloaded (503) or a passing server error. */
const RETRY_STATUSES = new Set([500, 502, 503, 504])
const RETRY_DELAYS_MS = [1500, 4000]

/**
 * Runs a provider request, and runs it again (up to twice, after 1.5 s and 4 s) while the provider answers 500 /
 * 502 / 503 / 504. Gemini answers 503 when it is busy: in the first Ask AI check on 24 Nov 2026, 2 of 6 questions
 * failed that way and the app showed "The AI provider could not answer (error 503)".
 */
export async function fetchWithProviderRetry(doFetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  let res = await doFetch()
  for (const delay of RETRY_DELAYS_MS) {
    if (!RETRY_STATUSES.has(res.status)) break
    await res.body?.cancel?.().catch(() => {})
    await sleep(delay)
    res = await doFetch()
  }
  return res
}

/**
 * The Gemini model asked once when the chosen Gemini model stays busy after its retries (owner, 25 Nov 2026). In the
 * test of 24–25 Nov, Gemini 3.5 Flash-Lite answered "This model is currently experiencing high demand" (503) to 35 %
 * of Ask AI calls and 11 of 12 AI Conformity Checks, while Gemini 3.5 Flash answered. Flash costs more per token
 * ($1.50 / $9.00 per 1M against $0.30 / $2.50), so it is used only for an answer the chosen model could not give.
 */
export const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash'
export const GEMINI_FALLBACK_LABEL = 'Gemini 3.5 Flash (Fallback)'

/**
 * The Gemini model for the AI Conformity Check when the chosen Gemini model is a Flash-Lite (owner, 25 Nov 2026:
 * "Haan, Conformity Flash par"). On an IS 814 sample, Gemini 3.5 Flash-Lite checked 9 tests and said "Yes", where
 * Claude Haiku had checked 29 and found Cr, Ni and Mo not reported ("No"). Chat and Ask AI stay on the chosen model;
 * a check costs about ₹5–12 on Flash. No Flash-Lite fallback: a shallow check is worse than "try again".
 */
export function conformityModelFor(provider, page, modelId) {
  if (provider !== 'google' || page !== 'bis/sample-conformity') return null
  return /flash-lite/i.test(String(modelId || '')) ? GEMINI_FALLBACK_MODEL : null
}
export const GEMINI_CHECK_LABEL = 'Gemini 3.5 Flash'

/** Answers after which the fallback model is asked: busy or out of quota for this model (429), or a server error. */
const FALLBACK_STATUSES = new Set([429, 500, 502, 503, 504])

/** The model to ask when `modelId` stays busy, or null (only Gemini has one, and never itself). */
export function fallbackModelFor(provider, modelId) {
  if (provider !== 'google') return null
  return String(modelId || '').replace(/^models\//, '') === GEMINI_FALLBACK_MODEL ? null : GEMINI_FALLBACK_MODEL
}

/**
 * fetchWithProviderRetry with `modelId`; when that model is still busy and the provider has a fallback model, the
 * same request goes once more (with its own retries) to the fallback model. `doFetch(model)` builds the request for
 * a model. `onBusy({ status, payload, modelId })` hears of the busy answer before the fallback is asked (for the
 * usage log). When the fallback cannot be used at all (for example the key has no access to it), the first answer is
 * kept, so the app shows the original "busy" message. Returns the response and the model that gave it.
 */
export async function fetchWithModelFallback({ provider, modelId, doFetch, sleep, onBusy = null }) {
  const first = await fetchWithProviderRetry(() => doFetch(modelId), sleep)
  const fallback = fallbackModelFor(provider, modelId)
  if (!fallback || !FALLBACK_STATUSES.has(first.status)) return { res: first, modelId, fellBack: false }
  const firstPayload = await first.json().catch(() => ({}))
  onBusy?.({ status: first.status, payload: firstPayload, modelId })
  console.warn(`[qi-assistant] ${modelId} answered ${first.status}; asking ${fallback} instead`)
  const second = await fetchWithProviderRetry(() => doFetch(fallback), sleep)
  if (second.ok || FALLBACK_STATUSES.has(second.status)) return { res: second, modelId: fallback, fellBack: true }
  console.warn(`[qi-assistant] fallback ${fallback} answered ${second.status}; keeping the first answer`)
  await second.body?.cancel?.().catch(() => {})
  const kept = new Response(JSON.stringify(firstPayload), { status: first.status, headers: { 'Content-Type': 'application/json' } })
  return { res: kept, modelId, fellBack: false }
}

/*
 * LaTeX in answers. Gemini writes formulas and units as LaTeX ($5.65\sqrt{A}$, $\text{g/m}^2$, $50 \pm 5^\circ\text{C}$)
 * even when told not to: 9 of 50 Ask AI answers on 25 Nov 2026. The app shows such code as it is, so answers are
 * turned into plain characters before they are sent (5.65√A, g/m², 50 ± 5°C). Only text between math markers is
 * changed, and only when it holds LaTeX (a backslash command, ^, _ or braces), so prices such as "$5 and $10" and
 * code blocks stay as written.
 */
const SUPERSCRIPT = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' }
const SUBSCRIPT = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' }
const LATEX_SYMBOLS = {
  leq: '≤', le: '≤', leqslant: '≤', geq: '≥', ge: '≥', geqslant: '≥', pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷',
  circ: '°', degree: '°', approx: '≈', neq: '≠', ne: '≠', sim: '~', simeq: '≃', equiv: '≡', infty: '∞', propto: '∝',
  rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', ldots: '…', dots: '…', cdots: '…', prime: '′',
  mu: 'µ', Omega: 'Ω', ohm: 'Ω', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε',
  varepsilon: 'ε', eta: 'η', theta: 'θ', lambda: 'λ', pi: 'π', rho: 'ρ', sigma: 'σ', Sigma: 'Σ', tau: 'τ',
  phi: 'φ', varphi: 'φ', psi: 'ψ', omega: 'ω', percent: '%',
  quad: ' ', qquad: ' ', left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', displaystyle: '', limits: '',
}
const LATEX_TEXT_COMMANDS = /\\(?:text|textrm|textbf|textit|textnormal|textup|mathrm|mathbf|mathit|mathsf|mathtt|mathnormal|mbox|operatorname|boldsymbol)\s*\{([^{}]*)\}/g

/** A bracket-free piece stays as it is next to √, / or ^; anything longer goes in brackets. */
const mathGroup = (x) => {
  const t = x.trim()
  return /^[\p{L}\p{N}.,µ°′⁰-⁹₀-₉]+$/u.test(t) ? t : `(${t})`
}
const toSuperscript = (x) => {
  const t = x.trim()
  if (t === '°' || t === 'o' || t === '′') return t === 'o' ? '°' : t
  const chars = [...t]
  return chars.length && chars.every((c) => c in SUPERSCRIPT) ? chars.map((c) => SUPERSCRIPT[c]).join('') : `^${mathGroup(t)}`
}
const toSubscript = (x) => {
  const t = x.trim()
  const chars = [...t]
  // Letters have no full subscript set: R_{eH} reads as ReH, as the standards print it.
  return chars.length && chars.every((c) => c in SUBSCRIPT) ? chars.map((c) => SUBSCRIPT[c]).join('') : t
}

/** One LaTeX formula as plain characters: `5.65\sqrt{S_0}` → `5.65√S₀`, `\text{g/m}^2` → `g/m²`. */
export function latexToPlain(source) {
  let s = String(source ?? '')
    .replace(/\\\\/g, ' ')
    .replace(/\\\{/g, '\u0001')
    .replace(/\\\}/g, '\u0002')
    .replace(/\\_/g, '\u0003')
    .replace(/\\([%$&#])/g, '$1')
    .replace(/\\[,;:> ]/g, ' ')
    .replace(/\\!/g, '')
    .replace(/~/g, ' ')
    .replace(/\\([a-zA-Z]+)/g, (whole, name) => (name in LATEX_SYMBOLS ? LATEX_SYMBOLS[name] : whole))
  for (let pass = 0; pass < 12; pass++) {
    const before = s
    s = s
      .replace(LATEX_TEXT_COMMANDS, '$1')
      .replace(/\^\s*\{([^{}]*)\}/g, (_, x) => toSuperscript(x))
      .replace(/_\s*\{([^{}]*)\}/g, (_, x) => toSubscript(x))
      .replace(/\^\s*([^\s{}\\])/g, (_, c) => toSuperscript(c))
      .replace(/_\s*([^\s{}\\])/g, (_, c) => toSubscript(c))
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, x) => `√${mathGroup(x)}`)
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${mathGroup(a)}/${mathGroup(b)}`)
    if (s === before) break
  }
  return s
    .replace(/\\sqrt\s*([\p{L}\p{N}])/gu, '√$1')
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\u0001/g, '{')
    .replace(/\u0002/g, '}')
    .replace(/\u0003/g, '_')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** Text between math markers that is LaTeX, not a price: it has a backslash command, ^, _ or braces. */
const looksLikeLatex = (inner) => /\\[a-zA-Z]+|\\[,;!%]|[\^_]\s*[{\p{L}\p{N}°\\]|[{}]/u.test(inner)

/** Inline `$…$` formulas in prose (one line, up to 300 characters); other dollar signs stay. */
function replaceDollarMath(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('$', i)
    if (open < 0) break
    out += text.slice(i, open)
    if (text[open - 1] === '\\') {
      out += '$'
      i = open + 1
      continue
    }
    const close = text.indexOf('$', open + 1)
    const inner = close > open ? text.slice(open + 1, close) : ''
    // A one-to-three letter symbol ($A$, $Rm$) is a formula too, unless it is part of a cell reference ($B$2).
    const symbol = /^[A-Za-z]{1,3}$/.test(inner) && !/[A-Za-z0-9$]/.test(text[open - 1] ?? '') && !/[A-Za-z0-9]/.test(text[close + 1] ?? '')
    if (close > open && close - open <= 301 && !inner.includes('\n') && inner.trim() && (symbol || looksLikeLatex(inner))) {
      out += latexToPlain(inner)
      i = close + 1
    } else {
      out += '$'
      i = open + 1
    }
  }
  return out + text.slice(i)
}

/** Stray formulas written without math markers (`5.65\sqrt{A}`, `\le 0.15 %`): the common commands only. */
const STRAY_LATEX = /\\(?:sqrt|[dt]?frac|text|textrm|mathrm|mathbf|leq?|geq?|pm|times|circ|degree|approx|neq?|mu|Omega|infty|cdot)(?![a-zA-Z])/

/** An answer with its LaTeX formulas as plain characters; code blocks and inline code stay as written. */
export function plainMathText(text) {
  const value = String(text ?? '')
  if (!/[$\\]/.test(value)) return value
  return value
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, index) => {
      if (index % 2 === 1) return part
      let s = part
        .replace(/\$\$([\s\S]{1,2000}?)\$\$/g, (whole, inner) => (looksLikeLatex(inner) ? latexToPlain(inner) : whole))
        .replace(/\\\[([\s\S]{1,2000}?)\\\]/g, (_, inner) => latexToPlain(inner))
        .replace(/\\\(([\s\S]{1,500}?)\\\)/g, (_, inner) => latexToPlain(inner))
      s = replaceDollarMath(s)
      if (STRAY_LATEX.test(s)) {
        s = s
          .replace(/\^\s*\\circ(?![a-zA-Z])/g, '°')
          .replace(/\\(?:text|textrm|mathrm|mathbf)\s*\{([^{}]*)\}/g, '$1')
          .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, x) => `√${mathGroup(x)}`)
          .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${mathGroup(a)}/${mathGroup(b)}`)
          .replace(/\\(leq?|geq?|pm|times|circ|degree|approx|neq?|mu|Omega|infty|cdot)(?![a-zA-Z])/g, (_, name) => LATEX_SYMBOLS[name])
      }
      return s
    })
    .join('')
}

/**
 * plainMathText for a reply. A JSON reply (page tasks such as the AI Conformity Check) is cleaned value by value, so
 * its JSON stays valid; a JSON reply that does not parse is left as it is.
 */
export function plainMathReply(reply, json = false) {
  if (!json) return plainMathText(reply)
  let parsed
  try {
    parsed = JSON.parse(reply)
  } catch {
    return reply
  }
  let changed = false
  const clean = (value) => {
    if (typeof value === 'string') {
      const next = plainMathText(value)
      if (next !== value) changed = true
      return next
    }
    if (Array.isArray(value)) return value.map(clean)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]))
    return value
  }
  const cleaned = clean(parsed)
  return changed ? JSON.stringify(cleaned) : reply
}

/** Chat completions with tools (OpenAI-compatible); returns the provider's choice.message. */
export function createToolCaller({ apiBase, apiKey, modelId, provider, maxTokens, temperature, reasoning = false, reasoningEffort = null, onUsage = null }) {
  return async (messages, tools, { final = false } = {}) => {
    let startedAt = Date.now()
    const { res: r, modelId: usedModel } = await fetchWithModelFallback({
      provider,
      modelId,
      doFetch: (model) => fetch(`${apiBase}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(180_000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          tools,
          tool_choice: final ? 'none' : 'auto',
          ...(reasoning
            ? { max_completion_tokens: maxTokens }
            : { ...(acceptsTemperature(model) ? { temperature } : {}), max_tokens: maxTokens }),
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        }),
      }),
      onBusy: ({ status, payload, modelId: busyModel }) => {
        onUsage?.({ usage: payload?.usage, ms: Date.now() - startedAt, error: extractAiError(payload, status), modelId: busyModel })
        startedAt = Date.now()
      },
    })
    const payload = await r.json().catch(() => ({}))
    onUsage?.({ usage: payload?.usage, ms: Date.now() - startedAt, error: r.ok ? '' : extractAiError(payload, r.status), modelId: usedModel })
    if (!r.ok) {
      console.warn(
        `[qi-assistant] agent provider error ${r.status} (provider ${provider}, model ${usedModel}): ${extractAiError(payload, r.status).slice(0, 500)}`,
      )
      const err = new Error(providerErrorMessage(r.status, payload))
      err.statusCode = 400
      throw err
    }
    return payload?.choices?.[0]?.message ?? {}
  }
}

/**
 * The default active AI model with its key, ready for createToolCaller (scheduled runs). Throws when none is set up
 * or the provider is not OpenAI-compatible for text.
 */
export async function loadAgentModel(rest) {
  const settingsRows = await rest(`/ai_settings?id=eq.${AI_SETTINGS_ID}&select=*`)
  const settings = Array.isArray(settingsRows) && settingsRows[0] ? settingsRows[0] : null
  let model = null
  if (settings?.default_model_id) {
    const rows = await rest(`/ai_models?id=eq.${encodeURIComponent(String(settings.default_model_id))}&is_active=eq.true&select=*`)
    model = Array.isArray(rows) && rows[0] ? rows[0] : null
  }
  if (!model) {
    const rows = await rest('/ai_models?is_active=eq.true&select=*&order=is_default.desc,created_at.asc&limit=1')
    model = Array.isArray(rows) && rows[0] ? rows[0] : null
  }
  if (!model) throw new Error('No active AI model. Add one in Settings → AI Settings → AI Models.')
  if (!String(model.api_key || '').trim() && model.api_key_set) {
    const key = await rest('/rpc/ai_model_key_for_service', { method: 'POST', body: JSON.stringify({ p_model_id: model.id }) })
    model = { ...model, api_key: typeof key === 'string' ? key : '' }
  }
  if (!String(model.api_key || '').trim()) throw new Error('The default AI model has no API key.')
  const provider = String(model.provider ?? 'openai')
  const apiBase = resolveApiBase(provider, model.api_base_url ? String(model.api_base_url) : null)
  if (String(model.api_base_url ?? '').trim()) await assertPublicHttpsBase(apiBase)
  const maxTokens = Number(model.max_tokens)
  return {
    settings,
    callModel: createToolCaller({
      apiBase,
      apiKey: String(model.api_key).trim(),
      modelId: normalizeModelId(provider, String(model.model_id || '')),
      provider,
      maxTokens: provider === 'google' ? 8192 : Number.isFinite(maxTokens) ? Math.min(maxTokens, 8192) : 4096,
      temperature: 0.2,
      reasoningEffort: geminiReasoningEffort(provider, 'agent'),
    }),
  }
}

/**
 * Document checks: long source-PDF tasks (AI Conformity Check and the PDF extractions). They may run on their own,
 * cheaper model (AI Settings → Model for Document Checks); chat and the Admin Agent always use the Default AI Model.
 */
export function isDocumentTaskPage(page) {
  const p = String(page || '')
  return (
    p === 'bis/cmpf-311-on-sit' ||
    p === 'bis/undertaking-indian-standards' ||
    p === 'bis/undertaking-other' ||
    p.startsWith('bis/non-conformity') ||
    p === 'masters/test-parameters-ai' ||
    p === 'masters/is-required-tests' ||
    p === 'bis/process-flow-chart' ||
    p === 'bis/plant-layout' ||
    p === 'bis/sample-conformity'
  )
}

/**
 * Pages that run on the Model for Document Checks when one is set: the document checks, and Ask AI over the
 * Standards Library (Library Ask, IS Files Ask) — owner's decision, 20 Nov 2026: standards questions use the cheaper
 * model (Haiku) so they do not use up the API credit. Ask AI keeps the normal chat output budget.
 */
export function usesDocumentModel(page) {
  return isDocumentTaskPage(page) || page === 'standards/library-ask' || page === 'masters/is-files-ask'
}

/** Customer Portal logins have the Access role 'customer'. */
export function isCustomerRole(role) {
  return String(role ?? '').trim().toLowerCase() === 'customer'
}

/** The ai_settings switch "Open QE Assistant for Customer Portal"; off when the row or column is missing. */
export function customerAssistantOpen(settings) {
  return settings?.assistant_open_to_customers === true
}

export function createQiAssistantHandler(deps) {
  const { requireUser, requireAdmin, userRestFor, storageFor, rest, readBody, corsJson } = deps

  /** One row in ai_usage_log per provider call (no text kept); never blocks or fails the answer. */
  function logUsage(row) {
    const u = row.usage ?? {}
    const tokens = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null)
    rest('/ai_usage_log', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: row.userId || null,
        page: String(row.page || '').slice(0, 80) || null,
        provider: row.provider || null,
        model_id: row.modelId || null,
        agent: Boolean(row.agent),
        input_tokens: tokens(u.prompt_tokens ?? u.input_tokens),
        output_tokens: tokens(u.completion_tokens ?? u.output_tokens),
        ms: tokens(row.ms),
        status: row.error ? 'error' : 'ok',
        error: row.error ? String(row.error).slice(0, 300) : null,
      }),
    }).catch(() => {})
  }

  return async function handleQiAssistant(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': res.qeCorsOrigin || 'https://qengineering.in',
        Vary: 'Origin',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers':
          'Content-Type, Authorization, apikey, X-User-Jwt, x-user-jwt, X-Client-Info',
      })
      res.end()
      return
    }

    if (req.method !== 'POST') {
      corsJson(res, 405, { error: 'Method not allowed' })
      return
    }

    let caller
    try {
      caller = await requireUser(req)
    } catch (err) {
      const status = Number(err?.statusCode) || 401
      corsJson(res, status, {
        error: status === 403 || status === 503 ? String(err?.message || 'Forbidden') : 'Unauthorized',
      })
      return
    }
    const userId = String(caller?.id ?? '')

    let body = {}
    try {
      body = await readBody(req)
    } catch {
      corsJson(res, 400, { error: 'Invalid JSON' })
      return
    }

    // Customer Portal logins: refused unless Settings → AI Settings → "Open QE Assistant for Customer Portal" is on.
    // When open they get plain chat only: no agent, and nothing below that is read with the service role for staff
    // (skills, IS code rows, the system prompt prefix) goes into their prompt.
    let isCustomer = false
    try {
      const rows = await rest(`/user_profiles?id=eq.${encodeURIComponent(userId)}&select=role`)
      isCustomer = isCustomerRole(Array.isArray(rows) ? rows[0]?.role : null)
      if (isCustomer) {
        const flags = await rest(`/ai_settings?id=eq.${AI_SETTINGS_ID}&select=assistant_open_to_customers`)
        if (!customerAssistantOpen(Array.isArray(flags) ? flags[0] : null)) {
          corsJson(res, 403, { error: CUSTOMER_CLOSED_ERROR })
          return
        }
      }
    } catch (err) {
      console.error('[qi-assistant] access check failed', userId, err)
      corsJson(res, 503, { error: 'Account check is unavailable. Try again shortly.' })
      return
    }
    if (isCustomer && body.mode === 'agent') {
      corsJson(res, 403, { error: 'QE Assistant Agent Is for Admins Only.' })
      return
    }
    if (String(body.context || '').length > (isCustomer ? MAX_CUSTOMER_CONTEXT_CHARS : MAX_CONTEXT_CHARS)) {
      corsJson(res, 413, { error: 'The page data sent with this question is too large. Ask about a smaller part.' })
      return
    }

    // Admin Agent (tools over the whole app): active admin with Two-Step Login only.
    const agentMode = body.mode === 'agent'
    if (agentMode) {
      try {
        await requireAdmin(req)
      } catch (err) {
        corsJson(res, Number(err?.statusCode) || 403, {
          error: String(err?.message || 'QE Assistant Agent Is for Admins Only.'),
        })
        return
      }
    }

    const isPdfImport = body.action === 'import_is_code_pdf'
    if (isPdfImport) {
      corsJson(res, 501, {
        error:
          'PDF import via QE Assistant is not available on this Railway functions build yet. Use chat / generate without PDF import.',
      })
      return
    }

    if (!String(body.message || '').trim()) {
      corsJson(res, 400, { error: 'message is required' })
      return
    }

    /** @type {string[]} */
    let images = []
    try {
      images = readImages(body.images)
    } catch (err) {
      corsJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid pictures' })
      return
    }

    const overLimit = takeQuota(userId, images.length > 0, isAskSearchStep(body, images.length))
    if (overLimit) {
      corsJson(res, 429, { error: overLimit })
      return
    }

    /** @type {Record<string, unknown> | null} */
    let settings = null
    try {
      const rows = await rest(`/ai_settings?id=eq.${AI_SETTINGS_ID}&select=*`)
      settings = Array.isArray(rows) && rows[0] ? rows[0] : null
    } catch {
      settings = null
    }

    /** @type {Record<string, unknown> | null} */
    let model = null
    // A document check uses the Model for Document Checks when one is set (and active), unless the user asked to
    // re-check with the main model.
    const useDocumentModel = !agentMode && usesDocumentModel(body.page) && body.useMainModel !== true
    try {
      if (useDocumentModel && settings?.document_model_id) {
        const rows = await rest(
          `/ai_models?id=eq.${encodeURIComponent(String(settings.document_model_id))}&is_active=eq.true&select=*`,
        )
        model = Array.isArray(rows) && rows[0] ? rows[0] : null
      }
      if (!model && settings?.default_model_id) {
        const rows = await rest(
          `/ai_models?id=eq.${encodeURIComponent(String(settings.default_model_id))}&is_active=eq.true&select=*`,
        )
        model = Array.isArray(rows) && rows[0] ? rows[0] : null
      }
      if (!model) {
        const rows = await rest(
          `/ai_models?is_active=eq.true&is_default=eq.true&select=*&limit=1`,
        )
        model = Array.isArray(rows) && rows[0] ? rows[0] : null
      }
      if (!model) {
        const rows = await rest(
          `/ai_models?is_active=eq.true&select=*&order=created_at.asc&limit=1`,
        )
        model = Array.isArray(rows) && rows[0] ? rows[0] : null
      }
      // Pictures need a model that can see: keep the default when it can, else the first active vision model.
      if (images.length > 0 && !(model && modelSupportsVision(model) && modelHasKey(model))) {
        const rows = await rest(
          `/ai_models?is_active=eq.true&select=*&order=is_default.desc,created_at.asc`,
        )
        const vision = (Array.isArray(rows) ? rows : []).find(
          (row) => modelSupportsVision(row) && modelHasKey(row),
        )
        if (!vision) {
          corsJson(res, 400, { error: VISION_MISSING_ERROR })
          return
        }
        model = vision
      }
    } catch (err) {
      console.error('[qi-assistant] loading AI models failed', err)
      corsJson(res, 500, { error: 'Failed to load AI models. Try again later.' })
      return
    }

    // Keys are encrypted at rest (Batch D L6); ai_models.api_key is always NULL now.
    if (model && !String(model.api_key || '').trim() && model.api_key_set) {
      try {
        const key = await rest('/rpc/ai_model_key_for_service', {
          method: 'POST',
          body: JSON.stringify({ p_model_id: model.id }),
        })
        model = { ...model, api_key: typeof key === 'string' ? key : '' }
      } catch (err) {
        console.error('[qi-assistant] reading the AI model key failed', model.id, err)
        corsJson(res, 500, { error: 'Failed to read the AI model API key. Check Settings → AI Settings → AI Models.' })
        return
      }
    }

    if (!String(model?.api_key || '').trim()) {
      corsJson(res, 400, {
        error:
          'No AI model with API key configured. Go to AI Settings → AI Models and add a default model.',
      })
      return
    }

    // Every provider, Anthropic included, is called through its OpenAI-compatible chat endpoint (see resolveApiBase).
    const provider = String(model.provider ?? 'openai')

    let skillsBlock = ''
    // Skills are staff instructions: never part of a customer's prompt.
    if (!isCustomer) try {
      if (String(body.activeSkillId || '').trim()) {
        const rows = await rest(
          `/ai_skills?id=eq.${encodeURIComponent(String(body.activeSkillId).trim())}&is_enabled=eq.true&select=name,instructions`,
        )
        const activeSkill = Array.isArray(rows) && rows[0] ? rows[0] : null
        if (activeSkill) {
          skillsBlock = [
            'ACTIVE SKILL (user selected with ! in chat — follow these rules for this message):',
            `### ${activeSkill.name}`,
            String(activeSkill.instructions ?? ''),
          ].join('\n')
        }
      }
      if (!skillsBlock) {
        const rows = await rest(
          `/ai_skills?is_enabled=eq.true&select=name,instructions&order=sort_order.asc&limit=5`,
        )
        const skills = Array.isArray(rows) ? rows : []
        if (skills.length > 0) {
          skillsBlock = `Enabled skills:\n${skills
            .map((s) => `### ${s.name}\n${s.instructions}`)
            .join('\n\n')}`
        }
      }
    } catch {
      // Skills are optional
    }

    let pageData = String(body.context || '').trim()
    // IS code rows carry staff remarks: not looked up for a customer.
    const isCodeId = isCustomer ? '' : String(body.isCodeId || '').trim()
    if (isCodeId) {
      try {
        const rows = await rest(`/is_codes?id=eq.${encodeURIComponent(isCodeId)}&select=*`)
        const row = Array.isArray(rows) && rows[0] ? rows[0] : null
        if (row) {
          const rev = row.revision_year ? String(row.revision_year) : ''
          const notebook = [
            '=== NOTEBOOK SOURCE: ONE INDIAN STANDARD (IS CODE) ===',
            `IS Number: ${row.is_number}`,
            `Revision year: ${rev || '-'}`,
            `Title: ${row.title}`,
            `Aspect: ${row.aspect ?? '-'}`,
            `Remarks: ${row.remarks ?? '-'}`,
            '',
            '(PDF text extraction is not available on this functions build; use IS metadata + page context.)',
          ].join('\n')
          pageData = pageData ? `${notebook}\n\n---\n\n${pageData}` : notebook
        }
      } catch {
        // IS context optional
      }
    }

    // Admin Agent: the admin's saved facts and standing instructions (own rows only, via their JWT).
    let agentMemory = ''
    if (agentMode) {
      try {
        const { data } = await userRestFor(req)('/assistant_memories?select=id,kind,content&order=created_at.asc&limit=100')
        const rows = Array.isArray(data) ? data : []
        if (rows.length) {
          agentMemory = `ADMIN MEMORY (saved by the admin — follow the instructions, use the facts):\n${rows
            .map((m) => `- [${m.id}] (${m.kind}) ${String(m.content).slice(0, 600)}`)
            .join('\n')}`
        }
      } catch {
        // Memory is optional (e.g. before the migration runs).
      }
    }

    const systemParts = [
      settings?.system_prompt_prefix && !isCustomer ? String(settings.system_prompt_prefix) : '',
      'You are QE Assistant, a helpful assistant inside Consultancy Pro / Q Engineering (BIS licensing & LIMS). Answer clearly and concisely in English unless the user writes in Hindi.',
      // Today's date (India time): without it the model guessed "today" from old chat turns (21 Nov 2026: "licences
      // due in 30 days" counted from 18 Nov).
      `Now: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full', timeStyle: 'short' })} (India time).`,
      body.page ? `The user is on the "${body.page}" page.` : '',
      agentMode
        ? AGENT_SYSTEM_PROMPT
        : 'You cannot modify database records in this build; only explain how the user can do it in the UI.',
      isCustomer
        ? 'The user is a customer of Q Engineering using the Customer Portal. You cannot see any records of the consultancy or of other clients; use only what the user and the page data tell you. For anything about their own application, fees or documents that you cannot see, ask them to contact Q Engineering.'
        : '',
      agentMemory,
      agentMode && Array.isArray(body.routes) && body.routes.length
        ? `App Pages (path — name):\n${body.routes
            .slice(0, 200)
            .map((r) => `${String(r?.path ?? '')} — ${String(r?.label ?? '')}`)
            .join('\n')}`
        : '',
      isCodeId
        ? 'When IS code metadata is provided, ground product/process answers in that standard.'
        : '',
      pageData ? `Page data:\n${pageData}` : '',
      skillsBlock,
    ].filter((p) => String(p).trim().length > 0)

    const userText = String(body.message).trim()
    const history = (Array.isArray(body.history) ? body.history : [])
      .filter(
        (m) =>
          m &&
          typeof m === 'object' &&
          String(m.content || '').trim() &&
          (m.role === 'user' || m.role === 'assistant'),
      )
      .slice(-10)
      .map((m) => ({ role: m.role, content: String(m.content).trim() }))
      .filter(
        (m, idx, arr) =>
          !(idx === arr.length - 1 && m.role === 'user' && m.content === userText),
      )

    // With pictures the user turn is OpenAI-style multimodal content: the text, then one image_url part per picture.
    const userContent = images.length
      ? [
          { type: 'text', text: userText },
          ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
        ]
      : userText
    const chatMessages = [
      { role: 'system', content: systemParts.join('\n\n') },
      ...history,
      { role: 'user', content: userContent },
    ]

    const apiBase = resolveApiBase(provider, model.api_base_url ? String(model.api_base_url) : null)
    if (String(model.api_base_url ?? '').trim()) {
      try {
        await assertPublicHttpsBase(apiBase)
      } catch (err) {
        console.warn('[qi-assistant] refused api_base_url for model', model.id)
        corsJson(res, 400, { error: err instanceof Error ? err.message : BASE_URL_ERROR })
        return
      }
    }
    const chosenModelId = normalizeModelId(provider, String(model.model_id || ''))
    const checkModelId = conformityModelFor(provider, body.page, chosenModelId)
    const modelId = checkModelId ?? chosenModelId
    const temperature = Number(model.temperature)
    const maxTokens = Number(model.max_tokens)
    const isCmpf311Request = body.page === 'bis/cmpf-311-on-sit'
    // Long source-PDF extractions: full output budget and no hidden reasoning, which can otherwise use up the tokens.
    const isLongExtraction = isDocumentTaskPage(body.page)
    // Sample conformity is a judgement over long documents: DeepSeek reasons first (its reasoning counts towards
    // max_tokens, so the budget is larger), at a low temperature, with more time.
    const reasonedCheck = body.page === 'bis/sample-conformity' && provider === 'deepseek'
    // Ask AI over the Standards Library reads its answer from the passages it is given, so DeepSeek answers straight
    // away: its hidden reasoning counts towards max_tokens, and on 21 Nov 2026 a two-standard comparison spent all
    // 4096 tokens reasoning (53 s) and gave no answer at all.
    const standardsAsk = provider === 'deepseek' && (body.page === 'standards/library-ask' || body.page === 'masters/is-files-ask')
    // Claude writes long, well-spaced JSON: a conformity table of a scanned report can pass 8192 tokens and be cut off.
    // Claude 5 models allow far more output (only the tokens used are billed), so long tasks get a larger budget and time.
    const longClaudeTask = isLongExtraction && provider === 'anthropic'
    // Gemini's thinking is output too: long tasks get Claude's budget and time, and any other answer at least 8192.
    const geminiEffort = geminiReasoningEffort(provider, body.page)
    const longGeminiTask = provider === 'google' && (isLongExtraction || body.page === 'bis/sample-conformity')
    // Ask AI on the Standards Library (any provider): the answer is written from long passages, and a broad question
    // ("What is in IS 14650") made Claude use all 4096 tokens before any answer text came (13 Dec 2026, 18 s, empty
    // reply). Only the tokens used are billed, so the budget is larger: 16384 for Claude, 8192 for the others.
    const libraryAsk = body.page === 'standards/library-ask' || body.page === 'masters/is-files-ask'
    const chatMaxTokens = reasonedCheck || longClaudeTask || longGeminiTask
      ? 32768
      : libraryAsk && !requestJson
        ? (provider === 'anthropic' ? 16384 : 8192)
      // Factory Test Report requirements: one JSON row for every test of the report.
      : isLongExtraction || agentMode || provider === 'google' || body.page === 'bis/ftr-sample-requirements'
        ? 8192
        : Number.isFinite(maxTokens) ? Math.min(maxTokens, 8192) : 4096
    // Drawing a layout from a sketch wants faithful positions, not creative variety.
    const chatTemperature = body.page === 'bis/plant-layout' || body.page === 'bis/sample-conformity'
      ? 0.2
      : Number.isFinite(temperature) ? temperature : 0.7
    // OpenAI reasoning models (o-series, GPT-5) take max_completion_tokens and only their default temperature
    // (applied to picture requests, which may pick such a model as the vision fallback; text chat is unchanged).
    const openAiReasoning = images.length > 0 && provider === 'openai' && /^(?:o\d|gpt-5)/i.test(modelId)

    // The model that gave the answer: the chosen one, or the fallback model when the chosen one stayed busy.
    let answeredBy = modelId
    let attemptStartedAt = Date.now()
    const requestChatCompletion = async (jsonMode) => {
      attemptStartedAt = Date.now()
      const result = await fetchWithModelFallback({
        provider,
        modelId,
        doFetch: (askModel) => fetch(`${apiBase}/chat/completions`, {
          method: 'POST',
          // A provider must not bounce the request (and the API key) somewhere else.
          redirect: 'error',
          signal: AbortSignal.timeout(reasonedCheck || longClaudeTask || longGeminiTask ? 420_000 : 180_000),
          headers: {
            Authorization: `Bearer ${String(model.api_key).trim()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: askModel,
            messages: chatMessages,
            ...(openAiReasoning
              ? { max_completion_tokens: chatMaxTokens }
              : { ...(acceptsTemperature(askModel) ? { temperature: chatTemperature } : {}), max_tokens: chatMaxTokens }),
            ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
            ...(provider === 'deepseek' && (isLongExtraction || standardsAsk) ? { thinking: { type: reasonedCheck ? 'enabled' : 'disabled' } } : {}),
            ...(geminiEffort && !openAiReasoning ? { reasoning_effort: geminiEffort } : {}),
          }),
        }),
        onBusy: ({ status, payload, modelId: busyModel }) => {
          logUsage({ usage: payload?.usage, ms: Date.now() - attemptStartedAt, error: extractAiError(payload, status), userId, page: body.page, provider, modelId: busyModel })
          attemptStartedAt = Date.now()
        },
      })
      answeredBy = result.modelId
      return result.res
    }

    if (agentMode) {
      const callModel = createToolCaller({
        apiBase,
        apiKey: String(model.api_key).trim(),
        modelId,
        provider,
        maxTokens: chatMaxTokens,
        temperature: Math.min(chatTemperature, 0.3),
        reasoning: openAiReasoning,
        reasoningEffort: geminiReasoningEffort(provider, 'agent'),
        onUsage: (u) => logUsage({ userId, page: body.page, provider, modelId, agent: true, ...u }),
      })
      try {
        const result = await runAgent({
          callModel,
          messages: chatMessages,
          userRest: userRestFor(req),
          routes: body.routes,
          userEmail: String(caller?.email ?? ''),
          ownerId: userId,
          readStorage: storageFor(req),
        })
        corsJson(res, 200, {
          reply: plainMathText(result.reply),
          agent: { steps: result.steps, proposals: result.proposals, navigation: result.navigation },
        })
      } catch (err) {
        console.error(`[qi-assistant] agent failed (provider ${provider}, model ${modelId})`, err)
        const timedOut = Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'TimeoutError')
        corsJson(res, Number(err?.statusCode) || 502, {
          error: timedOut
            ? 'The AI provider took too long to answer. Try again, or send a shorter request.'
            : err instanceof Error && err.message ? err.message : 'The agent could not finish. Try again.',
        })
      }
      return
    }

    const requestJson = body.responseFormat === 'json_object'
    let aiRes
    let aiPayload
    const startedAt = Date.now()
    try {
      aiRes = await requestChatCompletion(requestJson)
      aiPayload = await aiRes.json().catch(() => ({}))
      const aiError = aiRes.ok ? '' : extractAiError(aiPayload, aiRes.status)
      if (
        requestJson &&
        !aiRes.ok &&
        aiRes.status === 400 &&
        /response[_ -]?format|json[_ -]?object|json mode|structured output/i.test(aiError)
      ) {
        // Some OpenAI-compatible providers do not implement response_format; retry with prompt-only formatting.
        aiRes = await requestChatCompletion(false)
        aiPayload = await aiRes.json().catch(() => ({}))
      }
    } catch (err) {
      console.error(`[qi-assistant] provider request failed (provider ${provider}, model ${modelId})`, err)
      const timedOut = Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'TimeoutError')
      corsJson(res, 502, {
        error: timedOut
          ? 'The AI provider took too long to answer. Try again, or send a shorter request.'
          : 'The AI provider could not be reached. Try again later.',
      })
      return
    }
    logUsage({
      usage: aiPayload?.usage,
      ms: Date.now() - attemptStartedAt,
      error: aiRes.ok ? '' : extractAiError(aiPayload, aiRes.status),
      userId,
      page: body.page,
      provider,
      modelId: answeredBy,
    })
    if (!aiRes.ok) {
      console.warn(
        `[qi-assistant] provider error ${aiRes.status} (provider ${provider}, model ${answeredBy}): ${extractAiError(aiPayload, aiRes.status).slice(0, 500)}`,
      )
      corsJson(res, 400, { error: providerErrorMessage(aiRes.status, aiPayload) })
      return
    }

    const choice = aiPayload?.choices?.[0]
    const content = choice?.message?.content
    // Page tasks (conformity check, extractions) are long and costly: log size, time and how the answer ended.
    const pageName = String(body.page || '').replace(/[^\w/.-]/g, '').slice(0, 60)
    if (pageName && pageName !== 'global') {
      const usage = aiPayload?.usage ?? {}
      console.log(
        `[qi-assistant] page ${pageName} (provider ${provider}, model ${answeredBy}): ${Math.round((Date.now() - startedAt) / 1000)} s, ` +
          `tokens in ${usage.prompt_tokens ?? '?'} out ${usage.completion_tokens ?? '?'}, finish ${choice?.finish_reason ?? '?'}, images ${images.length}`,
      )
    }
    const reply = (typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => typeof part === 'string' ? part : String(part?.text ?? '')).join('\n')
        : '').trim()
    // An answer cut off at the output limit is broken JSON for a page task: say so, instead of a reply that cannot be read.
    if (choice?.finish_reason === 'length' && requestJson) {
      console.warn(
        `[qi-assistant] answer cut off at the output limit (${chatMaxTokens} tokens; page ${pageName || '-'}, provider ${provider}, model ${modelId})`,
      )
      corsJson(res, 502, {
        error: `The AI answer was cut off at its output limit (${chatMaxTokens} tokens), so it could not be read. Try again; if it repeats, the document is too long for one check.`,
      })
      return
    }
    if (!reply) {
      const messageFields = choice?.message && typeof choice.message === 'object'
        ? Object.keys(choice.message).slice(0, 8).join(', ') || 'none'
        : 'none'
      const finishReason = String(choice?.finish_reason ?? 'unknown')
      const diagnostic = isCmpf311Request
        ? `AI provider returned an empty response for CMPF-311 (provider: ${provider}, model: ${modelId || 'unspecified'}, finish reason: ${finishReason}, message fields: ${messageFields}). Check the active model's output limit and provider response format in AI Settings.`
        : finishReason === 'length'
          ? `The AI used its whole output limit (${chatMaxTokens} tokens) before it wrote an answer. Please ask again, or ask a narrower question.`
          : 'No response from model.'
      if (finishReason === 'length') {
        console.warn(`[qi-assistant] empty answer at the output limit (${chatMaxTokens} tokens; page ${pageName || '-'}, provider ${provider}, model ${modelId})`)
      }
      corsJson(res, isCmpf311Request ? 502 : 200, isCmpf311Request ? { error: diagnostic } : { reply: diagnostic })
      return
    }

    corsJson(res, 200, {
      reply: plainMathReply(reply, requestJson),
      model: answeredBy !== modelId ? GEMINI_FALLBACK_LABEL : checkModelId ? GEMINI_CHECK_LABEL : String(model.display_name || modelId),
    })
  }
}
