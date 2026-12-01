import { gstinStateCode, isValidGstin } from '@/lib/indiaValidators'
import type { QuotationForm, QuotationLineForm } from '../quotation/types'

export type GstSupplyMode = 'intra' | 'inter'

/** Same GST state is CGST + SGST. A different state is IGST. A missing or invalid GSTIN stays intra-state. */
export function gstSupplyMode(supplierGstin: string, recipientGstin: string): GstSupplyMode {
  const supplier = supplierGstin.trim()
  const recipient = recipientGstin.trim()
  if (!supplier || !recipient || !isValidGstin(supplier) || !isValidGstin(recipient)) return 'intra'
  return gstinStateCode(supplier) === gstinStateCode(recipient) ? 'intra' : 'inter'
}

export const DEFAULT_CONSULTANCY_SAC = '998393'
export const DEFAULT_CONSULTANCY_GST = '18'

/** Sale documents whose lines charge GST. */
export function chargesLineGst(kind: string): boolean {
  return (
    kind === 'invoice' ||
    kind === 'quotation' ||
    kind === 'proformaInvoice' ||
    kind === 'creditNote' ||
    kind === 'salesDebitNote'
  )
}

/** GST rate a new line starts with on this document kind. */
export function defaultLineGstForKind(kind: string): string {
  return chargesLineGst(kind) ? DEFAULT_CONSULTANCY_GST : '0'
}

/**
 * Sale documents that charge GST default a line with NO rate to 18% (consultancy SAC).
 * A rate that was entered stands, including 0 (a nil-rated or exempt line, or a reimbursement at cost).
 * Payment receipts and purchase orders stay without GST on the lines.
 */
export function linesForDocumentKind(kind: string, lines: QuotationLineForm[]): QuotationLineForm[] {
  if (chargesLineGst(kind)) {
    return lines.map((line) => {
      const typed = String(line.gstPercent ?? '').trim()
      const rate = Number(typed)
      const entered = typed !== '' && Number.isFinite(rate) && rate >= 0
      return {
        ...line,
        hsnSac: line.hsnSac.trim() || DEFAULT_CONSULTANCY_SAC,
        gstPercent: entered ? line.gstPercent : DEFAULT_CONSULTANCY_GST,
      }
    })
  }
  if (kind === 'purchase' || kind === 'debitNote') return lines
  if (kind === 'paymentReceipt' || kind === 'purchaseOrder') {
    return lines.map((line) => ({ ...line, gstPercent: '0' }))
  }
  return lines
}

/**
 * The form exactly as it is saved for this document kind: line GST / SAC defaults applied and the
 * header GST rate kept only where the document stores one. The screen totals, the saved totals and
 * the PDF must all be computed from this, so they cannot disagree.
 */
export function formForDocumentKind(kind: string, form: QuotationForm): QuotationForm {
  const keepsHeaderGst =
    kind === 'invoice' || kind === 'creditNote' || kind === 'purchase' || kind === 'debitNote' || kind === 'salesDebitNote'
  // Receipts, payments made and refunds are money documents: their amount is typed, not built from lines.
  if (kind === 'paymentReceipt' || kind === 'paymentMade' || kind === 'refund') return form
  return {
    ...form,
    lines: linesForDocumentKind(kind, form.lines),
    gstPercent: keepsHeaderGst ? form.gstPercent : '0',
  }
}

export function tdsAmount(gross: number, percent: string): number {
  const rate = Number(percent)
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return 0
  return Math.round(gross * (rate / 100) * 100) / 100
}
