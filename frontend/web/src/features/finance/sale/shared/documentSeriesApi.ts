import { supabase } from '@/lib/supabaseClient'

export type DocumentSeriesRow = {
  doc_type: string
  prefix: string
  next_number: number
  pad_width: number
}

const DOC_TYPE_BY_KIND: Record<string, string> = {
  quotation: 'QUOTATION',
  proformaInvoice: 'PROFORMA',
  invoice: 'TAX_INVOICE',
  creditNote: 'CREDIT_NOTE',
  paymentReceipt: 'PAYMENT_RECEIPT',
  purchase: 'PURCHASE',
  paymentMade: 'PAYMENT_MADE',
  debitNote: 'DEBIT_NOTE',
  purchaseOrder: 'PURCHASE_ORDER',
  expense: 'EXPENSE',
  refund: 'REFUND',
  salesDebitNote: 'SALES_DEBIT_NOTE',
  journal: 'JOURNAL',
}

export function seriesDocType(kind: string): string | null {
  return DOC_TYPE_BY_KIND[kind] ?? null
}

export function sampleDocumentNumber(prefix: string, padWidth: number, nextNumber = 1): string {
  const width = Math.min(8, Math.max(1, padWidth))
  return `${prefix}${String(nextNumber).padStart(width, '0')}`
}

export async function allocateDocumentNumber(kind: string): Promise<string | null> {
  const docType = seriesDocType(kind)
  if (!docType) return null
  const { data, error } = await supabase.rpc('next_document_number', { p_doc_type: docType })
  if (error) {
    if (error.code === '42883' || error.code === 'PGRST202') return null
    throw error
  }
  const number = String(data ?? '').trim()
  return number || null
}

/**
 * The number the next save will get, WITHOUT taking it. Opening a New form shows this; the number is
 * only taken from the series when the document is saved, so a form opened and closed leaves no gap.
 * Null when the series cannot be read (no series for this kind, or no right to see it).
 */
export async function peekDocumentNumber(kind: string): Promise<string | null> {
  const docType = seriesDocType(kind)
  if (!docType) return null
  const { data, error } = await supabase
    .from('document_series')
    .select('prefix, next_number, pad_width')
    .eq('doc_type', docType)
    .maybeSingle()
  if (error || !data) return null
  const row = data as { prefix?: string | null; next_number?: number | null; pad_width?: number | null }
  const next = Number(row.next_number)
  if (!Number.isFinite(next) || next < 1) return null
  return sampleDocumentNumber(String(row.prefix ?? ''), Number(row.pad_width ?? 4) || 4, next)
}

/**
 * Gives a number back to the series when the document that held it is deleted and it was the last one
 * taken, so the next document reuses it. Does nothing in every other case (an older number, a number
 * typed by hand, or a user who may not change the series). Never throws.
 */
export async function releaseDocumentNumber(kind: string, number: string): Promise<void> {
  const docType = seriesDocType(kind)
  const wanted = number.trim()
  if (!docType || !wanted) return
  try {
    const { data } = await supabase
      .from('document_series')
      .select('prefix, next_number, pad_width')
      .eq('doc_type', docType)
      .maybeSingle()
    const row = data as { prefix?: string | null; next_number?: number | null; pad_width?: number | null } | null
    const next = Number(row?.next_number)
    if (!row || !Number.isFinite(next) || next <= 1) return
    const last = sampleDocumentNumber(String(row.prefix ?? ''), Number(row.pad_width ?? 4) || 4, next - 1)
    if (last !== wanted) return
    // Only when nobody took another number meanwhile.
    await supabase.from('document_series').update({ next_number: next - 1 }).eq('doc_type', docType).eq('next_number', next)
  } catch {
    /* the series stays as it is */
  }
}

/** The number a New form shows. `preview` true = not taken yet, see settleDocumentNumber. */
export type NumberPreview = { number: string; preview: boolean }

/**
 * Number for a New form: a preview of the series' next number when the series can be read, else the
 * number from `fallback` (which may take one straight away, as before).
 */
export async function previewDocumentNumber(
  kind: string,
  fallback: () => Promise<string> | string,
): Promise<NumberPreview> {
  const peeked = await peekDocumentNumber(kind).catch(() => null)
  if (peeked) return { number: peeked, preview: true }
  return { number: await fallback(), preview: false }
}

/**
 * The number to save a new document under. When the form still shows the untouched preview the real
 * number is taken from the series now; a number typed by hand is used as typed.
 */
export async function settleDocumentNumber(
  kind: string,
  typed: string,
  shown: NumberPreview | null,
): Promise<string> {
  const number = typed.trim()
  if (!shown?.preview || number !== shown.number) return number
  const taken = await allocateDocumentNumber(kind)
  return taken ?? number
}

export async function listDocumentSeries(): Promise<DocumentSeriesRow[]> {
  const { data, error } = await supabase
    .from('document_series')
    .select('doc_type, prefix, next_number, pad_width')
    .order('doc_type')
  if (error) throw error
  return (Array.isArray(data) ? data : []).map((raw) => {
    const row = raw as Record<string, unknown>
    return {
      doc_type: String(row.doc_type ?? ''),
      prefix: String(row.prefix ?? ''),
      next_number: Number(row.next_number ?? 1) || 1,
      pad_width: Number(row.pad_width ?? 4) || 4,
    }
  })
}


/** Prefix and the next running number together (a new financial year starts the series again at 1). */
export async function saveDocumentSeries(docType: string, prefix: string, nextNumber: number) {
  const { error } = await supabase
    .from('document_series')
    .update({ prefix: prefix.trim(), next_number: nextNumber })
    .eq('doc_type', docType)
  if (error) throw error
}
