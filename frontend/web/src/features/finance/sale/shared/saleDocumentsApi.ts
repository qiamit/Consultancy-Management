import { supabase } from '@/lib/supabaseClient'
import { resolveLabSettingsRowId } from '@/features/settings/lab-settings/labSettingsDb'
import type { DocumentTemplateKind } from '@/features/settings/lab-settings/documentTemplateTypes'
import {
  computeLineTaxBreakdowns,
  computeQuotationTotals,
  lineAmount,
  normalizePaymentMethod,
  parseMoney,
  receiptAllocations,
  type PaymentMethod,
  type QuotationForm,
  type QuotationLineRow,
  type QuotationRow,
  type QuotationStatus,
  type ReceiptAllocation,
} from '../quotation/types'
import { refreshClientBalances, setSaleDocumentCache } from './clientSaleBalance'
import { allocateDocumentNumber, releaseDocumentNumber, saveFinanceDocument } from './documentSeriesApi'
import {
  chargesLineGst,
  companyStateCode,
  formForDocumentKind,
  isBookedDocument,
  partyStateCode,
  resolvePlaceOfSupply,
  supplyModeForStates,
  type GstSupplyMode,
} from './financeRules'
import { todayLocalIso } from '@/lib/localDate'
import { wordsLikePattern } from '@/components/global-search/searchFilter'

/** Sale modules persisted in Postgres through the finance_* tables / transactions. */
export type SaleDocumentKind =
  | Exclude<DocumentTemplateKind, 'quotation'>
  | 'purchase'
  | 'paymentMade'
  | 'debitNote'
  | 'purchaseOrder'
  | 'refund'
  | 'salesDebitNote'

type MoneyKind = 'paymentReceipt' | 'paymentMade' | 'refund'
type HeaderKind = Exclude<SaleDocumentKind, MoneyKind>

const MONEY_BOOK: Record<MoneyKind, { flow: 'in' | 'out'; book: string }> = {
  paymentReceipt: { flow: 'in', book: '' },
  paymentMade: { flow: 'out', book: 'payment_made' },
  refund: { flow: 'out', book: 'refund' },
}

function isMoneyKind(kind: SaleDocumentKind): kind is MoneyKind {
  return kind === 'paymentReceipt' || kind === 'paymentMade' || kind === 'refund'
}

type DbStatus = 'pending' | 'accepted' | 'cancelled'

type HeaderTableConfig = {
  table: string
  linesTable: string
  parentFk: string
  numberCol: string
  dateCol: string
  statusCol: string
}

const HEADER_TABLES: Record<HeaderKind, HeaderTableConfig> = {
  proformaInvoice: {
    table: 'finance_proforma_invoices',
    linesTable: 'finance_proforma_invoice_lines',
    parentFk: 'proforma_invoice_id',
    numberCol: 'proforma_invoice_number',
    dateCol: 'proforma_date',
    statusCol: 'proforma_status',
  },
  invoice: {
    table: 'finance_tax_invoices',
    linesTable: 'finance_tax_invoice_lines',
    parentFk: 'tax_invoice_id',
    numberCol: 'tax_invoice_number',
    dateCol: 'tax_date',
    statusCol: 'tax_status',
  },
  creditNote: {
    table: 'finance_credit_notes',
    linesTable: 'finance_credit_note_lines',
    parentFk: 'credit_note_id',
    numberCol: 'credit_note_number',
    dateCol: 'credit_note_date',
    statusCol: 'credit_note_status',
  },
  purchase: {
    table: 'finance_purchase_bills',
    linesTable: 'finance_purchase_bill_lines',
    parentFk: 'purchase_bill_id',
    numberCol: 'purchase_bill_number',
    dateCol: 'purchase_date',
    statusCol: 'purchase_status',
  },
  debitNote: {
    table: 'finance_debit_notes',
    linesTable: 'finance_debit_note_lines',
    parentFk: 'debit_note_id',
    numberCol: 'debit_note_number',
    dateCol: 'debit_note_date',
    statusCol: 'debit_note_status',
  },
  purchaseOrder: {
    table: 'finance_purchase_orders',
    linesTable: 'finance_purchase_order_lines',
    parentFk: 'purchase_order_id',
    numberCol: 'purchase_order_number',
    dateCol: 'purchase_order_date',
    statusCol: 'purchase_order_status',
  },
  salesDebitNote: {
    table: 'finance_sales_debit_notes',
    linesTable: 'finance_sales_debit_note_lines',
    parentFk: 'sales_debit_note_id',
    numberCol: 'sales_debit_note_number',
    dateCol: 'sales_debit_note_date',
    statusCol: 'sales_debit_note_status',
  },
}

const CLIENT_JOIN = 'client:clients(company_name)'
const LOOKUP_ID_LIMIT = 100
const LEDGER_PAGE = 1000

const MODE_TO_DB: Record<PaymentMethod, string> = {
  Bank: 'bank',
  Cash: 'cash',
  UPI: 'upi',
  Cheque: 'cheque',
  Other: 'other',
}

const MODE_FROM_DB: Record<string, PaymentMethod> = {
  bank: 'Bank',
  neft_rtgs: 'Bank',
  cash: 'Cash',
  upi: 'UPI',
  cheque: 'Cheque',
  card: 'Other',
  other: 'Other',
}

type Extra = Record<string, unknown>

type RawRow = Record<string, unknown> & {
  id: string
  client?: { company_name: string | null } | null
  extra?: Extra | null
  lines?: RawLine[] | null
}

type RawLine = Record<string, unknown> & { id: string; extra?: Extra | null }

export function formatSaleApiError(err: unknown): string {
  if (!err) return 'Unknown error'
  if (typeof err === 'string') return err
  const e = err as { message?: string; details?: string; hint?: string; code?: string }
  if (e.code === '23505') return 'This document number already exists. Use a different number.'
  const message = (e.message ?? '').toLowerCase()
  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'Network connection failed. Check your internet and try again.'
  }
  const parts = [e.message, e.details, e.hint]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
  return parts.length ? parts.join(' | ') : 'Unknown error'
}

function sanitizeSearchTerm(raw: string): string {
  return raw.replace(/[,()"\\*%_]/g, ' ').replace(/\s+/g, ' ').trim()
}

async function matchingClientIds(term: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('clients')
    .select('id')
    .ilike('company_name', wordsLikePattern(term))
    .limit(LOOKUP_ID_LIMIT)
  if (error) throw error
  return (data ?? []).map((r) => String((r as { id: string }).id))
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

function strOrNull(value: unknown): string | null {
  const s = str(value).trim()
  return s ? s : null
}

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function dbStatusFor(status: string): DbStatus {
  if (status === 'Rejected' || status === 'Expired') return 'cancelled'
  if (status === 'Finalized' || status === 'Accepted' || status === 'Converted') return 'accepted'
  return 'pending'
}

function defaultUiStatus(kind: SaleDocumentKind): QuotationStatus {
  if (kind === 'proformaInvoice') return 'Proforma'
  if (kind === 'invoice') return 'Invoice'
  return 'Draft'
}

function uiStatusFor(kind: SaleDocumentKind, dbStatus: string, label: unknown): QuotationStatus {
  const saved = str(label)
  if (saved && dbStatusFor(saved) === dbStatus) return saved as QuotationStatus
  if (dbStatus === 'accepted') return 'Finalized'
  if (dbStatus === 'cancelled') return 'Rejected'
  return defaultUiStatus(kind)
}

function lineFromRaw(parentId: string, raw: RawLine): QuotationLineRow {
  const extra = raw.extra ?? {}
  const quantity = num(raw.qty)
  const rate = num(raw.unit_rate)
  return {
    id: raw.id,
    quotation_id: parentId,
    line_no: num(raw.sort_order),
    description: str(raw.item_description),
    details: strOrNull(extra.details),
    make: strOrNull(extra.make),
    hsn_sac: strOrNull(extra.hsn_sac),
    item_code: strOrNull(extra.item_code),
    quantity,
    unit: str(raw.unit_of_item) || 'Nos',
    rate,
    amount: round2(quantity * rate),
    discount_percent: num(raw.line_discount),
    gst_percent: num(raw.gst_rate),
    line_remarks: strOrNull(extra.line_remarks),
    delivery_period: strOrNull(extra.delivery_period),
  }
}

function headerFromRaw(kind: HeaderKind, raw: RawRow): QuotationRow {
  const cfg = HEADER_TABLES[kind]
  const extra = raw.extra ?? {}
  const dbStatus = str(raw[cfg.statusCol])
  const lines = (raw.lines ?? []).map((l) => lineFromRaw(raw.id, l))
  lines.sort((a, b) => a.line_no - b.line_no)
  return {
    id: raw.id,
    quotation_number: str(raw[cfg.numberCol]),
    quotation_date: str(raw[cfg.dateCol]).slice(0, 10),
    valid_until: strOrNull(raw.valid_until_date)?.slice(0, 10) ?? null,
    client_id: strOrNull(raw.client_id),
    client_name: (raw.client?.company_name ?? '').trim() || str(extra.client_name),
    contact_person: strOrNull(extra.contact_person),
    contact_email: strOrNull(extra.contact_email),
    contact_mobile: strOrNull(extra.contact_mobile),
    client_address: strOrNull(extra.client_address),
    client_gst_number: strOrNull(extra.client_gst_number),
    gst_supply_mode:
      extra.gst_supply_mode === 'intra' || extra.gst_supply_mode === 'inter'
        ? extra.gst_supply_mode
        : null,
    place_of_supply: strOrNull(extra.place_of_supply),
    subject: strOrNull(raw.scope_of_work),
    reference_no: strOrNull(extra.reference_no),
    reference_date: strOrNull(extra.reference_date)?.slice(0, 10) ?? null,
    vendor_invoice_no: strOrNull(extra.vendor_invoice_no),
    vendor_invoice_date: strOrNull(extra.vendor_invoice_date)?.slice(0, 10) ?? null,
    status: uiStatusFor(kind, dbStatus, extra.status_label),
    payment_terms: strOrNull(raw.terms_and_conditions),
    notes: strOrNull(raw.notes),
    remarks: strOrNull(extra.remarks),
    signature_text: strOrNull(raw.seal_and_sign),
    signature_image_path: strOrNull(extra.signature_image_path),
    discount_percent: num(extra.discount_percent),
    discount_amount: num(extra.discount_amount),
    transportation_charges: num(extra.transportation_charges),
    packaging_charges: num(extra.packaging_charges),
    charges_gst: extra.charges_gst === true,
    gst_percent: num(extra.gst_percent),
    gst_amount: num(raw.tax_total),
    subtotal: num(raw.subtotal),
    grand_total: num(raw.grand_total),
    created_at: str(raw.created_at) || undefined,
    updated_at: str(raw.updated_at) || undefined,
    line_items: lines,
  }
}

function allocationsFromRaw(raw: unknown): ReceiptAllocation[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    const row = (item ?? {}) as { invoice?: unknown; amount?: unknown }
    const invoice = str(row.invoice).trim()
    return invoice ? [{ invoice, amount: num(row.amount) }] : []
  })
}

function receiptFromRaw(raw: RawRow): QuotationRow {
  const extra = raw.extra ?? {}
  const amount = num(raw.amount)
  const receiptNumber = strOrNull(raw.receipt_number) ?? `PR-${raw.id.slice(0, 8).toUpperCase()}`
  const paymentMethod =
    MODE_FROM_DB[str(raw.mode_of_payment)] ??
    (strOrNull(extra.payment_method) as PaymentMethod | null) ??
    'Bank'
  const book = str(extra.book)
  const invoiceRef =
    book === 'payment_made'
      ? strOrNull(extra.purchase_bill_number)
      : book === 'refund'
        ? strOrNull(extra.receipt_number)
        : strOrNull(extra.invoice_reference_no) ??
          strOrNull(extra.against_invoice_no) ??
          strOrNull(extra.tax_invoice_number) ??
          strOrNull(extra.reference_no)
  return {
    id: raw.id,
    quotation_number: receiptNumber,
    quotation_date: str(raw.txn_date).slice(0, 10),
    valid_until: null,
    client_id: strOrNull(raw.client_id),
    client_name: (raw.client?.company_name ?? '').trim() || str(extra.client_name),
    contact_person: strOrNull(extra.contact_person),
    contact_email: strOrNull(extra.contact_email),
    contact_mobile: strOrNull(extra.contact_mobile),
    client_address: strOrNull(extra.client_address),
    client_gst_number: strOrNull(extra.client_gst_number),
    subject: strOrNull(raw.description),
    reference_no: invoiceRef,
    allocations: allocationsFromRaw(extra.allocations),
    status: (strOrNull(extra.status_label) as QuotationStatus | null) ?? 'Draft',
    payment_terms: strOrNull(extra.payment_terms),
    notes: strOrNull(raw.notes),
    remarks: strOrNull(extra.remarks),
    signature_text: strOrNull(extra.signature_text),
    signature_image_path: strOrNull(extra.signature_image_path),
    payment_method: paymentMethod,
    discount_percent: 0,
    discount_amount: 0,
    transportation_charges: 0,
    packaging_charges: 0,
    gst_percent: 0,
    tds_percent: (() => {
      const tdsRaw = raw.tds_percent ?? extra.tds_percent
      return tdsRaw == null || tdsRaw === '' ? null : num(tdsRaw)
    })(),
    tds_section: strOrNull(raw.tds_section ?? extra.tds_section),
    tds_amount: num(raw.tds_amount ?? extra.tds_amount),
    tds_taxable_amount: num(raw.tds_taxable_amount ?? extra.tds_taxable_amount),
    bank_account_id: strOrNull(raw.bank_account_id ?? extra.bank_account_id),
    gst_amount: 0,
    subtotal: amount,
    grand_total: amount,
    created_at: str(raw.created_at) || undefined,
    updated_at: str(raw.updated_at) || undefined,
    line_items: [],
  }
}

export type FetchSaleDocumentsParams = {
  kind: SaleDocumentKind
  search: string
  page: number
  pageSize: number
  /** When set, the page is exactly these ids. An empty list returns no rows. */
  ids?: string[]
}

export async function fetchSaleDocumentsPage({
  kind,
  search,
  page,
  pageSize,
  ids,
}: FetchSaleDocumentsParams): Promise<{ rows: QuotationRow[]; total: number }> {
  if (ids && ids.length === 0) return { rows: [], total: 0 }
  const term = ids ? '' : sanitizeSearchTerm(search)
  const from = (Math.max(1, page) - 1) * pageSize
  const to = from + pageSize - 1

  let clientIds: string[] = []
  if (term) clientIds = await matchingClientIds(term)

  if (isMoneyKind(kind)) {
    const money = MONEY_BOOK[kind]
    let query = supabase
      .from('transactions')
      .select(`*, ${CLIENT_JOIN}`, { count: 'exact' })
      .eq('payment_flow', money.flow)
    if (money.book) query = query.eq('extra->>book', money.book)
    if (ids && ids.length > 0) query = query.in('id', ids)
    if (term) {
      const parts = [`receipt_number.ilike.*${term}*`, `description.ilike.*${term}*`]
      if (clientIds.length > 0) parts.push(`client_id.in.(${clientIds.join(',')})`)
      query = query.or(parts.join(','))
    }
    const { data, error, count } = await query
      .order('txn_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to)
    if (error) throw error
    return {
      rows: ((data ?? []) as unknown as RawRow[]).map(receiptFromRaw),
      total: count ?? 0,
    }
  }

  const cfg = HEADER_TABLES[kind]
  let query = supabase
    .from(cfg.table)
    .select(`*, ${CLIENT_JOIN}, lines:${cfg.linesTable}(*)`, { count: 'exact' })
  if (ids && ids.length > 0) query = query.in('id', ids)
  if (term) {
    const parts = [`${cfg.numberCol}.ilike.*${term}*`]
    if (clientIds.length > 0) parts.push(`client_id.in.(${clientIds.join(',')})`)
    query = query.or(parts.join(','))
  }
  const { data, error, count } = await query
    .order(cfg.dateCol, { ascending: false })
    .order('created_at', { ascending: false })
    .range(from, to)
  if (error) throw error
  return {
    rows: ((data ?? []) as unknown as RawRow[]).map((r) => headerFromRaw(kind, r)),
    total: count ?? 0,
  }
}

/** One saved document by id (any page), for links such as global search; null when not found or not visible. */
export async function fetchSaleDocumentById(kind: SaleDocumentKind, id: string): Promise<QuotationRow | null> {
  const { rows } = await fetchSaleDocumentsPage({ kind, search: '', page: 1, pageSize: 1, ids: [id] })
  return rows[0] ?? null
}

function buildLines(form: QuotationForm, supplyMode: GstSupplyMode): Array<Record<string, unknown>> {
  // GST per line is on the value after this line's share of the header discount.
  const breakdowns = computeLineTaxBreakdowns(form, supplyMode)
  return form.lines
    .map((l, lineIndex) => ({ l, b: breakdowns[lineIndex] }))
    .filter(({ l }) => l.description.trim().length > 0)
    .map(({ l, b }, index) => {
      const taxable = b.taxableValue
      const gstPercent = b.gstPercent
      const tax = b.gstAmount
      return {
        sort_order: index + 1,
        item_description: l.description.trim(),
        unit_of_item: l.unit.trim() || 'Nos',
        qty: parseMoney(l.quantity) || 1,
        unit_rate: parseMoney(l.rate),
        line_discount: String(parseMoney(l.discountPercent)),
        gst_rate: String(gstPercent),
        line_subtotal: taxable,
        line_tax: tax,
        line_total: round2(taxable + tax),
        extra: {
          details: l.details.trim() || null,
          make: l.make.trim() || null,
          hsn_sac: l.hsnSac.trim() || null,
          item_code: l.itemCode.trim() || null,
          line_remarks: l.lineRemarks.trim() || null,
          delivery_period: l.deliveryPeriod.trim() || null,
          gross_amount: lineAmount(l),
          line_taxable_before_header_discount: b.lineTaxable,
          header_discount_share: b.headerDiscountShare,
        },
      }
    })
}

/** Our own GSTIN and registered state, for the place of supply. */
export async function labGstIdentity(): Promise<{ gstin: string; state: string }> {
  const { data, error } = await supabase
    .from('lab_settings')
    .select('gst_number, state')
    .eq('id', await resolveLabSettingsRowId(supabase))
    .maybeSingle()
  // Without our own state every sale would be saved as CGST + SGST, so a failed read stops the save.
  if (error) throw error
  const row = data as { gst_number?: string | null; state?: string | null } | null
  return { gstin: String(row?.gst_number ?? '').trim(), state: String(row?.state ?? '') }
}

/** Date of the document a note is raised against (a credit / debit note must name the invoice's date). */
async function referenceDocumentDate(kind: HeaderKind, form: QuotationForm): Promise<string | null> {
  const number = form.referenceNo.trim()
  if (!number) return null
  const source: HeaderKind | null =
    kind === 'creditNote' || kind === 'salesDebitNote' ? 'invoice' : kind === 'debitNote' ? 'purchase' : null
  if (!source) return null
  const cfg = HEADER_TABLES[source]
  try {
    let query = supabase.from(cfg.table).select(cfg.dateCol).eq(cfg.numberCol, number)
    if (form.clientId) query = query.eq('client_id', form.clientId)
    const { data } = await query.limit(1).maybeSingle()
    const date = str((data as Record<string, unknown> | null)?.[cfg.dateCol]).slice(0, 10)
    return date || null
  } catch {
    return null
  }
}

/**
 * Place of supply of a tax invoice, by its number: a credit or debit note against an invoice carries
 * the same place of supply, and so the same kind of tax, as the invoice. Empty when it is not known.
 */
export async function invoicePlaceOfSupply(invoiceNumber: string, clientId: string): Promise<string> {
  const number = invoiceNumber.trim()
  if (!number) return ''
  const cfg = HEADER_TABLES.invoice
  try {
    let query = supabase.from(cfg.table).select('extra').eq(cfg.numberCol, number)
    if (clientId) query = query.eq('client_id', clientId)
    const { data } = await query.limit(1).maybeSingle()
    const extra = ((data as { extra?: Extra | null } | null)?.extra ?? {}) as Extra
    return (
      str(extra.place_of_supply) ||
      partyStateCode({ gstin: str(extra.client_gst_number), state: '', address: str(extra.client_address) })
    )
  } catch {
    return ''
  }
}

/** Country of a client or vendor in the master: a party abroad is an export (or import) whatever its address says. */
async function partyCountry(clientId: string): Promise<string> {
  if (!clientId) return ''
  const { data, error } = await supabase.from('clients').select('country').eq('id', clientId).maybeSingle()
  if (error) throw error
  return str((data as { country?: string | null } | null)?.country)
}

function clientSnapshot(form: QuotationForm): Extra {
  return {
    client_name: form.clientName.trim() || null,
    contact_person: form.contactPerson.trim() || null,
    contact_email: form.contactEmail.trim() || null,
    contact_mobile: form.contactMobile.trim() || null,
    client_address: form.clientAddress.trim() || null,
    client_gst_number: form.clientGstNumber.trim() || null,
  }
}

export type SavedSaleDocument = { id: string; number: string }

async function saveHeaderDocument(
  kind: HeaderKind,
  form: QuotationForm,
  editingId: string | null,
  takeNumber: boolean,
): Promise<SavedSaleDocument> {
  const cfg = HEADER_TABLES[kind]
  const prepared: QuotationForm = formForDocumentKind(kind, form)
  const purchaseSide = kind === 'purchase' || kind === 'debitNote' || kind === 'purchaseOrder'
  const saleSide = chargesLineGst(kind)
  let supplyMode: GstSupplyMode = 'intra'
  let placeOfSupply: string | null = null
  if (purchaseSide || saleSide) {
    const company = await labGstIdentity()
    const ourState = companyStateCode(company.gstin, company.state)
    const party = { gstin: form.clientGstNumber, country: await partyCountry(form.clientId), address: form.clientAddress }
    if (purchaseSide) {
      // The vendor supplies to us: the tax follows the vendor's state against ours.
      supplyMode = supplyModeForStates(partyStateCode(party), ourState)
      placeOfSupply = ourState || null
    } else {
      placeOfSupply = resolvePlaceOfSupply(form.placeOfSupply, party) || null
      supplyMode = supplyModeForStates(ourState, placeOfSupply ?? '')
    }
  }
  const referenceDate = await referenceDocumentDate(kind, form)
  const totals = computeQuotationTotals(prepared, supplyMode)
  const date = form.quotationDate || todayLocalIso()

  const payload: Record<string, unknown> = {
    [cfg.numberCol]: form.quotationNumber.trim(),
    [cfg.dateCol]: date,
    valid_until_date: form.validUntil || date,
    client_id: form.clientId || null,
    [cfg.statusCol]: dbStatusFor(form.status),
    notes: form.notes.trim() || null,
    terms_and_conditions: form.paymentTerms.trim() || null,
    scope_of_work: form.subject.trim() || null,
    seal_and_sign: form.signatureText.trim() || null,
    subtotal: totals.subtotal,
    tax_total: totals.gstAmount,
    grand_total: totals.grandTotal,
    extra: {
      ...clientSnapshot(form),
      reference_no: form.referenceNo.trim() || null,
      reference_date: referenceDate,
      vendor_invoice_no: kind === 'purchase' ? form.vendorInvoiceNo.trim() || null : null,
      vendor_invoice_date: kind === 'purchase' ? form.vendorInvoiceDate || null : null,
      remarks: form.remarks.trim() || null,
      signature_image_path: form.signatureImagePath.trim() || null,
      status_label: form.status,
      discount_percent: 0,
      discount_amount: totals.discountAmount,
      transportation_charges: totals.transportationCharges,
      packaging_charges: totals.packagingCharges,
      charges_gst: form.chargesGst,
      gst_percent: totals.effectiveGstPercent,
      gst_supply_mode: purchaseSide || saleSide ? supplyMode : null,
      place_of_supply: placeOfSupply,
    },
    updated_at: new Date().toISOString(),
  }

  return saveFinanceDocument({
    kind,
    id: editingId,
    header: editingId ? payload : { ...payload, invoice_type: 'service' },
    lines: buildLines(prepared, supplyMode),
    takeNumber,
  })
}

/** The invoices a receipt settles: a split over several, or the one invoice it names. */
function receiptInvoices(form: QuotationForm, amount: number): { against: string | null; allocations: ReceiptAllocation[] | null } {
  if (form.allocations.length === 0) return { against: form.referenceNo.trim() || null, allocations: null }
  const split = receiptAllocations(form)
  // Every amount was cleared: the whole receipt is on account.
  if (split.length === 0) return { against: null, allocations: null }
  // One invoice that takes the whole receipt is an ordinary receipt against that invoice.
  if (split.length === 1 && split[0].amount >= amount - 0.009) return { against: split[0].invoice, allocations: null }
  return { against: split.map((row) => row.invoice).join(', '), allocations: split }
}

async function saveReceipt(
  kind: MoneyKind,
  form: QuotationForm,
  editingId: string | null,
  takeNumber: boolean,
): Promise<SavedSaleDocument> {
  const money = MONEY_BOOK[kind]
  const amount = Math.max(0, parseMoney(String(form.paymentAmount ?? '')))
  const method = normalizePaymentMethod(form.paymentMethod)
  const percent = (kind === 'paymentReceipt' || kind === 'paymentMade') && Number.isFinite(Number(form.tdsPercent)) && Number(form.tdsPercent) > 0 && Number(form.tdsPercent) <= 100
    ? Number(form.tdsPercent)
    : null
  const tdsPercent = percent
  const tdsSection = tdsPercent == null ? null : form.tdsSection.trim() || null
  const tdsTaxableAmount = tdsPercent == null ? 0 : Math.max(0, parseMoney(form.tdsTaxableAmount || String(amount)))
  const tdsAmountValue = tdsPercent == null ? 0 : Math.round(tdsTaxableAmount * tdsPercent) / 100
  const { against, allocations } =
    kind === 'paymentReceipt' ? receiptInvoices(form, amount) : { against: form.referenceNo.trim() || null, allocations: null }
  const date = form.quotationDate || todayLocalIso()
  const payload: Record<string, unknown> = {
    payment_flow: money.flow,
    client_id: form.clientId || null,
    amount,
    currency: 'INR',
    txn_date: date,
    status: 'completed',
    mode_of_payment: MODE_TO_DB[method],
    bank_account_id: method === 'Bank' ? form.bankAccountId || null : null,
    description: form.subject.trim() || null,
    notes: form.notes.trim() || null,
    tds_percent: tdsPercent,
    tds_section: tdsSection,
    tds_amount: tdsAmountValue,
    tds_taxable_amount: tdsTaxableAmount,
    extra: {
      ...clientSnapshot(form),
      book: money.book || null,
      remarks: form.remarks.trim() || null,
      payment_terms: form.paymentTerms.trim() || null,
      signature_text: form.signatureText.trim() || null,
      signature_image_path: form.signatureImagePath.trim() || null,
      status_label: form.status,
      payment_method: method,
      invoice_reference_no: kind === 'paymentReceipt' ? against : null,
      against_invoice_no: kind === 'paymentReceipt' ? against : null,
      allocations,
      purchase_bill_number: kind === 'paymentMade' ? against : null,
      receipt_number: kind === 'refund' ? against : null,
      allocated_amount: amount,
      tds_percent: tdsPercent,
      tds_section: tdsSection,
      tds_amount: tdsAmountValue,
      tds_taxable_amount: tdsTaxableAmount,
      bank_account_id: method === 'Bank' ? form.bankAccountId || null : null,
    },
    updated_at: new Date().toISOString(),
  }
  if (editingId) {
    const number = form.quotationNumber.trim()
    const { data, error } = await supabase
      .from('transactions')
      .update({ ...payload, receipt_number: number })
      .eq('id', editingId)
      .eq('payment_flow', money.flow)
      .select('id')
    if (error) throw error
    if (!data?.length) throw new Error('This record could not be saved. It may have been deleted, or you may not edit it.')
    return { id: editingId, number }
  }
  const number = takeNumber ? await allocateDocumentNumber(kind, date) : form.quotationNumber.trim()
  const { data, error } = await supabase
    .from('transactions')
    .insert({ ...payload, receipt_number: number })
    .select('id')
    .single()
  if (error) {
    // Nothing was saved under this number: it goes back, so a failed save leaves no gap.
    if (takeNumber) await releaseDocumentNumber(kind, number)
    throw error
  }
  return { id: String((data as { id: string }).id), number }
}

/**
 * Saves a document and returns its id and number. With `takeNumber` a new document gets the next number of its
 * series now (the number on the form is then only a preview); otherwise the number on the form is used.
 */
export async function saveSaleDocument(
  kind: SaleDocumentKind,
  form: QuotationForm,
  editingId: string | null,
  options: { takeNumber?: boolean } = {},
): Promise<SavedSaleDocument> {
  const takeNumber = Boolean(options.takeNumber && !editingId)
  if (isMoneyKind(kind)) return saveReceipt(kind, form, editingId, takeNumber)
  return saveHeaderDocument(kind, form, editingId, takeNumber)
}

/** After a delete: hands the number back when it was the last one taken (see releaseDocumentNumber). */
export async function releaseSaleDocumentNumber(kind: SaleDocumentKind, number: string): Promise<void> {
  await releaseDocumentNumber(kind, number)
}

export async function deleteSaleDocuments(kind: SaleDocumentKind, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  if (isMoneyKind(kind)) {
    const money = MONEY_BOOK[kind]
    let query = supabase.from('transactions').delete().in('id', ids).eq('payment_flow', money.flow)
    if (money.book) query = query.eq('extra->>book', money.book)
    const { error } = await query
    if (error) throw error
    return
  }
  const { error } = await supabase.from(HEADER_TABLES[kind].table).delete().in('id', ids)
  if (error) throw error
}

export async function updateSaleDocumentStatus(
  kind: SaleDocumentKind,
  row: QuotationRow,
  status: QuotationStatus,
): Promise<void> {
  if (isMoneyKind(kind)) {
    const { data, error: readError } = await supabase
      .from('transactions')
      .select('extra')
      .eq('id', row.id)
      .maybeSingle()
    if (readError) throw readError
    const extra = ((data as { extra?: Extra } | null)?.extra ?? {}) as Extra
    const { error } = await supabase
      .from('transactions')
      .update({ extra: { ...extra, status_label: status }, updated_at: new Date().toISOString() })
      .eq('id', row.id)
    if (error) throw error
    return
  }
  const cfg = HEADER_TABLES[kind]
  const { data, error: readError } = await supabase
    .from(cfg.table)
    .select('extra')
    .eq('id', row.id)
    .maybeSingle()
  if (readError) throw readError
  const extra = ((data as { extra?: Extra } | null)?.extra ?? {}) as Extra
  const { error } = await supabase
    .from(cfg.table)
    .update({
      [cfg.statusCol]: dbStatusFor(status),
      extra: { ...extra, status_label: status },
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
  if (error) throw error
}

type LedgerSource = {
  kind: 'invoice' | 'creditNote' | 'paymentReceipt' | 'salesDebitNote' | 'refund'
  table: string
  amountCol: string
  statusCol?: string
  flow?: 'in' | 'out'
  book?: string
}

const LEDGER_SOURCES: LedgerSource[] = [
  { kind: 'invoice', table: 'finance_tax_invoices', amountCol: 'grand_total', statusCol: 'tax_status' },
  {
    kind: 'creditNote',
    table: 'finance_credit_notes',
    amountCol: 'grand_total',
    statusCol: 'credit_note_status',
  },
  {
    kind: 'salesDebitNote',
    table: 'finance_sales_debit_notes',
    amountCol: 'grand_total',
    statusCol: 'sales_debit_note_status',
  },
  { kind: 'paymentReceipt', table: 'finance_booked_transactions', amountCol: 'amount', flow: 'in' },
  { kind: 'refund', table: 'finance_booked_transactions', amountCol: 'amount', flow: 'out', book: 'refund' },
]

async function fetchLedgerRows(source: LedgerSource): Promise<QuotationRow[]> {
  const out: QuotationRow[] = []
  for (let from = 0; ; from += LEDGER_PAGE) {
    let query = supabase
      .from(source.table)
      .select(`id, client_id, ${source.amountCol}, ${source.statusCol ? `db_status:${source.statusCol}, status_label:extra->>status_label, ` : ''}${CLIENT_JOIN}`)
    if (source.statusCol) query = query.neq(source.statusCol, 'cancelled')
    if (source.flow) query = query.eq('payment_flow', source.flow)
    if (source.book) query = query.eq('extra->>book', source.book)
    const { data, error } = await query
      .order('id', { ascending: true })
      .range(from, from + LEDGER_PAGE - 1)
    if (error) throw error
    const batch = (data ?? []) as unknown as RawRow[]
    for (const r of batch) {
      if (source.statusCol && !isBookedDocument(r.db_status, r.status_label)) continue
      out.push({
        id: r.id,
        client_id: strOrNull(r.client_id),
        client_name: (r.client?.company_name ?? '').trim(),
        grand_total: num(r[source.amountCol]),
      } as QuotationRow)
    }
    if (batch.length < LEDGER_PAGE) break
  }
  return out
}

/** Reloads invoice / credit note / receipt totals used for client outstanding balances. */
export async function refreshSaleLedgerCache(): Promise<void> {
  const results = await Promise.all(
    LEDGER_SOURCES.map(async (source) => {
      try {
        return { kind: source.kind, rows: await fetchLedgerRows(source) }
      } catch {
        return { kind: source.kind, rows: [] as QuotationRow[] }
      }
    }),
  )
  for (const { kind, rows } of results) setSaleDocumentCache(kind, rows)
  // The one client balance comes from the database (it knows a draft invoice from an issued one).
  await refreshClientBalances()
}
