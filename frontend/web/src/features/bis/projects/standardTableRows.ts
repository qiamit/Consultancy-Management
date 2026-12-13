/**
 * One row of a standard's table, read with its column headings. The app's own page text gives a table line by line
 * (and a table printed sideways column by column), which the AI reads across the wrong row: a "Quality A" value taken
 * from the "BR" row, a channel's depth from its neighbour (owner's check, 13 Dec 2026). The Standards Engine reads the
 * same page as a table; the row of this sample's grade or section is picked here and given to the AI as it stands.
 */
import { supabase } from '@/lib/supabaseClient'

export type EnginePage = { page: number; text: string; tables: string; scanned: boolean }

/** Pages of a library file as the Standards Engine reads them; [] when the engine is not answering. */
export async function enginePages(relpath: string, firstPage: number, lastPage = firstPage): Promise<EnginePage[]> {
  try {
    const { data: sessionData } = await supabase.auth.getSession()
    const token = sessionData.session?.access_token
    if (!token) return []
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/standards/pages`, {
      method: 'POST',
      headers: {
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
        Authorization: `Bearer ${token}`,
        'X-User-Jwt': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: relpath, first_page: firstPage, last_page: lastPage }),
    })
    const body = (await res.json().catch(() => ({}))) as { pages?: EnginePage[] }
    return res.ok && Array.isArray(body.pages) ? body.pages : []
  } catch {
    return []
  }
}

/** The tables of a page (markdown, one after another) as rows of cells. */
export function parseTables(markdown: string): string[][][] {
  const tables: string[][][] = [[]]
  for (const line of markdown.split('\n')) {
    const text = line.trim()
    if (!text.startsWith('|')) {
      if (tables[tables.length - 1]!.length) tables.push([])
      continue
    }
    const cells = text.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
    if (cells.every((c) => /^-{3,}$/.test(c))) continue
    tables[tables.length - 1]!.push(cells)
  }
  return tables.filter((t) => t.length >= 2)
}

const squash = (text: string) => text.replace(/[\s\-–—.:]+/g, '').toLowerCase()

export type RowValue = { heading: string; value: string }

/** "Sl No.: ii) | Grade: E 250 | Quality: A | C: 0.23" */
export const rowLine = (row: RowValue[]) => row.map((c) => `${c.heading}: ${c.value}`).join(' | ')

/** The grade and quality a sample names: "Grade E-250, Quality A" → E250 / A; "Fe 500D" → Fe500D / ''. */
export function gradeAndQuality(sampleText: string): { grade: string; quality: string } | null {
  const grade = sampleText.match(/\b(E|Fe)\s*-?\s*(\d{3})\s*([A-Z]{1,2})?(?![A-Za-z0-9])/)
  if (!grade) return null
  const quality = sampleText.match(/\bQuality\s*[-:]?\s*([A-Z][A-Z0-9]?)(?![A-Za-z0-9])/i)?.[1]?.toUpperCase() ?? ''
  return { grade: `${grade[1]}${grade[2]}${grade[3] ?? ''}`, quality }
}

/**
 * The rows of a table that belong to this grade (and quality). A grade printed once for several rows (a merged cell)
 * counts for the rows under it. The quality must be one of the words of a cell ("BR B0" holds BR, not B).
 */
export function gradeRows(table: string[][], grade: string, quality: string): RowValue[][] {
  const [head, ...body] = table
  if (!head) return []
  const want = squash(grade)
  const out: RowValue[][] = []
  let carried: string[] = []
  for (const cells of body) {
    // A row that starts with empty cells continues the group above it.
    const filled = cells.map((c, i) => (c ? c : cells.slice(0, i + 1).every((x) => !x) ? (carried[i] ?? '') : c))
    if (cells[0] || cells[1]) carried = filled
    const gradeAt = filled.findIndex((c) => squash(c) === want)
    if (gradeAt < 0) continue
    if (quality && !filled.some((c, i) => i !== gradeAt && c.split(/[\s,/]+/).includes(quality))) continue
    out.push(filled.map((value, i) => ({ heading: head[i] || `Column ${i + 1}`, value })).filter((c) => c.value))
  }
  return out
}

const DESIGNATION = /^(?:IS)?\s*[A-Z]{1,4}\s*\d{2,4}\*?$/
/** Sectional properties (moments, moduli, radii of gyration): not dimensions of the report. */
const PROPERTY = /^(?:I|Z|r|C|e)[a-z]{1,2}$|^area/i
const isProperty = (heading: string) => PROPERTY.test(heading.replace(/\s+/g, ''))

/**
 * The row of one rolled section ("MC 100", "MB 200") in a dimension table, whichever way the table is printed: one
 * section a row, or (IS 808 : 2021) one section a column with the properties down the side.
 */
export function sectionRow(table: string[][], symbol: string, size: string): RowValue[] | null {
  const want = squash(`${symbol}${size}`)
  const isIt = (cell: string) => squash(cell.replace(/^IS(?=[A-Z])/i, '')) === want
  for (const cells of table) {
    const at = cells.findIndex(isIt)
    if (at < 0) continue
    const sideways = cells.filter((c) => DESIGNATION.test(c)).length >= 2
    if (!sideways) {
      const head = table[0]!
      return cells.map((value, i) => ({ heading: head[i] || `Column ${i + 1}`, value })).filter((c) => c.value && !isProperty(c.heading))
    }
    const out: RowValue[] = []
    for (const row of [...table].reverse()) {
      const value = row[at]
      // The side headings end at the "(4)" column-number cell; the unit is the cell before it.
      const numberAt = row.findIndex((c) => /^\(\d+\)$/.test(c))
      const valuesAt = row.findIndex((c) => /^\d[\d .]*$/.test(c))
      const side = row.slice(0, numberAt >= 0 ? numberAt : valuesAt >= 0 ? Math.min(valuesAt, at) : at).filter(Boolean)
      const group = /^(dimensions|properties)$/i
      const names = side.filter((c) => !group.test(c))
      const unit = names.length > 1 ? names[names.length - 1]! : ''
      const name = (names.length > 1 ? names.slice(0, -1) : names).join(' ').replace(/\s+(?=\d$)/, '')
      if (!value || !name || isProperty(name) || /^\(\d+\)$/.test(value)) continue
      out.push({ heading: unit && !/^designation$/i.test(name) ? `${name} (${unit})` : name, value })
    }
    return out.length ? out : null
  }
  return null
}

/** The symbol and size of a named section: "ISMC 100" → MC / 100, "Beam of ISMB 200X100" → MB / 200. */
export function namedSection(sampleText: string): { symbol: string; size: string } | null {
  const m = sampleText.match(/\bIS(MB|LB|WB|HB|JB|MC|LC|JC|SC|MPC|NPB|WPB)\s*(\d{2,4})/i)
  return m ? { symbol: m[1]!.toUpperCase(), size: m[2]! } : null
}
