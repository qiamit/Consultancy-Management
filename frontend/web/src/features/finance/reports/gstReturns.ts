import { supabase } from '@/lib/supabaseClient'
import { isValidGstin } from '@/lib/indiaValidators'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { OTHER_COUNTRY_GST_CODE } from '@/lib/indiaGstStates'
import { companyStateCode, gstSupplyMode, isBookedDocument, partyStateCode, supplyModeForStates } from '@/features/finance/sale/shared/financeRules'
import { labGstIdentity } from '@/features/finance/sale/shared/saleDocumentsApi'
import { listGstPurchaseRegister } from '../books/booksApi'

/**
 * GSTR-1, GSTR-3B and GSTR-9 figures from the sale and purchase books, written as JSON files.
 *
 * Key names follow the layouts GST software exchanges with the portal (GSTR-1 and GSTR-3B: checked
 * against published samples; GSTR-9: no published sample was found, so its keys are not confirmed).
 * The files are working papers for the person who files the return, not a filed return.
 */

export type GstReturnKind = 'gstr1' | 'gstr3b' | 'gstr9'

type Tax = { txval: number; iamt: number; camt: number; samt: number; csamt: number }

/** One booked sale document with its lines summed per GST rate. */
type SaleDoc = {
  kind: 'invoice' | 'credit' | 'debit'
  number: string
  date: string
  total: number
  partyGstin: string
  registered: boolean
  inter: boolean
  pos: string
  /** Supplied to a party abroad: zero-rated, Table 6A. */
  exported: boolean
  rates: Array<{ rt: number; txval: number; tax: number }>
  hsn: Array<{ hsn: string; desc: string; unit: string; qty: number; rt: number; txval: number; tax: number }>
}

export type GstReturnFile = {
  filename: string
  json: unknown
  /** Headline figures shown on screen before the download. */
  summary: Array<{ label: string; value: number; money?: boolean }>
  /** Things the person filing must look at: data gaps and figures this file cannot know. */
  checks: string[]
}

/** Rows the API gives in one answer; 50 documents never have this many lines. */
const LINES_LIMIT = 1000

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const zeroTax = (): Tax => ({ txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 })

/** IGST for another state; CGST and SGST in halves inside the state (the odd paisa goes to SGST, as in the registers). */
function splitTax(tax: number, inter: boolean): Pick<Tax, 'iamt' | 'camt' | 'samt'> {
  if (inter) return { iamt: r2(tax), camt: 0, samt: 0 }
  const camt = r2(tax / 2)
  return { iamt: 0, camt, samt: r2(r2(tax) - camt) }
}

function addTax(into: Tax, txval: number, tax: number, inter: boolean, sign = 1) {
  const split = splitTax(tax, inter)
  into.txval = r2(into.txval + sign * txval)
  into.iamt = r2(into.iamt + sign * split.iamt)
  into.camt = r2(into.camt + sign * split.camt)
  into.samt = r2(into.samt + sign * split.samt)
}

const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`

const SOURCES = [
  { kind: 'invoice' as const, table: 'finance_tax_invoices', lines: 'finance_tax_invoice_lines', fk: 'tax_invoice_id', date: 'tax_date', number: 'tax_invoice_number', status: 'tax_status', label: 'Tax Invoice' },
  { kind: 'credit' as const, table: 'finance_credit_notes', lines: 'finance_credit_note_lines', fk: 'credit_note_id', date: 'credit_note_date', number: 'credit_note_number', status: 'credit_note_status', label: 'Credit Note' },
  { kind: 'debit' as const, table: 'finance_sales_debit_notes', lines: 'finance_sales_debit_note_lines', fk: 'sales_debit_note_id', date: 'sales_debit_note_date', number: 'sales_debit_note_number', status: 'sales_debit_note_status', label: 'Debit Note' },
]

type IssuedNumber = { kind: SaleDoc['kind']; number: string; cancelled: boolean }

type Loaded = {
  gstin: string
  docs: SaleDoc[]
  /** Every issued number of the period, cancelled ones included, for the documents-issued table. */
  issued: IssuedNumber[]
  checks: string[]
}

async function loadSales(from: string, to: string): Promise<Loaded> {
  const checks: string[] = []
  const company = await labGstIdentity()
  const gstin = company.gstin.toUpperCase()
  const ourState = companyStateCode(gstin, company.state)
  if (!gstin || !isValidGstin(gstin)) checks.push('Our own GSTIN is missing or not valid in Company Settings.')

  const headers = await Promise.all(
    SOURCES.map((source) =>
      fetchAllRows<Record<string, unknown> & { id: string }>((first, last) =>
        supabase
          .from(source.table)
          .select(`id, ${source.date}, ${source.number}, ${source.status}, grand_total, tax_total, client_id, status_label:extra->>status_label, supply_mode:extra->>gst_supply_mode, place_of_supply:extra->>place_of_supply, doc_gstin:extra->>client_gst_number`)
          .gte(source.date, from)
          .lte(source.date, to)
          .order('id')
          .range(first, last) as unknown as PromiseLike<{ data: Array<Record<string, unknown> & { id: string }> | null; error: unknown }>,
      ),
    ),
  )

  const clientIds = new Set<string>()
  for (const rows of headers) for (const row of rows) if (row.client_id) clientIds.add(String(row.client_id))
  const clients = new Map<string, { gst_number: string; state: string; country: string; address: string }>()
  const ids = [...clientIds]
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from('clients').select('id, gst_number, state, country, address').in('id', ids.slice(i, i + 150))
    if (error) throw error
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      clients.set(String(row.id), { gst_number: String(row.gst_number ?? ''), state: String(row.state ?? ''), country: String(row.country ?? ''), address: String(row.address ?? '') })
    }
  }

  const docs: SaleDoc[] = []
  const issued: Loaded['issued'] = []
  for (let s = 0; s < SOURCES.length; s += 1) {
    const source = SOURCES[s]
    const rows = headers[s]
    const bookedRows = rows.filter((row) => isBookedDocument(row[source.status], row.status_label))
    for (const row of rows) {
      const number = String(row[source.number] ?? '').trim()
      const cancelled = row[source.status] === 'cancelled'
      if (!number) continue
      if (cancelled || isBookedDocument(row[source.status], row.status_label)) issued.push({ kind: source.kind, number, cancelled })
      else checks.push(`${source.label} ${number} is still a draft, so it is nowhere in this return. Issue it or delete it before filing.`)
    }

    const linesByDoc = new Map<string, Record<string, unknown>[]>()
    const docIds = bookedRows.map((row) => String(row.id))
    for (let i = 0; i < docIds.length; i += 50) {
      const { data, error } = await supabase
        .from(source.lines)
        .select(`${source.fk}, item_description, unit_of_item, qty, gst_rate, line_total, line_tax, hsn:extra->>hsn_sac`)
        .in(source.fk, docIds.slice(i, i + 50))
        .limit(LINES_LIMIT)
      if (error) throw error
      if ((data ?? []).length >= LINES_LIMIT) throw new Error('Too many line items to read at once. Choose a shorter period.')
      for (const line of (data ?? []) as unknown as Record<string, unknown>[]) {
        const key = String(line[source.fk])
        linesByDoc.set(key, [...(linesByDoc.get(key) ?? []), line])
      }
    }

    for (const row of bookedRows) {
      const number = String(row[source.number] ?? '').trim()
      const client = clients.get(String(row.client_id ?? ''))
      const partyGstin = (String(row.doc_gstin ?? '').trim() || String(client?.gst_number ?? '').trim()).toUpperCase()
      // An empty GSTIN counts as valid in the form check, so it is asked for here as well.
      const registered = partyGstin !== '' && isValidGstin(partyGstin)
      if (partyGstin && !registered) checks.push(`${source.label} ${number}: GSTIN ${partyGstin} is not valid, so it is in the tables for unregistered buyers. Correct it before filing.`)
      const pos =
        String(row.place_of_supply ?? '').trim() ||
        partyStateCode({ gstin: partyGstin, state: client?.state, country: client?.country, address: client?.address }) ||
        ourState
      const exported = pos === OTHER_COUNTRY_GST_CODE
      const mode = exported
        ? 'inter'
        : row.supply_mode === 'intra' || row.supply_mode === 'inter'
          ? row.supply_mode
          : registered
            ? gstSupplyMode(gstin, partyGstin)
            : supplyModeForStates(ourState, pos)
      const total = Number(row.grand_total) || 0
      const headerTax = Number(row.tax_total) || 0

      const rateMap = new Map<number, { txval: number; tax: number }>()
      const hsnMap = new Map<string, SaleDoc['hsn'][number]>()
      for (const line of linesByDoc.get(String(row.id)) ?? []) {
        const lineTotal = Number(line.line_total) || 0
        const tax = Number(line.line_tax) || 0
        const txval = lineTotal - tax
        const typed = String(line.gst_rate ?? '').trim()
        const rt = /^\d{1,3}(\.\d{1,4})?$/.test(typed) ? Number(typed) : txval ? r2((tax * 100) / txval) : 0
        const rate = rateMap.get(rt) ?? { txval: 0, tax: 0 }
        rate.txval += txval
        rate.tax += tax
        rateMap.set(rt, rate)
        const hsn = String(line.hsn ?? '').trim()
        const unit = String(line.unit_of_item ?? '').trim()
        const hsnKey = `${hsn}|${rt}|${unit.toUpperCase()}`
        const entry = hsnMap.get(hsnKey) ?? { hsn, desc: String(line.item_description ?? '').trim().slice(0, 30), unit, qty: 0, rt, txval: 0, tax: 0 }
        entry.qty += Number(line.qty) || 0
        entry.txval += txval
        entry.tax += tax
        hsnMap.set(hsnKey, entry)
      }
      const rates = [...rateMap.entries()].map(([rt, v]) => ({ rt, txval: r2(v.txval), tax: r2(v.tax) })).sort((a, b) => a.rt - b.rt)
      const lineTaxable = rates.reduce((sum, v) => sum + v.txval, 0)
      const lineTax = rates.reduce((sum, v) => sum + v.tax, 0)
      if (Math.abs(lineTaxable - (total - headerTax)) > 1 || Math.abs(lineTax - headerTax) > 1) {
        checks.push(`${source.label} ${number}: the line items add up to ${r2(lineTaxable + lineTax)} but the document total is ${r2(total)}. The file uses the line items; check this document.`)
      }
      if (!rates.length) checks.push(`${source.label} ${number} has no line items, so it is not in the file.`)
      if (!pos) checks.push(`${source.label} ${number}: place of supply is not known.`)
      docs.push({
        kind: source.kind, number, date: String(row[source.date] ?? '').slice(0, 10), total, partyGstin, registered: registered && !exported,
        inter: mode === 'inter', pos, exported, rates, hsn: [...hsnMap.values()],
      })
    }
  }
  return { gstin, docs, issued, checks }
}

/** The portal's unit codes are three letters; services (SAC 99...) carry no quantity. */
function uqcOf(hsn: string, unit: string): string {
  if (hsn.startsWith('99')) return 'NA'
  const u = unit.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(u) ? u : 'OTH'
}

function hsnRows(docs: SaleDoc[]) {
  const map = new Map<string, { hsn_sc: string; desc: string; uqc: string; qty: number; rt: number } & Tax>()
  for (const doc of docs) {
    const sign = doc.kind === 'credit' ? -1 : 1
    for (const h of doc.hsn) {
      const uqc = uqcOf(h.hsn, h.unit)
      const key = `${h.hsn}|${h.rt}|${uqc}`
      const row = map.get(key) ?? { hsn_sc: h.hsn, desc: h.desc, uqc, qty: 0, rt: h.rt, ...zeroTax() }
      row.qty = uqc === 'NA' ? 0 : r2(row.qty + sign * h.qty)
      addTax(row, h.txval, h.tax, doc.inter, sign)
      map.set(key, row)
    }
  }
  return [...map.values()]
    .sort((a, b) => a.hsn_sc.localeCompare(b.hsn_sc) || a.rt - b.rt)
    .map((row, index) => ({ num: index + 1, ...row }))
}

/** A line at 0% inside India is nil rated or exempt: it goes to Table 8, never to a rate-wise table. */
const isNil = (doc: SaleDoc, rate: SaleDoc['rates'][number]) => !doc.exported && rate.rt === 0 && rate.tax === 0
const taxedRates = (doc: SaleDoc) => doc.rates.filter((rate) => !isNil(doc, rate))

function itemsOf(doc: SaleDoc) {
  return taxedRates(doc).map((rate, index) => ({
    num: Math.round(rate.rt * 100) + index + 1,
    itm_det: { txval: rate.txval, rt: rate.rt, ...splitTax(rate.tax, doc.inter), csamt: 0 },
  }))
}

/** B2C invoices to another state above this value are listed one by one (B2C Large). */
const B2CL_LIMIT = 100000

function monthRange(month: string): { from: string; to: string; fp: string } {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  const mm = String(m).padStart(2, '0')
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}`, fp: `${mm}${y}` }
}

function netOutward(docs: SaleDoc[]) {
  const taxable = zeroTax()
  const exported = zeroTax()
  let nilRated = 0
  const unregByPos = new Map<string, { txval: number; iamt: number }>()
  for (const doc of docs) {
    const sign = doc.kind === 'credit' ? -1 : 1
    for (const rate of doc.rates) {
      if (doc.exported) {
        addTax(exported, rate.txval, rate.tax, true, sign)
        continue
      }
      if (isNil(doc, rate)) {
        nilRated = r2(nilRated + sign * rate.txval)
        continue
      }
      addTax(taxable, rate.txval, rate.tax, doc.inter, sign)
      if (doc.inter && !doc.registered) {
        const row = unregByPos.get(doc.pos) ?? { txval: 0, iamt: 0 }
        row.txval = r2(row.txval + sign * rate.txval)
        row.iamt = r2(row.iamt + sign * rate.tax)
        unregByPos.set(doc.pos, row)
      }
    }
  }
  return { taxable, exported, nilRated, unregByPos }
}

type NumberRange = { from: string; to: string; totnum: number; cancel: number; missing: string[] }

/**
 * The numbers of one document type as ranges, one for each number series ("QE/26-27/SL-"), with the numbers
 * inside a range that no document of the period has.
 */
export function numberRanges(numbers: Array<{ number: string; cancelled: boolean }>): NumberRange[] {
  const series = new Map<string, Array<{ number: string; serial: number; cancelled: boolean }>>()
  for (const row of numbers) {
    const match = /^(.*?)(\d{1,9})$/.exec(row.number)
    const key = match ? match[1] : row.number
    series.set(key, [...(series.get(key) ?? []), { ...row, serial: match ? Number(match[2]) : 0 }])
  }
  return [...series.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([prefix, rows]) => {
      const sorted = rows.sort((a, b) => a.serial - b.serial)
      const first = sorted[0]
      const last = sorted[sorted.length - 1]
      const width = first.number.length - prefix.length
      const have = new Set(sorted.map((row) => row.serial))
      const missing: string[] = []
      for (let n = first.serial + 1; n < last.serial && missing.length < 200; n += 1) {
        if (!have.has(n)) missing.push(`${prefix}${String(n).padStart(width, '0')}`)
      }
      return { from: first.number, to: last.number, totnum: sorted.length, cancel: sorted.filter((row) => row.cancelled).length, missing }
    })
}

/** Of these numbers, the ones no document of any date has. */
async function numbersNowhere(kind: SaleDoc['kind'], numbers: string[]): Promise<string[]> {
  if (!numbers.length) return []
  const source = SOURCES.find((s) => s.kind === kind)!
  const { data, error } = await supabase.from(source.table).select(source.number).in(source.number, numbers)
  if (error) throw error
  const found = new Set((data as unknown as Array<Record<string, unknown>>).map((row) => String(row[source.number] ?? '').trim()))
  return numbers.filter((number) => !found.has(number))
}

export async function buildGstr1(month: string): Promise<GstReturnFile> {
  const { from, to, fp } = monthRange(month)
  const { gstin, docs, issued, checks } = await loadSales(from, to)

  const b2b = new Map<string, unknown[]>()
  const b2cl = new Map<string, unknown[]>()
  const b2cs = new Map<string, { sply_ty: string; pos: string; typ: string; rt: number } & Tax>()
  const cdnr = new Map<string, unknown[]>()
  const cdnur: unknown[] = []
  const exp = new Map<string, unknown[]>()
  const nil = new Map<string, number>()
  let b2bCount = 0

  for (const doc of docs) {
    if (!doc.rates.length) continue
    if (doc.exported) {
      // Table 6A, or 9B for a note on an export. No tax on it means it went out under the LUT.
      const paid = doc.rates.some((rate) => rate.tax !== 0)
      if (doc.kind === 'invoice') {
        const typ = paid ? 'WPAY' : 'WOPAY'
        const itms = doc.rates.map((rate) => ({ txval: rate.txval, rt: rate.rt, iamt: rate.tax, csamt: 0 }))
        exp.set(typ, [...(exp.get(typ) ?? []), { inum: doc.number, idt: ddmmyyyy(doc.date), val: r2(doc.total), itms }])
      } else {
        cdnur.push({ typ: paid ? 'EXPWP' : 'EXPWOP', ntty: doc.kind === 'credit' ? 'C' : 'D', nt_num: doc.number, nt_dt: ddmmyyyy(doc.date), val: r2(doc.total), itms: itemsOf(doc) })
      }
      continue
    }
    for (const rate of doc.rates) {
      if (!isNil(doc, rate)) continue
      const key = `${doc.inter ? 'INTR' : 'INTRA'}${doc.registered ? 'B2B' : 'B2C'}`
      nil.set(key, r2((nil.get(key) ?? 0) + (doc.kind === 'credit' ? -1 : 1) * rate.txval))
    }
    if (!taxedRates(doc).length) continue
    if (doc.kind === 'invoice' && doc.registered) {
      b2bCount += 1
      b2b.set(doc.partyGstin, [
        ...(b2b.get(doc.partyGstin) ?? []),
        { inum: doc.number, idt: ddmmyyyy(doc.date), val: r2(doc.total), pos: doc.pos, rchrg: 'N', inv_typ: 'R', itms: itemsOf(doc) },
      ])
    } else if (doc.kind === 'invoice' && doc.inter && doc.total > B2CL_LIMIT) {
      b2cl.set(doc.pos, [...(b2cl.get(doc.pos) ?? []), { inum: doc.number, idt: ddmmyyyy(doc.date), val: r2(doc.total), itms: itemsOf(doc) }])
    } else if (doc.kind !== 'invoice' && doc.registered) {
      cdnr.set(doc.partyGstin, [
        ...(cdnr.get(doc.partyGstin) ?? []),
        { ntty: doc.kind === 'credit' ? 'C' : 'D', nt_num: doc.number, nt_dt: ddmmyyyy(doc.date), val: r2(doc.total), pos: doc.pos, rchrg: 'N', inv_typ: 'R', itms: itemsOf(doc) },
      ])
    } else if (doc.kind !== 'invoice' && doc.inter && doc.total > B2CL_LIMIT) {
      cdnur.push({ typ: 'B2CL', ntty: doc.kind === 'credit' ? 'C' : 'D', nt_num: doc.number, nt_dt: ddmmyyyy(doc.date), val: r2(doc.total), pos: doc.pos, itms: itemsOf(doc) })
    } else {
      // Small B2C supplies are one total per place of supply and rate; their credit notes reduce it.
      const sign = doc.kind === 'credit' ? -1 : 1
      for (const rate of taxedRates(doc)) {
        const key = `${doc.inter}|${doc.pos}|${rate.rt}`
        const row = b2cs.get(key) ?? { sply_ty: doc.inter ? 'INTER' : 'INTRA', pos: doc.pos, typ: 'OE', rt: rate.rt, ...zeroTax() }
        addTax(row, rate.txval, rate.tax, doc.inter, sign)
        b2cs.set(key, row)
      }
    }
  }

  const DOC_NUM: Record<SaleDoc['kind'], number> = { invoice: 1, debit: 4, credit: 5 }
  const doc_det: unknown[] = []
  for (const kind of ['invoice', 'debit', 'credit'] as const) {
    const ranges = numberRanges(issued.filter((d) => d.kind === kind))
    if (!ranges.length) continue
    doc_det.push({
      doc_num: DOC_NUM[kind],
      docs: ranges.map((range, index) => ({ num: index + 1, from: range.from, to: range.to, totnum: range.totnum, cancel: range.cancel, net_issue: range.totnum - range.cancel })),
    })
    const missing = await numbersNowhere(kind, ranges.flatMap((range) => range.missing))
    if (missing.length) {
      checks.push(`No document in the app has ${missing.length === 1 ? 'this number' : 'these numbers'}: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ` and ${missing.length - 20} more` : ''}. If such a document was made and cancelled, add it to the count and to Cancelled in the documents-issued table (Table 13).`)
    }
  }

  const out = netOutward(docs)
  const exports = docs.filter((d) => d.exported)
  if (exports.length) {
    checks.push(`${exports.length} document(s) to clients outside India are in the export table (6A). Supplies without tax need a Letter of Undertaking (LUT) for this financial year; confirm it with your CA.`)
  }
  if (out.nilRated) checks.push('Lines at 0% GST are in Table 8 as nil rated. Move them to exempted on the portal if they are exempt.')
  if (docs.some((d) => d.hsn.some((h) => !h.hsn))) checks.push('Some line items have no SAC / HSN code; they are in the HSN summary with an empty code.')
  checks.push('Not in this file: SEZ supplies, advances received, reverse charge supplies and amendments of earlier months. Add them on the portal if you have any.')

  const json = {
    gstin,
    fp,
    version: 'GST3.1.6',
    hash: 'hash',
    b2b: [...b2b.entries()].map(([ctin, inv]) => ({ ctin, inv })),
    b2cl: [...b2cl.entries()].map(([pos, inv]) => ({ pos, inv })),
    b2cs: [...b2cs.values()].filter((row) => row.txval !== 0),
    cdnr: [...cdnr.entries()].map(([ctin, nt]) => ({ ctin, nt })),
    cdnur,
    exp: [...exp.entries()].map(([exp_typ, inv]) => ({ exp_typ, inv })),
    nil: {
      inv: [...nil.entries()].filter(([, amount]) => amount !== 0).map(([sply_ty, amount]) => ({ sply_ty, nil_amt: amount, expt_amt: 0, ngsup_amt: 0 })),
    },
    hsn: {
      hsn_b2b: hsnRows(docs.filter((d) => d.registered)),
      hsn_b2c: hsnRows(docs.filter((d) => !d.registered)),
    },
    doc_issue: { doc_det },
  }
  return {
    filename: `GSTR1_${gstin || 'GSTIN'}_${fp}.json`,
    json,
    summary: [
      { label: 'B2B Invoices', value: b2bCount },
      { label: 'Other Documents', value: docs.length - b2bCount },
      { label: 'Taxable Value', value: out.taxable.txval, money: true },
      { label: 'Nil Rated / 0% Value', value: out.nilRated, money: true },
      { label: 'Exports', value: out.exported.txval, money: true },
      { label: 'IGST', value: r2(out.taxable.iamt + out.exported.iamt), money: true },
      { label: 'CGST', value: out.taxable.camt, money: true },
      { label: 'SGST', value: out.taxable.samt, money: true },
    ],
    checks,
  }
}

async function purchaseItc(from: string, to: string) {
  const register = (await listGstPurchaseRegister(from, to)) ?? []
  const itc = { iamt: 0, camt: 0, samt: 0, csamt: 0 }
  for (const row of register) {
    itc.iamt = r2(itc.iamt + row.igst)
    itc.camt = r2(itc.camt + row.cgst)
    itc.samt = r2(itc.samt + row.sgst)
  }
  return itc
}

export async function buildGstr3b(month: string): Promise<GstReturnFile> {
  const { from, to, fp } = monthRange(month)
  const [{ gstin, docs, checks }, itc] = await Promise.all([loadSales(from, to), purchaseItc(from, to)])
  const out = netOutward(docs)
  const zero4 = { iamt: 0, camt: 0, samt: 0, csamt: 0 }

  checks.push(
    itc.iamt || itc.camt || itc.samt
      ? 'Input tax credit here is the GST on purchase bills entered in this app for the month (less purchase debit notes). The credit you can actually claim is what GSTR-2B shows; match it before filing.'
      : 'No purchase bill of this month is in the app, so input tax credit is written as zero and the tax to pay looks higher than it is. If your CA keeps the purchase bills, take the credit from GSTR-2B.',
  )
  checks.push('Not in this file: reverse charge, imports, ISD credit, credit reversals, ineligible credit, exempt inward supplies, interest and late fee. They are written as zero.')

  const json = {
    gstin,
    ret_period: fp,
    sup_details: {
      osup_det: { ...out.taxable },
      osup_zero: { txval: out.exported.txval, iamt: out.exported.iamt, csamt: 0 },
      osup_nil_exmp: { txval: out.nilRated },
      isup_rev: zeroTax(),
      osup_nongst: { txval: 0 },
    },
    inter_sup: {
      unreg_details: [...out.unregByPos.entries()].filter(([, v]) => v.txval !== 0).map(([pos, v]) => ({ pos, txval: v.txval, iamt: v.iamt })),
      comp_details: [],
      uin_details: [],
    },
    itc_elg: {
      itc_avl: [
        { ty: 'IMPG', iamt: 0, csamt: 0 },
        { ty: 'IMPS', iamt: 0, csamt: 0 },
        { ty: 'ISRC', ...zero4 },
        { ty: 'ISD', ...zero4 },
        { ty: 'OTH', ...itc },
      ],
      itc_rev: [{ ty: 'RUL', ...zero4 }, { ty: 'OTH', ...zero4 }],
      itc_net: { ...itc },
      itc_inelg: [{ ty: 'RUL', ...zero4 }, { ty: 'OTH', ...zero4 }],
    },
    inward_sup: { isup_details: [{ ty: 'GST', inter: 0, intra: 0 }, { ty: 'NONGST', inter: 0, intra: 0 }] },
    intr_ltfee: { intr_details: { ...zero4 } },
  }
  const outputTax = r2(out.taxable.iamt + out.taxable.camt + out.taxable.samt + out.exported.iamt)
  const inputTax = r2(itc.iamt + itc.camt + itc.samt)
  return {
    filename: `GSTR3B_${gstin || 'GSTIN'}_${fp}.json`,
    json,
    summary: [
      { label: 'Outward Taxable Value', value: out.taxable.txval, money: true },
      { label: 'Nil Rated / 0% Value', value: out.nilRated, money: true },
      { label: 'Exports (Zero Rated)', value: out.exported.txval, money: true },
      { label: 'Output GST', value: outputTax, money: true },
      { label: 'Input Tax Credit (Books)', value: inputTax, money: true },
      { label: 'Output Less Input', value: r2(outputTax - inputTax), money: true },
    ],
    checks,
  }
}

/** `startYear` 2026 is the financial year 1 April 2026 to 31 March 2027. */
export async function buildGstr9(startYear: number): Promise<GstReturnFile> {
  const from = `${startYear}-04-01`
  const to = `${startYear + 1}-03-31`
  const [{ gstin, docs, checks }, itc] = await Promise.all([loadSales(from, to), purchaseItc(from, to)])

  const b2c = zeroTax()
  const b2b = zeroTax()
  const crNt = zeroTax()
  const drNt = zeroTax()
  const expWp = zeroTax()
  let expWop = 0
  let nilRated = 0
  for (const doc of docs) {
    const sign = doc.kind === 'credit' ? -1 : 1
    for (const rate of doc.rates) {
      if (doc.exported) {
        if (rate.tax) addTax(expWp, rate.txval, rate.tax, true, sign)
        else expWop = r2(expWop + sign * rate.txval)
        continue
      }
      if (isNil(doc, rate)) {
        nilRated = r2(nilRated + sign * rate.txval)
        continue
      }
      // Table 4: B2C is net of its notes; B2B invoices and the notes to registered parties are separate rows.
      if (!doc.registered) addTax(b2c, rate.txval, rate.tax, doc.inter, sign)
      else if (doc.kind === 'invoice') addTax(b2b, rate.txval, rate.tax, doc.inter)
      else addTax(doc.kind === 'credit' ? crNt : drNt, rate.txval, rate.tax, doc.inter)
    }
  }
  const total = zeroTax()
  for (const [part, sign] of [[b2c, 1], [b2b, 1], [expWp, 1], [drNt, 1], [crNt, -1]] as Array<[Tax, number]>) {
    total.txval = r2(total.txval + sign * part.txval)
    total.iamt = r2(total.iamt + sign * part.iamt)
    total.camt = r2(total.camt + sign * part.camt)
    total.samt = r2(total.samt + sign * part.samt)
  }

  checks.unshift('The key names of this GSTR-9 file could not be checked against a GST portal sample. Use it for the figures of Tables 4, 5, 6 and 17; uploading it to the portal as it is may be refused.')
  checks.push('Input tax credit (Table 6) is the GST on purchase bills in this app, all shown as input services. Split it into inputs, capital goods and services, and match it with GSTR-2B / Table 8A.')
  checks.push('Not in this file: SEZ, advances, reverse charge, amendments, tax paid (Table 9), earlier-year items (Tables 10 to 14), demands and refunds (Table 15).')

  const json = {
    gstin,
    fp: `03${startYear + 1}`,
    table4: { b2c, b2b, exp: expWp, cr_nt: crNt, dr_nt: drNt, sub_totalAG: total },
    table5: { zero_rtd: { txval: expWop }, nil: { txval: nilRated } },
    table6: { supp_non_rchrg: [{ itc_typ: 'is', ...itc }] },
    table17: {
      items: hsnRows(docs).map((row) => ({ hsn_sc: row.hsn_sc, uqc: row.uqc, desc: row.desc, isconcesstional: 'N', qty: row.qty, rt: row.rt, txval: row.txval, iamt: row.iamt, camt: row.camt, samt: row.samt, csamt: row.csamt })),
    },
  }
  return {
    filename: `GSTR9_${gstin || 'GSTIN'}_${startYear}-${String(startYear + 1).slice(2)}.json`,
    json,
    summary: [
      { label: 'Documents', value: docs.length },
      { label: 'Taxable Turnover', value: total.txval, money: true },
      { label: 'Exports without Tax', value: expWop, money: true },
      { label: 'IGST', value: total.iamt, money: true },
      { label: 'CGST', value: total.camt, money: true },
      { label: 'SGST', value: total.samt, money: true },
      { label: 'Input Tax Credit (Books)', value: r2(itc.iamt + itc.camt + itc.samt), money: true },
    ],
    checks,
  }
}

export function downloadGstReturn(file: GstReturnFile) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file.json, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.filename
  link.click()
  URL.revokeObjectURL(url)
}
