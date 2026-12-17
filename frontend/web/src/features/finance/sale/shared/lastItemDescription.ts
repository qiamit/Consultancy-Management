import { supabase } from '@/lib/supabaseClient'
import type { BookDocumentKind } from '@/features/settings/lab-settings/documentTemplateTypes'

type SavedLine = { itemCode: string; details: string; savedAt: string }

const SALE_LINES = [
  'finance_proforma_invoice_lines',
  'finance_tax_invoice_lines',
  'finance_credit_note_lines',
  'finance_sales_debit_note_lines',
]
const PURCHASE_LINES = [
  'finance_purchase_bill_lines',
  'finance_purchase_order_lines',
  'finance_debit_note_lines',
]
const PURCHASE_KINDS = new Set<string>(['purchase', 'purchaseOrder', 'debitNote'])

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * The description typed under this item when it was last saved on a document, '' when there is none (owner,
 * 17 Dec 2026). Read from the saved documents themselves, so nothing extra is stored: sale documents share one
 * memory and purchase documents another. A table the user may not read is simply left out.
 */
export async function fetchLastItemDescription(
  kind: BookDocumentKind,
  itemName: string,
  itemCode: string,
): Promise<string> {
  const name = itemName.trim()
  if (!name) return ''
  const code = itemCode.trim()
  const purchase = PURCHASE_KINDS.has(kind)
  const reads = (purchase ? PURCHASE_LINES : SALE_LINES).map(async (table): Promise<SavedLine[]> => {
    const query = supabase
      .from(table)
      .select('extra, created_at')
      .eq('item_description', name)
      .not('extra->>details', 'is', null)
    const { data, error } = await (code ? query.eq('extra->>item_code', code) : query.is('extra->>item_code', null))
      .order('created_at', { ascending: false })
      .limit(5)
    if (error) return []
    return ((data ?? []) as Array<{ extra: Record<string, unknown> | null; created_at: string }>).map((r) => ({
      itemCode: text(r.extra?.item_code),
      details: text(r.extra?.details),
      savedAt: r.created_at,
    }))
  })
  if (!purchase) {
    reads.push(
      (async () => {
        const query = supabase
          .from('quotation_line_items')
          .select('item_code, details, created_at')
          .eq('description', name)
          .not('details', 'is', null)
        const { data, error } = await (code ? query.eq('item_code', code) : query.is('item_code', null))
          .order('created_at', { ascending: false })
          .limit(5)
        if (error) return []
        return ((data ?? []) as Array<{ item_code: string | null; details: string | null; created_at: string }>).map((r) => ({
          itemCode: text(r.item_code),
          details: text(r.details),
          savedAt: r.created_at,
        }))
      })(),
    )
  }
  const saved = (await Promise.all(reads))
    .flat()
    // Many items of the master share a name ("Technical Consultancy for Getting BIS License"); the code tells them
    // apart, so another item's text never comes up.
    .filter((l) => l.details && l.itemCode === code)
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
  return saved[0]?.details ?? ''
}
