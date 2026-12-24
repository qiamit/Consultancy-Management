import type { OslConformityCheck } from './oslSampleRequirementsModel'

/** The AI Conformity Check's reading of names and numbers, and its rule that no test of the laboratory report is lost. */

type CheckResult = OslConformityCheck['results'][number]

export const NUMBER = /-?\d+(?:\.\d+)?/g

/** Units with a power ("N/mm2", "mm²", "g/m2", "m³") must not count as numbers: "545 N/mm2" is one value, 545. */
export const stripUnitPowers = (v: string) => v.replace(/([A-Za-z])[23²³](?![\d.])/g, '$1')

/** A result the laboratory has not given yet: "Under process; expected 19/04/2027", "Result awaited", "In progress". */
export const PENDING_RESULT = /\bunder\s*process\b|\bin\s*progress\b|\bawaited\b|\bpending\b|\bto\s+be\s+reported\b|\bresult\s+(?:will\s+be\s+)?(?:sent|submitted)\s+later\b/i

export const normName = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const NAME_STOP = new Set(['test', 'tests', 'and', 'the', 'for', 'with', 'clause', 'table', 'amd', 'determination', 'of'])
export const nameWords = (v: string) =>
  normName(v.split(' (Clause')[0].split(' — ')[0])
    .split(' ')
    .filter((w) => w.length >= 3 && !NAME_STOP.has(w))

const NOT_APPLICABLE_RESULT = /^\s*(?:not\s*applicable|n\.?\s*a\.?)\s*\.?\s*$/i
const UNIT_WORD = /^(?:mm|cm|m|kg|g|h|min|mpa|n|µm|micron)$/
const SMALL_WORDS = new Set(['of', 'and', 'to', 'in', 'on', 'for', 'the', 'a', 'an', 'or', 'by', 'with', 'at'])
const titleWords = (v: string) =>
  v
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w, i) =>
      i > 0 && SMALL_WORDS.has(w.toLowerCase())
        ? w.toLowerCase()
        : UNIT_WORD.test(w) || !/[a-z]/.test(w[0] ?? '')
          ? w
          : w[0].toUpperCase() + w.slice(1),
    )
    .join(' ')

/** The values of a result, without their sign: "450-455" is the range 450 to 455. */
const valuesOf = (v: string) => (stripUnitPowers(v.replace(/,/g, '')).match(NUMBER) ?? []).map((n) => Math.abs(Number(n)))
/** Every value is there, or the lowest and the highest of three or more ("452, 455, 450" written as "450 – 455"). */
const covers = (have: number[], values: number[]) =>
  values.every((n) => have.includes(n)) || (values.length > 2 && have.includes(Math.min(...values)) && have.includes(Math.max(...values)))
/** One name says all the other does: "Tensile Strength" and "Aluminium Sheet Tensile Strength". */
const sameTest = (a: string[], b: string[]) => a.length > 0 && b.length > 0 && (a.every((w) => b.includes(w)) || b.every((w) => a.includes(w)))

/**
 * Every test of the laboratory report gets a row: the AI lists the report's tests in "report_tests", and a test with
 * no row in "results" (the AI left it out, e.g. the aluminium sheet's tensile test of an ACP sample as "not the
 * finished product") is added by the app as "Not Checked by the AI — Check by Hand" (Not Clear), or as Not Applicable
 * when the laboratory reports it so.
 *
 * A test has its row when the row's name and a value agree. Otherwise its values must be in a row that no other test
 * has already used: Sulphur 0.04 is not found in the Carbon row that also reads 0.04. A worded result ("Satisfactory",
 * "No Crack Observed") is often reworded in the row, so the test's name decides.
 */
export function addUnlistedReportTests(check: OslConformityCheck, raw: unknown): OslConformityCheck {
  if (!Array.isArray(raw)) return check
  const rows = check.results.map((r) => ({ result: r.result, words: nameWords(r.parameter), values: valuesOf(r.result), left: valuesOf(r.result) }))
  const take = (row: (typeof rows)[number], values: number[]) => {
    for (const n of values) {
      const at = row.left.indexOf(n)
      if (at >= 0) row.left.splice(at, 1)
    }
  }

  const unmatched: Array<{ test: string; result: string; values: number[] }> = []
  for (const item of raw) {
    const e = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const test = String(e.test ?? '').trim()
    const result = String(e.result ?? '').trim()
    if (!test || !result || /^[-–—]+$/.test(result)) continue
    const words = nameWords(test.split(/\s+[—–-]\s+/).pop() ?? test)
    const pending = PENDING_RESULT.test(result)
    const values = pending ? [] : valuesOf(result)
    const row = values.length
      ? rows.find((r) => sameTest(words, r.words) && (!r.values.length || values.some((n) => r.values.includes(n))))
      : rows.find((r) => (!pending || PENDING_RESULT.test(r.result)) && words.some((w) => r.words.includes(w)))
    if (row) take(row, values)
    else unmatched.push({ test, result, values })
  }

  const added: CheckResult[] = []
  for (const { test, result, values } of unmatched) {
    const row = values.length ? rows.find((r) => covers(r.left, values)) : undefined
    if (row) {
      take(row, values)
      continue
    }
    const parameter = titleWords(test.replace(/\s+[—–]\s+/g, ' '))
    if (added.some((r) => r.parameter === parameter && r.result === result)) continue
    const notApplicable = NOT_APPLICABLE_RESULT.test(result)
    added.push({
      parameter,
      clause: '',
      requirement: notApplicable ? 'Not Applicable — As Reported' : 'Not Checked by the AI — Check by Hand',
      result,
      verdict: notApplicable ? 'Pass' : 'Not Clear',
    })
  }
  if (!added.length) return check

  const unchecked = added.filter((r) => r.verdict === 'Not Clear').map((r) => `${r.parameter} (${r.result})`)
  const undecided = unchecked.length > 0 && check.verdict === 'Yes'
  return {
    ...check,
    results: [...check.results, ...added],
    notes: unchecked.length
      ? [...check.notes, `In the report but not checked by the AI — added by the app, check by hand: ${unchecked.join('; ')}.`]
      : check.notes,
    verdict: undecided ? 'Undecided' : check.verdict,
    summary: undecided ? `Undecided: the AI did not check ${unchecked.length === 1 ? 'one test' : `${unchecked.length} tests`} of the report.` : check.summary,
  }
}
