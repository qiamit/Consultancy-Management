import { supabase } from '@/lib/supabaseClient'
import type { QuotationRow } from '../quotation/types'

/**
 * In-memory snapshot of invoice / credit note / receipt totals loaded from Postgres
 * (see `refreshSaleLedgerCache`). Keeps balance helpers synchronous.
 */
const documentCache: Partial<Record<string, QuotationRow[]>> = {}

export function setSaleDocumentCache(kind: string, rows: QuotationRow[]): void {
  documentCache[kind] = rows
  // The documents were just reloaded, so the party balances are reloaded with them.
  if (kind === 'invoice') void refreshClientBalances()
}

/**
 * Party balances from the database function `finance_client_balances`: the one place a client's
 * balance is worked out (Ledger > Debtors and the balance sheet read the same function).
 * Signed: above zero the client owes us (Dr), below zero we hold an advance or owe a credit (Cr).
 * `null` until the first load, or when the function cannot be read.
 */
let serverBalances: Map<string, number> | null = null
let serverBalancesLoading: Promise<void> | null = null

const BALANCE_PAGE = 1000

async function loadClientBalances(): Promise<void> {
  const next = new Map<string, number>()
  for (let from = 0; ; from += BALANCE_PAGE) {
    const { data, error } = await supabase
      .rpc('finance_client_balances')
      .range(from, from + BALANCE_PAGE - 1)
    if (error || !Array.isArray(data)) {
      serverBalances = null
      return
    }
    for (const raw of data) {
      const row = raw as { client_id?: string | null; balance?: unknown }
      const id = String(row.client_id ?? '').trim()
      const balance = Number(row.balance)
      if (id && Number.isFinite(balance)) next.set(id, balance)
    }
    if (data.length < BALANCE_PAGE) break
  }
  serverBalances = next
}

/** Reloads every party balance. Calls made while a load is running share that load. */
export function refreshClientBalances(): Promise<void> {
  if (!serverBalancesLoading) {
    serverBalancesLoading = loadClientBalances()
      .catch(() => {
        serverBalances = null
      })
      .finally(() => {
        serverBalancesLoading = null
      })
  }
  return serverBalancesLoading
}

/** One client's balance straight from the database, for screens that can wait for it. */
export async function fetchClientBalance(clientId: string): Promise<ClientLedgerBalance | null> {
  const id = clientId.trim()
  if (!id) return null
  const { data, error } = await supabase.rpc('finance_client_balances', { p_client_id: id })
  if (error || !Array.isArray(data) || data.length === 0) return null
  const balance = Number((data[0] as { balance?: unknown }).balance)
  return Number.isFinite(balance) ? balanceFromSigned(balance) : null
}

function balanceFromSigned(signed: number): ClientLedgerBalance {
  const rounded = Math.round(signed * 100) / 100
  if (rounded < 0) return { amount: Math.abs(rounded), type: 'Cr' }
  return { amount: Math.abs(rounded), type: 'Dr' }
}

export function loadSaleDocumentRows(kind: string): QuotationRow[] {
  return documentCache[kind] ?? []
}

function sameClient(row: QuotationRow, clientId: string, clientName: string): boolean {
  const id = clientId.trim()
  if (id && row.client_id && row.client_id === id) return true
  const name = clientName.trim().toLowerCase()
  if (!name) return false
  return String(row.client_name ?? '').trim().toLowerCase() === name
}

function rowAmount(row: QuotationRow): number {
  const n = Number(row.grand_total)
  return Number.isFinite(n) ? Math.max(0, n) : 0
}

export type ClientLedgerBalance = {
  amount: number
  type: 'Dr' | 'Cr'
}

/**
 * Client balance = opening + tax invoices + sales debit notes − credit notes − receipts + refunds.
 * Receipts count at their full amount (cash received plus TDS the client deducted), because TDS also
 * settles the invoice. Draft and cancelled invoices and proforma invoices are not booked.
 *
 * The figure comes from the database (`finance_client_balances`), so it is the same number as
 * Ledger > Debtors. `excludeReceiptId` gives the balance as it was before that receipt.
 * Only when the database figure is not loaded is it worked out here from the document snapshot,
 * which cannot tell a draft invoice from an issued one.
 */
export function computeClientSaleBalance(opts: {
  clientId: string
  clientName: string
  openingBalance?: number
  openingType?: 'Dr' | 'Cr'
  excludeReceiptId?: string | null
  /** Extra debit (e.g. quotations converted to Invoice in DB). */
  extraDebit?: number
}): ClientLedgerBalance {
  const extraDebit = Math.max(0, Number(opts.extraDebit ?? 0) || 0)
  const clientId = opts.clientId.trim()
  const fromServer = clientId ? serverBalances?.get(clientId) : undefined
  if (fromServer !== undefined) {
    let signed = fromServer + extraDebit
    if (opts.excludeReceiptId) {
      const receipt = loadSaleDocumentRows('paymentReceipt').find((row) => row.id === opts.excludeReceiptId)
      if (receipt && sameClient(receipt, opts.clientId, opts.clientName)) signed += rowAmount(receipt)
    }
    return balanceFromSigned(signed)
  }

  const opening = Math.max(0, Number(opts.openingBalance ?? 0) || 0)
  let signed = opts.openingType === 'Cr' ? -opening : opening
  signed += extraDebit

  for (const row of loadSaleDocumentRows('invoice')) {
    if (sameClient(row, opts.clientId, opts.clientName)) signed += rowAmount(row)
  }
  for (const row of loadSaleDocumentRows('salesDebitNote')) {
    if (sameClient(row, opts.clientId, opts.clientName)) signed += rowAmount(row)
  }
  for (const row of loadSaleDocumentRows('creditNote')) {
    if (sameClient(row, opts.clientId, opts.clientName)) signed -= rowAmount(row)
  }
  for (const row of loadSaleDocumentRows('refund')) {
    if (sameClient(row, opts.clientId, opts.clientName)) signed += rowAmount(row)
  }
  for (const row of loadSaleDocumentRows('paymentReceipt')) {
    if (opts.excludeReceiptId && row.id === opts.excludeReceiptId) continue
    if (sameClient(row, opts.clientId, opts.clientName)) signed -= rowAmount(row)
  }

  return balanceFromSigned(signed)
}

export type ReceiptLedgerSnapshot = {
  opening: ClientLedgerBalance
  received: number
  after: ClientLedgerBalance
}

export function receiptLedgerSnapshot(
  row: QuotationRow,
  openingFromMaster?: { amount: number; type: 'Dr' | 'Cr' },
): ReceiptLedgerSnapshot {
  const opening = computeClientSaleBalance({
    clientId: row.client_id ?? '',
    clientName: row.client_name ?? '',
    openingBalance: openingFromMaster?.amount ?? 0,
    openingType: openingFromMaster?.type === 'Cr' ? 'Cr' : 'Dr',
    excludeReceiptId: row.id,
  })
  const received = rowAmount(row)
  const signed =
    (opening.type === 'Cr' ? -opening.amount : opening.amount) - received
  return { opening, received, after: balanceFromSigned(signed) }
}
