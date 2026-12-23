/** Rows and cells of CSV text. An amount with commas stands in quotes ("1,23,456.00"). */
export function csvCells(text: string): string[][] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const filled = lines.filter((line) => line.trim())
  const mark = ['\t', ';'].find((m) => filled.filter((line) => line.includes(m)).length * 2 > filled.length) ?? ','
  return lines.map((line) => {
    const row: string[] = ['']
    let quoted = false
    for (const ch of line) {
      if (ch === '"') quoted = !quoted
      else if (ch === mark && !quoted) row.push('')
      else row[row.length - 1] += ch
    }
    return row.map((c) => c.trim())
  })
}

/**
 * Rows and cells of the first sheet of an Excel file, or of a CSV file, as text. A date cell comes as 2026-12-03,
 * whatever format it has in the file: Excel's own short date would come as 12/3/26, which reads as the 12th of March.
 */
export async function sheetCells(file: File): Promise<string[][]> {
  if (/\.(csv|txt)$/i.test(file.name)) return csvCells(await file.text())
  const XLSX = await import('xlsx')
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellNF: true })
  const sheet = book.Sheets[book.SheetNames[0] ?? '']
  if (!sheet) return []
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904)
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith('!') || cell?.t !== 'n' || typeof cell.v !== 'number') continue
    if (cell.z != null && XLSX.SSF.is_date(String(cell.z))) cell.w = XLSX.SSF.format('yyyy-mm-dd', cell.v, { date1904 })
  }
  return XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '' })
}
