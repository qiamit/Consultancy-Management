import type { BookDocumentKind } from '@/features/settings/lab-settings/documentTemplateTypes'
import { gstStateLabel } from '@/lib/indiaGstStates'
import { DEFAULT_CONSULTANCY_GST } from './financeRules'
import {
  chargesGstPercent,
  computeLineTaxBreakdowns,
  computeQuotationTotals,
  formatDate,
  gstSplitForTaxable,
  type QuotationForm,
  type QuotationLineForm,
  type QuotationRow,
} from '../quotation/types'

/**
 * What every print layout (classic and the designs) must agree on: the GST rate of each line, how the
 * tax rows are named, and the GST particulars a tax document names (place of supply, the invoice a
 * note is raised against). Kept in one place so two layouts of the same document cannot differ.
 */

type SavedLine = NonNullable<QuotationRow['line_items']>[number]

function lineForm(l: SavedLine, gstPercent: string): QuotationLineForm {
  return {
    key: String(l.id ?? ''),
    description: String(l.description ?? ''),
    details: String(l.details ?? ''),
    make: String(l.make ?? ''),
    hsnSac: String(l.hsn_sac ?? ''),
    itemCode: '',
    quantity: String(l.quantity ?? 0),
    unit: String(l.unit ?? ''),
    rate: String(l.rate ?? 0),
    discountPercent: String(l.discount_percent ?? 0),
    gstPercent,
    lineRemarks: '',
    deliveryPeriod: '',
  }
}

/** The saved document as a form the totals can be worked out from. */
export function printForm(row: QuotationRow, lines: QuotationLineForm[]): QuotationForm {
  return {
    lines,
    discountAmount: String(row.discount_amount ?? 0),
    discountPercent: String(row.discount_percent ?? 0),
    transportationCharges: String(row.transportation_charges ?? 0),
    packagingCharges: String(row.packaging_charges ?? 0),
    chargesGst: row.charges_gst === true,
    gstPercent: String(DEFAULT_CONSULTANCY_GST),
  } as QuotationForm
}

/**
 * The lines of a saved document with the GST rate each was charged at.
 *
 * A stored rate is printed as stored, 0% included (a nil-rated line, or a purchase order, which
 * carries no GST). Old documents were saved with 0 where the rate had simply not been entered and
 * their totals were made at 18%; those are recognised by the saved grand total, which the print must
 * always agree with. Money documents (receipt, payment, refund) have no GST on lines.
 */
export function printLineForms(row: QuotationRow, isMoney: boolean): QuotationLineForm[] {
  const source = row.line_items ?? []
  if (isMoney) return source.map((l) => lineForm(l, '0'))
  const stored = (l: SavedLine) => {
    const rate = Number(l.gst_percent ?? 0)
    return Number.isFinite(rate) && rate > 0 ? rate : 0
  }
  const asStored = source.map((l) => lineForm(l, String(stored(l))))
  if (source.every((l) => stored(l) > 0)) return asStored
  const legacy = source.map((l) => lineForm(l, String(stored(l) > 0 ? stored(l) : DEFAULT_CONSULTANCY_GST)))
  const saved = Number(row.grand_total)
  if (!Number.isFinite(saved) || saved <= 0) return asStored
  const gap = (lines: QuotationLineForm[]) => Math.abs(computeQuotationTotals(printForm(row, lines)).grandTotal - saved)
  return gap(legacy) < gap(asStored) - 0.005 ? legacy : asStored
}

export type TaxRateRow = { label: string; value: number }

const percentText = (value: number) => String(Math.round(value * 100) / 100)

/**
 * CGST / SGST / IGST rows, one set for each GST rate on the document, each naming its rate
 * ("CGST @ 9%"). Lines and taxed charges are grouped by their rate; the rows add up to the totals.
 */
export function taxRateRows(
  form: QuotationForm,
  mode: 'intra' | 'inter',
  show: { cgst: boolean; sgst: boolean; igst: boolean },
): TaxRateRow[] {
  const byRate = new Map<number, { cgst: number; sgst: number; igst: number }>()
  const add = (rate: number, cgst: number, sgst: number, igst: number) => {
    if (rate <= 0) return
    const at = byRate.get(rate) ?? { cgst: 0, sgst: 0, igst: 0 }
    at.cgst += cgst
    at.sgst += sgst
    at.igst += igst
    byRate.set(rate, at)
  }
  for (const split of computeLineTaxBreakdowns(form, mode)) {
    add(split.gstPercent, split.cgstAmount, split.sgstAmount, split.igstAmount)
  }
  if (form.chargesGst) {
    const totals = computeQuotationTotals(form, mode)
    const rate = chargesGstPercent(form)
    const charges = gstSplitForTaxable(totals.transportationCharges + totals.packagingCharges, rate, mode)
    add(rate, charges.cgstAmount, charges.sgstAmount, charges.igstAmount)
  }
  const round2 = (value: number) => Math.round(value * 100) / 100
  const rows: TaxRateRow[] = []
  for (const rate of [...byRate.keys()].sort((a, b) => a - b)) {
    const at = byRate.get(rate)!
    if (show.cgst && at.cgst > 0) rows.push({ label: `CGST @ ${percentText(rate / 2)}%`, value: round2(at.cgst) })
    if (show.sgst && at.sgst > 0) rows.push({ label: `SGST @ ${percentText(rate / 2)}%`, value: round2(at.sgst) })
    if (show.igst && at.igst > 0) rows.push({ label: `IGST @ ${percentText(rate)}%`, value: round2(at.igst) })
  }
  return rows
}

/** "Chhattisgarh (22)" for a sale document that stores its place of supply; empty otherwise. */
export function placeOfSupplyText(row: QuotationRow, kind: BookDocumentKind): string {
  if (kind !== 'invoice' && kind !== 'creditNote' && kind !== 'salesDebitNote' && kind !== 'proformaInvoice') return ''
  return gstStateLabel(row.place_of_supply)
}

/**
 * The document a note is raised against, with its date: a credit or debit note must name the
 * original invoice and its date. Null for kinds that are not raised against another document.
 */
export function againstDocument(row: QuotationRow, kind: BookDocumentKind): { label: string; value: string } | null {
  const number = String(row.reference_no ?? '').trim()
  if (!number) return null
  const label =
    kind === 'creditNote' || kind === 'salesDebitNote'
      ? 'Against Invoice'
      : kind === 'debitNote'
        ? 'Against Bill'
        : null
  if (!label) return null
  const date = row.reference_date ? formatDate(row.reference_date) : ''
  return { label, value: date ? `${number} dt. ${date}` : number }
}

/** The vendor's own invoice a purchase bill was booked from, with its date. Null when it was not entered. */
export function vendorInvoiceText(row: QuotationRow, kind: BookDocumentKind): string | null {
  if (kind !== 'purchase') return null
  const number = String(row.vendor_invoice_no ?? '').trim()
  const date = row.vendor_invoice_date ? formatDate(row.vendor_invoice_date) : ''
  if (!number) return date || null
  return date ? `${number} dt. ${date}` : number
}

/** Heading of the party block on the classic layout. */
export function partyHeading(kind: BookDocumentKind): string {
  return kind === 'purchase' || kind === 'debitNote' || kind === 'purchaseOrder' || kind === 'paymentMade'
    ? 'Vendor Details'
    : 'Client Details'
}
