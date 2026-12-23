import * as XLSX from 'xlsx'
import { renderPdfViaPlaywright, triggerPdfDownload } from '@/lib/playwrightPdfClient'
import { blobToBase64, sendAppEmail } from '@/lib/sendAppEmail'
import { supabase } from '@/lib/supabaseClient'
import { resolveClientEmail } from '../shared/emailHtmlToClient'
import { calculateRenewalProductionRow, formatDisplayDate, renewalMarkingFeeSummary, renewalSlabBands, renewalSlabForQuantity, type BisRenewalForm, type RenewalProductionRow } from './types'

const SHEET_NAME = 'Production Data'
const normalize = (value: unknown) => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '')

function safeBaseName(value: string): string {
  return value.trim().replace(/[^a-z0-9-]+/gi, '_').replace(/^_+|_+$/g, '') || 'BIS_Renewal'
}

function amount(value: string): number | null {
  if (!value.trim()) return null
  const parsed = Number(value.replace(/[₹,\s]/g, ''))
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid non-negative number: ${value}`)
  return parsed
}

function dateToIso(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  }
  const text = String(value ?? '').trim()
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  return ''
}

/**
 * A date cell of the client workbook as ISO. Excel keeps a date as a day number whatever format it shows: a sheet
 * opened and saved again in another app (or another locale) shows "9/3/25" for 3 Sep 2025, which the shown text
 * could not be read from (owner, 21 Nov 2026). The day number decides; the shown text only when the cell holds text.
 */
function cellDateToIso(raw: unknown, shown: unknown): string {
  if (typeof raw === 'number' && raw > 20_000 && raw < 80_000) {
    const d = XLSX.SSF.parse_date_code(raw)
    if (d?.y && d.m && d.d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`
  }
  return dateToIso(raw instanceof Date ? raw : shown)
}

/** A number cell as entered (full precision), or the shown text when the cell holds text. */
function cellAmount(raw: unknown, shown: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 0) throw new Error(`Invalid non-negative number: ${raw}`)
    return raw
  }
  return amount(String(shown ?? ''))
}

/** A number entered in the Renewal Sheet, or null when the field is blank. */
function entered(value: string): number | null {
  if (!String(value ?? '').trim()) return null
  const n = Number.parseFloat(String(value).replace(/[₹,\s]/g, ''))
  return Number.isFinite(n) ? n : null
}

/**
 * The standard's title for the sheet: the form's, else read from the licence's IS Code. A renewal opened from a draft
 * saved before the title was kept (or a form open while the app updated) has none (owner, 23 Nov 2026).
 */
async function standardTitleOf(form: BisRenewalForm): Promise<string> {
  const known = (form.isCodeTitle ?? '').trim()
  if (known || !form.projectId) return known
  try {
    const { data } = await supabase.from('bis_projects').select('is_code:is_codes(title)').eq('id', form.projectId).maybeSingle()
    const isCode = (data as { is_code?: { title?: string | null } | Array<{ title?: string | null }> | null } | null)?.is_code
    const title = Array.isArray(isCode) ? isCode[0]?.title : isCode?.title
    return String(title ?? '').trim()
  } catch {
    return ''
  }
}

function renewalWorkbookFilename(form: BisRenewalForm): string {
  return `${safeBaseName(form.clientLabel || form.projectLabel)}_Renewal_Production.xlsx`
}

/**
 * The two reports for CA attestation (owner, 3 Dec 2026): 'full' has every calculation (production value, marking
 * fee, fees payable); 'production' has only a covering letter and Production, Rejection and Balance Quantity per
 * period, for CAs who attest production alone.
 */
export type RenewalReportKind = 'full' | 'production'

export const RENEWAL_REPORT_LABELS: Record<RenewalReportKind, string> = {
  full: 'Full Calculation Report',
  production: 'Production Only (for CA)',
}

function renewalProductionPdfFilename(form: BisRenewalForm): string {
  return `${safeBaseName(form.clientLabel || form.projectLabel)}_Renewal_Production_For_CA.pdf`
}

function renewalReportFilename(form: BisRenewalForm, kind: RenewalReportKind): string {
  return kind === 'production' ? renewalProductionPdfFilename(form) : renewalCalculationPdfFilename(form)
}

function renewalCalculationPdfFilename(form: BisRenewalForm): string {
  return `${safeBaseName(form.clientLabel || form.projectLabel)}_Renewal_Production_Report.pdf`
}

function downloadWorkbookBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function createRenewalClientWorkbook(form: BisRenewalForm): Promise<Blob> {
  if (!form.productionRows.length || !form.renewalPeriodFrom || !form.renewalPeriodTo) {
    throw new Error('Set the renewal period first so the monthly rows can be prepared.')
  }
  const unit = form.unitOfIs || 'Unit'
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Consultancy Management'
  workbook.title = 'BIS License Renewal Client Production Statement'
  workbook.subject = 'Client production data entry and return'
  workbook.calcProperties = { fullCalcOnLoad: true }

  const sheet = workbook.addWorksheet(SHEET_NAME, {
    properties: { defaultRowHeight: 22 },
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    },
    views: [{ state: 'frozen', ySplit: 14 }],
  })
  // Owner, 21 Nov 2026: each period's production value, slab rate and marking fee, and the fee payable, worked out in
  // the sheet as the client types (the same rules as the Renewal Sheet); only the highlighted input cells open.
  sheet.columns = [
    { key: 'start', width: 13 }, { key: 'end', width: 13 }, { key: 'total', width: 17 }, { key: 'rejection', width: 14 },
    { key: 'covered', width: 19 }, { key: 'pvalue', width: 22 },
  ]
  // Covered Value, Covered (%), Slab Rate and Marking Fee are not columns of the client's sheet (owner, 3 Dec 2026);
  // the marking fee is still worked out below, from each period's covered production and the IS Code slab rate.
  const LAST = 'F'
  // The client types the Basic Unit Rate here; every Production Value formula reads it.
  const RATE_ROW = 10
  const dark = '292524'
  const amber = 'B45309'
  const border = { style: 'thin' as const, color: { argb: 'FFD6D3D1' } }
  const allBorders = { top: border, left: border, bottom: border, right: border }
  const rupees = '₹ #,##0.00;[Red]-₹ #,##0.00;"–"'
  const qty = '#,##0.000;[Red]-#,##0.000;0'
  const setMergedPair = (row: number, label: string, value: string) => {
    sheet.mergeCells(`A${row}:B${row}`)
    sheet.mergeCells(`C${row}:${LAST}${row}`)
    sheet.getCell(`A${row}`).value = label
    sheet.getCell(`C${row}`).value = value
  }

  sheet.mergeCells(`A1:${LAST}1`)
  sheet.getCell('A1').value = 'BIS LICENSE RENEWAL — CLIENT PRODUCTION STATEMENT'
  sheet.getRow(1).height = 32
  sheet.getCell('A1').font = { name: 'Aptos Display', size: 16, bold: true, color: { argb: 'FFFFFFFF' } }
  sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${dark}` } }
  sheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' }

  sheet.mergeCells(`A2:${LAST}2`)
  sheet.getCell('A2').value = `${form.clientLabel || 'Client'}  •  ${form.isCodeLabel || 'IS Code'}  •  CM/L ${form.cmLDigits || '—'}`
  sheet.getCell('A2').font = { name: 'Aptos', size: 11, bold: true, color: { argb: `FF${dark}` } }
  sheet.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' }
  sheet.getRow(2).height = 25
  sheet.getRow(3).height = 8
  // No Project row (owner, 3 Dec 2026): Client, IS Code, Standard Title, CM/L Number, Renewal Period, Firm Scale.
  setMergedPair(4, 'Client', form.clientLabel || '')
  setMergedPair(5, 'IS Code', form.isCodeLabel || '')
  // The standard's title (IS Code Master) on its own row (owner, 23 Nov 2026).
  const standardTitle = await standardTitleOf(form)
  setMergedPair(6, 'Standard Title', standardTitle)
  setMergedPair(7, 'CM/L Number', form.cmLDigits || '')
  setMergedPair(8, 'Renewal Period', `${formatDisplayDate(form.renewalPeriodFrom)} to ${formatDisplayDate(form.renewalPeriodTo)}`)
  // Firm Scale in place of Renewal Term (owner, 3 Dec 2026): the client's scale sets the minimum marking fee below.
  setMergedPair(9, 'Firm Scale', renewalMarkingFeeSummary([], form).scale || (form.firmScale ?? '').trim() || 'Not Set in Client Master')
  sheet.mergeCells(`A${RATE_ROW}:B${RATE_ROW}`)
  sheet.mergeCells(`C${RATE_ROW}:${LAST}${RATE_ROW}`)
  sheet.getCell(`A${RATE_ROW}`).value = `Basic Unit Rate Approx (₹ per ${unit})`
  // Blank for the manufacturer unless already entered: production value rate, not the IS Code marking-fee slab rate.
  const knownRate = entered(form.basicUnitRate)
  sheet.getCell(`C${RATE_ROW}`).value = knownRate ?? ''
  for (let row = 4; row <= RATE_ROW; row += 1) {
    const label = sheet.getCell(`A${row}`)
    const value = sheet.getCell(`C${row}`)
    label.font = { name: 'Aptos', size: 10, bold: true, color: { argb: `FF${dark}` } }
    label.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F4' } }
    label.alignment = { vertical: 'middle' }
    value.font = { name: 'Aptos', size: 10, color: { argb: `FF${dark}` } }
    value.alignment = { vertical: 'middle', horizontal: 'left' }
    for (let column = 1; column <= 6; column += 1) sheet.getCell(row, column).border = allBorders
  }
  // A long title wraps onto a second line.
  sheet.getCell('C6').alignment = { vertical: 'middle', horizontal: 'left', wrapText: true }
  if (standardTitle.length > 90) sheet.getRow(6).height = 34
  // The rate's label wraps onto two lines instead of being cut off.
  sheet.getRow(RATE_ROW).height = 32
  sheet.getCell(`A${RATE_ROW}`).alignment = { vertical: 'middle', wrapText: true }
  sheet.getCell(`C${RATE_ROW}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } }
  sheet.getCell(`C${RATE_ROW}`).font = { name: 'Aptos', size: 11, bold: true, color: { argb: 'FF92400E' } }
  sheet.getCell(`C${RATE_ROW}`).protection = { locked: false }
  sheet.getCell(`C${RATE_ROW}`).numFmt = '₹ #,##0.00'
  sheet.getCell(`C${RATE_ROW}`).dataValidation = {
    type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0],
    showErrorMessage: true, errorTitle: 'Invalid rate', error: 'Enter zero or a positive rate.',
  }

  // The Project row and the instruction line were removed (owner, 3 Dec 2026); rows 11-13 stay as thin gaps so the
  // table keeps its place (header row 14).
  for (const gap of [11, 12, 13]) sheet.getRow(gap).height = 8

  const headerRow = 14
  const headers = [
    'Period Start', 'Period End', `Total Production (${unit})`, `Rejection (${unit})`, `Covered Production (${unit})`,
    'Production Value (₹)',
  ]
  sheet.addRow(headers)
  const header = sheet.getRow(headerRow)
  header.height = 36
  header.eachCell((cell) => {
    cell.font = { name: 'Aptos', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${dark}` } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    cell.border = { top: { style: 'medium', color: { argb: `FF${amber}` } }, left: border, bottom: border, right: border }
  })

  // The IS Code slab rate of a period, chosen by its covered quantity exactly as the Renewal Sheet does.
  const slab = renewalSlabBands(form.slabRates)
  const slabFormula = (q: string) => {
    if (!slab) return '""'
    let formula = slab.fallback === null ? '""' : String(slab.fallback)
    for (const band of [...slab.bands].reverse()) {
      const parts = [band.min !== null ? `${q}>=${band.min}` : '', band.max !== null ? `${q}<=${band.max}` : ''].filter(Boolean)
      const test = parts.length === 2 ? `AND(${parts.join(',')})` : parts[0] ?? 'TRUE'
      formula = `IF(${test},${band.rate},${formula})`
    }
    return formula
  }
  const rate = `$C$${RATE_ROW}`

  // Values already entered in the Renewal Sheet go into the workbook (rejection = total − covered).
  form.productionRows.forEach((row, index) => {
    const r = headerRow + index + 1
    const total = entered(row.productionUnit)
    const covered = entered(row.coveredUnit)
    const excelRow = sheet.addRow([
      // UTC midnight: Excel stores dates without a time zone, so a local (IST) midnight would show the day before.
      row.periodFrom ? new Date(`${row.periodFrom}T00:00:00Z`) : '',
      row.periodTo ? new Date(`${row.periodTo}T00:00:00Z`) : '',
      total ?? '',
      total !== null && covered !== null ? Math.max(0, total - covered) : '',
      { formula: `IF(C${r}="","",MAX(0,C${r}-IF(D${r}="",0,D${r})))`, result: '' },
      { formula: `IF(OR(C${r}="",${rate}=""),"",ROUND(C${r}*${rate},2))`, result: '' },
    ])
    excelRow.height = 25
    excelRow.eachCell({ includeEmpty: true }, (cell, column) => {
      cell.font = { name: 'Aptos', size: 10, color: { argb: `FF${dark}` } }
      cell.alignment = { vertical: 'middle', horizontal: column <= 2 ? 'center' : 'right', wrapText: false }
      cell.border = allBorders
      if (index % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAFAF9' } }
    })
    excelRow.getCell(1).numFmt = 'dd/mm/yyyy'
    excelRow.getCell(2).numFmt = 'dd/mm/yyyy'
    for (const column of [3, 4, 5]) excelRow.getCell(column).numFmt = qty
    excelRow.getCell(6).numFmt = rupees
    // Stock-marking break rows take quantities like any other period (owner, 14 Nov 2026).
    for (const column of [3, 4]) {
      const cell = excelRow.getCell(column)
      cell.protection = { locked: false }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } }
      cell.dataValidation = {
        type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0],
        showErrorMessage: true, errorTitle: 'Invalid quantity', error: 'Enter zero or a positive quantity.',
      }
    }
    excelRow.getCell(4).dataValidation = {
      type: 'decimal', operator: 'lessThanOrEqual', formulae: [`C${excelRow.number}`], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Rejection exceeds production', error: 'Rejection must be equal to or less than Total Production.',
    }
    for (const column of [5, 6]) {
      excelRow.getCell(column).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } }
      excelRow.getCell(column).font = { name: 'Aptos', size: 10, italic: true, color: { argb: 'FF44403C' } }
    }
  })
  // Total row under the periods (Import skips it).
  const firstDataRow = headerRow + 1
  const lastDataRow = headerRow + form.productionRows.length
  const totalRow = sheet.getRow(lastDataRow + 1)
  sheet.mergeCells(`A${totalRow.number}:B${totalRow.number}`)
  totalRow.getCell(1).value = 'Total'
  for (const column of [3, 4, 5, 6]) {
    const letter = String.fromCharCode(64 + column)
    totalRow.getCell(column).value = { formula: `SUM(${letter}${firstDataRow}:${letter}${lastDataRow})`, result: 0 }
    totalRow.getCell(column).numFmt = column <= 5 ? qty : rupees
  }
  totalRow.height = 27
  for (let column = 1; column <= 6; column += 1) {
    const cell = totalRow.getCell(column)
    cell.font = { name: 'Aptos', size: 11, bold: true, color: { argb: `FF${dark}` } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }
    cell.alignment = { vertical: 'middle', horizontal: column <= 2 ? 'center' : 'right' }
    cell.border = { top: { style: 'medium', color: { argb: `FF${amber}` } }, left: border, bottom: { style: 'medium', color: { argb: `FF${amber}` } }, right: border }
  }

  // Fee payable, as the Renewal Sheet works it out: the higher of the calculated and the minimum marking fee, plus
  // the application, licence and late fees and GST.
  const fee = renewalMarkingFeeSummary([], form)
  const money2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  let summaryRow = totalRow.number + 2
  sheet.mergeCells(`A${summaryRow}:${LAST}${summaryRow}`)
  sheet.getCell(`A${summaryRow}`).value = 'MARKING FEE CALCULATION'
  sheet.getCell(`A${summaryRow}`).font = { name: 'Aptos', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
  sheet.getCell(`A${summaryRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${dark}` } }
  sheet.getCell(`A${summaryRow}`).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 }
  sheet.getRow(summaryRow).height = 24
  const at: Record<string, string> = {}
  const line = (keyName: string, label: string, value: number | { formula: string }, opts: { bold?: boolean; grand?: boolean } = {}) => {
    summaryRow += 1
    sheet.mergeCells(`A${summaryRow}:D${summaryRow}`)
    sheet.mergeCells(`E${summaryRow}:${LAST}${summaryRow}`)
    const labelCell = sheet.getCell(`A${summaryRow}`)
    const valueCell = sheet.getCell(`E${summaryRow}`)
    labelCell.value = label
    valueCell.value = typeof value === 'number' ? value : { formula: value.formula, result: 0 }
    valueCell.numFmt = '₹ #,##0.00'
    const fill = opts.grand ? 'FFFEF3C7' : opts.bold ? 'FFF5F5F4' : 'FFFFFFFF'
    for (let column = 1; column <= 6; column += 1) {
      const cell = sheet.getCell(summaryRow, column)
      cell.border = allBorders
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }
    }
    labelCell.font = { name: 'Aptos', size: opts.grand ? 11 : 10, bold: opts.bold || opts.grand, color: { argb: `FF${dark}` } }
    labelCell.alignment = { vertical: 'middle', wrapText: true, indent: 1 }
    valueCell.font = { name: 'Aptos', size: opts.grand ? 12 : 10, bold: opts.bold || opts.grand, color: { argb: opts.grand ? 'FF92400E' : `FF${dark}` } }
    valueCell.alignment = { vertical: 'middle', horizontal: 'right' }
    sheet.getRow(summaryRow).height = opts.grand ? 26 : 22
    at[keyName] = `E${summaryRow}`
  }
  // Each period's covered production × its slab rate, summed here now that the sheet has no Marking Fee column.
  const periodFees = form.productionRows.map((_, index) => {
    const e = `E${firstDataRow + index}`
    return `IF(${e}="",0,ROUND(${e}*N(${slabFormula(e)}),2))`
  })
  line('calculated', '1. Calculated Marking Fee — Σ (each period\'s covered production × IS Code slab rate)', { formula: periodFees.length ? periodFees.join('+') : '0' })
  const minimumLabel = !fee.scale
    ? '2. Minimum Marking Fee — firm scale not set in Client Master, minimum not applied'
    : fee.minimumPerYear === null
      ? `2. Minimum Marking Fee — no ${fee.scale} scale minimum in IS Code Master, not applied`
      : `2. Minimum Marking Fee — ${fee.scale} scale: ₹ ${money2.format(fee.minimumPerYear)} per year${fee.years > 1 ? ` × ${fee.years} years` : ''}`
  line('minimum', minimumLabel, fee.minimumTotal)
  line('payable', '3. Marking Fee Payable — the higher of 1 and 2', { formula: `MAX(${at.calculated},${at.minimum})` }, { bold: true })
  line('application', 'Renewal Application Fee', fee.applicationFee)
  line('licence', `Annual Licence Fee${fee.years > 1 ? ` (₹ ${money2.format(fee.licenceFee / fee.years)} × ${fee.years} years)` : ''}`, fee.licenceFee)
  if (fee.lateFee) line('late', 'Late Fee (Deferred Renewal)', fee.lateFee)
  const parts = ['payable', 'application', 'licence', ...(fee.lateFee ? ['late'] : [])].map((k) => at[k])
  line('subtotal', 'Subtotal', { formula: `SUM(${parts.join(',')})` }, { bold: true })
  line('gst', `GST @ ${fee.gstRate}%`, { formula: `ROUND(${at.subtotal}*${fee.gstRate},0)/100` })
  line('total', 'Total Fee Payable (incl. GST)', { formula: `${at.subtotal}+${at.gst}` }, { grand: true })

  sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: lastDataRow, column: 6 } }
  sheet.pageSetup.printArea = `A1:${LAST}${summaryRow}`
  sheet.pageSetup.printTitlesRow = '14:14'
  await sheet.protect('QE-Renewal-Client-Input', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatCells: false,
    formatColumns: false,
    formatRows: false,
    insertColumns: false,
    insertRows: false,
    deleteColumns: false,
    deleteRows: false,
    sort: false,
    autoFilter: true,
  })

  const buffer = await workbook.xlsx.writeBuffer()
  return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export async function createRenewalClientWorkbookFile(form: BisRenewalForm): Promise<File> {
  const blob = await createRenewalClientWorkbook(form)
  return new File([blob], renewalWorkbookFilename(form), { type: blob.type })
}

export async function downloadRenewalClientWorkbook(form: BisRenewalForm): Promise<void> {
  const blob = await createRenewalClientWorkbook(form)
  downloadWorkbookBlob(blob, renewalWorkbookFilename(form))
}

export async function resolveClientWhatsAppNumber(clientId: string): Promise<string> {
  const { data, error } = await supabase.from('clients').select('mobile,country_code').eq('id', clientId).maybeSingle()
  if (error) throw new Error('Could not read the client mobile number from Client Master.')
  const mobile = String((data as { mobile?: string | null } | null)?.mobile ?? '').trim()
  if (!mobile) throw new Error('Client mobile number is missing. Update it in Client Master or enter another number.')
  return normalizeWhatsAppNumber(`${String((data as { country_code?: string | null } | null)?.country_code ?? '+91')} ${mobile}`)
}

export function normalizeWhatsAppNumber(value: string): string {
  const digits = value.replace(/\D/g, '')
  const normalized = digits.length === 10 ? `91${digits}` : digits
  if (normalized.length < 10 || normalized.length > 15) {
    throw new Error('Enter a valid WhatsApp number with country code, for example +91 9876543210.')
  }
  return normalized
}

export async function emailRenewalWorkbookToClient(form: BisRenewalForm, recipient?: string): Promise<string> {
  const email = recipient?.trim() || await resolveClientEmail(form.clientId)
  if (!email) throw new Error('Client email is missing. Update the email in Client Master before sending the workbook.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid client email address.')
  const blob = await createRenewalClientWorkbook(form)
  const attachment = await blobToBase64(blob)
  const clientName = form.clientLabel || 'Client'
  const subject = `BIS renewal production sheet — ${form.cmLDigits || form.isCodeLabel}`
  await sendAppEmail({
    to: email,
    subject,
    html: `<p>Dear ${escapeHtml(clientName)},</p><p>Please find attached the blank BIS renewal production sheet. Complete the highlighted fields, keep the period and reference fields unchanged, and return the same workbook.</p><p>Regards,<br/>Quality Engineering</p>`,
    text: `Dear ${clientName},\n\nPlease find attached the blank BIS renewal production sheet. Complete the highlighted fields, keep the period and reference fields unchanged, and return the same workbook.\n\nRegards,\nQuality Engineering`,
    attachments: [{ filename: renewalWorkbookFilename(form), content: attachment, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
  })
  return email
}

export async function emailRenewalReportsToClient(
  form: BisRenewalForm,
  kinds: RenewalReportKind[],
  recipient?: string,
): Promise<string> {
  const email = recipient?.trim() || await resolveClientEmail(form.clientId)
  if (!email) throw new Error('Client email is missing. Update the email in Client Master before sending the report.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid client email address.')
  const files = await createRenewalReportFiles(form, kinds)
  const attachments = await Promise.all(files.map(async (file) => ({
    filename: file.name, content: await blobToBase64(file), contentType: 'application/pdf',
  })))
  const clientName = form.clientLabel || 'Client'
  const period = `${form.renewalPeriodFrom ? formatDisplayDate(form.renewalPeriodFrom) : 'the selected'} to ${form.renewalPeriodTo ? formatDisplayDate(form.renewalPeriodTo) : 'selected period'}`
  const what = kinds.length > 1
    ? 'the BIS license renewal production reports (full calculation report, and production-only statement with covering letter for the CA)'
    : kinds[0] === 'production'
      ? 'the BIS license renewal production statement with a covering letter for the CA'
      : 'the calculated BIS license renewal production report'
  const subject = `BIS renewal production ${kinds.length > 1 ? 'reports' : 'report'} — ${form.cmLDigits || form.isCodeLabel}`
  await sendAppEmail({
    to: email,
    subject,
    html: `<p>Dear ${escapeHtml(clientName)},</p><p>Please find attached ${escapeHtml(what)} for ${escapeHtml(period)}.</p><p>Please review the period-wise production and arrange CA attestation if the details are verified.</p><p>Regards,<br/>Quality Engineering</p>`,
    text: `Dear ${clientName},\n\nPlease find attached ${what} for ${period}. Please review the period-wise production and arrange CA attestation if the details are verified.\n\nRegards,\nQuality Engineering`,
    attachments,
  })
  return email
}

export async function importRenewalClientWorkbook(
  file: File,
  form: BisRenewalForm,
): Promise<{ basicUnitRate: string; productionRows: RenewalProductionRow[] }> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const sheet = workbook.Sheets[SHEET_NAME] ?? workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet) throw new Error('The selected workbook has no worksheet.')
  // Shown text (labels, headings) and the values themselves (date day numbers, full-precision quantities), row by row.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false, dateNF: 'dd/mm/yyyy', blankrows: true })
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true, blankrows: true })
  const headerIndex = matrix.findIndex((row) => {
    const values = row.map(normalize)
    return values.includes('periodstart') && values.includes('periodend')
      && values.some((value) => value.startsWith('totalproduction'))
      && values.some((value) => value.startsWith('coveredproduction'))
  })
  if (headerIndex < 0) throw new Error('This does not look like the BIS renewal production template. Please use the downloaded workbook.')

  const headers = matrix[headerIndex].map(normalize)
  const indexes = {
    start: headers.indexOf('periodstart'),
    end: headers.indexOf('periodend'),
    type: headers.indexOf('periodtype'),
    total: headers.findIndex((value) => value.startsWith('totalproduction')),
    rejection: headers.findIndex((value) => value.startsWith('rejection')),
    covered: headers.findIndex((value) => value.startsWith('coveredproduction')),
  }
  const basicUnitRateIndex = matrix.findIndex((row) => normalize(row[0]).startsWith('basicunitrate'))
  if (basicUnitRateIndex < 0) throw new Error('Basic Unit Rate field is missing. Please use the downloaded renewal workbook.')
  // Merged label/value cells may leave blank columns in the parsed row. Read the first populated cell after the label.
  const rateColumn = matrix[basicUnitRateIndex].findIndex((value, i) => i > 0 && String(value ?? '').trim() !== '')
  const importedRate = rateColumn < 0 ? null : cellAmount(rawMatrix[basicUnitRateIndex]?.[rateColumn], matrix[basicUnitRateIndex][rateColumn])
  if (importedRate === null) throw new Error('Enter the Basic Unit Rate in the client workbook before importing it.')

  const existingByDates = new Map(form.productionRows.map((row) => [`${row.periodFrom}|${row.periodTo}`, row]))
  const dataRows = matrix
    .map((source, i) => ({ source, raw: rawMatrix[i] ?? [] }))
    .slice(headerIndex + 1)
    // The Total row under the periods is only for display.
    .filter(({ source }) => normalize(source[indexes.start]) !== 'total')
    .map(({ source, raw }) => ({
      source,
      raw,
      periodFrom: cellDateToIso(raw[indexes.start], source[indexes.start]),
      periodTo: cellDateToIso(raw[indexes.end], source[indexes.end]),
    }))
    .filter((row) => row.periodFrom || row.periodTo)
  // Sheets downloaded before the UTC date fix show every date one day early (21/07 as 20/07). When every
  // row matches this renewal only after moving it one day on, read them that way.
  const nextDay = (iso: string) => (iso ? new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : '')
  const shifted = dataRows.length > 0
    && dataRows.some((row) => !existingByDates.has(`${row.periodFrom}|${row.periodTo}`))
    && dataRows.every((row) => existingByDates.has(`${nextDay(row.periodFrom)}|${nextDay(row.periodTo)}`))
  const updated = new Map<string, RenewalProductionRow>()
  for (const row of dataRows) {
    const { source, raw } = row
    const periodFrom = shifted ? nextDay(row.periodFrom) : row.periodFrom
    const periodTo = shifted ? nextDay(row.periodTo) : row.periodTo
    const key = `${periodFrom}|${periodTo}`
    const original = existingByDates.get(key)
    if (!original) {
      throw new Error(`The workbook period ${formatDisplayDate(periodFrom) || '—'} to ${formatDisplayDate(periodTo) || '—'} does not match the periods in this Renewal Sheet. If you split periods or changed the dates after downloading, download a fresh Blank Sheet and enter the data again.`)
    }
    if (updated.has(key)) throw new Error(`Duplicate period found in workbook: ${periodFrom} to ${periodTo}.`)
    const total = cellAmount(raw[indexes.total], source[indexes.total])
    const rejection = indexes.rejection >= 0 ? cellAmount(raw[indexes.rejection], source[indexes.rejection]) : null
    const legacyCovered = indexes.rejection < 0 ? cellAmount(raw[indexes.covered], source[indexes.covered]) : null
    if (indexes.rejection >= 0 && rejection !== null && total === null) {
      throw new Error(`Enter Total Production before Rejection for ${periodFrom} to ${periodTo}.`)
    }
    if (indexes.rejection >= 0 && total !== null && rejection !== null && rejection > total) {
      throw new Error(`Rejection cannot exceed Total Production for ${periodFrom} to ${periodTo}.`)
    }
    const covered = indexes.rejection >= 0 && total !== null
      ? Math.max(0, total - (rejection ?? 0))
      : legacyCovered
    updated.set(key, {
      ...original,
      productionUnit: total === null ? '' : String(total),
      coveredUnit: covered === null ? '' : String(covered),
    })
  }
  if (!updated.size) throw new Error('No production rows were found beneath the template headings.')
  return {
    basicUnitRate: String(importedRate),
    productionRows: form.productionRows.map((row) => updated.get(`${row.periodFrom}|${row.periodTo}`) ?? row),
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

export async function createRenewalCalculationPdf(form: BisRenewalForm): Promise<Blob> {
  const rows = form.productionRows.map((row) => calculateRenewalProductionRow(row, form.basicUnitRate, form.slabRates))
  const currency = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const quantity = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })
  const unit = form.unitOfIs || 'unit'
  const total = (field: 'productionUnit' | 'productionValue' | 'coveredUnit' | 'coveredValue' | 'markingFee') =>
    // entered() strips Indian grouping: parseFloat('1,25,000') is 1.
    rows.reduce((sum, row) => sum + (entered(row[field]) ?? 0), 0)
  const totalProduction = total('productionUnit')
  const totalProductionValue = total('productionValue')
  const totalCovered = total('coveredUnit')
  const totalCoveredValue = total('coveredValue')
  const totalMarkingFee = total('markingFee')
  const fee = renewalMarkingFeeSummary(rows, form)
  const minimumLine = !fee.scale
    ? 'Firm scale not set in Client Master — minimum not applied'
    : fee.minimumPerYear === null
      ? `No ${fee.scale} scale minimum in IS Code Master — minimum not applied`
      : `${fee.scale} scale (IS Code Master): ₹ ${currency.format(fee.minimumPerYear)} per year${fee.years > 1 ? ` × ${fee.years} years` : ''} = ₹ ${currency.format(fee.minimumTotal)}`
  const coveredPercent = totalProduction > 0 ? (totalCovered / totalProduction) * 100 : 0
  const feeEquation = rows.filter((row) => (entered(row.coveredUnit) ?? 0) > 0).map((row) => {
    const slab = renewalSlabForQuantity(row.coveredUnit, form.slabRates)
    return slab
      ? `${quantity.format(entered(row.coveredUnit) ?? 0)} × ${currency.format(entered(slab.rate) ?? 0)}`
      : 'No matching slab'
  }).join(' + ')
  const tableRows = rows.map((row) => {
    const values = [
      formatDisplayDate(row.periodFrom), formatDisplayDate(row.periodTo),
      `${row.productionUnit || '—'} ${unit}`, `₹ ${currency.format(entered(row.productionValue) ?? 0)}`,
      `${row.coveredUnit || '—'} ${unit}`, `₹ ${currency.format(entered(row.coveredValue) ?? 0)}`,
      row.coveredPercent ? `${row.coveredPercent}%` : '—', `₹ ${currency.format(entered(row.markingFee) ?? 0)}`,
    ]
    return `<tr>${values.map((value) => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`
  }).join('')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>BIS License Renewal Production Report</title><style>
    @page{size:A4 portrait;margin:10mm 10mm 14mm;@bottom-right{content:"Page " counter(page) " of " counter(pages);font:8pt Arial,"Liberation Sans",sans-serif;color:#44403c}}*{box-sizing:border-box}html,body{margin:0}body{font:10pt Arial,"Liberation Sans",sans-serif;color:#1c1917}h1{font-size:15pt;margin:0}.header{border-bottom:2px solid #b45309;padding:0 0 6px;margin-bottom:8px}.subtitle{font-size:10pt;font-weight:bold;margin-top:2px}.meta{display:grid;grid-template-columns:repeat(3,1fr);gap:4px 12px;margin-top:6px}.meta div{min-width:0}.label{display:block;color:#57534e;font-size:8pt;text-transform:uppercase;letter-spacing:.04em}.value{font-weight:bold;font-size:9.5pt;overflow-wrap:anywhere}.table-wrap{margin-top:6px}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9pt}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}th{background:#f0f0f0;color:#000;font-size:9pt;font-weight:bold;line-height:1.25;text-align:center;padding:4px 3px;border:1px solid #57534e;-webkit-print-color-adjust:exact;print-color-adjust:exact}td{padding:3px 4px;border:1px solid #a8a29e;text-align:right;white-space:nowrap;line-height:1.3}td:nth-child(1),td:nth-child(2){text-align:center}tbody tr:nth-child(even){background:#fafaf9}.total-row{background:#f5f5f4;font-weight:bold}.total-row td{border-top:2px solid #57534e}.calculation{margin-top:10px;break-inside:avoid-page;page-break-inside:avoid}.calculation h2{font-size:11pt;margin:0 0 5px;padding-bottom:3px;border-bottom:1px solid #a8a29e}.calc-grid{display:grid;grid-template-columns:1fr 46%;gap:8px;align-items:start}.fee-line{margin:0 0 4px;border:1px solid #d6d3d1;border-left:3px solid #d97706;background:#fffbeb;padding:4px 6px;font-size:9pt;line-height:1.35;overflow-wrap:anywhere}.fee-table{width:100%;margin:0;table-layout:auto;font-size:9pt}.fee-table td{border:1px solid #d6d3d1;padding:3px 6px;text-align:right;white-space:normal}.fee-table td:first-child{text-align:left}.fee-table td:last-child{white-space:nowrap}.fee-table .sub td{font-weight:bold;border-top:2px solid #a8a29e}.fee-table .grand td{font-weight:bold;font-size:10pt;background:#fef3c7;border-top:2px solid #57534e}
  </style></head><body><header class="header"><h1>BIS License Renewal — Production Statement</h1><div class="subtitle">Client Production and Marking Fee Summary</div><div class="meta">
    <div><span class="label">Firm Name</span><span class="value">${escapeHtml(form.clientLabel || '—')}</span></div><div><span class="label">Address</span><span class="value">${escapeHtml(form.clientAddress || '—')}</span></div><div><span class="label">Email ID</span><span class="value">${escapeHtml(form.clientEmail || '—')}</span></div>
    <div><span class="label">CM/L Number</span><span class="value">${escapeHtml(form.cmLDigits ? `CM/L-${form.cmLDigits}` : '—')}</span></div><div><span class="label">Renewal Due / Valid Till</span><span class="value">${escapeHtml(form.renewalDue ? formatDisplayDate(form.renewalDue) : '—')} / ${escapeHtml(form.licenceValidity ? formatDisplayDate(form.licenceValidity) : '—')}</span></div><div><span class="label">Production Period</span><span class="value">${escapeHtml(formatDisplayDate(form.renewalPeriodFrom))} to ${escapeHtml(formatDisplayDate(form.renewalPeriodTo))}</span></div>
  </div></header><div class="table-wrap"><table><colgroup><col style="width:10%"><col style="width:10%"><col style="width:11%"><col style="width:17%"><col style="width:11%"><col style="width:17%"><col style="width:10%"><col style="width:14%"></colgroup><thead><tr><th>Period Start</th><th>Period End</th><th>Total Production (${escapeHtml(unit)})</th><th>Value (₹)</th><th>Covered Production (${escapeHtml(unit)})</th><th>Value (₹)</th><th>Covered Qty (%)</th><th>Marking Fee (₹)</th></tr></thead><tbody>${tableRows}<tr class="total-row"><td colspan="2">Total</td><td>${quantity.format(totalProduction)} ${escapeHtml(unit)}</td><td>₹ ${currency.format(totalProductionValue)}</td><td>${quantity.format(totalCovered)} ${escapeHtml(unit)}</td><td>₹ ${currency.format(totalCoveredValue)}</td><td>${totalProduction > 0 ? `${coveredPercent.toFixed(2)}%` : '—'}</td><td>₹ ${currency.format(totalMarkingFee)}</td></tr></tbody></table></div>
  <section class="calculation"><h2>Marking Fee Calculation</h2><div class="calc-grid"><div><p class="fee-line">1. Calculated fee — Σ (period covered production × applicable IS Code slab rate): ${escapeHtml(feeEquation || 'No covered production entered')} = <strong>₹ ${currency.format(totalMarkingFee)}</strong></p><p class="fee-line">2. Minimum marking fee — ${escapeHtml(minimumLine)}</p><p class="fee-line">3. Marking fee payable = higher of the two: max(₹ ${currency.format(fee.calculated)}, ₹ ${currency.format(fee.minimumTotal)}) = <strong>₹ ${currency.format(fee.payable)}</strong>${fee.basis === 'minimum' ? ' (minimum marking fee applies)' : ''}</p></div><table class="fee-table"><tbody><tr><td>Marking Fee Payable${fee.basis === 'minimum' ? ' (minimum)' : ''}</td><td>₹ ${currency.format(fee.payable)}</td></tr><tr><td>Renewal Application Fee</td><td>₹ ${currency.format(fee.applicationFee)}</td></tr><tr><td>Annual Licence Fee${fee.years > 1 ? ` (₹ 1,000.00 × ${fee.years} years)` : ''}</td><td>₹ ${currency.format(fee.licenceFee)}</td></tr>${fee.lateFee ? `<tr><td>Late Fee (Deferred Renewal)</td><td>₹ ${currency.format(fee.lateFee)}</td></tr>` : ''}<tr class="sub"><td>Subtotal</td><td>₹ ${currency.format(fee.subtotal)}</td></tr><tr><td>GST @ ${fee.gstRate}% (₹ ${currency.format(fee.subtotal)} × ${fee.gstRate}%)</td><td>₹ ${currency.format(fee.gst)}</td></tr><tr class="grand"><td>Total Fee Payable (incl. GST)</td><td>₹ ${currency.format(fee.total)}</td></tr></tbody></table></div></section></body></html>`
  return renderPdfViaPlaywright({
    html,
    filename: renewalCalculationPdfFilename(form),
    format: 'a4',
    landscape: false,
    margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' },
  })
}

/** Covering letter to the CA, then Production, Rejection and Balance Quantity per period, with a space to attest. */
export async function createRenewalProductionPdf(form: BisRenewalForm): Promise<Blob> {
  const quantity = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 })
  const unit = form.unitOfIs || 'unit'
  const standardTitle = await standardTitleOf(form)
  const today = new Date()
  const todayText = formatDisplayDate(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`)
  const firm = form.clientLabel || '—'
  const licence = form.cmLDigits ? `CM/L-${form.cmLDigits}` : '—'
  const isCode = [form.isCodeLabel, standardTitle].filter(Boolean).join(' — ') || '—'
  const period = `${formatDisplayDate(form.renewalPeriodFrom) || '—'} to ${formatDisplayDate(form.renewalPeriodTo) || '—'}`
  const amount = (value: string) => entered(value)
  let totalProduction = 0
  let totalRejection = 0
  let totalBalance = 0
  const tableRows = form.productionRows.map((row, index) => {
    const production = amount(row.productionUnit)
    const balance = amount(row.coveredUnit) ?? production
    const rejection = production === null ? null : Math.max(0, production - (balance ?? production))
    totalProduction += production ?? 0
    totalRejection += rejection ?? 0
    totalBalance += balance ?? 0
    const show = (value: number | null) => (value === null ? '—' : quantity.format(value))
    const cells = [String(index + 1), formatDisplayDate(row.periodFrom), formatDisplayDate(row.periodTo), show(production), show(rejection), show(balance)]
    return `<tr>${cells.map((value) => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`
  }).join('')
  const meta = (label: string, value: string) => `<div><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>BIS License Renewal — Production Statement for CA Attestation</title><style>
    @page{size:A4 portrait;margin:14mm 14mm 16mm}*{box-sizing:border-box}html,body{margin:0}body{font:10.5pt Arial,"Liberation Sans",sans-serif;color:#1c1917;line-height:1.45}
    .letter{page-break-after:always;break-after:page}.letter p{margin:0 0 9px}.right{text-align:right}.subject{font-weight:bold;margin:14px 0 12px}.sign{margin-top:46px}
    h1{font-size:14pt;margin:0;text-align:center}.sub{text-align:center;font-weight:bold;margin:3px 0 10px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:5px 16px;border:1px solid #a8a29e;padding:7px 9px;margin-bottom:10px}
    .label{display:block;color:#57534e;font-size:8pt;text-transform:uppercase;letter-spacing:.04em}.value{font-weight:bold;font-size:9.5pt;overflow-wrap:anywhere}
    table{width:100%;border-collapse:collapse;font-size:10pt}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}
    th{background:#f0f0f0;font-weight:bold;text-align:center;padding:5px 4px;border:1px solid #57534e;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    td{padding:4px 6px;border:1px solid #a8a29e;text-align:right;white-space:nowrap}td:nth-child(-n+3){text-align:center}
    .total td{font-weight:bold;background:#f5f5f4;border-top:2px solid #57534e}
    .attest{margin-top:16px;border:1px solid #57534e;padding:10px 12px;break-inside:avoid;page-break-inside:avoid}.attest h2{font-size:11pt;margin:0 0 6px}
    .fields{display:grid;grid-template-columns:1fr 1fr;gap:16px 24px;margin-top:22px}.field{border-top:1px solid #57534e;padding-top:3px;font-size:9pt;color:#44403c}
  </style></head><body>
  <section class="letter">
    <p class="right">Date: ${escapeHtml(todayText)}</p>
    <p>To,<br/>The Chartered Accountant</p>
    <p class="subject">Subject: Request for attestation of production details for renewal of BIS licence ${escapeHtml(licence)}</p>
    <p>Dear Sir / Madam,</p>
    <p>We, <strong>${escapeHtml(firm)}</strong>${form.clientAddress ? `, ${escapeHtml(form.clientAddress)}` : ''}, hold BIS licence <strong>${escapeHtml(licence)}</strong> for <strong>${escapeHtml(isCode)}</strong>.</p>
    <p>For the renewal of this licence, the Bureau of Indian Standards requires the production details for the period <strong>${escapeHtml(period)}</strong>, attested by a Chartered Accountant.</p>
    <p>The period-wise Total Production, Rejection and Balance Quantity (${escapeHtml(unit)}) are given in the enclosed statement. We request you to verify them from our books of accounts, stock and production records, and to attest the statement with your signature, seal, membership number and UDIN.</p>
    <p>We confirm that the records will be made available to you for verification.</p>
    <p>Thanking you,</p>
    <p class="sign">For <strong>${escapeHtml(firm)}</strong><br/><br/><br/>Authorised Signatory<br/>Name &amp; Designation:</p>
    <p>Enclosure: Production statement for the period ${escapeHtml(period)}</p>
  </section>
  <section>
    <h1>Production Statement</h1><div class="sub">For CA attestation — BIS licence renewal</div>
    <div class="meta">${meta('Firm Name', firm)}${meta('CM/L Number', licence)}${meta('IS Code', isCode)}${meta('Production Period', period)}</div>
    <table><colgroup><col style="width:8%"><col style="width:17%"><col style="width:17%"><col style="width:20%"><col style="width:18%"><col style="width:20%"></colgroup>
      <thead><tr><th>S. No.</th><th>Period From</th><th>Period To</th><th>Total Production (${escapeHtml(unit)})</th><th>Rejection (${escapeHtml(unit)})</th><th>Balance Quantity (${escapeHtml(unit)})</th></tr></thead>
      <tbody>${tableRows}<tr class="total"><td colspan="3">Total</td><td>${quantity.format(totalProduction)}</td><td>${quantity.format(totalRejection)}</td><td>${quantity.format(totalBalance)}</td></tr></tbody></table>
    <div class="attest"><h2>Certificate</h2>
      <p style="margin:0">We have verified the above production details of <strong>${escapeHtml(firm)}</strong> for the period ${escapeHtml(period)} from the books of accounts, stock and production records produced before us, and certify that they are true and correct.</p>
      <div class="fields"><div class="field">Signature &amp; Seal of Chartered Accountant</div><div class="field">Name of CA / CA Firm</div><div class="field">Membership No. / FRN</div><div class="field">UDIN</div><div class="field">Place</div><div class="field">Date</div></div>
    </div>
  </section></body></html>`
  return renderPdfViaPlaywright({
    html,
    filename: renewalProductionPdfFilename(form),
    format: 'a4',
    landscape: false,
    margin: { top: '14mm', right: '14mm', bottom: '14mm', left: '14mm' },
  })
}

async function createRenewalReportFile(form: BisRenewalForm, kind: RenewalReportKind): Promise<File> {
  if (kind === 'full' && !entered(form.basicUnitRate)) {
    throw new Error('Enter the Basic Unit Rate for the Full Calculation Report, or choose Production Only (for CA).')
  }
  const blob = kind === 'production' ? await createRenewalProductionPdf(form) : await createRenewalCalculationPdf(form)
  return new File([blob], renewalReportFilename(form, kind), { type: 'application/pdf' })
}

export async function createRenewalReportFiles(form: BisRenewalForm, kinds: RenewalReportKind[]): Promise<File[]> {
  const files: File[] = []
  for (const kind of kinds) files.push(await createRenewalReportFile(form, kind))
  return files
}

export async function downloadRenewalReports(form: BisRenewalForm, kinds: RenewalReportKind[]): Promise<void> {
  for (const file of await createRenewalReportFiles(form, kinds)) triggerPdfDownload(file, file.name)
}
