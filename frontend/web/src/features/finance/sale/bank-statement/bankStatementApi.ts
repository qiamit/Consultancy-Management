import { fetchAllRows } from '@/lib/fetchAllRows'
import { addDaysIso } from '@/lib/localDate'
import { supabase } from '@/lib/supabaseClient'
import { listInvoiceOutstanding } from '../shared/invoiceBalanceApi'
import { DATE_ROOM, type AppReceipt, type OpenInvoice } from './bankStatement'

type Client = { company_name: string | null } | null
type ReceiptRow = { id: string; receipt_number: string | null; txn_date: string; client_id: string | null; amount: number | null; tds_amount: number | null; mode_of_payment: string | null; remarks: string | null; client: Client }
type InvoiceRow = { id: string; tax_invoice_number: string | null; tax_date: string | null; client_id: string | null; grand_total: number | null; tax_total: number | null; client: Client }

/** Receipts in the books around the days of the statement; cash never reaches it. */
export async function fetchReceiptsAround(from: string, to: string): Promise<AppReceipt[]> {
  const rows = await fetchAllRows<ReceiptRow>((start, end) =>
    supabase
      .from('finance_booked_transactions')
      .select('id, receipt_number, txn_date, client_id, amount, tds_amount, mode_of_payment, remarks:extra->>remarks, client:clients(company_name)')
      .eq('payment_flow', 'in')
      .gte('txn_date', addDaysIso(from, -DATE_ROOM))
      .lte('txn_date', addDaysIso(to, DATE_ROOM))
      .order('txn_date', { ascending: true })
      .order('id', { ascending: true })
      .range(start, end)
      .returns<ReceiptRow[]>(),
  )
  return rows
    .filter((r) => r.mode_of_payment !== 'cash')
    .map((r) => ({
      id: r.id,
      number: r.receipt_number ?? '',
      date: r.txn_date,
      clientId: r.client_id ?? '',
      client: r.client?.company_name ?? '',
      amount: Number(r.amount) || 0,
      tds: Number(r.tds_amount) || 0,
      remarks: r.remarks ?? '',
    }))
}

const CHUNK = 200

/** Every invoice that still has money due, oldest first. The amount due comes from the database, as everywhere. */
export async function fetchOpenInvoices(): Promise<OpenInvoice[]> {
  const rows = await fetchAllRows<InvoiceRow>((start, end) =>
    supabase
      .from('finance_tax_invoices')
      .select('id, tax_invoice_number, tax_date, client_id, grand_total, tax_total, client:clients(company_name)')
      .order('tax_date', { ascending: true })
      .order('id', { ascending: true })
      .range(start, end)
      .returns<InvoiceRow[]>(),
  )
  const ids = rows.map((r) => r.id)
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK))
  const due = new Map((await Promise.all(chunks.map(listInvoiceOutstanding))).flat().map((b) => [b.invoice_id, b.outstanding]))
  return rows.flatMap((r) => {
    const open = due.get(r.id) ?? 0
    if (open < 1 || !r.client_id) return []
    const grandTotal = Number(r.grand_total) || 0
    return [{ number: r.tax_invoice_number ?? '', date: r.tax_date ?? '', clientId: r.client_id, client: r.client?.company_name ?? '', due: open, grandTotal, taxable: grandTotal - (Number(r.tax_total) || 0) }]
  })
}
