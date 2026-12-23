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

function requiredDocType(kind: string): string {
  const docType = seriesDocType(kind)
  if (!docType) throw new Error('This document has no number series.')
  return docType
}

/** A date input's value for the database, null while it is empty or half typed. */
function seriesDate(date: string | null | undefined): string | null {
  const iso = String(date ?? '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null
}

/**
 * Takes the next number of this kind's series. `date` is the document's own date: its financial year goes into
 * the number. A number that cannot be taken is an error, never a guess.
 */
export async function allocateDocumentNumber(kind: string, date?: string): Promise<string> {
  const { data, error } = await supabase.rpc('next_document_number', {
    p_doc_type: requiredDocType(kind),
    p_date: seriesDate(date),
  })
  if (error) throw error
  const number = String(data ?? '').trim()
  if (!number) throw new Error('The next document number could not be read. Try again.')
  return number
}

/**
 * The number the next save will get, WITHOUT taking it. Opening a New form shows this; the number is
 * only taken from the series when the document is saved, so a form opened and closed leaves no gap.
 */
export async function peekDocumentNumber(kind: string, date?: string): Promise<string> {
  const { data, error } = await supabase.rpc('peek_document_number', {
    p_doc_type: requiredDocType(kind),
    p_date: seriesDate(date),
  })
  if (error) throw error
  const number = String(data ?? '').trim()
  if (!number) throw new Error('You do not have edit access to this document series.')
  return number
}

/**
 * Gives a number back to the series when no document holds it any more and it was the last one taken, so the
 * next document reuses it. Does nothing in every other case. Never throws.
 */
export async function releaseDocumentNumber(kind: string, number: string): Promise<void> {
  const docType = seriesDocType(kind)
  const wanted = number.trim()
  if (!docType || !wanted) return
  try {
    await supabase.rpc('release_document_number', { p_doc_type: docType, p_number: wanted })
  } catch {
    /* the series stays as it is */
  }
}

/** The number a New form shows: only a preview until the save (see settleDocumentNumber). */
export type NumberPreview = { number: string; preview: boolean }

export async function previewDocumentNumber(kind: string, date?: string): Promise<NumberPreview> {
  return { number: await peekDocumentNumber(kind, date), preview: true }
}

/** True while the form still shows the untouched preview; a number typed by hand is used as typed. */
export function isPreviewNumber(typed: string, shown: NumberPreview | null): boolean {
  return Boolean(shown?.preview && typed.trim() === shown.number)
}

/** The number to save a new document under: the real one from the series, or the one typed by hand. */
export async function settleDocumentNumber(
  kind: string,
  typed: string,
  shown: NumberPreview | null,
  date?: string,
): Promise<string> {
  return isPreviewNumber(typed, shown) ? allocateDocumentNumber(kind, date) : typed.trim()
}

/**
 * Saves a document and its lines in one step on the server: both are stored, or neither is. With `takeNumber`
 * the number comes from the series in that same step, so a save that fails leaves no gap.
 */
export async function saveFinanceDocument(input: {
  kind: string
  id: string | null
  header: Record<string, unknown>
  lines: Array<Record<string, unknown>>
  takeNumber?: boolean
}): Promise<{ id: string; number: string }> {
  const { data, error } = await supabase.rpc('save_finance_document', {
    p_doc_type: requiredDocType(input.kind),
    p_id: input.id,
    p_header: input.header,
    p_lines: input.lines,
    p_take_number: Boolean(input.takeNumber && !input.id),
  })
  if (error) throw error
  const saved = data as { id?: string; number?: string } | null
  if (!saved?.id || !saved.number) throw new Error('The document could not be saved. Try again.')
  return { id: saved.id, number: saved.number }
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
