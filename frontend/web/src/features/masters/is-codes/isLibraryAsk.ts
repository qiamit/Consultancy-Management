import { sendQiAssistantMessage } from '@/components/qi-assistant/qiAssistantApi'
import { supabase } from '@/lib/supabaseClient'
import { CHECKED_RULE, checkedBlock } from './askReuse'
import type { IsLibraryFiles, LibraryFile } from './isLibraryFiles'

/**
 * Ask AI on the Standards Library (IS Files' Ask on one IS Code, and Ask over the whole library). The passages come
 * from the Standards Engine (docs/standards-engine.md), the one library search since 13 Dec 2026 (owner's decision):
 * it finds by words and meaning, re-ranks, and sends each passage with its neighbours, its table, the amendment that
 * changes it and the gazette / QCO notes. The answer is then written from those passages only.
 */
export type AskTurn = { role: 'user' | 'assistant'; content: string }
export type AskSource = { relpath: string; name: string; page: number }
export type AskAnswer = { answer: string; sources: AskSource[]; model: string | null }

type PageHit = { relpath: string; page: number; text: string }

const OWN_BUDGET = 70_000
const REF_BUDGET = 45_000
const LIBRARY_BUDGET = 80_000
const SMALL_STANDARD_PAGES = 30
const PAGE_CHARS = 6_000

const nameOf = (relpath: string) => relpath.split('/').pop() ?? relpath

export type EnginePassage = {
  relpath: string
  folder: string
  standard: string
  title: string
  kind: string
  status: string
  page: number
  clause: string
  scanned: boolean
  text: string
}
type EngineAnswer = { weak: boolean; note: string; qco: Array<{ standard: string; note: string }>; results: EnginePassage[] }

/** The Standards Engine's passages for a question (through the app's server, which holds the engine's key). */
export async function engineSearch(query: string, opts: { limit: number; perDoc: number; includeOld?: boolean }): Promise<EngineAnswer> {
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) throw new Error('Please Sign In Again.')
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/standards/search`, {
    method: 'POST',
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
      Authorization: `Bearer ${token}`,
      'X-User-Jwt': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: query.slice(0, 1000), limit: opts.limit, per_doc: opts.perDoc, include_old: opts.includeOld === true }),
  })
  const body = (await res.json().catch(() => ({}))) as Partial<EngineAnswer> & { error?: string }
  if (!res.ok || !Array.isArray(body.results)) throw new Error(body.error || 'Standards Library Search Is Not Answering Right Now. Try Again in a Minute.')
  return { weak: body.weak === true, note: body.note ?? '', qco: body.qco ?? [], results: body.results }
}

/** The label of one passage for the model: what it is, which standard, which file and page. */
function passageBlock(p: EnginePassage, label?: string): string {
  const tag = p.status && p.status !== 'Current' ? ` (${p.status})` : ''
  const what = p.title ? `${p.standard}: ${p.title.slice(0, 140)}` : p.standard
  return (
    `[${label ?? p.kind}${what ? ` — ${what}` : ''} — ${nameOf(p.relpath)}${tag} — page ${p.page}` +
    `${p.clause ? ` — ${p.clause.slice(0, 80)}` : ''}${p.scanned ? ' — scanned page (OCR)' : ''}]\n${p.text}\n\n`
  )
}

/** How the passages are to be read; the same rules as the owner's own library connector. */
const ENGINE_RULES =
  'A [TABLE …] block is the table in column layout: read a value from its own row and check the column heading. ' +
  'An [AMENDMENTS …] note gives the amendment that changes the passage: the amended text replaces the older one; ' +
  'say which amendment you used. A [BIS GAZETTE NOTE …] says that BIS has notified a newer edition or amendment that ' +
  'the library does not have, or that the standard is withdrawn or replaced: tell the user what it says. A ' +
  '[QCO NOTE …] says which Quality Control Order names the standard and from which date BIS certification is ' +
  'compulsory: use it for a question on a QCO or compulsory certification, give the order name, S.O. number and ' +
  'dates as the note has them, and add that exemptions and a later order not in the library can change it. A ' +
  'passage marked "scanned page (OCR)" was read from a scan: ask the user to confirm the number on the PDF page. '

/** The IS number (with its Part) a library file belongs to, as the engine reads it in a question: "IS 3025 Part 11". */
function numberOf(f: { base: string; name: string }): string {
  if (!f.base) return ''
  const part = f.name.match(/\bPart\s*(\d{1,3})\b/i)?.[1]
  return part ? `${f.base} Part ${Number(part)}` : f.base
}

async function allPages(relpaths: string[]): Promise<PageHit[]> {
  const { data: docs } = await supabase.from('standard_docs').select('id, relpath').in('relpath', relpaths)
  const list = (docs ?? []) as Array<{ id: number; relpath: string }>
  if (!list.length) return []
  const byId = new Map(list.map((d) => [d.id, d.relpath]))
  const { data } = await supabase
    .from('standard_pages')
    .select('doc_id, page, text')
    .in(
      'doc_id',
      list.map((d) => d.id),
    )
    .order('doc_id')
    .order('page')
    .limit(200)
  return ((data ?? []) as Array<{ doc_id: number; page: number; text: string }>).map((p) => ({
    relpath: byId.get(p.doc_id) ?? '',
    page: p.page,
    text: p.text,
  }))
}

const HINGLISH = /\b(kya|hai|hain|ka|ki|ke|me|mein|kitna|kitni|kitne|hona|chahiye|batao|bataiye|kaun|kaise|kab|aur|nahi|kar|karna|liye)\b/i

/**
 * The answer's language, decided here: Haiku sometimes answered an English question in Hindi when the extracts
 * carried Hindi text (RAG testing, 20 Nov 2026, IS 3025 Part 11).
 */
export function answerLanguage(question: string): string {
  if (/[\u0900-\u097F]/.test(question)) return 'Hindi (Devanagari script)'
  if ((question.match(new RegExp(HINGLISH.source, 'gi')) ?? []).length >= 2) return 'Hinglish (Hindi in Latin letters)'
  return 'English'
}

/**
 * Files the user attached to the question (their own test report, drawing or label, read in the browser): data to
 * check against the standard, never a source of requirements (owner, 21 Nov 2026).
 */
function attachedBlock(attached?: string): string {
  return attached?.trim()
    ? `\n\nUSER'S ATTACHED FILES (the user's own documents, e.g. a test report — not standards; use them only as the ` +
        `data to check, never as requirements):\n\n${attached.trim()}`
    : ''
}
const ATTACHED_RULE =
  ' When the user attached files, compare their values with the requirements from the standard, item by item, and ' +
  'say for each whether it conforms, does not conform, or cannot be judged from what is given.'

function block(p: PageHit, label: string) {
  return `[${label} — ${nameOf(p.relpath)} — page ${p.page}]\n${p.text.replace(/[ \t]+/g, ' ').trim().slice(0, PAGE_CHARS)}\n\n`
}

export async function askStandards(input: {
  isLabel: string
  files: IsLibraryFiles
  question: string
  history: AskTurn[]
  useReferences: boolean
  /** Text of the files attached to this question (read in the browser), if any. */
  attached?: string
  /** The staff's marked answers on similar questions (askReuse), if any. */
  checked?: string
}): Promise<AskAnswer> {
  const own: LibraryFile[] = [...input.files.standards, ...input.files.amendments, ...input.files.manuals]
  const refs = input.useReferences ? input.files.references.flatMap((r) => (r.file ? [r.file] : [])) : []
  if (!own.length && !refs.length) throw new Error('No Standards Library File to Answer From.')
  const ownPaths = own.map((f) => f.relpath)
  const ownNumbers = [...new Set(own.map(numberOf).filter(Boolean))].slice(0, 4)
  const refNumbers = [...new Set(refs.map(numberOf).filter(Boolean))].filter((n) => !ownNumbers.includes(n)).slice(0, 8)

  // A short Standard is read whole from its pages; a long one by the engine's best passages of this IS number.
  const ownPageCount = own.reduce((n, f) => n + (f.pages ?? 0), 0)
  const whole = ownPaths.length > 0 && ownPageCount <= SMALL_STANDARD_PAGES
  const [ownPages, ownFound, refFound] = await Promise.all([
    whole ? allPages(ownPaths) : Promise.resolve([] as PageHit[]),
    own.length && !whole
      ? engineSearch(`${ownNumbers.join(' ') || input.isLabel} ${input.question}`, { limit: 12, perDoc: 6, includeOld: true })
      : Promise.resolve(null),
    refNumbers.length ? engineSearch(`${refNumbers.join(' ')} ${input.question}`, { limit: own.length ? 8 : 12, perDoc: 2 }).catch(() => null) : Promise.resolve(null),
  ])
  // The Standard first, then its Amendments, then the Product Manual (the source chips follow this order).
  ownPages.sort((a, b) => ownPaths.indexOf(a.relpath) - ownPaths.indexOf(b.relpath) || a.page - b.page)

  const kindOf = new Map(own.map((f) => [f.relpath, f.kind]))
  const sources: AskSource[] = []
  let context = ''
  for (const p of ownPages) {
    const b = block(p, kindOf.get(p.relpath) ?? 'Standard')
    if (context.length + b.length > OWN_BUDGET) continue
    context += b
    sources.push({ relpath: p.relpath, name: nameOf(p.relpath), page: p.page })
  }
  // Only this IS Code's own numbers, when the engine's passages include them (a label it could not read as a number
  // gives passages of the whole library).
  const bases = new Set(own.map((f) => f.base).filter(Boolean))
  const mine = (ownFound?.results ?? []).filter((p) => bases.has(p.folder))
  for (const p of mine.length ? mine : (ownFound?.results ?? [])) {
    const b = passageBlock(p)
    if (context.length + b.length > OWN_BUDGET) continue
    context += b
    sources.push({ relpath: p.relpath, name: nameOf(p.relpath), page: p.page })
  }
  // The Reference Standards have their own share, so a long Standard never crowds them out (owner, 1 Dec 2026:
  // Ask AI answers covering every Standard and Reference Standard).
  let refContext = ''
  for (const p of refFound?.results ?? []) {
    const b = passageBlock(p, 'Reference Standard')
    if (refContext.length + b.length > REF_BUDGET) continue
    refContext += b
    sources.push({ relpath: p.relpath, name: nameOf(p.relpath), page: p.page })
  }
  context += refContext
  const notes = (ownFound?.qco ?? []).map((q) => `[QCO NOTE for ${q.standard}: ${q.note}]`).join('\n')
  if (!context) {
    return {
      answer: 'इन Standards के text में इस सवाल से जुड़ा कुछ नहीं मिला। सवाल दूसरे शब्दों में (Clause, Table या Test का नाम लेकर) पूछें।',
      sources: [],
      model: null,
    }
  }

  const { reply, model } = await sendQiAssistantMessage({
    page: 'masters/is-files-ask',
    context:
      `IS Code: ${input.isLabel}\n` +
      (notes ? `${notes}\n` : '') +
      `STANDARD PAGES (the only source you may use; each block names its file and page):\n\n${context}` +
      attachedBlock(input.attached) +
      checkedBlock(input.checked),
    message:
      `${input.question}\n\n` +
      'Rules: Answer only from the STANDARD PAGES above. Cover every standard above that bears on the ' +
      'question: the Standard, its Amendments and Product Manual, and the Reference Standards (for example the test ' +
      'method or material standard the Standard refers to), saying which standard each point comes from; leave out ' +
      'the standards that say nothing on it, and keep each point to a line or two. ' +
      'Name the clause / table and the file and page for every fact, ' +
      'e.g. "(Clause 7.2, IS 2062 Part 1 2025 - 00.pdf p. 5)". ' +
      ENGINE_RULES +
      'Before giving a value, check that the product, grade, type and size in its line are the ones asked about. ' +
      'If the pages do not answer the question, say clearly that it is not in these standards — never use ' +
      `outside knowledge or guess. Write the whole answer in ${answerLanguage(input.question)}, even where the pages ` +
      'are in another language, in a plain professional tone (no greeting or slang such as "Bhai"); keep numbers, ' +
      'units and clause numbers exactly as in the standard.' +
      (input.attached?.trim() ? ATTACHED_RULE : '') +
      (input.checked?.trim() ? CHECKED_RULE : ''),
    history: input.history.slice(-8),
  })
  return { answer: reply, sources, model: model ?? null }
}

export function namedStandards(question: string): string[] {
  const out = new Set<string>()
  for (const m of question.matchAll(/\bIS\s*[:/-]?\s*(\d{2,5})(?!\d)/gi)) out.add(`IS ${Number(m[1])}`)
  return [...out].slice(0, 8)
}

const FOLLOW_UP = /^(and|or|also|what about|how about|aur|or for|and for|iska|iske|uska|uske|isme|usme|phir|same)\b/i

/**
 * Ask AI over the whole Standards Library: the Standards Engine's best passages for the question. A follow-up
 * without an IS number ("and for Fe 600?") is asked together with the question before it.
 */
export async function askLibrary(input: { question: string; history: AskTurn[]; includeOld: boolean; attached?: string; checked?: string }): Promise<AskAnswer> {
  const question = input.question.trim()
  const earlier = input.history.filter((t) => t.role === 'user').map((t) => t.content.trim())
  const last = earlier[earlier.length - 1] ?? ''
  const followUp = last && !namedStandards(question).length && (FOLLOW_UP.test(question) || question.split(/\s+/).length <= 5)
  const found = await engineSearch(followUp ? `${last} ${question}` : question, { limit: 10, perDoc: 3, includeOld: input.includeOld })
  if (!found.results.length) {
    return {
      answer: answerLanguage(input.question) === 'English'
        ? 'Nothing in the Standards Library matches this question. Ask again with the IS number, or the name of the test or property (e.g. "tensile strength", "marking").'
        : 'Standards Library में इस सवाल से मिलता कुछ नहीं मिला। सवाल में IS नंबर, test या property का नाम (जैसे "tensile strength", "marking") लिखकर पूछें।',
      sources: [],
      model: null,
    }
  }
  let context = ''
  const sources: AskSource[] = []
  // The same PDF saved under two names gives the same text twice; it is sent once.
  const sent = new Set<string>()
  for (const p of found.results) {
    const sameText = `${p.page}#${p.text.length}#${p.text.slice(0, 200)}`
    if (sent.has(sameText)) continue
    const b = passageBlock(p)
    if (context.length + b.length > LIBRARY_BUDGET) continue
    sent.add(sameText)
    context += b
    sources.push({ relpath: p.relpath, name: nameOf(p.relpath), page: p.page })
  }
  const notes = found.qco.map((q) => `[QCO NOTE for ${q.standard}: ${q.note}]`).join('\n')
  const { reply, model } = await sendQiAssistantMessage({
    page: 'standards/library-ask',
    context:
      (found.weak ? `[SEARCH WARNING: ${found.note || 'The library may not have the answer to this question.'}]\n` : '') +
      (notes ? `${notes}\n` : '') +
      `STANDARDS LIBRARY EXTRACTS (the only source you may use; each block names its file and page):\n\n${context}${attachedBlock(input.attached)}${checkedBlock(input.checked)}`,
    message:
      `${input.question}\n\n` +
      'Rules: Answer only from the STANDARDS LIBRARY EXTRACTS above. For every fact name the standard, the clause or ' +
      'table and the page, e.g. "(IS 1786 2008, Table 3, p. 8)". When several standards answer, give each one ' +
      'separately and compare them in a short table if that helps. ' +
      ENGINE_RULES +
      'Before giving a value, check that the product, grade, type, size and property in its line are the ones asked ' +
      'about; if several grades or sizes have different values and the question does not say which, give each. ' +
      'Mention when a block is from a Superseded or Withdrawn edition. Gazette pages are printed in Hindi first, then ' +
      'English. When the base standard and its amendments give the same value, state it once and cite the latest ' +
      'source; name an older source only where it differs. If a SEARCH WARNING is given, or no extract states the ' +
      'answer for that exact product and property, say plainly that it was not found in the Standards Library, then ' +
      'what close material was found — never use outside knowledge, guess, or give a similar product\'s value as the ' +
      'answer. If the question names a standard that none of the extracts is from (e.g. an ASTM or ISO number), say ' +
      'only that this standard was not found in the Standards Library. ' +
      'Do not suggest uploading files or app features. ' +
      `Write the whole answer in ${answerLanguage(input.question)}, even where the extracts are in another language, ` +
      'in a plain professional tone (no greeting or slang such as "Bhai"); keep numbers, units and clause numbers ' +
      'exactly as written. Write symbols as plain characters (≥, ≤, ±, ×, °C), never LaTeX or $…$ math, which the ' +
      'app shows as raw code.' +
      (input.attached?.trim() ? ATTACHED_RULE : '') +
      (input.checked?.trim() ? CHECKED_RULE : ''),
    history: input.history.slice(-8),
  })
  return { answer: reply, sources, model: model ?? null }
}
