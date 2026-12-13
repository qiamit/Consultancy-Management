/**
 * Ask AI learns from the staff's marks (owner, 13 Dec 2026): the same question that was marked Sahi is answered from
 * that kept answer, and the marked answers on similar questions go to the AI as notes: keep to a Sahi one, never
 * repeat a Galat one, and use the correction the staff wrote.
 */
import { splitQuote } from '@/components/qi-assistant/chatQuote'
import type { AskRecord } from './askAiHistoryApi'

const STOP = new Set(
  (
    'an the of for in on to is are was be and or what which how much many does do it this that as per with at by from ' +
    'please tell give me mein ka ki ke ko kya hai hain kitna kitni kitne hota hoti hote hona honi chahiye batao bataiye ' +
    'bataye aur liye se par ho'
  ).split(' '),
)

/** The words of a question that carry its meaning; "E250" and "E 250" give the same words. */
export function askWords(question: string): Set<string> {
  const text = question
    .toLowerCase()
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9\p{Script=Devanagari}.]+/gu, ' ')
    .replace(/\.(?!\d)/g, ' ')
  return new Set(text.split(' ').filter((w) => w && !STOP.has(w)))
}

const numbersOf = (words: Set<string>) => [...words].filter((w) => /\d/.test(w)).sort().join(' ')

/** `score`: shared words over all words (for "the same question"). `part`: shared words over the shorter question. */
function likeness(a: Set<string>, b: Set<string>): { score: number; part: number; both: number } {
  if (!a.size || !b.size) return { score: 0, part: 0, both: 0 }
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return { score: both / (a.size + b.size - both), part: both / Math.min(a.size, b.size), both }
}

const SAME = 0.8
const SIMILAR = 0.3
/** A question worded another way still shares its key words: two of them, and 40 % of the shorter question. */
const SIMILAR_PART = 0.4
const NOTES = 4
/** A question that leans on the one before it ("aur E350 ke liye?") is never answered from a kept answer. */
const LEANS = /^(and|or|also|what about|how about|aur|iska|iske|uska|uske|isme|usme|phir|same)\b/i

export type Checked = {
  /** The kept answer to this same question, when its newest mark is Sahi. */
  reuse: AskRecord | null
  /** The marked answers on similar questions, as a block for the AI ('' when none). */
  notes: string
}

/**
 * `marked`: the marked chats, newest first. `sameScope` says which of them were asked in this same window (only those
 * can answer the question as it is; the others are notes).
 */
export function findChecked(question: string, marked: AskRecord[], sameScope: (r: AskRecord) => boolean): Checked {
  const words = askWords(question)
  const numbers = numbersOf(words)
  const scored = marked
    .map((r) => {
      const { quote, text } = splitQuote(r.question)
      const w = askWords(text)
      return { r, quoted: quote != null, ...likeness(words, w), sameNumbers: numbersOf(w) === numbers }
    })
    .filter((x) => x.score >= SIMILAR || (x.both >= 2 && x.part >= SIMILAR_PART))

  const alone = words.size >= 3 && !LEANS.test(question.trim())
  // The newest mark on this same question decides: a later Galat cancels an earlier Sahi.
  const same = alone ? scored.find((x) => !x.quoted && x.sameNumbers && x.score >= SAME && sameScope(x.r)) : undefined
  const reuse = same?.r.verdict === 'right' ? same.r : null

  const notes = [...scored]
    .sort((a, b) => b.score - a.score)
    .slice(0, NOTES)
    .map(({ r }) => {
      const asked = `earlier question${r.is_label ? ` on ${r.is_label}` : ''}: "${splitQuote(r.question).text.slice(0, 300)}"`
      if (r.verdict === 'right') return `[MARKED RIGHT by staff — ${asked}]\n${r.answer.slice(0, 1500)}\n`
      const fix = r.correction?.trim()
      return (
        `[MARKED WRONG by staff — ${asked}]\nThe wrong answer (do not repeat it): ${r.answer.slice(0, 600)}\n` +
        (fix ? `The right answer, written by staff: ${fix.slice(0, 1000)}\n` : 'Staff did not write the right answer: read the pages again with care.\n')
      )
    })
    .join('\n')
  return { reuse, notes }
}

/** How the AI is to use the notes; added to the rules of the question when there are notes. */
export const CHECKED_RULE =
  ' STAFF CHECKED NOTES are earlier answers that the staff checked against the PDF. Use a note only when it is about ' +
  'the same product, grade, size and property as this question; ignore it otherwise. Then: keep to an answer MARKED ' +
  'RIGHT; never repeat an answer MARKED WRONG; and where staff wrote the right answer, give that value, say it is ' +
  '"as corrected by staff", and still name the clause or table and page where the pages show it.'

export const checkedBlock = (notes?: string) => (notes?.trim() ? `\n\nSTAFF CHECKED NOTES:\n\n${notes.trim()}` : '')
