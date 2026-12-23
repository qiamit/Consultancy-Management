import { supabase } from '@/lib/supabaseClient'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { parseListDate } from '@/lib/localDate'
import { csvCells, sheetCells } from '@/lib/sheetCells'
import { LICENCE_KINDS } from '../projects/types'

/**
 * A licence has two dates: the validity printed on it (up to 5 years) and the yearly renewal inside it. The database
 * keeps them together (bis_yearly_renewal_done, bis_import_licence_validity); the screens only call it.
 */

export type YearlyRenewalDone = { projectId: string; dueDate: string; doneOn: string; newValidity?: string; note?: string }

/** Marks this year's renewal as done; the licence is due again next year. */
export async function markYearlyRenewalDone(input: YearlyRenewalDone): Promise<{ next_due: string; validity: string }> {
  const { data, error } = await supabase.rpc('bis_yearly_renewal_done', {
    p_project_id: input.projectId,
    p_due_date: input.dueDate,
    p_done_on: input.doneOn,
    p_new_validity: input.newValidity || null,
    p_note: input.note?.trim() ?? '',
  })
  if (error) throw error
  return data as { next_due: string; validity: string }
}

/** `manak` is the status in the list (Operative, Deferred, Under Stop Marking …), when it has that column. */
export type ValidityListRow = { cm_l: string; validity: string; manak?: string }
/** `missing`: a licence of the app that a list of all licences does not hold; the others come from the database. */
export type ValidityListStatus = 'change' | 'same' | 'earlier' | 'not_found' | 'no_date' | 'repeated' | 'missing'
export type ValidityListResult = {
  cm_l: string
  status: ValidityListStatus
  project_id: string | null
  client: string | null
  qe_managed: boolean
  old_validity: string | null
  new_validity: string | null
  old_due: string | null
  new_due: string | null
}

/** Compares a list of validity dates with the app; with `apply` the changes are saved, with `earlier` also to an earlier date. */
export async function checkValidityList(rows: ValidityListRow[], { apply = false, earlier = false } = {}): Promise<ValidityListResult[]> {
  const { data, error } = await supabase.rpc('bis_import_licence_validity', {
    p_rows: rows.map(({ cm_l, validity }) => (earlier ? { cm_l, validity, force: true } : { cm_l, validity })),
    p_apply: apply,
  })
  if (error) throw error
  return (data ?? []) as ValidityListResult[]
}

type AppLicence = {
  id: string
  cm_l_digits: string
  license_validity_date: string | null
  annual_renewal_due: string | null
  client: { company_name: string | null } | null
}

/** A list longer than this is taken as Manak's list of all licences in India; the database takes 5,000 rows at a time. */
const ALL_LICENCES = 3000

/**
 * From Manak's list of all licences only those of the app are compared, and the licences of the app it does not hold
 * are named (`missing`): BIS has cancelled them, they have run out, or the number in the app is wrong.
 */
export async function rowsOfTheApp(rows: ValidityListRow[]): Promise<{ rows: ValidityListRow[]; missing: ValidityListResult[] }> {
  if (rows.length <= ALL_LICENCES) return { rows, missing: [] }
  const licences = await fetchAllRows<AppLicence>((from, to) =>
    supabase
      .from('bis_projects')
      .select('id, cm_l_digits, license_validity_date, annual_renewal_due, client:clients(company_name)')
      .in('project_kind', LICENCE_KINDS)
      .neq('cm_l_digits', '')
      .order('id', { ascending: true })
      .range(from, to)
      .returns<AppLicence[]>(),
  )
  // Excel drops the zeros in front of a number.
  const key = (cmL: string) => cmL.replace(/^0+/, '')
  const listed = new Map(rows.map((r) => [key(r.cm_l), r]))
  const own: ValidityListRow[] = []
  const missing: ValidityListResult[] = []
  for (const l of licences) {
    const row = listed.get(key(l.cm_l_digits))
    if (row) own.push({ ...row, cm_l: l.cm_l_digits })
    else {
      missing.push({
        cm_l: l.cm_l_digits, status: 'missing', project_id: l.id, client: l.client?.company_name ?? null, qe_managed: true,
        old_validity: l.license_validity_date, new_validity: null, old_due: l.annual_renewal_due, new_due: l.annual_renewal_due,
      })
    }
  }
  return { rows: own, missing }
}

/** The digits of a CM/L number cell ("CM/L-8400112233", "8400112233"); '' for anything else, such as an IS number. */
export function parseListCmL(value: string): string {
  return /^(?:CM\s*\/?\s*L\s*(?:No\.?)?\s*[-–:]*\s*)?(\d{7,10})$/i.exec(value.trim())?.[1] ?? ''
}

/** The same under a "CM/L" heading, where Excel may show the number as 8,400,112,233 or without the zeros in front. */
function parseCmLColumn(value: string): string {
  const digits = value.replaceAll(',', '')
  return /^\d{3,6}$/.test(digits) ? digits.padStart(10, '0') : parseListCmL(digits)
}

/**
 * Finds the CM/L number and the validity date in the rows of a pasted or uploaded list. Column headings ("CM/L",
 * "Validity") decide when they are there; else the first CM/L number and the last date of each row are taken.
 * `unread` are the rows that hold something but not both.
 */
export function readValidityList(cells: string[][]): { rows: ValidityListRow[]; unread: string[] } {
  const rows: ValidityListRow[] = []
  const unread: string[] = []
  let cmLColumn = -1
  let dateColumn = -1
  let statusColumn = -1
  for (const raw of cells) {
    const row = raw.map((c) => String(c ?? '').trim())
    if (!row.some(Boolean)) continue
    const cmL = parseCmLColumn(row[cmLColumn] ?? '') || row.map(parseListCmL).find(Boolean) || ''
    if (!cmL) {
      const heading = row.findIndex((c) => /valid|expir/i.test(c))
      if (heading >= 0) {
        dateColumn = heading
        cmLColumn = row.findIndex((c) => /cm\s*\/?\s*l|licen[cs]e\s*(no|number)/i.test(c))
        statusColumn = row.findIndex((c) => /^status$/i.test(c))
        continue
      }
    }
    const date = dateColumn >= 0 ? parseListDate(row[dateColumn] ?? '') : (row.map(parseListDate).filter(Boolean).at(-1) ?? '')
    if (cmL && date) rows.push({ cm_l: cmL, validity: date, manak: row[statusColumn] })
    else unread.push(row.filter(Boolean).join(' | ').slice(0, 120))
  }
  return { rows, unread }
}

/** A line that is one cell ("8400112233 14/03/2031") as number and date. */
const pairs = (cells: string[][]): string[][] =>
  cells.map((row) => {
    const pair = row.length === 1 ? /^(.*?\d{7,10})\s+(\S.*)$/.exec(row[0]!.trim()) : null
    return pair ? [pair[1]!, pair[2]!] : row
  })

/** Rows and cells of pasted text: tabs (from Excel or a web page), semicolons or commas, else "number date". */
export const cellsOfText = (text: string): string[][] => pairs(csvCells(text))

/** Rows and cells of the first sheet of an Excel or CSV file. */
export const cellsOfFile = async (file: File): Promise<string[][]> => pairs(await sheetCells(file))
