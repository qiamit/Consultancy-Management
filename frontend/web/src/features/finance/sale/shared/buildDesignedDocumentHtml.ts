import { getCurrencySymbol } from '@/lib/appCurrency'
import {
  DEFAULT_FINANCE_ACCENT,
  isMoneyBookKind,
  type BookDocumentKind,
  type FinanceDesignId,
  type FinanceDocumentTemplate,
} from '@/features/settings/lab-settings/documentTemplateTypes'
import { DEFAULT_CONSULTANCY_GST } from './financeRules'
import { amountInIndianRupeesWords } from '../quotation/amountInIndianRupeesWords'
import {
  computeLineTaxBreakdowns,
  computeQuotationTotals,
  formatDate,
  formatMoney,
  type QuotationForm,
  type QuotationLineForm,
  type QuotationRow,
} from '../quotation/types'

/**
 * The print designs other than 'classic' (see documentDesigns.ts). One document model, one set of building
 * blocks (head, parties, items, summary, foot); each design arranges and styles them its own way. The template's
 * content switches (letter header, columns, bank details …) mean the same as in the classic layout.
 */

export type DesignedDocumentAssets = {
  headerUrl: string | null
  footerUrl: string | null
  logoUrl: string | null
  bank: { bankName: string; branchName: string; accountNumber: string; ifsc: string; upi: string }
  signatureUrl: string | null
  companyName: string
  template: FinanceDocumentTemplate
}

type Design = Exclude<FinanceDesignId, 'classic'>

const SIGNATURE_FONT = '"Segoe Script", "Brush Script MT", Z003, "URW Chancery L", cursive'

function esc(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const has = (value: string | null | undefined): value is string => Boolean(value && value.trim())
const money = (value: number) => `${esc(getCurrencySymbol())}&nbsp;${esc(formatMoney(value))}`
const mmToPx = (mm: number) => Math.round(mm * (96 / 25.4) * 100) / 100

/** `colour` mixed with white: 0 = the colour itself, 1 = white. */
function tint(colour: string, toWhite: number): string {
  const hex = /^#[0-9a-f]{6}$/i.test(colour) ? colour : DEFAULT_FINANCE_ACCENT
  const part = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16)
    return Math.round(c + (255 - c) * toWhite)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${part(1)}${part(3)}${part(5)}`
}

// ---------------------------------------------------------------------------------------------------------------
// What each section calls things
// ---------------------------------------------------------------------------------------------------------------

type KindWords = {
  party: string
  due: string
  /** Vouchers only. */
  amount: string
  sentence: string
}

function wordsFor(kind: BookDocumentKind): KindWords {
  switch (kind) {
    case 'quotation':
      return { party: 'Quotation For', due: 'Valid Until', amount: '', sentence: '' }
    case 'purchase':
    case 'debitNote':
      return { party: 'Supplier', due: 'Due Date', amount: '', sentence: '' }
    case 'purchaseOrder':
      return { party: 'Vendor', due: 'Due Date', amount: '', sentence: '' }
    case 'paymentReceipt':
      return { party: 'Received From', due: '', amount: 'Amount Received', sentence: 'Received with thanks from' }
    case 'paymentMade':
      return { party: 'Paid To', due: '', amount: 'Amount Paid', sentence: 'Paid to' }
    case 'refund':
      return { party: 'Refunded To', due: '', amount: 'Amount Refunded', sentence: 'Refunded to' }
    default:
      return { party: 'Bill To', due: 'Due Date', amount: '', sentence: '' }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The document model
// ---------------------------------------------------------------------------------------------------------------

function lineToForm(l: NonNullable<QuotationRow['line_items']>[number]): QuotationLineForm {
  const storedGst = Number(l.gst_percent ?? 0)
  return {
    key: String(l.id ?? ''),
    description: String(l.description ?? ''),
    details: String(l.details ?? ''),
    make: String(l.make ?? ''),
    hsnSac: String(l.hsn_sac ?? ''),
    itemCode: '',
    quantity: String(l.quantity ?? 0),
    unit: String(l.unit ?? ''),
    rate: String(l.rate ?? 0),
    discountPercent: String(l.discount_percent ?? 0),
    // The same rule as the classic layout: a line saved without a rate prints at the consultancy default.
    gstPercent: String(Number.isFinite(storedGst) && storedGst > 0 ? storedGst : DEFAULT_CONSULTANCY_GST),
    lineRemarks: '',
    deliveryPeriod: '',
  }
}

type TotalRow = { label: string; value: number; grand?: boolean }

type Model = {
  kind: BookDocumentKind
  words: KindWords
  isMoney: boolean
  title: string
  gstMode: 'intra' | 'inter'
  /** How the tax is named: split only when the document or its template says which kind of supply it is. */
  taxSplit: 'intra' | 'inter' | 'none'
  lines: Array<{
    description: string
    details: string
    make: string
    hsn: string
    quantity: string
    unit: string
    rate: number
    amount: number
    gstPercent: number
    taxable: number
    cgst: number
    sgst: number
    igst: number
  }>
  totalRows: TotalRow[]
  grandTotal: number
  gstTotal: number
}

function buildModel(row: QuotationRow, tpl: FinanceDocumentTemplate, kind: BookDocumentKind): Model {
  const isMoney = isMoneyBookKind(kind)
  const savedMode = row.gst_supply_mode === 'intra' || row.gst_supply_mode === 'inter' ? row.gst_supply_mode : null
  const gstMode: 'intra' | 'inter' = savedMode ?? (tpl.showIgst && !tpl.showCgst && !tpl.showSgst ? 'inter' : 'intra')
  const showCgst = savedMode ? savedMode === 'intra' : tpl.showCgst
  const showSgst = savedMode ? savedMode === 'intra' : tpl.showSgst
  const showIgst = savedMode ? savedMode === 'inter' : tpl.showIgst

  const source = row.line_items ?? []
  const forms = source.map((l) => (isMoney ? { ...lineToForm(l), gstPercent: '0' } : lineToForm(l)))
  const form = {
    lines: forms,
    discountAmount: String(row.discount_amount ?? 0),
    discountPercent: String(row.discount_percent ?? 0),
    transportationCharges: String(row.transportation_charges ?? 0),
    packagingCharges: String(row.packaging_charges ?? 0),
    chargesGst: row.charges_gst === true,
    gstPercent: String(DEFAULT_CONSULTANCY_GST),
  } as QuotationForm
  const totals = computeQuotationTotals(form, gstMode)
  const splits = computeLineTaxBreakdowns(form, gstMode)
  const grandTotal = isMoney ? Number(row.grand_total) || 0 : totals.grandTotal

  const lines = source.map((l, i) => {
    const amount = Number(l.amount)
    return {
      description: String(l.description ?? '').trim(),
      details: String(l.details ?? '').trim(),
      make: String(l.make ?? '').trim(),
      hsn: String(l.hsn_sac ?? '').trim(),
      quantity: String(l.quantity ?? ''),
      unit: String(l.unit ?? '').trim(),
      rate: Number(l.rate) || 0,
      amount: Number.isFinite(amount) ? amount : (Number(l.quantity) || 0) * (Number(l.rate) || 0),
      gstPercent: Number(forms[i]?.gstPercent) || 0,
      taxable: splits[i]?.taxableValue ?? 0,
      cgst: splits[i]?.cgstAmount ?? 0,
      sgst: splits[i]?.sgstAmount ?? 0,
      igst: splits[i]?.igstAmount ?? 0,
    }
  })

  const totalRows: TotalRow[] = []
  if (!isMoney) {
    if (tpl.showBasicAmount) totalRows.push({ label: 'Basic Amount', value: totals.subtotal })
    if (tpl.showDiscount && totals.discountAmount > 0) {
      totalRows.push({ label: 'Less: Discount', value: totals.discountAmount })
    }
    if (totals.discountAmount > 0 && (tpl.showDiscount || tpl.showBasicAmount)) {
      totalRows.push({ label: 'Taxable Value', value: totals.taxableValue })
    }
    if (tpl.showTransportationCharges && totals.transportationCharges > 0) {
      totalRows.push({ label: 'Transportation Charges', value: totals.transportationCharges })
    }
    if (tpl.showPackagingCharge && totals.packagingCharges > 0) {
      totalRows.push({ label: 'Packaging Charge', value: totals.packagingCharges })
    }
    if (tpl.showGstAmount) totalRows.push({ label: 'GST Amount', value: totals.gstAmount })
    if (showCgst && totals.cgstAmount > 0) totalRows.push({ label: 'CGST', value: totals.cgstAmount })
    if (showSgst && totals.sgstAmount > 0) totalRows.push({ label: 'SGST', value: totals.sgstAmount })
    if (showIgst && totals.igstAmount > 0) totalRows.push({ label: 'IGST', value: totals.igstAmount })
  } else if (Number(row.tds_amount) > 0) {
    totalRows.push({
      label: `TDS Deducted${row.tds_section ? ` (${row.tds_section})` : ''}`,
      value: Number(row.tds_amount) || 0,
    })
  }
  const words = wordsFor(kind)
  if (tpl.showGrandTotal) {
    totalRows.push({ label: isMoney ? words.amount : 'Grand Total', value: grandTotal, grand: true })
  }

  return {
    kind,
    words,
    isMoney,
    title: tpl.documentTitle.trim() || 'Document',
    gstMode,
    taxSplit: savedMode ?? (showCgst || showSgst ? 'intra' : showIgst ? 'inter' : 'none'),
    lines,
    totalRows,
    grandTotal,
    gstTotal: isMoney ? 0 : totals.gstAmount,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------------------------------------------

type Ctx = { row: QuotationRow; tpl: FinanceDocumentTemplate; assets: DesignedDocumentAssets; m: Model; design: Design }

/** Our own name and logo, for a page that carries no letterhead picture. */
function brandHtml({ tpl, assets }: Ctx): string {
  if (!tpl.showLetterHeader || assets.headerUrl) return ''
  return `<div class="brand">${
    assets.logoUrl ? `<img src="${esc(assets.logoUrl)}" alt="" />` : ''
  }<span>${esc(assets.companyName.trim() || 'Company Name')}</span></div>`
}

function metaPairs({ row, m }: Ctx): Array<[string, string]> {
  const pairs: Array<[string, string]> = [
    [`${m.title} No.`, has(row.quotation_number) ? row.quotation_number : '—'],
    ['Date', formatDate(row.quotation_date)],
  ]
  if (m.isMoney) {
    pairs.push(['Payment Mode', has(row.payment_method) ? row.payment_method : 'Bank'])
    if (has(row.reference_no)) pairs.push(['Against', row.reference_no])
  } else {
    if (has(row.valid_until)) pairs.push([m.words.due, formatDate(row.valid_until)])
    if (has(row.reference_no)) pairs.push(['Reference', row.reference_no])
  }
  return pairs
}

function metaTable(ctx: Ctx): string {
  return `<table class="kv">${metaPairs(ctx)
    .map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`)
    .join('')}</table>`
}

function partyHtml({ row, m }: Ctx): string {
  const contact = [
    has(row.contact_person) ? `Kind Attn: ${esc(row.contact_person)}` : '',
    has(row.contact_mobile) ? `Mobile: ${esc(row.contact_mobile)}` : '',
    has(row.contact_email) ? `Email: ${esc(row.contact_email)}` : '',
  ].filter(Boolean)
  return `<div class="party">
    <div class="cap">${esc(m.words.party)}</div>
    <div class="pname">${esc(has(row.client_name) ? row.client_name : '—')}</div>
    ${has(row.client_address) ? `<div class="pline">${esc(row.client_address)}</div>` : ''}
    ${has(row.client_gst_number) ? `<div class="pline">GSTIN: <b>${esc(row.client_gst_number)}</b></div>` : ''}
    ${contact.length ? `<div class="pline">${contact.join(' &nbsp;|&nbsp; ')}</div>` : ''}
  </div>`
}

/** Title, and where the design wants them there, our name and the document's number and date. */
function headHtml(ctx: Ctx): string {
  const { tpl, row, m, design } = ctx
  const title = `<div class="title">${esc(m.title)}</div>`
  const brand = brandHtml(ctx)
  const meta = tpl.showDocumentMeta
  if (design === 'modernBand') {
    return `<div class="head head-band">
      <div class="hb-l">${brand}${title}</div>
      ${
        meta
          ? `<div class="hb-r"><div class="hb-no">${esc(has(row.quotation_number) ? row.quotation_number : '')}</div><div class="hb-date">${esc(formatDate(row.quotation_date))}</div></div>`
          : ''
      }
    </div>`
  }
  if (design === 'elegant') {
    return `<div class="head head-centre">${brand}<div class="rule"></div>${title}<div class="rule"></div></div>`
  }
  if (design === 'gstGrid') {
    return `<div class="head head-boxed">${brand}${title}</div>`
  }
  // minimal, sideStripe, compact, slip: title on the left, number and date on the right.
  return `<div class="head head-split">
    <div class="hs-l">${brand}${title}</div>
    ${meta ? `<div class="hs-r">${metaTable(ctx)}</div>` : ''}
  </div>`
}

function partiesHtml(ctx: Ctx): string {
  const { tpl, design, row } = ctx
  const metaInHead = design === 'minimal' || design === 'sideStripe' || design === 'compact'
  const showMeta = tpl.showDocumentMeta && !metaInHead
  if (!tpl.showClientDetails && !showMeta) return ''
  const subject =
    has(row.subject) && !ctx.m.isMoney ? `<div class="subject"><span class="cap">Subject</span> ${esc(row.subject)}</div>` : ''
  return `<div class="parties">
    ${tpl.showClientDetails ? partyHtml(ctx) : ''}
    ${showMeta ? `<div class="meta"><div class="cap">Details</div>${metaTable(ctx)}</div>` : ''}
  </div>${subject}`
}

function itemsHtml(ctx: Ctx): string {
  const { tpl, m, design } = ctx
  if (!tpl.showLineItems) return ''
  const gstCol = design === 'gstGrid' && tpl.showGstAmount
  type Col = { head: string; cls: string; width: string; cell: (l: Model['lines'][number], i: number) => string }
  const cols: Col[] = [
    { head: 'Sr.', cls: 'c', width: '9mm', cell: (_l, i) => String(i + 1) },
    {
      head: 'Description',
      cls: 'l',
      width: 'auto',
      cell: (l) =>
        `<div class="idesc">${esc(l.description || '—')}</div>${l.details ? `<div class="idet">${esc(l.details)}</div>` : ''}`,
    },
  ]
  if (tpl.lineShowMake) cols.push({ head: 'Make', cls: 'c', width: '18mm', cell: (l) => esc(l.make || '—') })
  if (tpl.lineShowHsn) cols.push({ head: 'HSN/SAC', cls: 'c', width: '19mm', cell: (l) => esc(l.hsn || '—') })
  if (tpl.lineShowQty) cols.push({ head: 'Qty', cls: 'c', width: '12mm', cell: (l) => esc(l.quantity) })
  if (tpl.lineShowUnit) cols.push({ head: 'Unit', cls: 'c', width: '14mm', cell: (l) => esc(l.unit || '—') })
  if (tpl.lineShowRate) cols.push({ head: 'Rate', cls: 'r', width: '24mm', cell: (l) => money(l.rate) })
  if (gstCol) cols.push({ head: 'GST %', cls: 'c', width: '14mm', cell: (l) => `${esc(l.gstPercent)}%` })
  if (tpl.lineShowAmount) cols.push({ head: 'Amount', cls: 'r', width: '27mm', cell: (l) => money(l.amount) })

  const body = m.lines.length
    ? m.lines
        .map((l, i) => `<tr>${cols.map((c) => `<td class="${c.cls}">${c.cell(l, i)}</td>`).join('')}</tr>`)
        .join('')
    : `<tr><td class="c" colspan="${cols.length}">No line items</td></tr>`
  return `<table class="items">
    <colgroup>${cols.map((c) => `<col style="width:${c.width}" />`).join('')}</colgroup>
    <thead><tr>${cols.map((c) => `<th class="${c.cls}">${esc(c.head)}</th>`).join('')}</tr></thead>
    <tbody>${body}</tbody>
  </table>`
}

/** GST Grid only: tax by HSN / SAC and rate, as accounting software prints under the items. */
function taxSummaryHtml({ tpl, m, design }: Ctx): string {
  if (design !== 'gstGrid' || !tpl.showLineItems || !tpl.showGstAmount || m.gstTotal <= 0) return ''
  const groups = new Map<string, { hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number }>()
  for (const l of m.lines) {
    const key = `${l.hsn}|${l.gstPercent}`
    const g = groups.get(key) ?? { hsn: l.hsn, rate: l.gstPercent, taxable: 0, cgst: 0, sgst: 0, igst: 0 }
    g.taxable += l.taxable
    g.cgst += l.cgst
    g.sgst += l.sgst
    g.igst += l.igst
    groups.set(key, g)
  }
  const split = m.taxSplit
  const rows = [...groups.values()]
    .map(
      (g) => `<tr>
      <td class="c">${esc(g.hsn || '—')}</td>
      <td class="r">${money(g.taxable)}</td>
      ${
        split === 'intra'
          ? `<td class="c">${esc(g.rate / 2)}%</td><td class="r">${money(g.cgst)}</td><td class="c">${esc(g.rate / 2)}%</td><td class="r">${money(g.sgst)}</td>`
          : split === 'inter'
            ? `<td class="c">${esc(g.rate)}%</td><td class="r">${money(g.igst)}</td>`
            : `<td class="c">${esc(g.rate)}%</td>`
      }
      <td class="r">${money(g.cgst + g.sgst + g.igst)}</td>
    </tr>`,
    )
    .join('')
  return `<table class="items tax">
    <thead><tr>
      <th class="c">HSN / SAC</th><th class="r">Taxable Value</th>
      ${
        split === 'intra'
          ? '<th class="c" colspan="2">CGST</th><th class="c" colspan="2">SGST</th>'
          : split === 'inter'
            ? '<th class="c" colspan="2">IGST</th>'
            : '<th class="c">GST Rate</th>'
      }
      <th class="r">${split === 'none' ? 'GST Amount' : 'Total Tax'}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

function bankHtml({ assets }: Ctx): string {
  const b = assets.bank
  const pairs: Array<[string, string]> = [
    ['Bank', b.bankName],
    ['Branch', b.branchName],
    ['A/c No.', b.accountNumber],
    ['IFSC', b.ifsc],
    ['UPI', b.upi],
  ]
  const shown = pairs.filter(([, v]) => has(v))
  return `<div class="bank"><div class="cap">Bank Details</div>${
    shown.length
      ? `<table class="kv">${shown.map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`).join('')}</table>`
      : '<div class="pline">—</div>'
  }</div>`
}

function wordsHtml({ m }: Ctx): string {
  return `<div class="words"><div class="cap">Amount in Words</div><div class="wtext">${esc(amountInIndianRupeesWords(m.grandTotal))}</div></div>`
}

function totalsHtml({ m }: Ctx): string {
  if (!m.totalRows.length) return ''
  return `<table class="totals">${m.totalRows
    .map((r) => `<tr class="${r.grand ? 'grand' : ''}"><td class="k">${esc(r.label)}</td><td class="v">${money(r.value)}</td></tr>`)
    .join('')}</table>`
}

function summaryHtml(ctx: Ctx): string {
  const { tpl } = ctx
  const left = `${tpl.showAmountInWords ? wordsHtml(ctx) : ''}${tpl.showBankDetails ? bankHtml(ctx) : ''}`
  const right = totalsHtml(ctx)
  if (!left && !right) return ''
  return `<div class="summary"><div class="sum-l">${left}</div><div class="sum-r">${right}</div></div>`
}

function signHtml({ tpl, row, assets }: Ctx): string {
  if (!tpl.showSealSign) return ''
  const mark = assets.signatureUrl
    ? `<img src="${esc(assets.signatureUrl)}" alt="Seal and signature" />`
    : has(row.signature_text)
      ? `<span class="sign-text">${esc(row.signature_text.trim())}</span>`
      : ''
  return `<div class="sign">
    <div class="sign-for">For ${esc(assets.companyName.trim() || 'Company Name')}</div>
    <div class="sign-mark">${mark}</div>
    <div class="sign-cap">Authorised Signatory</div>
  </div>`
}

function footHtml(ctx: Ctx): string {
  const { tpl, row } = ctx
  const terms =
    tpl.showTerms && has(row.payment_terms)
      ? `<div class="note"><div class="cap">Terms &amp; Conditions</div><div class="ntext">${esc(row.payment_terms)}</div></div>`
      : ''
  const notes =
    tpl.showNotes && has(row.notes)
      ? `<div class="note"><div class="cap">Notes</div><div class="ntext">${esc(row.notes)}</div></div>`
      : ''
  const sign = signHtml(ctx)
  if (!terms && !notes && !sign) return ''
  return `<div class="foot"><div class="foot-l">${terms}${notes}</div><div class="foot-r">${sign}</div></div>`
}

/** A voucher drawn by one of the item designs: what was paid, how, and against what, in place of the item table. */
function moneyCardHtml({ row, m }: Ctx): string {
  const pairs: Array<[string, string]> = [['Payment Mode', has(row.payment_method) ? row.payment_method : 'Bank']]
  if (has(row.reference_no)) pairs.push(['Against', row.reference_no])
  if (has(row.subject)) pairs.push(['Towards', row.subject.trim()])
  return `<div class="money-card">
    <table class="kv">${pairs.map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`).join('')}</table>
    <div class="money-amt"><div class="cap">${esc(m.words.amount)}</div><div class="big">${money(m.grandTotal)}</div></div>
  </div>`
}

function voucherBodyHtml(ctx: Ctx): string {
  const { row, tpl, m } = ctx
  const party = [has(row.client_name) ? row.client_name : '—', has(row.client_address) ? row.client_address : '']
    .filter(Boolean)
    .join(', ')
  const by = [has(row.payment_method) ? row.payment_method : 'Bank'].join('')
  const towards = [has(row.subject) ? row.subject.trim() : '', has(row.reference_no) ? `Against ${row.reference_no}` : '']
    .filter(Boolean)
    .join(' — ')
  const line = (k: string, v: string) =>
    `<div class="v-line"><span class="v-k">${esc(k)}</span><span class="v-fill">${esc(v)}</span></div>`
  const tds = Number(row.tds_amount) > 0
  return `<div class="voucher">
    ${headHtml(ctx)}
    ${
      tpl.showDocumentMeta
        ? `<div class="v-top"><span>No. <b>${esc(has(row.quotation_number) ? row.quotation_number : '—')}</b></span><span>Date <b>${esc(formatDate(row.quotation_date))}</b></span></div>`
        : ''
    }
    ${tpl.showClientDetails ? line(m.words.sentence, party) : ''}
    ${has(row.client_gst_number) && tpl.showClientDetails ? line('GSTIN', row.client_gst_number) : ''}
    ${tpl.showAmountInWords ? line('The sum of', amountInIndianRupeesWords(m.grandTotal)) : ''}
    ${line('By', by)}
    ${towards ? line('Towards', towards) : ''}
    ${tds ? `<div class="v-line"><span class="v-k">TDS deducted${row.tds_section ? ` (${esc(row.tds_section)})` : ''}</span><span class="v-fill">${money(Number(row.tds_amount) || 0)}</span></div>` : ''}
    <div class="v-bottom">
      ${tpl.showGrandTotal ? `<div class="v-amt">${money(m.grandTotal)}</div>` : '<div></div>'}
      ${signHtml(ctx)}
    </div>
  </div>
  ${notesOnlyHtml(ctx)}`
}

function slipBodyHtml(ctx: Ctx): string {
  const { tpl, m } = ctx
  return `<div class="slip">
    ${headHtml(ctx)}
    <div class="slip-body">
      <div class="slip-l">
        ${tpl.showClientDetails ? partyHtml(ctx) : ''}
        ${ctx.row.subject && has(ctx.row.subject) ? `<div class="pline slip-towards"><span class="cap">Towards</span> ${esc(ctx.row.subject.trim())}</div>` : ''}
        ${tpl.showAmountInWords ? wordsHtml(ctx) : ''}
      </div>
      <div class="slip-r">
        ${tpl.showGrandTotal ? `<div class="slip-amt"><div class="cap">${esc(m.words.amount)}</div><div class="big">${money(m.grandTotal)}</div></div>` : ''}
        ${signHtml(ctx)}
      </div>
    </div>
  </div>
  <div class="cut"><span>Cut Here</span></div>
  ${notesOnlyHtml(ctx)}`
}

/** Under a voucher: bank details, terms and notes when the template asks for them. */
function notesOnlyHtml(ctx: Ctx): string {
  const { tpl, row } = ctx
  const parts = [
    tpl.showBankDetails ? bankHtml(ctx) : '',
    tpl.showTerms && has(row.payment_terms)
      ? `<div class="note"><div class="cap">Terms &amp; Conditions</div><div class="ntext">${esc(row.payment_terms)}</div></div>`
      : '',
    tpl.showNotes && has(row.notes)
      ? `<div class="note"><div class="cap">Notes</div><div class="ntext">${esc(row.notes)}</div></div>`
      : '',
  ].filter(Boolean)
  return parts.length ? `<div class="under">${parts.join('')}</div>` : ''
}

// ---------------------------------------------------------------------------------------------------------------
// One document
// ---------------------------------------------------------------------------------------------------------------

export function buildDesignedDocumentHtml(
  row: QuotationRow,
  assets: DesignedDocumentAssets,
  kind: BookDocumentKind,
  design: Design,
): string {
  const tpl = assets.template
  const ctx: Ctx = { row, tpl, assets, m: buildModel(row, tpl, kind), design }

  let body: string
  if (design === 'voucher') body = voucherBodyHtml(ctx)
  else if (design === 'slip') body = slipBodyHtml(ctx)
  else {
    body = `${headHtml(ctx)}
      ${partiesHtml(ctx)}
      ${ctx.m.isMoney ? moneyCardHtml(ctx) : `${itemsHtml(ctx)}${taxSummaryHtml(ctx)}`}
      ${summaryHtml(ctx)}
      ${footHtml(ctx)}`
  }

  return `<div class="page d-${design}"><div class="sheet">
    ${tpl.showLetterHeader && assets.headerUrl ? `<div class="lh"><img src="${esc(assets.headerUrl)}" alt="Letter Header" /></div>` : ''}
    <div class="sheet-body">${body}</div>
    ${tpl.showLetterFooter && assets.footerUrl ? `<div class="lf"><img src="${esc(assets.footerUrl)}" alt="Letter Footer" /></div>` : ''}
  </div></div>`
}

// ---------------------------------------------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------------------------------------------

const PORTRAIT_W = { A4: 210, A5: 148, Letter: 216, Legal: 216 } as const
const PORTRAIT_H = { A4: 297, A5: 210, Letter: 279, Legal: 356 } as const

export function designedStylesCss(tpl: FinanceDocumentTemplate, design: Design): string {
  const scale = Math.max(0.1, Math.min(4, (tpl.pageScalingPercent || 100) / 100))
  const headerScale = tpl.scaleWithDocument ? scale : 1
  const landscape = tpl.pageOrientation === 'landscape'
  const pageW = landscape ? PORTRAIT_H[tpl.paperSize] : PORTRAIT_W[tpl.paperSize]
  const pageH = landscape ? PORTRAIT_W[tpl.paperSize] : PORTRAIT_H[tpl.paperSize]
  const paper = tpl.paperSize === 'Letter' ? 'letter' : tpl.paperSize === 'Legal' ? 'legal' : tpl.paperSize.toLowerCase()
  const padT = tpl.pageMarginTopMm || 0
  const padR = tpl.pageMarginRightMm || 0
  const padB = tpl.pageMarginBottomMm || 0
  const padL = tpl.pageMarginLeftMm || 0
  const headerH = mmToPx(Math.max(tpl.headerMarginMm || 0, 8) * headerScale)
  const footerH = mmToPx(Math.max(tpl.footerMarginMm || 0, 6) * headerScale)

  const base = Math.max(7, Math.min(18, (tpl.baseFontSizePt || 10) * scale))
  const size = design === 'compact' ? Math.max(6.5, base - 1.5) : base
  const serif = 'Georgia, "Times New Roman", "Liberation Serif", serif'
  const font = design === 'elegant' ? serif : esc(tpl.fontFamily || 'Arial, Helvetica, sans-serif')

  const accent = /^#[0-9a-f]{6}$/i.test(tpl.accentColor) ? tpl.accentColor : DEFAULT_FINANCE_ACCENT
  const soft = tint(accent, 0.9)
  const softer = tint(accent, 0.95)
  const mid = tint(accent, 0.55)

  const common = `
  @page { size: ${paper}${landscape ? ' landscape' : ''}; margin: ${padT}mm ${padR}mm ${padB}mm ${padL}mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body {
    font-family: ${font}; font-size: ${size}pt; line-height: 1.35; color: #1f2937;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  table { border-collapse: collapse; border-spacing: 0; }
  .page { position: relative; background: #fff; display: flex; flex-direction: column; }
  .sheet { position: relative; flex: 1 0 auto; display: flex; flex-direction: column; }
  .sheet-body { flex: 1 0 auto; }
  @media screen {
    html, body { width: ${mmToPx(pageW)}px; }
    .page { width: ${mmToPx(pageW)}px; min-height: ${mmToPx(pageH)}px; padding: ${mmToPx(padT)}px ${mmToPx(padR)}px ${mmToPx(padB)}px ${mmToPx(padL)}px; }
  }
  @media print {
    html, body { width: auto; }
    /* 1 mm slack: an exact fit can overflow by a sub-pixel and add a blank page. */
    .page { width: auto; min-height: calc(${pageH - padT - padB}mm - 1mm); }
  }
  /* The letterhead pictures always span the full width of the sheet, at their own proportions (owner, 6 Dec 2026):
     a fixed height used to shrink a tall header so it no longer reached the edges. The height settings only
     reserve room while a picture loads. */
  .lh img, .lf img { display: block; width: 100%; height: auto; }
  .lh { min-height: ${headerH}px; }
  .lf { min-height: ${footerH}px; }
  .lh { margin-bottom: 3mm; }
  .lf { margin-top: auto; padding-top: 3mm; break-inside: avoid; page-break-inside: avoid; }

  .cap { font-size: ${Math.max(size - 2, 6.5)}pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #6b7280; margin-bottom: 1.2mm; }
  .brand { display: flex; align-items: center; gap: 3mm; font-size: ${size + 4}pt; font-weight: 700; color: #111827; margin-bottom: 2mm; }
  .brand img { max-height: 14mm; max-width: 45mm; object-fit: contain; }
  .title { font-size: ${size + 10}pt; font-weight: 700; letter-spacing: 0.02em; line-height: 1.1; color: ${accent}; }
  .head { margin-bottom: 4mm; }
  .head-split { display: flex; justify-content: space-between; align-items: flex-end; gap: 6mm; }
  .hs-r { flex: 0 0 auto; }

  .kv td { padding: 0.5mm 0; vertical-align: top; }
  .kv .k { color: #6b7280; padding-right: 4mm; white-space: nowrap; }
  .kv .v { font-weight: 700; color: #111827; }

  .parties { display: flex; gap: 5mm; margin-bottom: 4mm; align-items: stretch; }
  .party { flex: 1 1 58%; min-width: 0; }
  .meta { flex: 1 1 42%; min-width: 0; }
  .pname { font-size: ${size + 1.5}pt; font-weight: 700; color: #111827; margin-bottom: 0.6mm; }
  .pline { margin-bottom: 0.4mm; overflow-wrap: anywhere; }
  .subject { margin: -1mm 0 4mm; }
  .subject .cap { display: inline; margin-right: 2mm; }

  .items { width: 100%; table-layout: fixed; margin-bottom: 4mm; }
  /* Long lists run on to the next page: the header row repeats and a row is never cut in half. */
  .items thead { display: table-header-group; }
  .items tr { break-inside: avoid; page-break-inside: avoid; }
  .items th, .items td { padding: 1.8mm 1.8mm; vertical-align: top; overflow-wrap: anywhere; }
  .items th { font-size: ${Math.max(size - 1.5, 6.5)}pt; text-transform: uppercase; letter-spacing: 0.04em; font-weight: 700; overflow-wrap: normal; white-space: nowrap; }
  .items .l { text-align: left; } .items .c { text-align: center; } .items .r { text-align: right; white-space: nowrap; }
  .idet { font-size: 0.88em; color: #6b7280; margin-top: 0.6mm; white-space: pre-wrap; }

  .summary { display: flex; gap: 6mm; align-items: flex-start; margin-bottom: 4mm; break-inside: avoid; page-break-inside: avoid; }
  .sum-l { flex: 1 1 56%; min-width: 0; }
  .sum-r { flex: 1 1 44%; min-width: 0; }
  .words { margin-bottom: 3mm; }
  .wtext { font-weight: 700; color: #111827; }
  .totals { width: 100%; }
  .totals td { padding: 1.4mm 2mm; }
  .totals .v { text-align: right; white-space: nowrap; font-weight: 700; color: #111827; }
  .totals .grand td { font-size: ${size + 2}pt; font-weight: 700; }

  .foot { display: flex; gap: 6mm; align-items: flex-end; break-inside: avoid; page-break-inside: avoid; }
  .foot-l { flex: 1 1 58%; min-width: 0; }
  .foot-r { flex: 1 1 42%; min-width: 0; display: flex; justify-content: flex-end; }
  .note { margin-bottom: 3mm; }
  .ntext { white-space: pre-wrap; overflow-wrap: anywhere; }
  .sign { text-align: center; min-width: 52mm; }
  .sign-for { font-weight: 700; color: #111827; }
  .sign-mark { height: 20mm; display: flex; align-items: center; justify-content: center; }
  .sign-mark img { max-height: 20mm; max-width: 50mm; object-fit: contain; mix-blend-mode: multiply; }
  .sign-text { font-family: ${SIGNATURE_FONT}; font-size: 15pt; font-style: italic; }
  .sign-cap { border-top: 1px solid #9ca3af; padding-top: 1mm; font-size: ${Math.max(size - 1, 7)}pt; color: #4b5563; }

  .money-card { display: flex; justify-content: space-between; align-items: center; gap: 6mm; margin-bottom: 4mm; padding: 4mm; border: 1px solid ${mid}; border-radius: 2mm; background: ${softer}; }
  .money-amt { text-align: right; }
  .big { font-size: ${size + 9}pt; font-weight: 700; color: ${accent}; white-space: nowrap; line-height: 1.1; }
  .under { margin-top: 5mm; display: flex; flex-wrap: wrap; gap: 4mm 8mm; }
  .under > * { flex: 1 1 40%; min-width: 0; }
  `

  const designs: Record<Design, string> = {
    modernBand: `
    .head-band { display: flex; justify-content: space-between; align-items: center; gap: 6mm; background: ${accent}; color: #fff; padding: 5mm 6mm; border-radius: 2mm; }
    .head-band .title, .head-band .brand { color: #fff; }
    .head-band .title { font-size: ${size + 12}pt; text-transform: uppercase; letter-spacing: 0.06em; }
    .hb-r { text-align: right; }
    .hb-no { font-size: ${size + 3}pt; font-weight: 700; }
    .hb-date { opacity: 0.9; }
    .party, .meta { border: 1px solid #e5e7eb; border-top: 3px solid ${accent}; border-radius: 1.5mm; padding: 3mm 4mm; background: #fff; }
    .items th { background: ${accent}; color: #fff; }
    .items td { border-bottom: 1px solid #e5e7eb; }
    .items tbody tr:nth-child(even) td { background: ${softer}; }
    .totals td { border-bottom: 1px solid #e5e7eb; }
    .totals .grand td { background: ${accent}; color: #fff; border-bottom: none; }
    .totals .grand .v { color: #fff; }
    .bank { border-left: 3px solid ${accent}; padding-left: 3mm; }
    `,
    minimal: `
    .title { font-weight: 300; font-size: ${size + 16}pt; letter-spacing: 0.01em; }
    .head { padding-bottom: 4mm; border-bottom: 1px solid #111827; margin-bottom: 6mm; }
    .parties { margin-bottom: 7mm; }
    .items th { color: #6b7280; border-bottom: 1px solid #111827; padding-top: 0; }
    .items td { border-bottom: 1px solid #e5e7eb; padding-top: 2.4mm; padding-bottom: 2.4mm; }
    .totals td { padding-left: 0; padding-right: 0; }
    .totals .k { color: #6b7280; }
    .totals .grand td { border-top: 2px solid #111827; padding-top: 2.4mm; }
    .totals .grand .v { color: ${accent}; }
    .big { font-weight: 300; }
    .money-card { border: none; border-top: 1px solid #e5e7eb; border-bottom: 1px solid #e5e7eb; border-radius: 0; background: none; padding: 5mm 0; }
    `,
    gstGrid: `
    body { color: #000; }
    .cap, .kv .k, .idet { color: #222; }
    .sheet-body { border: 1px solid #000; }
    .head-boxed { margin: 0; padding: 2.5mm 3mm; text-align: center; border-bottom: 1px solid #000; }
    .head-boxed .brand { justify-content: center; margin-bottom: 1mm; }
    .title { color: #000; font-size: ${size + 5}pt; text-transform: uppercase; letter-spacing: 0.12em; }
    .parties { gap: 0; margin: 0; border-bottom: 1px solid #000; }
    .party { padding: 2.5mm 3mm; border-right: 1px solid #000; }
    .meta { padding: 0; }
    .meta > .cap { display: none; }
    .meta .kv { width: 100%; height: 100%; }
    .meta .kv td { padding: 1.6mm 3mm; border-bottom: 1px solid #000; }
    .meta .kv tr:last-child td { border-bottom: none; }
    .meta .kv .k { width: 45%; border-right: 1px solid #000; }
    .subject { margin: 0; padding: 1.6mm 3mm; border-bottom: 1px solid #000; }
    .items { margin: 0; }
    .items th, .items td { border: 1px solid #000; border-top: none; padding: 1.4mm 1.5mm; }
    .items th { background: #f0f0f0; color: #000; }
    .items tr > *:first-child { border-left: none; } .items tr > *:last-child { border-right: none; }
    .items.tax { table-layout: auto; }
    .items.tax th { border-top: none; }
    .summary { gap: 0; margin: 0; align-items: stretch; border-bottom: 1px solid #000; }
    .sum-l { padding: 2.5mm 3mm; border-right: 1px solid #000; }
    .totals td { border-bottom: 1px solid #000; padding: 1.5mm 3mm; }
    .totals tr:last-child td { border-bottom: none; }
    .totals .grand td { background: #f0f0f0; font-size: ${size + 1}pt; }
    .foot { gap: 0; align-items: stretch; }
    .foot-l { padding: 2.5mm 3mm; border-right: 1px solid #000; }
    .foot-r { padding: 2.5mm 3mm; align-items: flex-end; }
    .sign-cap { border-top-color: #000; color: #000; }
    `,
    elegant: `
    body { font-variant-numeric: lining-nums; }
    .head-centre { text-align: center; margin-bottom: 6mm; }
    .head-centre .brand { justify-content: center; font-weight: 400; font-size: ${size + 6}pt; letter-spacing: 0.04em; }
    .rule { height: 3px; border-top: 1px solid ${accent}; border-bottom: 1px solid ${accent}; }
    .title { font-weight: 400; font-size: ${size + 9}pt; text-transform: uppercase; letter-spacing: 0.32em; padding: 2.4mm 0 2mm; }
    .cap { color: ${accent}; letter-spacing: 0.14em; font-weight: 400; }
    .meta { flex: 0 0 auto; margin-left: auto; }
    .items th { border-top: 1px solid ${accent}; border-bottom: 1px solid ${accent}; font-weight: 400; letter-spacing: 0.12em; color: ${accent}; }
    .items td { border-bottom: 1px dotted #9ca3af; }
    .totals td { border-bottom: 1px dotted #9ca3af; }
    .totals .grand td { border-top: 1px solid ${accent}; border-bottom: 3px double ${accent}; }
    .sign-for { font-style: italic; font-weight: 400; }
    `,
    sideStripe: `
    /* The stripe runs beside the document only, so the letterhead above and below keeps the full width. */
    .sheet-body { position: relative; padding-left: 9mm; }
    .sheet-body::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4mm; background: ${accent}; }
    .head-split { align-items: stretch; }
    .hs-l { display: flex; flex-direction: column; justify-content: flex-end; }
    .title { display: inline-block; align-self: flex-start; background: #111827; color: #fff; padding: 2.5mm 5mm; font-size: ${size + 9}pt; text-transform: uppercase; letter-spacing: 0.08em; }
    .hs-r { border-left: 2px solid ${accent}; padding-left: 4mm; }
    .party { background: ${soft}; padding: 3mm 4mm; }
    .items th { background: ${soft}; color: #111827; border-bottom: 2px solid ${accent}; }
    .items td { border-bottom: 1px solid #e5e7eb; }
    .totals td { border-bottom: 1px solid #e5e7eb; }
    .totals .grand td { border-bottom: none; border-top: 2px solid ${accent}; }
    .totals .grand .v { color: ${accent}; }
    `,
    compact: `
    body { line-height: 1.22; }
    .head { margin-bottom: 2mm; padding-bottom: 1.5mm; border-bottom: 2px solid ${accent}; }
    .title { font-size: ${size + 5}pt; text-transform: uppercase; }
    .brand { font-size: ${size + 2}pt; margin-bottom: 0.8mm; }
    .brand img { max-height: 9mm; }
    .kv td { padding: 0.2mm 0; }
    .parties { margin-bottom: 2mm; }
    .cap { margin-bottom: 0.5mm; }
    .items { margin-bottom: 2mm; }
    .items th, .items td { padding: 0.9mm 1.2mm; border: 1px solid #d1d5db; }
    .items th { background: ${soft}; color: #111827; }
    .summary { margin-bottom: 2mm; gap: 4mm; }
    .words { margin-bottom: 1.5mm; }
    .totals td { padding: 0.7mm 1.5mm; border-bottom: 1px solid #e5e7eb; }
    .totals .grand td { font-size: ${size + 1}pt; background: ${soft}; }
    .note { margin-bottom: 1.5mm; }
    .sign-mark { height: 14mm; } .sign-mark img { max-height: 14mm; }
    .money-card { padding: 2.5mm; }
    `,
    voucher: `
    .voucher { border: 2px solid ${accent}; border-radius: 2mm; padding: 6mm 7mm 5mm; }
    .voucher .head { text-align: center; margin-bottom: 4mm; }
    .voucher .head-split { display: block; }
    .voucher .hs-r { display: none; }
    .voucher .brand { justify-content: center; }
    .voucher .title { display: inline-block; background: ${accent}; color: #fff; padding: 1.8mm 8mm; border-radius: 99mm; font-size: ${size + 5}pt; text-transform: uppercase; letter-spacing: 0.14em; }
    .v-top { display: flex; justify-content: space-between; margin-bottom: 4mm; }
    .v-line { display: flex; align-items: flex-end; gap: 3mm; margin-bottom: 4mm; }
    .v-k { flex: 0 0 auto; color: #4b5563; font-style: italic; }
    .v-fill { flex: 1 1 auto; min-width: 0; border-bottom: 1px dashed #6b7280; padding: 0 1mm 0.6mm; font-weight: 700; color: #111827; overflow-wrap: anywhere; }
    .v-bottom { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 6mm; }
    .v-amt { border: 2px solid ${accent}; background: ${soft}; padding: 2.5mm 7mm; font-size: ${size + 8}pt; font-weight: 700; color: #111827; border-radius: 1.5mm; white-space: nowrap; }
    `,
    slip: `
    .slip { border: 1px solid #d1d5db; border-top: 5px solid ${accent}; border-radius: 2mm; padding: 5mm 6mm; }
    .slip .title { font-size: ${size + 7}pt; text-transform: uppercase; letter-spacing: 0.06em; }
    .slip .head { padding-bottom: 3mm; border-bottom: 1px solid #e5e7eb; }
    .slip-body { display: flex; gap: 6mm; align-items: stretch; }
    .slip-l { flex: 1 1 60%; min-width: 0; }
    .slip-l .party { margin-bottom: 3mm; }
    .slip-towards { margin-bottom: 3mm; }
    .slip-towards .cap { display: inline; margin-right: 2mm; }
    .slip-r { flex: 1 1 40%; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; gap: 4mm; }
    .slip-amt { width: 100%; text-align: right; background: ${soft}; border-radius: 1.5mm; padding: 3mm 4mm; }
    .cut { margin: 7mm 0 0; border-top: 1px dashed #9ca3af; text-align: center; height: 0; }
    .cut span { position: relative; top: -0.75em; background: #fff; padding: 0 3mm; font-size: ${Math.max(size - 2.5, 6)}pt; letter-spacing: 0.2em; text-transform: uppercase; color: #9ca3af; }
    `,
  }

  return common + designs[design]
}
