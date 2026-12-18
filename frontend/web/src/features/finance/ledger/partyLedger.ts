import { supabase } from '@/lib/supabaseClient'

/** Which books of the party the statement covers. */
export type PartyLedgerSide = 'sale' | 'purchase' | 'both'

/** One line of a party's account: a document or a payment, as a debit or a credit to the party. */
export type PartyLedgerEntry = {
  id: string
  date: string
  voucherType: string
  voucherNumber: string
  particulars: string
  debit: number
  credit: number
  /** Page that opens this document for editing. */
  route: string
}

export type PartyLedger = {
  partyName: string
  /** Opening balance from the party master: positive is Dr, negative is Cr. */
  opening: number
  entries: PartyLedgerEntry[]
}

/** A statement line with the balance after it (positive is Dr). */
export type PartyLedgerLine = PartyLedgerEntry & { balance: number }

export type PartyLedgerStatement = {
  /** Balance before the first line shown: master opening plus everything before the From date. */
  broughtForward: number
  lines: PartyLedgerLine[]
  totalDebit: number
  totalCredit: number
  closing: number
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Same rule as the database's finance_document_booked: cancelled and draft documents are not in the books. */
function booked(status: unknown, statusLabel: unknown): boolean {
  const s = String(status ?? '')
  if (s === 'cancelled') return false
  return !(s !== 'accepted' && String(statusLabel ?? '').trim().toLowerCase() === 'draft')
}

type DocSource = {
  table: string
  date: string
  number: string
  status: string
  voucherType: string
  side: 'sale' | 'purchase'
  /** True when the document is a debit to the party's account. */
  debit: boolean
  route: string
}

const DOC_SOURCES: DocSource[] = [
  { table: 'finance_tax_invoices', date: 'tax_date', number: 'tax_invoice_number', status: 'tax_status', voucherType: 'Tax Invoice', side: 'sale', debit: true, route: '/finance/sale/invoice' },
  { table: 'finance_sales_debit_notes', date: 'sales_debit_note_date', number: 'sales_debit_note_number', status: 'sales_debit_note_status', voucherType: 'Debit Note', side: 'sale', debit: true, route: '/finance/sale/debit-note' },
  { table: 'finance_credit_notes', date: 'credit_note_date', number: 'credit_note_number', status: 'credit_note_status', voucherType: 'Credit Note', side: 'sale', debit: false, route: '/finance/sale/credit-note' },
  { table: 'finance_purchase_bills', date: 'purchase_date', number: 'purchase_bill_number', status: 'purchase_status', voucherType: 'Purchase Bill', side: 'purchase', debit: false, route: '/finance/purchase/bill' },
  { table: 'finance_debit_notes', date: 'debit_note_date', number: 'debit_note_number', status: 'debit_note_status', voucherType: 'Purchase Debit Note', side: 'purchase', debit: true, route: '/finance/purchase/debit-note' },
]

const MODE_LABEL: Record<string, string> = { cash: 'Cash', bank: 'Bank', neft_rtgs: 'NEFT / RTGS', upi: 'UPI', cheque: 'Cheque' }

/**
 * Everything in one party's account: invoices, notes, bills, receipts, payments and refunds.
 * The figures follow the same rules as the Ledger list (finance_client_balances / finance_vendor_balances),
 * so the closing balance here is the balance shown in the list.
 */
export async function fetchPartyLedger(clientId: string, side: PartyLedgerSide): Promise<PartyLedger> {
  const wants = (s: 'sale' | 'purchase') => side === 'both' || side === s
  const sources = DOC_SOURCES.filter((source) => wants(source.side))

  const partyRequest = supabase
    .from('clients')
    .select('company_name, company_type, opening_balance, balance_type')
    .eq('id', clientId)
    .maybeSingle()
  const docRequests = sources.map((source) =>
    supabase
      .from(source.table)
      .select(`id, ${source.date}, ${source.number}, ${source.status}, grand_total, status_label:extra->>status_label, reference_no:extra->>reference_no, vendor_invoice_no:extra->>vendor_invoice_no`)
      .eq('client_id', clientId)
      .limit(5000),
  )
  const txnRequest = supabase
    .from('transactions')
    .select('id, receipt_number, txn_date, amount, payment_flow, mode_of_payment, description, book:extra->>book, reference_no:extra->>reference_no')
    .eq('client_id', clientId)
    .limit(5000)

  const [party, txns, ...docs] = await Promise.all([partyRequest, txnRequest, ...docRequests])
  if (party.error) throw party.error
  if (txns.error) throw txns.error

  const p = (party.data ?? {}) as Record<string, unknown>
  const isVendor = String(p.company_type ?? '').trim().toLowerCase() === 'vendor'
  const openingAmount = Math.max(0, Number(p.opening_balance) || 0)
  const openingIsCr = String(p.balance_type ?? '').trim().toLowerCase() === 'cr'
  // A vendor's opening balance belongs to the purchase side, everyone else's to the sale side.
  const opening = wants(isVendor ? 'purchase' : 'sale') ? openingAmount * (openingIsCr ? -1 : 1) : 0

  const entries: PartyLedgerEntry[] = []
  docs.forEach((result, index) => {
    if (result.error) throw result.error
    const source = sources[index]
    for (const raw of (result.data ?? []) as unknown as Record<string, unknown>[]) {
      if (!booked(raw[source.status], raw.status_label)) continue
      const amount = Number(raw.grand_total) || 0
      const reference = String(raw.reference_no ?? '').trim()
      const vendorInvoice = String(raw.vendor_invoice_no ?? '').trim()
      entries.push({
        id: String(raw.id ?? ''),
        date: String(raw[source.date] ?? '').slice(0, 10),
        voucherType: source.voucherType,
        voucherNumber: String(raw[source.number] ?? ''),
        particulars: vendorInvoice ? `Vendor Invoice ${vendorInvoice}` : reference ? `Against ${reference}` : '',
        debit: source.debit ? amount : 0,
        credit: source.debit ? 0 : amount,
        route: source.route,
      })
    }
  })

  for (const raw of (txns.data ?? []) as unknown as Record<string, unknown>[]) {
    const amount = Number(raw.amount) || 0
    const book = String(raw.book ?? '')
    const flow = String(raw.payment_flow ?? '')
    let voucherType = ''
    let route = ''
    let debit = false
    if (flow === 'in' && wants('sale')) {
      voucherType = 'Receipt'
      route = '/finance/sale/payment-receipt'
    } else if (flow === 'out' && book === 'refund' && wants('sale')) {
      voucherType = 'Refund'
      route = '/finance/sale/refund'
      debit = true
    } else if (flow === 'out' && book === 'payment_made' && wants('purchase')) {
      voucherType = 'Payment Made'
      route = '/finance/purchase/payment'
      debit = true
    } else continue
    const mode = String(raw.mode_of_payment ?? '')
    const reference = String(raw.reference_no ?? '').trim()
    const note = String(raw.description ?? '').trim()
    entries.push({
      id: String(raw.id ?? ''),
      date: String(raw.txn_date ?? '').slice(0, 10),
      voucherType,
      voucherNumber: String(raw.receipt_number ?? ''),
      particulars: [MODE_LABEL[mode] ?? mode, reference ? `Against ${reference}` : '', note].filter(Boolean).join(' · '),
      debit: debit ? amount : 0,
      credit: debit ? 0 : amount,
      route,
    })
  }

  // Oldest first; on one day the documents come before the money that settles them.
  const rank = (e: PartyLedgerEntry) => (e.voucherType === 'Receipt' || e.voucherType === 'Payment Made' || e.voucherType === 'Refund' ? 1 : 0)
  entries.sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b) || a.voucherNumber.localeCompare(b.voucherNumber, undefined, { numeric: true }))

  return { partyName: String(p.company_name ?? '').trim(), opening: round2(opening), entries }
}

/** The statement for a date range: balance brought forward, each line with its running balance, totals and closing. */
export function buildPartyStatement(ledger: PartyLedger, from: string, to: string): PartyLedgerStatement {
  let balance = ledger.opening
  let broughtForward = ledger.opening
  let totalDebit = 0
  let totalCredit = 0
  const lines: PartyLedgerLine[] = []
  for (const entry of ledger.entries) {
    if (to && entry.date > to) continue
    balance = round2(balance + entry.debit - entry.credit)
    if (from && entry.date < from) {
      broughtForward = balance
      continue
    }
    totalDebit = round2(totalDebit + entry.debit)
    totalCredit = round2(totalCredit + entry.credit)
    lines.push({ ...entry, balance })
  }
  return { broughtForward, lines, totalDebit, totalCredit, closing: balance }
}
