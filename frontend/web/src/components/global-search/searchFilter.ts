/**
 * Turns what the user typed into safe PostgREST `ilike` filters.
 *
 * Nothing the user types can change the shape of a filter or act as a wildcard:
 * - `*` is PostgREST's alias for `%` and cannot be escaped, so it is dropped (with control characters);
 * - `%`, `_` and `\` are LIKE-escaped, so they match themselves;
 * - inside an `or=(...)` list the whole pattern is double-quoted with `"` and `\` backslash-escaped,
 *   so commas, parentheses, dots and colons are plain text.
 */

export const MIN_SEARCH_CHARS = 2
const MAX_SEARCH_CHARS = 80

export function normalizeSearchTerm(raw: string): string {
  return raw
    .replace(/[\p{Cc}*]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH_CHARS)
    .trim()
}

/** `%term%` with the term's own LIKE wildcards escaped. For `.ilike(column, pattern)`. */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`
}

/** A value quoted for use inside a PostgREST logic list (`or=(...)`). */
function quoteLogicValue(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`
}

/** `colA.ilike."%term%",colB.ilike."%term%"` — the parts of an `or=(...)` filter. */
export function orIlikeParts(columns: string[], term: string): string[] {
  const value = quoteLogicValue(likeContains(term))
  return columns.map((column) => `${column}.ilike.${value}`)
}

/**
 * Names are matched word by word, so a small difference in what was typed still finds the row:
 * "Maa Tarini Steel LLP" finds "Maa Tarini Steels LLP", "maa tarini llp" and "Tarini Steel" too.
 */

/** The typed words, lowercased; spaces and punctuation separate words. */
export function searchWords(raw: string): string[] {
  return raw.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/** `%maa%tarini%steel%llp%`: every word in the typed order, anything between. For `.ilike(column, pattern)`. */
export function wordsLikePattern(raw: string): string {
  const words = searchWords(raw)
  return words.length ? `%${words.join('%')}%` : '%'
}

/** `column.ilike."%maa%tarini%"`, one part of an `or=(...)` filter. */
export function orIlikeWordsPart(column: string, raw: string): string {
  return `${column}.ilike.${quoteLogicValue(wordsLikePattern(raw))}`
}

/** True when every typed word is somewhere in the text, in any order. An empty search matches everything. */
export function matchesWords(text: string, raw: string): boolean {
  const hay = text.toLowerCase()
  return searchWords(raw).every((word) => hay.includes(word))
}
