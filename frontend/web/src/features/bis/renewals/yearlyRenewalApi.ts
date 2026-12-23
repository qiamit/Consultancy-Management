import { supabase } from '@/lib/supabaseClient'
import { MAX_DATE_YEAR, MIN_DATE_YEAR, isValidIsoDate } from '@/lib/localDate'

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

export type ValidityListRow = { cm_l: string; validity: string; force?: boolean }
export type ValidityListStatus = 'change' | 'same' | 'earlier' | 'not_found' | 'no_date' | 'repeated'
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

/** Compares a list of validity dates with the app; with `apply` the changes are saved. */
export async function checkValidityList(rows: ValidityListRow[], apply = false): Promise<ValidityListResult[]> {
  const { data, error } = await supabase.rpc('bis_import_licence_validity', { p_rows: rows, p_apply: apply })
  if (error) throw error
  return (data ?? []) as ValidityListResult[]
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** A date as lists write it (31/03/2031, 31-Mar-2031, 2031-03-31, with or without a time), day before month; '' when it is none. */
export function parseListDate(value: string): string {
  const text = value.trim()
  const iso = (y: string, m: number, d: string) => {
    const year = y.length === 2 ? `20${y}` : y
    const out = `${year}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`
    return isValidIsoDate(out) && Number(year) >= MIN_DATE_YEAR && Number(year) <= MAX_DATE_YEAR ? out : ''
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text)
  if (m) return iso(m[1]!, Number(m[2]), m[3]!)
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:\s.*)?$/.exec(text)
  if (m) return iso(m[3]!, Number(m[2]), m[1]!)
  m = /^(\d{1,2})[\s/.-]*([a-z]{3})[a-z]*[\s/.,-]*(\d{4}|\d{2})(?:\s.*)?$/i.exec(text)
  if (m) {
    const month = MONTHS.indexOf(m[2]!.toLowerCase())
    return month < 0 ? '' : iso(m[3]!, month + 1, m[1]!)
  }
  return ''
}

/** The digits of a CM/L number cell ("CM/L-8400112233", "8400112233"); '' for anything else, such as an IS number. */
export function parseListCmL(value: string): string {
  return /^(?:CM\s*\/?\s*L\s*(?:No\.?)?\s*[-–:]*\s*)?(\d{7,10})$/i.exec(value.trim())?.[1] ?? ''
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
  for (const raw of cells) {
    const row = raw.map((c) => String(c ?? '').trim())
    if (!row.some(Boolean)) continue
    const cmL = parseListCmL(row[cmLColumn] ?? '') || row.map(parseListCmL).find(Boolean) || ''
    if (!cmL) {
      const heading = row.findIndex((c) => /valid|expir/i.test(c))
      if (heading >= 0) {
        dateColumn = heading
        cmLColumn = row.findIndex((c) => /cm\s*\/?\s*l|licen[cs]e\s*(no|number)/i.test(c))
        continue
      }
    }
    const date = dateColumn >= 0 ? parseListDate(row[dateColumn] ?? '') : (row.map(parseListDate).filter(Boolean).at(-1) ?? '')
    if (cmL && date) rows.push({ cm_l: cmL, validity: date })
    else unread.push(row.filter(Boolean).join(' | '))
  }
  return { rows, unread }
}

/** Rows and cells of pasted text: tabs (from Excel or a web page), else semicolons or commas, else "number date". */
export function cellsOfText(text: string): string[][] {
  return text.split(/\r?\n/).map((line) => {
    const mark = ['\t', ';', ','].find((m) => line.includes(m))
    if (mark) return line.split(mark).map((c) => c.trim().replace(/^"|"$/g, ''))
    const pair = /^(.*?\d{7,10})\s+(\S.*)$/.exec(line.trim())
    return pair ? [pair[1]!, pair[2]!] : [line.trim()]
  })
}

/** Rows and cells of the first sheet of an Excel or CSV file. */
export async function cellsOfFile(file: File): Promise<string[][]> {
  if (/\.(csv|txt)$/i.test(file.name)) return cellsOfText(await file.text())
  const XLSX = await import('xlsx')
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const sheet = book.Sheets[book.SheetNames[0] ?? '']
  return sheet ? XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, dateNF: 'yyyy-mm-dd', defval: '' }) : []
}
