import { supabase } from '@/lib/supabaseClient'

export type InvoiceBalance = {
  invoice_id: string
  invoice_number: string
  grand_total: number
  received: number
  credited: number
  outstanding: number
}

function money(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

function mapBalance(raw: Record<string, unknown>): InvoiceBalance | null {
  const invoiceNumber = String(raw.invoice_number ?? '').trim()
  if (!invoiceNumber) return null
  const grand = money(raw.grand_total)
  const received = money(raw.received)
  const credited = money(raw.credited)
  return {
    invoice_id: String(raw.invoice_id ?? ''),
    invoice_number: invoiceNumber,
    grand_total: grand,
    received,
    credited,
    outstanding: money(raw.outstanding ?? Math.max(0, grand - received - credited)),
  }
}

/*
 * What is due is worked out only in the database (invoice_settlement_totals: receipts net of refunds, split
 * receipts, credit and debit notes, no drafts). When it cannot be read the caller shows that, never a guess.
 */
function mapBalances(data: unknown): InvoiceBalance[] {
  return (Array.isArray(data) ? data : [])
    .map((raw) => mapBalance(raw as Record<string, unknown>))
    .filter((row): row is InvoiceBalance => row !== null)
}

export function invoiceDueLabel(grand: number, outstanding: number): 'Paid' | 'Part' | 'Unpaid' {
  if (outstanding <= 0.009) return 'Paid'
  if (grand > 0.009 && outstanding < grand - 0.009) return 'Part'
  return 'Unpaid'
}

export const INVOICE_AGE_BUCKETS = [
  { id: 'current', label: '0–30 days' },
  { id: 'd31_60', label: '31–60 days' },
  { id: 'd61_90', label: '61–90 days' },
  { id: 'over_90', label: 'Over 90 days' },
] as const

export type InvoiceAgeBucket = (typeof INVOICE_AGE_BUCKETS)[number]['id']

export type InvoiceAgeingRow = {
  bucket: InvoiceAgeBucket
  invoice_count: number
  outstanding: number
}

const AGE_BUCKET_LABEL: Record<InvoiceAgeBucket, string> = {
  current: '0–30',
  d31_60: '31–60',
  d61_90: '61–90',
  over_90: 'Over 90',
}

function parseIsoDate(value: string | null | undefined): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''))
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return { y, m: m - 1, d }
}

/** Whole days from the invoice date to as-of. A missing or future date is 0. */
export function invoiceAgeDays(invoiceDate: string | null | undefined, asOf = new Date()): number {
  const from = parseIsoDate(invoiceDate)
  if (!from) return 0
  const days = Math.floor(
    (Date.UTC(asOf.getFullYear(), asOf.getMonth(), asOf.getDate()) - Date.UTC(from.y, from.m, from.d)) / 86400000,
  )
  return days < 0 ? 0 : days
}

export function invoiceAgeBucket(invoiceDate: string | null | undefined, asOf = new Date()): InvoiceAgeBucket {
  const days = invoiceAgeDays(invoiceDate, asOf)
  if (days <= 30) return 'current'
  if (days <= 60) return 'd31_60'
  if (days <= 90) return 'd61_90'
  return 'over_90'
}

/** Settled invoices have no age. Open invoices read like "12d · 0–30". */
export function invoiceAgeLabel(
  invoiceDate: string | null | undefined,
  outstanding: number,
  asOf = new Date(),
): string {
  if (outstanding <= 0.009) return '—'
  return `${invoiceAgeDays(invoiceDate, asOf)}d · ${AGE_BUCKET_LABEL[invoiceAgeBucket(invoiceDate, asOf)]}`
}

export function emptyInvoiceAgeing(): InvoiceAgeingRow[] {
  return INVOICE_AGE_BUCKETS.map((bucket) => ({
    bucket: bucket.id,
    invoice_count: 0,
    outstanding: 0,
  }))
}

function asOfIso(asOf: Date): string {
  const month = String(asOf.getMonth() + 1).padStart(2, '0')
  const day = String(asOf.getDate()).padStart(2, '0')
  return `${asOf.getFullYear()}-${month}-${day}`
}

function normalizeAgeing(raw: unknown[]): InvoiceAgeingRow[] {
  const byBucket = new Map<InvoiceAgeBucket, InvoiceAgeingRow>()
  for (const item of raw) {
    const row = item as { bucket?: unknown; invoice_count?: unknown; outstanding?: unknown }
    const bucket = String(row.bucket ?? '')
    if (bucket !== 'current' && bucket !== 'd31_60' && bucket !== 'd61_90' && bucket !== 'over_90') continue
    byBucket.set(bucket, {
      bucket,
      invoice_count: Math.max(0, Math.trunc(Number(row.invoice_count) || 0)),
      outstanding: money(row.outstanding),
    })
  }
  return INVOICE_AGE_BUCKETS.map(
    (bucket) => byBucket.get(bucket.id) ?? { bucket: bucket.id, invoice_count: 0, outstanding: 0 },
  )
}

export async function listInvoiceAgeBucketPage(args: {
  bucket: InvoiceAgeBucket
  search?: string
  page: number
  pageSize: number
  asOf?: Date
}): Promise<{ ids: string[]; total: number }> {
  const asOf = args.asOf ?? new Date()
  const limit = Math.min(50, Math.max(1, args.pageSize))
  const offset = (Math.max(1, args.page) - 1) * limit
  const search = (args.search ?? '').trim().slice(0, 80)
  const { data, error } = await supabase.rpc('invoice_ids_for_age_bucket', {
    p_bucket: args.bucket,
    p_as_of: asOfIso(asOf),
    p_search: search,
    p_limit: limit,
    p_offset: offset,
  })
  if (error) throw error
  const found = Array.isArray(data) ? data : []
  const ids = found
    .map((raw) => String((raw as { invoice_id?: unknown }).invoice_id ?? '').trim())
    .filter(Boolean)
  const total =
    found.length === 0
      ? 0
      : Math.max(0, Math.trunc(Number((found[0] as { total_count?: unknown }).total_count) || 0))
  return { ids, total }
}

/** True only for an open invoice older than 90 days. */
export async function invoiceNeedsReminder(
  invoiceDate: string | null | undefined,
  outstanding: number,
  asOf = new Date(),
): Promise<boolean> {
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(String(invoiceDate ?? ''))?.[1] ?? null
  const { data, error } = await supabase.rpc('invoice_needs_reminder', {
    p_invoice_date: iso,
    p_outstanding: outstanding,
    p_as_of: asOfIso(asOf),
  })
  if (!error && typeof data === 'boolean') return data
  return outstanding > 0.009 && invoiceAgeBucket(invoiceDate, asOf) === 'over_90'
}

export async function listInvoiceAgeing(asOf = new Date()): Promise<InvoiceAgeingRow[]> {
  const { data, error } = await supabase.rpc('invoice_ageing_summary', { p_as_of: asOfIso(asOf) })
  if (error) throw error
  return normalizeAgeing(Array.isArray(data) ? data : [])
}

export async function listInvoiceOutstanding(ids: string[]): Promise<InvoiceBalance[]> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, 200)
  if (unique.length === 0) return []
  const { data, error } = await supabase.rpc('invoice_outstanding_for', { p_invoice_ids: unique })
  if (error) throw error
  return mapBalances(data)
}

export type ReceivablesReconciliation = {
  client_id: string
  party_name: string
  /** Opening balance, above zero = Dr. */
  opening: number
  /** Sum of the per-invoice outstanding (what the invoice list and ageing show). */
  open_invoices: number
  /** Advances and other credit not applied to an open invoice. */
  on_account: number
  /** Party balance, above zero = Dr. Always opening + open_invoices − on_account. */
  balance: number
  balance_side: 'Dr' | 'Cr'
}

/**
 * Ties the ageing total to the party balances (Ledger > Debtors): for every party,
 * balance = opening + open invoices − on-account credit. Pass a client id for one party.
 * A missing function returns no rows.
 */
export async function listReceivablesReconciliation(clientId?: string): Promise<ReceivablesReconciliation[]> {
  const id = (clientId ?? '').trim()
  const { data, error } = await supabase.rpc('finance_receivables_reconciliation', id ? { p_client_id: id } : {})
  if (error || !Array.isArray(data)) return []
  return data.map((raw) => {
    const row = raw as Record<string, unknown>
    return {
      client_id: String(row.client_id ?? ''),
      party_name: String(row.party_name ?? ''),
      opening: money(row.opening),
      open_invoices: money(row.open_invoices),
      on_account: money(row.on_account),
      balance: money(row.balance),
      balance_side: row.balance_side === 'Cr' ? 'Cr' : 'Dr',
    }
  })
}

export type PurchaseOutstanding = {
  bill_id: string
  outstanding: number
}

/** Bill total until payments made and debit notes exist. A missing function returns no rows. */
export async function listPurchaseOutstanding(ids: string[]): Promise<PurchaseOutstanding[]> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, 200)
  if (unique.length === 0) return []
  const { data, error } = await supabase.rpc('purchase_outstanding_for', { p_bill_ids: unique })
  if (error || !Array.isArray(data)) return []
  return data.flatMap((raw) => {
    const row = raw as Record<string, unknown>
    const billId = String(row.bill_id ?? '').trim()
    if (!billId) return []
    return [{ bill_id: billId, outstanding: money(row.outstanding) }]
  })
}

export type InvoiceSettlement = {
  kind: 'receipt' | 'credit_note' | 'sales_debit_note'
  document_id: string
  document_number: string
  document_date: string
  amount: number
}

function mapSettlement(raw: Record<string, unknown>): InvoiceSettlement | null {
  const kind =
    raw.kind === 'credit_note' || raw.kind === 'receipt' || raw.kind === 'sales_debit_note'
      ? raw.kind
      : null
  const documentNumber = String(raw.document_number ?? '').trim()
  if (!kind || !documentNumber) return null
  return {
    kind,
    document_id: String(raw.document_id ?? ''),
    document_number: documentNumber,
    document_date: String(raw.document_date ?? '').slice(0, 10),
    amount: money(raw.amount),
  }
}

export async function listInvoiceSettlements(clientId: string, invoiceNumber: string): Promise<InvoiceSettlement[]> {
  const id = clientId.trim()
  const number = invoiceNumber.trim()
  if (!id || !number) return []
  const { data, error } = await supabase.rpc('invoice_settlements', {
    p_client_id: id,
    p_invoice_number: number,
  })
  if (error) throw error
  return (Array.isArray(data) ? data : [])
    .map((raw) => mapSettlement(raw as Record<string, unknown>))
    .filter((row): row is InvoiceSettlement => row !== null)
    .slice(0, 50)
}

export type PurchaseBillOption = {
  bill_id: string
  bill_number: string
  outstanding: number
}

export async function listOpenPurchaseBills(clientId: string): Promise<PurchaseBillOption[]> {
  const id = clientId.trim()
  if (!id) return []
  const { data, error } = await supabase
    .from('finance_purchase_bills')
    .select('id, purchase_bill_number, grand_total, purchase_status')
    .eq('client_id', id)
    .neq('purchase_status', 'cancelled')
    .order('purchase_date', { ascending: false })
    .limit(200)
  if (error || !Array.isArray(data)) return []
  const rows = data as Array<{ id?: string; purchase_bill_number?: string; grand_total?: unknown }>
  const balances = await listPurchaseOutstanding(rows.map((row) => String(row.id ?? '')))
  const byId = new Map(balances.map((row) => [row.bill_id, row.outstanding]))
  return rows.flatMap((row) => {
    const billId = String(row.id ?? '').trim()
    const billNumber = String(row.purchase_bill_number ?? '').trim()
    if (!billId || !billNumber) return []
    const outstanding = byId.has(billId) ? byId.get(billId)! : money(row.grand_total)
    return outstanding > 0.009 ? [{ bill_id: billId, bill_number: billNumber, outstanding }] : []
  })
}

export type PurchaseSettlement = {
  kind: 'payment_made' | 'debit_note'
  document_id: string
  document_number: string
  document_date: string
  amount: number
}

export async function listPurchaseSettlements(clientId: string, billNumber: string): Promise<PurchaseSettlement[]> {
  const id = clientId.trim()
  const number = billNumber.trim()
  if (!id || !number) return []
  const { data, error } = await supabase.rpc('purchase_settlements', {
    p_client_id: id,
    p_bill_number: number,
  })
  if (error || !Array.isArray(data)) return []
  return data.flatMap((raw) => {
    const row = raw as Record<string, unknown>
    const kind = row.kind === 'payment_made' || row.kind === 'debit_note' ? row.kind : null
    const documentNumber = String(row.document_number ?? '').trim()
    if (!kind || !documentNumber) return []
    const settlement: PurchaseSettlement = {
      kind,
      document_id: String(row.document_id ?? ''),
      document_number: documentNumber,
      document_date: String(row.document_date ?? '').slice(0, 10),
      amount: money(row.amount),
    }
    return [settlement]
  }).slice(0, 50)
}

export type ReceiptOption = {
  receipt_number: string
  amount: number
}

export async function listClientReceipts(clientId: string): Promise<ReceiptOption[]> {
  const id = clientId.trim()
  if (!id) return []
  const { data, error } = await supabase
    .from('finance_booked_transactions')
    .select('receipt_number, amount')
    .eq('client_id', id)
    .eq('payment_flow', 'in')
    .order('txn_date', { ascending: false })
    .limit(50)
  if (error || !Array.isArray(data)) return []
  return (data as Array<{ receipt_number?: string | null; amount?: unknown }>).flatMap((row) => {
    const receiptNumber = String(row.receipt_number ?? '').trim()
    if (!receiptNumber) return []
    return [{ receipt_number: receiptNumber, amount: money(row.amount) }]
  })
}

/** What a saved receipt puts on each invoice, as the books count it now. */
export async function listReceiptAllocations(receiptId: string): Promise<Array<{ invoice: string; amount: number }>> {
  const { data, error } = await supabase
    .from('finance_receipt_allocations')
    .select('invoice_number, amount')
    .eq('receipt_id', receiptId)
  if (error) throw error
  return (data ?? []).map((row) => ({ invoice: String(row.invoice_number ?? ''), amount: money(row.amount) }))
}

export async function listClientInvoiceBalances(clientId: string): Promise<InvoiceBalance[]> {
  const id = clientId.trim()
  if (!id) return []
  const { data, error } = await supabase.rpc('client_invoice_balances', { p_client_id: id })
  if (error) throw error
  return mapBalances(data)
}
