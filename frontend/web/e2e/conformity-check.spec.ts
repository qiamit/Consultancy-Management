import { expect, test } from '@playwright/test'
import { addUnlistedReportTests } from '../src/features/bis/projects/conformityReportTests'

/** The AI Conformity Check never loses a test of the laboratory report: one the AI left out is added for a check by hand. */

type Check = Parameters<typeof addUnlistedReportTests>[0]
type Row = [parameter: string, result: string]

const check = (rows: Row[], verdict: Check['verdict'] = 'Yes'): Check => ({
  checkedAt: '', verdict, sample: { description: '', declaredValues: '', batchNumber: '', manufactureDate: '' }, summary: 'Conforms.',
  results: rows.map(([parameter, result]) => ({ parameter, clause: '1', requirement: 'As Specified', result, verdict: 'Pass' as const })),
  missingTests: [], notes: [], sources: [], model: '', reportPath: '',
})
const report = (rows: Row[]) => rows.map(([name, result]) => ({ test: name, result }))
/** The rows the app adds, as "Name = value: verdict". */
const added = (rows: Row[], tests: Row[]) =>
  addUnlistedReportTests(check(rows), report(tests)).results.slice(rows.length).map((r) => `${r.parameter} = ${r.result}: ${r.verdict}`)

test('a report whose tests all have a row stays as the AI wrote it', () => {
  const rows: Row[] = [
    ['Carbon', '0.18 %'], ['Sulphur', '0.04 %'], ['Phosphorus', '0.04 %'], ['Tensile Strength', '452 – 460 MPa'], ['Bend Test', 'No crack'],
    ['Zinc Coating Mass', '545 g/m²'], ['Sheet Size', '500 × 500 mm'], ['Corrosion', 'Under process'], ['Visual Examination', 'Satisfactory'],
  ]
  const tests: Row[] = [
    ['C', '0.18'], ['S', '0.040'], ['P', '0.04'], ['Mechanical — Tensile Strength', '452, 460, 455'], ['Bend Test', 'No Crack Observed'],
    ['Mass of Zinc Coating', '545 g/m2'], ['Length', '500 mm'], ['Width', '500 mm'], ['Corrosion Test', 'Under process; expected 19/04/2027'],
    ['Visual Examination', 'Satisfactory (3 specimens)'], ['Boron', '-'],
  ]
  const before = check(rows)
  expect(addUnlistedReportTests(before, report(tests))).toBe(before)
  expect(addUnlistedReportTests(before, undefined)).toBe(before)
})

test('a test the AI left out is added, and a "Yes" becomes "Undecided"', () => {
  const next = addUnlistedReportTests(
    check([['Peel Strength', '7.2 N/mm'], ['Tensile Strength', '48 MPa']]),
    report([['Peel Strength', '7.2'], ['Tensile Strength', '48'], ['aluminium alloy sheets — tensile strength', '212 MPa'], ['Lot and Sampling', 'Not Applicable']]),
  )
  expect(next.verdict).toBe('Undecided')
  expect(next.summary).toBe('Undecided: the AI did not check one test of the report.')
  expect(next.results.slice(2)).toEqual([
    { parameter: 'Aluminium Alloy Sheets Tensile Strength', clause: '', requirement: 'Not Checked by the AI — Check by Hand', result: '212 MPa', verdict: 'Not Clear' },
    { parameter: 'Lot and Sampling', clause: '', requirement: 'Not Applicable — As Reported', result: 'Not Applicable', verdict: 'Pass' },
  ])
  expect(next.notes).toEqual([expect.stringContaining('Aluminium Alloy Sheets Tensile Strength (212 MPa)')])
})

test('a left-out test is not taken for another test with the same value', () => {
  expect(added([['Carbon', '0.04 %'], ['Manganese', '0.40 %']], [['Carbon', '0.04'], ['Sulphur', '0.04'], ['Manganese', '0.40']])).toEqual(['Sulphur = 0.04: Not Clear'])
  expect(added([['Tensile Strength', '450 MPa']], [['Yield Strength', '450'], ['Tensile Strength', '450']])).toEqual(['Yield Strength = 450: Not Clear'])
  // Reported twice (summary page and laboratory page): one row is enough, also for the row the app adds.
  expect(added([['Carbon', '0.04 %']], [['Carbon', '0.04'], ['Sulphur', '0.02'], ['Carbon', '0.04'], ['Sulphur', '0.02']])).toEqual(['Sulphur = 0.02: Not Clear'])
})

test('a "No" stays "No", with its own summary', () => {
  const next = addUnlistedReportTests(check([['Carbon', '0.3 %']], 'No'), report([['Carbon', '0.3'], ['Nickel', '0.1']]))
  expect([next.verdict, next.summary, next.results.length]).toEqual(['No', 'Conforms.', 2])
})
