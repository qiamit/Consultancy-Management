/** Finance Management · Sale · Quotation types */
import { addDaysIso, todayLocalIso } from '@/lib/localDate'

export type QuotationStatus =
  | 'Draft'
  | 'Sent'
  | 'Finalized'
  | 'Proforma'
  | 'Invoice'
  | 'CreditNote'
  | 'Payment'
  /** Legacy values still readable from older rows */
  | 'Accepted'
  | 'Rejected'
  | 'Expired'
  | 'Converted'

/** Primary status choices shown in UI dropdowns (quotation module). */
export const QUOTATION_STATUS_OPTIONS: Array<{ value: QuotationStatus; label: string }> = [
  { value: 'Draft', label: 'Draft' },
  { value: 'Sent', label: 'Sent' },
  { value: 'Finalized', label: 'Finalized' },
  { value: 'Proforma', label: 'Convert to Proforma Invoice' },
  { value: 'Invoice', label: 'Convert to Invoice' },
]

const BASE_STATUS_OPTIONS: Array<{ value: QuotationStatus; label: string }> = [
  { value: 'Draft', label: 'Draft' },
  { value: 'Sent', label: 'Sent' },
  { value: 'Finalized', label: 'Finalized' },
]

/** Stored as 'Rejected' (the books read it as cancelled); a cancelled document keeps its number. */
const CANCELLED_OPTION: { value: QuotationStatus; label: string } = { value: 'Rejected', label: 'Cancelled' }

/** Status dropdown options per finance document kind. */
export function statusOptionsForDocumentKind(
  kind: string | null | undefined,
): Array<{ value: QuotationStatus; label: string }> {
  switch (kind) {
    case 'proformaInvoice':
      return [...BASE_STATUS_OPTIONS, CANCELLED_OPTION, { value: 'Invoice', label: 'Convert to Invoice' }]
    case 'invoice':
      return [
        ...BASE_STATUS_OPTIONS,
        CANCELLED_OPTION,
        { value: 'CreditNote', label: 'Convert to Credit Note' },
        { value: 'Payment', label: 'Convert to Payment Receipt' },
      ]
    case 'creditNote':
    case 'purchase':
    case 'debitNote':
    case 'salesDebitNote':
      return [...BASE_STATUS_OPTIONS, CANCELLED_OPTION]
    case 'paymentReceipt':
    case 'paymentMade':
    case 'refund':
      return BASE_STATUS_OPTIONS
    case 'purchaseOrder':
      return [...BASE_STATUS_OPTIONS, CANCELLED_OPTION, { value: 'Converted', label: 'Convert to Purchase Bill' }]
    default:
      return QUOTATION_STATUS_OPTIONS
  }
}

export const QUOTATION_STATUSES: QuotationStatus[] = QUOTATION_STATUS_OPTIONS.map((o) => o.value)

export const QUOTATION_STATUS_LABELS: Record<QuotationStatus, string> = {
  Draft: 'Draft',
  Sent: 'Sent',
  Finalized: 'Finalized',
  Proforma: 'Convert to Proforma Invoice',
  Invoice: 'Convert to Invoice',
  CreditNote: 'Convert to Credit Note',
  Payment: 'Convert to Payment Receipt',
  Accepted: 'Finalized',
  Rejected: 'Rejected',
  Expired: 'Expired',
  Converted: 'Convert to Invoice',
}

/**
 * A status in the words of the section it is shown in. Outside the quotation list "Invoice" and
 * "Proforma" are a document's own state, not an action, and "Rejected" means cancelled.
 */
export function statusLabelForKind(kind: string | null | undefined, status: string): string {
  if (kind && kind !== 'quotation') {
    if (status === 'Rejected') return 'Cancelled'
    if (kind === 'invoice' && status === 'Invoice') return 'Invoice'
    if (kind === 'proformaInvoice' && status === 'Proforma') return 'Proforma'
  }
  return quotationStatusLabel(status)
}

export function quotationStatusLabel(status: string): string {
  const known = QUOTATION_STATUS_LABELS[status as QuotationStatus]
  if (known) return known
  const trimmed = status.trim()
  if (!trimmed) return status
  const match = (Object.keys(QUOTATION_STATUS_LABELS) as QuotationStatus[]).find(
    (key) => key.toLowerCase() === trimmed.toLowerCase(),
  )
  if (match) return QUOTATION_STATUS_LABELS[match]
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase()
}

export type QuotationLineRow = {
  id: string
  quotation_id: string
  line_no: number
  description: string
  details: string | null
  make: string | null
  hsn_sac: string | null
  item_code?: string | null
  quantity: number
  unit: string
  rate: number
  amount: number
  discount_percent?: number | null
  gst_percent?: number | null
  line_remarks?: string | null
  delivery_period?: string | null
}

export type QuotationRow = {
  id: string
  quotation_number: string
  quotation_date: string
  valid_until: string | null
  client_id: string | null
  client_name: string
  contact_person: string | null
  contact_email: string | null
  contact_mobile: string | null
  client_address: string | null
  client_gst_number: string | null
  /** Tax invoice and credit note: intra = CGST+SGST, inter = IGST. */
  gst_supply_mode?: 'intra' | 'inter' | null
  /** Place of supply as a GST state code ("22"). Null on documents saved before it was stored. */
  place_of_supply?: string | null
  subject: string | null
  /** Against-document / PO / invoice number (not payment mode). */
  reference_no: string | null
  /** Date of the document named in reference_no (a credit / debit note prints the invoice's date). */
  reference_date?: string | null
  /** A purchase bill: the number and date of the vendor's own tax invoice (input tax credit is claimed on it). */
  vendor_invoice_no?: string | null
  vendor_invoice_date?: string | null
  status: QuotationStatus
  payment_terms: string | null
  notes: string | null
  remarks: string | null
  signature_text: string | null
  signature_image_path: string | null
  /** Payment Receipt only — the invoices it is split over. Empty when it settles one invoice or none. */
  allocations?: ReceiptAllocation[]
  /** Payment Receipt only — Bank / Cash / UPI / … (from transactions.mode_of_payment). */
  payment_method?: string | null
  /** Payment Receipt only — 2 or 10. Null means no TDS. */
  tds_percent?: number | null
  tds_section?: string | null
  tds_amount?: number | null
  tds_taxable_amount?: number | null
  bank_account_id?: string | null
  discount_percent: number
  discount_amount: number
  transportation_charges?: number | null
  packaging_charges?: number | null
  /** GST on transportation / packaging charges (at the highest line rate). Null / false = not taxed. */
  charges_gst?: boolean | null
  gst_percent: number
  gst_amount: number
  subtotal: number
  grand_total: number
  created_at?: string
  updated_at?: string
  line_items?: QuotationLineRow[]
}

export type QuotationLineForm = {
  key: string
  description: string
  details: string
  make: string
  hsnSac: string
  itemCode: string
  quantity: string
  unit: string
  rate: string
  discountPercent: string
  gstPercent: string
  lineRemarks: string
  deliveryPeriod: string
}

/** Part of a receipt that settles one invoice. */
export type ReceiptAllocation = { invoice: string; amount: number }

export type QuotationForm = {
  quotationNumber: string
  quotationDate: string
  validUntil: string
  clientId: string
  clientName: string
  contactPerson: string
  contactEmail: string
  contactMobile: string
  clientAddress: string
  clientGstNumber: string
  /** Place of supply as a GST state code. Empty = taken from the client's GSTIN or state. */
  placeOfSupply: string
  subject: string
  referenceNo: string
  /** Purchase bill only: the vendor's own invoice number and date. */
  vendorInvoiceNo: string
  vendorInvoiceDate: string
  status: QuotationStatus
  paymentTerms: string
  notes: string
  remarks: string
  signatureText: string
  signatureImagePath: string
  /** Header-level absolute discount (₹). */
  discountAmount: string
  transportationCharges: string
  packagingCharges: string
  /** Charge GST on transportation / packaging charges, at the highest line GST rate. */
  chargesGst: boolean
  discountPercent: string
  gstPercent: string
  /** Payment Receipt: amount received (₹). Unused on Quotation / Invoice forms. */
  paymentAmount: string
  /** Payment Receipt: the invoices it is split over, as typed. Empty means one invoice (referenceNo) or none. */
  allocations: Array<{ invoice: string; amount: string }>
  /** Payment Receipt: how payment was received (Bank / Cash / …). */
  paymentMethod: string
  /** Payment Receipt: 2 or 10. Empty means no TDS. */
  tdsPercent: string
  tdsSection: string
  tdsTaxableAmount: string
  /** Selected bank account for Bank mode. */
  bankAccountId: string
  lines: QuotationLineForm[]
}

/** The invoices of a split receipt that were given an amount. */
export function receiptAllocations(form: Pick<QuotationForm, 'allocations'>): ReceiptAllocation[] {
  return form.allocations.flatMap((row) => {
    const amount = Math.round(parseMoney(row.amount) * 100) / 100
    return row.invoice.trim() && amount > 0 ? [{ invoice: row.invoice.trim(), amount }] : []
  })
}

export const PAYMENT_METHOD_OPTIONS = [
  'Bank',
  'Cash',
  'UPI',
  'Cheque',
  'Other',
] as const

export type PaymentMethod = (typeof PAYMENT_METHOD_OPTIONS)[number]

export function normalizePaymentMethod(value: string | null | undefined): PaymentMethod {
  const v = String(value ?? '').trim()
  return (PAYMENT_METHOD_OPTIONS as readonly string[]).includes(v)
    ? (v as PaymentMethod)
    : 'Bank'
}

export function todayIsoDate(): string {
  return todayLocalIso()
}

export function defaultValidUntil(fromDate = todayIsoDate()): string {
  return addDaysIso(fromDate, 30) || addDaysIso(todayIsoDate(), 30)
}

export function newLineKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** `gstPercent`: the rate a new line starts with (18 on sale documents that charge GST, see `defaultLineGstForKind`). */
export function emptyQuotationLine(gstPercent = '0'): QuotationLineForm {
  return {
    key: newLineKey(),
    description: '',
    details: '',
    make: '',
    hsnSac: '',
    itemCode: '',
    quantity: '1',
    unit: 'Nos',
    rate: '0',
    discountPercent: '0',
    gstPercent,
    lineRemarks: '',
    deliveryPeriod: '',
  }
}

/** `loaded` in every field that still is as the form started; what the person changed meanwhile stays. */
export function fillUntouched(current: QuotationForm, start: QuotationForm, loaded: QuotationForm): QuotationForm {
  const changed = (Object.keys(current) as Array<keyof QuotationForm>).filter((key) => current[key] !== start[key])
  return { ...loaded, ...Object.fromEntries(changed.map((key) => [key, current[key]])) }
}

export function emptyQuotationForm(nextNumber = ''): QuotationForm {
  const quotationDate = todayIsoDate()
  return {
    quotationNumber: nextNumber,
    quotationDate,
    validUntil: defaultValidUntil(quotationDate),
    clientId: '',
    clientName: '',
    contactPerson: '',
    contactEmail: '',
    contactMobile: '',
    clientAddress: '',
    clientGstNumber: '',
    placeOfSupply: '',
    subject: '',
    referenceNo: '',
    vendorInvoiceNo: '',
    vendorInvoiceDate: '',
    status: 'Draft',
    paymentTerms: '100 % Advance',
    notes: '',
    remarks: '',
    signatureText: '',
    signatureImagePath: '',
    discountAmount: '0',
    transportationCharges: '0',
    packagingCharges: '0',
    chargesGst: false,
    discountPercent: '0',
    gstPercent: '18',
    paymentAmount: '',
    allocations: [],
    paymentMethod: 'Bank',
    tdsPercent: '',
    tdsSection: '',
    tdsTaxableAmount: '',
    bankAccountId: '',
    lines: [emptyQuotationLine()],
  }
}

export function parseMoney(value: string): number {
  const n = Number.parseFloat(String(value).replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : 0
}

export function lineAmount(line: QuotationLineForm): number {
  const qty = parseMoney(line.quantity)
  const rate = parseMoney(line.rate)
  return Math.round(qty * rate * 100) / 100
}

/** Amount after line discount (taxable base before GST). */
export function lineTaxableAmount(line: QuotationLineForm): number {
  const base = lineAmount(line)
  const discountPercent = Math.min(100, Math.max(0, parseMoney(line.discountPercent)))
  return Math.round(base * (1 - discountPercent / 100) * 100) / 100
}

export type LineGstSplit = {
  gstPercent: number
  cgstPercent: number
  sgstPercent: number
  igstPercent: number
  gstAmount: number
  cgstAmount: number
  sgstAmount: number
  igstAmount: number
}

const round2 = (value: number): number => Math.round(value * 100) / 100

/**
 * GST on one taxable value at one rate.
 * Intra-state default: CGST + SGST = GST/2 each, IGST = 0.
 * Inter-state: IGST = full GST, CGST/SGST = 0.
 */
export function gstSplitForTaxable(
  taxable: number,
  gstPercentValue: number,
  mode: 'intra' | 'inter' = 'intra',
): LineGstSplit {
  const gstPercent = Math.max(0, gstPercentValue)
  const gstAmount = round2(taxable * (gstPercent / 100))
  if (mode === 'inter') {
    return {
      gstPercent,
      cgstPercent: 0,
      sgstPercent: 0,
      igstPercent: gstPercent,
      gstAmount,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: gstAmount,
    }
  }
  const halfPercent = round2(gstPercent / 2)
  const cgstAmount = round2(gstAmount / 2)
  const sgstAmount = round2(gstAmount - cgstAmount)
  return {
    gstPercent,
    cgstPercent: halfPercent,
    sgstPercent: halfPercent,
    igstPercent: 0,
    gstAmount,
    cgstAmount,
    sgstAmount,
    igstAmount: 0,
  }
}

/**
 * GST split for one line. `headerDiscountShare` is this line's part of the
 * document-level discount (see computeLineTaxBreakdowns); GST is on the value after it.
 */
export function lineGstSplit(
  line: QuotationLineForm,
  mode: 'intra' | 'inter' = 'intra',
  headerDiscountShare = 0,
): LineGstSplit {
  const taxable = Math.max(0, round2(lineTaxableAmount(line) - headerDiscountShare))
  return gstSplitForTaxable(taxable, parseMoney(line.gstPercent), mode)
}

/** Header (document-level) discount in rupees, capped at the subtotal. Absolute amount wins over the legacy percent. */
export function headerDiscountAmount(
  form: Pick<QuotationForm, 'discountAmount' | 'discountPercent'>,
  subtotal: number,
): number {
  let discountAmount = Math.max(0, parseMoney(form.discountAmount))
  if (discountAmount <= 0) {
    const discountPercent = parseMoney(form.discountPercent)
    discountAmount = round2(subtotal * (discountPercent / 100))
  }
  return Math.max(0, Math.min(discountAmount, subtotal))
}

/**
 * Splits a header discount across lines pro-rata to their taxable amounts.
 * Each share is rounded to paise; the last line with a value takes the remainder,
 * so the shares always add up to the discount exactly.
 */
export function apportionHeaderDiscount(lineTaxables: number[], discount: number): number[] {
  const shares = lineTaxables.map(() => 0)
  const base = round2(lineTaxables.reduce((sum, value) => sum + Math.max(0, value), 0))
  const total = Math.max(0, Math.min(round2(discount), base))
  if (total <= 0 || base <= 0) return shares
  let lastIndex = -1
  lineTaxables.forEach((value, index) => {
    if (value > 0) lastIndex = index
  })
  let allocated = 0
  lineTaxables.forEach((value, index) => {
    if (value <= 0 || index === lastIndex) return
    const share = Math.min(value, round2((total * value) / base))
    shares[index] = share
    allocated = round2(allocated + share)
  })
  shares[lastIndex] = Math.max(0, Math.min(lineTaxables[lastIndex], round2(total - allocated)))
  return shares
}

export type LineTaxBreakdown = LineGstSplit & {
  /** Amount after the line's own discount, before the header discount. */
  lineTaxable: number
  /** This line's part of the header discount. */
  headerDiscountShare: number
  /** Taxable value for GST: lineTaxable − headerDiscountShare. */
  taxableValue: number
}

/** Per-line GST after the header discount is apportioned. Same order and length as `form.lines`. */
export function computeLineTaxBreakdowns(
  form: Pick<QuotationForm, 'lines' | 'discountAmount' | 'discountPercent'>,
  gstMode: 'intra' | 'inter' = 'intra',
): LineTaxBreakdown[] {
  const lineTaxables = form.lines.map((line) => lineTaxableAmount(line))
  const subtotal = round2(lineTaxables.reduce((sum, value) => sum + value, 0))
  const shares = apportionHeaderDiscount(lineTaxables, headerDiscountAmount(form, subtotal))
  return form.lines.map((line, index) => {
    const lineTaxable = lineTaxables[index]
    const headerDiscountShare = shares[index]
    const taxableValue = Math.max(0, round2(lineTaxable - headerDiscountShare))
    return {
      ...gstSplitForTaxable(taxableValue, parseMoney(line.gstPercent), gstMode),
      lineTaxable,
      headerDiscountShare,
      taxableValue,
    }
  })
}

/** GST rate for transportation / packaging charges: the highest line rate (the principal supply's rate). */
export function chargesGstPercent(form: Pick<QuotationForm, 'lines'>): number {
  return form.lines.reduce((max, line) => Math.max(max, parseMoney(line.gstPercent)), 0)
}

/**
 * Document totals. GST is charged on the value after the header discount:
 * Basic Amount − Discount = Taxable Value; GST per line on its share of the Taxable Value.
 * When `chargesGst` is on, transportation + packaging are taxed too, at the highest line rate.
 */
export function computeQuotationTotals(
  form: QuotationForm,
  gstMode: 'intra' | 'inter' = 'intra',
): {
  subtotal: number
  discountAmount: number
  /** Subtotal − header discount: the value GST is charged on. */
  taxableValue: number
  transportationCharges: number
  packagingCharges: number
  /** GST on transportation + packaging (0 when chargesGst is off). Included in gstAmount and the splits. */
  chargesGstAmount: number
  chargesGstPercent: number
  gstAmount: number
  cgstAmount: number
  sgstAmount: number
  igstAmount: number
  grandTotal: number
  effectiveGstPercent: number
} {
  const subtotal = round2(form.lines.reduce((sum, line) => sum + lineTaxableAmount(line), 0))
  const discountAmount = headerDiscountAmount(form, subtotal)

  const transportationCharges = Math.max(0, parseMoney(form.transportationCharges))
  const packagingCharges = Math.max(0, parseMoney(form.packagingCharges))

  let gstAmount = 0
  let cgstAmount = 0
  let sgstAmount = 0
  let igstAmount = 0
  for (const split of computeLineTaxBreakdowns(form, gstMode)) {
    gstAmount += split.gstAmount
    cgstAmount += split.cgstAmount
    sgstAmount += split.sgstAmount
    igstAmount += split.igstAmount
  }
  const chargesTaxable = round2(transportationCharges + packagingCharges)
  const chargesRate = form.chargesGst ? chargesGstPercent(form) : 0
  const chargesSplit = gstSplitForTaxable(form.chargesGst ? chargesTaxable : 0, chargesRate, gstMode)
  gstAmount += chargesSplit.gstAmount
  cgstAmount += chargesSplit.cgstAmount
  sgstAmount += chargesSplit.sgstAmount
  igstAmount += chargesSplit.igstAmount
  gstAmount = round2(gstAmount)
  cgstAmount = round2(cgstAmount)
  sgstAmount = round2(sgstAmount)
  igstAmount = round2(igstAmount)

  const afterDiscount = Math.max(0, round2(subtotal - discountAmount))
  const gstBase = afterDiscount + (form.chargesGst ? chargesTaxable : 0)
  const effectiveGstPercent =
    gstBase > 0
      ? Math.round((gstAmount / gstBase) * 10000) / 100
      : parseMoney(form.gstPercent)

  const grandTotal = round2(afterDiscount + transportationCharges + packagingCharges + gstAmount)

  return {
    subtotal,
    discountAmount,
    taxableValue: afterDiscount,
    transportationCharges,
    packagingCharges,
    chargesGstAmount: chargesSplit.gstAmount,
    chargesGstPercent: chargesRate,
    gstAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    grandTotal,
    effectiveGstPercent,
  }
}

export function formatMoney(value: number | null | undefined): string {
  const v = typeof value === 'number' && Number.isFinite(value) ? value : 0
  return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export { formatDate } from '@/lib/utils'

export function rowToForm(row: QuotationRow, asCopy = false, nextNumber = ''): QuotationForm {
  const lines =
    row.line_items && row.line_items.length > 0
      ? row.line_items
          .slice()
          .sort((a, b) => a.line_no - b.line_no)
          .map((l) => ({
            key: newLineKey(),
            description: l.description ?? '',
            details: l.details ?? '',
            make: l.make ?? '',
            hsnSac: l.hsn_sac ?? '',
            itemCode: l.item_code ?? '',
            quantity: String(l.quantity ?? 1),
            unit: l.unit || 'Nos',
            rate: String(l.rate ?? 0),
            discountPercent: String(l.discount_percent ?? 0),
            // No stored rate: left blank so the document kind's default (18% on sale documents) applies.
            gstPercent: l.gst_percent == null ? '' : String(l.gst_percent),
            lineRemarks: l.line_remarks ?? '',
            deliveryPeriod: l.delivery_period ?? '',
          }))
      : [emptyQuotationLine()]

  return {
    quotationNumber: asCopy ? nextNumber : row.quotation_number,
    quotationDate: (row.quotation_date ?? todayIsoDate()).slice(0, 10),
    validUntil: row.valid_until ? row.valid_until.slice(0, 10) : '',
    clientId: row.client_id ?? '',
    clientName: row.client_name ?? '',
    contactPerson: row.contact_person ?? '',
    contactEmail: row.contact_email ?? '',
    contactMobile: row.contact_mobile ?? '',
    clientAddress: row.client_address ?? '',
    clientGstNumber: row.client_gst_number ?? '',
    placeOfSupply: row.place_of_supply ?? '',
    subject: row.subject ?? '',
    referenceNo: row.reference_no ?? '',
    vendorInvoiceNo: asCopy ? '' : (row.vendor_invoice_no ?? ''),
    vendorInvoiceDate: asCopy ? '' : (row.vendor_invoice_date ?? ''),
    status: asCopy ? 'Draft' : row.status,
    paymentTerms: row.payment_terms ?? '100 % Advance',
    notes: row.notes ?? '',
    remarks: row.remarks ?? '',
    signatureText: row.signature_text ?? '',
    signatureImagePath: row.signature_image_path ?? '',
    discountAmount: String(row.discount_amount ?? 0),
    transportationCharges: String(row.transportation_charges ?? 0),
    packagingCharges: String(row.packaging_charges ?? 0),
    chargesGst: row.charges_gst === true,
    discountPercent: String(row.discount_percent ?? 0),
    gstPercent: String(row.gst_percent ?? 18),
    paymentAmount: String(row.grand_total ?? 0),
    allocations: asCopy ? [] : (row.allocations ?? []).map((item) => ({ invoice: item.invoice, amount: String(item.amount) })),
    tdsPercent: row.tds_percent == null ? '' : String(row.tds_percent),
    tdsSection: row.tds_section ?? '',
    tdsTaxableAmount: row.tds_taxable_amount == null ? String(row.grand_total ?? 0) : String(row.tds_taxable_amount),
    bankAccountId: row.bank_account_id ?? '',
    paymentMethod: normalizePaymentMethod(
      row.payment_method ??
        // Legacy receipts briefly stored mode in reference_no before invoice-link fix.
        ((PAYMENT_METHOD_OPTIONS as readonly string[]).includes(String(row.reference_no ?? '').trim())
          ? row.reference_no
          : null),
    ),
    lines,
  }
}
