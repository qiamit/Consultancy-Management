import { gstinStateCode, isValidGstin } from '@/lib/indiaValidators'
import { gstStateCodeForName, gstStateCodeInAddress, OTHER_COUNTRY_GST_CODE } from '@/lib/indiaGstStates'
import { isForeignCountry } from '@/features/masters/clients/types'
import type { QuotationForm, QuotationLineForm } from '../quotation/types'

export type GstSupplyMode = 'intra' | 'inter'

/** Same GST state is CGST + SGST. A different state is IGST. A missing or invalid GSTIN stays intra-state. */
export function gstSupplyMode(supplierGstin: string, recipientGstin: string): GstSupplyMode {
  const supplier = supplierGstin.trim()
  const recipient = recipientGstin.trim()
  if (!supplier || !recipient || !isValidGstin(supplier) || !isValidGstin(recipient)) return 'intra'
  return gstinStateCode(supplier) === gstinStateCode(recipient) ? 'intra' : 'inter'
}

export type PartyStateInput = {
  gstin?: string | null
  /** State name from the master ("Chhattisgarh"). */
  state?: string | null
  /** Country from the master: a party abroad has code 96, whatever state is filled in. */
  country?: string | null
  /** Postal address; the state named in it is the last resort. */
  address?: string | null
}

/**
 * GST state code of a party: from a valid GSTIN, else 96 for a party abroad, else the state in the
 * master, else the state named in the address. An unregistered customer in another state is still an
 * inter-state supply, so the GSTIN alone cannot decide it. Empty when nothing names a state.
 */
export function partyStateCode(party: PartyStateInput): string {
  const gstin = String(party.gstin ?? '').trim()
  if (gstin && isValidGstin(gstin)) return gstinStateCode(gstin)
  if (isForeignCountry(party.country)) return OTHER_COUNTRY_GST_CODE
  return gstStateCodeForName(party.state) || gstStateCodeInAddress(party.address)
}

/** Our own state, with the registered state name as the fallback when no GSTIN is saved. */
export function companyStateCode(companyGstin: string, companyState = ''): string {
  return partyStateCode({ gstin: companyGstin, state: companyState })
}

/** Place of supply of a sale: the one chosen on the document, else the customer's own state. */
export function resolvePlaceOfSupply(chosen: string | null | undefined, recipient: PartyStateInput): string {
  const picked = String(chosen ?? '').trim()
  return picked || partyStateCode(recipient)
}

/** CGST + SGST inside our state, IGST outside it. Stays intra-state while either state is unknown. */
export function supplyModeForStates(supplierState: string, otherState: string): GstSupplyMode {
  const a = supplierState.trim()
  const b = otherState.trim()
  if (!a || !b) return 'intra'
  return a === b ? 'intra' : 'inter'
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

/**
 * The code a line without one is given: the consultancy SAC, except for goods from the product
 * master (item code P-…), which must carry their own HSN and are never given a service code.
 */
export function defaultHsnSacForLine(itemCode: string | null | undefined): string {
  return /^P-/i.test(String(itemCode ?? '').trim()) ? '' : DEFAULT_CONSULTANCY_SAC
}

/** GST rate a new line starts with on this document kind. */
export function defaultLineGstForKind(kind: string): string {
  return chargesLineGst(kind) ? DEFAULT_CONSULTANCY_GST : '0'
}

/**
 * Sale documents that charge GST default a line with NO rate to 18% (consultancy SAC).
 * A rate that was entered stands, including 0 (a nil-rated or exempt line, or a reimbursement at cost).
 * Payment receipts stay without GST on the lines.
 */
export function linesForDocumentKind(kind: string, lines: QuotationLineForm[]): QuotationLineForm[] {
  if (chargesLineGst(kind)) {
    return lines.map((line) => {
      const typed = String(line.gstPercent ?? '').trim()
      const rate = Number(typed)
      const entered = typed !== '' && Number.isFinite(rate) && rate >= 0
      return {
        ...line,
        hsnSac: line.hsnSac.trim() || defaultHsnSacForLine(line.itemCode),
        gstPercent: entered ? line.gstPercent : DEFAULT_CONSULTANCY_GST,
      }
    })
  }
  // Purchase side: the vendor's rate on each line stands as entered.
  if (kind === 'purchase' || kind === 'debitNote' || kind === 'purchaseOrder') return lines
  if (kind === 'paymentReceipt') {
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
    kind === 'invoice' ||
    kind === 'creditNote' ||
    kind === 'purchase' ||
    kind === 'purchaseOrder' ||
    kind === 'debitNote' ||
    kind === 'salesDebitNote'
  // Receipts, payments made and refunds are money documents: their amount is typed, not built from lines.
  if (kind === 'paymentReceipt' || kind === 'paymentMade' || kind === 'refund') return form
  return {
    ...form,
    lines: linesForDocumentKind(kind, form.lines),
    gstPercent: keepsHeaderGst ? form.gstPercent : '0',
  }
}

/**
 * Is a document in the books? Same rule as the database's finance_document_booked: a cancelled document and a
 * draft are not. Money (receipts, payments, refunds) is read from the finance_booked_transactions view instead.
 */
export function isBookedDocument(status: unknown, statusLabel: unknown): boolean {
  const s = String(status ?? '')
  if (s === 'cancelled') return false
  return !(s !== 'accepted' && String(statusLabel ?? '').trim().toLowerCase() === 'draft')
}

export function tdsAmount(gross: number, percent: string): number {
  const rate = Number(percent)
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return 0
  return Math.round(gross * (rate / 100) * 100) / 100
}
