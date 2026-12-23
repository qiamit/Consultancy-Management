import { supabase } from '@/lib/supabaseClient'
import type { BookDocumentKind } from '@/features/settings/lab-settings/documentTemplateTypes'

/** A line saved earlier: the text typed under the item, for which client, and when. */
export type SavedItemText = { clientId: string; details: string; savedAt: string }

type LineSource = { table: string; document: string; name: string; code: string; details: string }

const bookLines = (table: string, document: string): LineSource => ({
  table,
  document,
  name: 'item_description',
  code: 'extra->>item_code',
  details: 'extra->>details',
})
const SALE_LINES: LineSource[] = [
  bookLines('finance_proforma_invoice_lines', 'finance_proforma_invoices'),
  bookLines('finance_tax_invoice_lines', 'finance_tax_invoices'),
  bookLines('finance_credit_note_lines', 'finance_credit_notes'),
  bookLines('finance_sales_debit_note_lines', 'finance_sales_debit_notes'),
  { table: 'quotation_line_items', document: 'quotations', name: 'description', code: 'item_code', details: 'details' },
]
const PURCHASE_LINES: LineSource[] = [
  bookLines('finance_purchase_bill_lines', 'finance_purchase_bills'),
  bookLines('finance_purchase_order_lines', 'finance_purchase_orders'),
  bookLines('finance_debit_note_lines', 'finance_debit_notes'),
]
const PURCHASE_KINDS = new Set<string>(['purchase', 'purchaseOrder', 'debitNote'])

/** Lines read per table when looking for a text used for several clients. */
const SHARED_LIMIT = 60

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * Which earlier text may be filled in for this client: the last one saved for the same client; else the last one
 * that was saved word for word for two or more clients. A text used for one other client only (their IS code,
 * their factory) is never offered.
 */
export function pickItemDescription(rows: SavedItemText[], clientId: string): string {
  const recent = rows
    .filter((row) => row.details)
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
  const own = clientId ? recent.find((row) => row.clientId === clientId) : undefined
  if (own) return own.details
  const clients = new Map<string, Set<string>>()
  for (const row of recent) {
    if (!row.clientId) continue
    clients.set(row.details, (clients.get(row.details) ?? new Set()).add(row.clientId))
  }
  return recent.find((row) => (clients.get(row.details)?.size ?? 0) > 1)?.details ?? ''
}

async function readLines(source: LineSource, name: string, code: string, clientId: string): Promise<SavedItemText[]> {
  let query = supabase
    .from(source.table)
    .select(`details:${source.details}, created_at, document:${source.document}!inner(client_id)`)
    .eq(source.name, name)
    .not(source.details, 'is', null)
  // Many items of the master share a name ("Technical Consultancy for Getting BIS License"); the code tells them
  // apart, so another item's text never comes up.
  query = code ? query.eq(source.code, code) : query.is(source.code, null)
  if (clientId) query = query.eq('document.client_id', clientId)
  const { data, error } = await query.order('created_at', { ascending: false }).limit(clientId ? 5 : SHARED_LIMIT)
  if (error) return []
  return ((data ?? []) as unknown as Array<{ details: unknown; created_at: string; document: { client_id: string | null } | null }>).map(
    (row) => ({ clientId: row.document?.client_id ?? '', details: text(row.details), savedAt: row.created_at }),
  )
}

/**
 * The description typed under this item when it was last saved (owner, 17 Dec 2026), '' when there is none that
 * fits this client: see pickItemDescription. Read from the saved documents themselves, so nothing extra is
 * stored: sale documents share one memory and purchase documents another. A table the user may not read is
 * simply left out.
 */
export async function fetchLastItemDescription(
  kind: BookDocumentKind,
  itemName: string,
  itemCode: string,
  clientId: string,
): Promise<string> {
  const name = itemName.trim()
  if (!name) return ''
  const sources = PURCHASE_KINDS.has(kind) ? PURCHASE_LINES : SALE_LINES
  const read = async (client: string) =>
    (await Promise.all(sources.map((source) => readLines(source, name, itemCode.trim(), client)))).flat()
  const own = clientId ? pickItemDescription(await read(clientId), clientId) : ''
  return own || pickItemDescription(await read(''), '')
}
