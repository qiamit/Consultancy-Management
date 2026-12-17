import { resolveNamedLetterheadTemplates } from '@/features/sample-handling/report-preparation/reportScopeConfig'
import { getCurrencySymbol } from '@/lib/appCurrency'
import {
  documentMetaFieldLabels,
  isMoneyBookKind,
  isPaymentReceiptDocumentTitle,
  templateForBook,
  type BookDocumentKind,
  type FinanceDocumentTemplate,
} from '@/features/settings/lab-settings/documentTemplateTypes'
import { fetchLabDocumentTemplates } from '@/features/settings/lab-settings/documentTemplatesConfig'
import { supabase } from '@/lib/supabaseClient'
import { buildDesignedDocumentHtml, designedStylesCss } from '../shared/buildDesignedDocumentHtml'
import { designForKind } from '../shared/documentDesigns'
import {
  againstDocument,
  partyHeading,
  placeOfSupplyText,
  vendorInvoiceText,
  printForm,
  printLineForms,
  taxRateRows,
} from '../shared/documentPrintModel'
import { amountInIndianRupeesWords } from './amountInIndianRupeesWords'
import {
  fetchLabCompanySignContext,
  quotationSealStoragePath,
  resolveSignatureSignedUrl,
} from './quotationSignatureStorage'
import {
  computeQuotationTotals,
  formatDate,
  formatMoney,
  statusLabelForKind,
  type QuotationRow,
} from './types'

export const QUOTATION_LETTER_HEADER_NAME = 'General Letter Header'
export const QUOTATION_LETTER_FOOTER_NAME = 'General Letter Footer'

export type QuotationBankDetails = {
  bankName: string
  branchName: string
  accountNumber: string
  ifsc: string
  upi: string
  /** Our own GSTIN, read with the bank details (the same Lab Settings row). */
  gstin: string
}

export type PreparedQuotationDocument = {
  html: string
  template: FinanceDocumentTemplate
  margins: {
    top: number
    right: number
    bottom: number
    left: number
  }
}

function esc(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function cell(value: string | null | undefined): string {
  const t = String(value ?? '').trim()
  return t ? esc(t) : '—'
}

export async function fetchQuotationBankDetails(): Promise<QuotationBankDetails> {
  const { data } = await supabase
    .from('lab_settings')
    .select('bank_name, branch_name, account_number, ifsc, upi, gst_number')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const row = data as {
    bank_name?: string | null
    branch_name?: string | null
    account_number?: string | null
    ifsc?: string | null
    upi?: string | null
    gst_number?: string | null
  } | null
  return {
    bankName: String(row?.bank_name ?? '').trim(),
    branchName: String(row?.branch_name ?? '').trim(),
    accountNumber: String(row?.account_number ?? '').trim(),
    ifsc: String(row?.ifsc ?? '').trim(),
    upi: String(row?.upi ?? '').trim(),
    gstin: String(row?.gst_number ?? '').trim(),
  }
}

/** Gap between the page frame and the content (mm). */
export const QUOTATION_FRAME_PAD_MM = 2

/**
 * Typed signature font: Segoe Script / Brush Script MT on Windows / macOS; the PDF service (Linux) has Z003 / URW
 * Chancery from fonts-urw-base35, and `cursive` covers anything else.
 */
export const QUOTATION_SIGNATURE_FONT_FAMILY =
  '"Segoe Script", "Brush Script MT", Z003, "URW Chancery L", cursive'

function mmToPx(mm: number): number {
  // html2canvas is unreliable with CSS `mm` — use 96dpi px for PDF capture fidelity.
  return Math.round(mm * (96 / 25.4) * 100) / 100
}

function quotationStylesCss(tpl: FinanceDocumentTemplate): string {
  const scale = Math.max(0.1, Math.min(4, (tpl.pageScalingPercent || 100) / 100))
  const headerScale = tpl.scaleWithDocument ? scale : 1
  const font = esc(tpl.fontFamily || 'Arial, Helvetica, sans-serif')
  /** Template sizes are points (a 10 pt body prints as 10 pt). */
  const size = Math.max(7, Math.min(18, (tpl.baseFontSizePt || 10) * scale))
  const portraitW: Record<FinanceDocumentTemplate['paperSize'], number> = {
    A4: 210,
    A5: 148,
    Letter: 216,
    Legal: 216,
  }
  const portraitH: Record<FinanceDocumentTemplate['paperSize'], number> = {
    A4: 297,
    A5: 210,
    Letter: 279,
    Legal: 356,
  }
  const pageW =
    tpl.pageOrientation === 'landscape'
      ? portraitH[tpl.paperSize]
      : portraitW[tpl.paperSize]
  const pageH =
    tpl.pageOrientation === 'landscape'
      ? portraitW[tpl.paperSize]
      : portraitH[tpl.paperSize]
  const headerH = Math.max(tpl.headerMarginMm || 0, 8) * headerScale
  const footerH = Math.max(tpl.footerMarginMm || 0, 6) * headerScale
  /*
   * Page margins. The double frame is drawn inset at these margins (never on the paper edge) and content starts
   * FRAME_PAD inside it. Printing uses the same margins as printer page margins, so every page of a long document
   * gets the same frame (the page box is cloned onto each page).
   */
  const padT = tpl.pageMarginTopMm || 0
  const padR = tpl.pageMarginRightMm || 0
  const padB = tpl.pageMarginBottomMm || 0
  const padL = tpl.pageMarginLeftMm || 0
  const contentW = Math.max(40, pageW - padL - padR - 2 * QUOTATION_FRAME_PAD_MM)
  const pageCssSize =
    tpl.pageOrientation === 'landscape'
      ? `${tpl.paperSize === 'Letter' ? 'letter' : tpl.paperSize === 'Legal' ? 'legal' : tpl.paperSize.toLowerCase()} landscape`
      : tpl.paperSize === 'Letter'
        ? 'letter'
        : tpl.paperSize === 'Legal'
          ? 'legal'
          : tpl.paperSize.toLowerCase()

  const pageWpx = mmToPx(pageW)
  const pageHpx = mmToPx(pageH)
  const gap2 = mmToPx(2)
  const headerHpx = mmToPx(headerH)
  const footerHpx = mmToPx(footerH)
  const contentWpx = mmToPx(contentW)
  const frameInsetPx = `${mmToPx(QUOTATION_FRAME_PAD_MM)}px`
  const screenPad = (mm: number) => `calc(${mmToPx(mm + QUOTATION_FRAME_PAD_MM)}px + 3px)`
  const rateColPx = mmToPx(28)
  const signHpx = mmToPx(18)
  const signWpx = mmToPx(46)
  const termsMinPx = mmToPx(12)
  const blockMinPx = mmToPx(14)
  /** Company ↔ Authorized gap ~18mm (under 1 inch). */
  const sealHpx = mmToPx(22)
  const hair = '1px solid #78716c'
  const hairSoft = '1px solid #d6d3d1'
  /** True double-line frame (even weight on all sides). */
  const boxFrame = `border: 3px double #292524;`
  const itemsFrame = `border: 3px double #292524;`

  return `
  @page { size: ${pageCssSize}; margin: ${padT}mm ${padR}mm ${padB}mm ${padL}mm; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; background: #fff;
  }
  body {
    font-family: ${font};
    font-size: ${size}pt;
    color: #1c1917;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  table { border-collapse: collapse; border-spacing: 0; }
  /* A page grows with its content (more items → more pages); it is at least one page tall so the letter footer
     sits at the foot of a one-page document. */
  .page {
    position: relative;
    background: #fff;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
  }
  .page-body { flex: 1 0 auto; }
  .letter-footer-wrap {
    margin-top: auto;
    flex-shrink: 0;
    width: 100%;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  @media screen {
    html, body { width: ${pageWpx}px; }
    .page {
      width: ${pageWpx}px;
      min-height: ${pageHpx}px;
      padding: ${screenPad(padT)} ${screenPad(padR)} ${screenPad(padB)} ${screenPad(padL)};
    }
    .page::before {
      content: '';
      position: absolute;
      top: ${padT}mm; right: ${padR}mm; bottom: ${padB}mm; left: ${padL}mm;
      ${boxFrame}
      pointer-events: none;
      z-index: 3;
    }
  }
  @media print {
    html, body { width: auto; }
    .page {
      width: auto;
      /* 1 mm slack: an exact fit can overflow by a sub-pixel and add a blank page. */
      min-height: calc(${pageH - padT - padB}mm - 1mm);
      padding: ${frameInsetPx};
      ${boxFrame}
      -webkit-box-decoration-break: clone;
      box-decoration-break: clone;
    }
    .items-wrap {
      overflow: visible;
      -webkit-box-decoration-break: clone;
      box-decoration-break: clone;
    }
  }
  .letter-header {
    width: 100%; height: ${headerHpx}px; text-align: center; vertical-align: middle;
    border-bottom: ${hairSoft};
  }
  /* Letterhead pictures span the full width at their own proportions (owner, 6 Dec 2026); the height setting is
     the least room the band takes, it no longer shrinks the picture. */
  .letter-header img {
    width: 100%; max-width: ${contentWpx}px; height: auto; display: block; margin: 0 auto;
  }
  .letter-header .ph { font-size: 12px; font-weight: 700; color: #333; }
  .letter-header .ph small { display: block; font-size: 10px; font-weight: 400; }
  .letter-header .brand {
    display: flex; align-items: center; justify-content: center; gap: 12px; height: 100%;
  }
  .letter-header .brand img {
    width: auto; max-width: 220px; max-height: 70px; height: auto; object-fit: contain; display: inline-block;
  }
  .title-bar {
    width: 100%; border-bottom: none; text-align: center;
    font-size: ${Math.max(size + 8, 18)}pt; font-weight: 700; letter-spacing: 1.5px;
    padding: 8px 4px 10px; color: #1c1917;
  }
  .meta-outer {
    width: 100%; ${boxFrame}
    border-collapse: separate; border-spacing: 0;
  }
  .meta-outer > tbody > tr > td {
    vertical-align: stretch; height: 1px;
  }
  /* Specificity must beat the td rule above — content was flush to the double border */
  .meta-outer > tbody > tr > td.meta-client {
    width: 58%;
    border-right: ${hair};
    padding: 2mm 2mm 2mm 2mm;
    vertical-align: top;
    box-sizing: border-box;
  }
  .meta-outer > tbody > tr > td.meta-info {
    width: 42%; padding: 0; height: 100%; vertical-align: top;
  }
  .lbl { font-size: ${size + 1}pt; font-weight: 700; margin: 0 0 6px; }
  .client-line { margin: 0 0 3px; line-height: 1.35; font-size: ${size}pt; }
  /* Plain table — flex/grid fill was collapsing rows in the preview iframe */
  .kv {
    width: 100%; height: 100%;
    border-collapse: collapse; border-spacing: 0; table-layout: fixed;
  }
  .kv col.kv-k { width: 52%; }
  .kv col.kv-sep { width: 12px; }
  .kv col.kv-v { width: auto; }
  .kv td {
    border-top: ${hairSoft}; border-bottom: ${hairSoft};
    border-left: none; border-right: none;
    padding: 5px 6px; vertical-align: middle; font-size: ${size}pt;
    line-height: 1.25;
  }
  .kv tr:first-child td { border-top: none; }
  .kv tr:last-child td { border-bottom: none; }
  .kv .k { white-space: nowrap; }
  .kv .sep {
    text-align: center; width: 12px;
    border-left: ${hairSoft}; border-right: ${hairSoft};
    padding-left: 0; padding-right: 0;
  }
  .kv .v { font-weight: 700; }
  .items-wrap {
    width: 100%; margin-top: 8px; overflow: hidden; ${itemsFrame}
  }
  .items { width: 100%; border-collapse: collapse; border-spacing: 0; border: none; table-layout: fixed; }
  /* Long item lists continue on the next page: the header row repeats and a row is never cut in half. */
  .items thead { display: table-header-group; }
  .items tr { break-inside: avoid; page-break-inside: avoid; }
  .items th, .items td {
    border: ${hairSoft}; padding: 5px 4px; vertical-align: middle;
    font-size: ${Math.max(size - 1, 8)}pt; color: #1c1917;
  }
  .items .item-details { font-size: 0.85em; color: #444; margin-top: 2px; white-space: pre-wrap; }
  .items tr:first-child > * { border-top: none; }
  .items tr:last-child > * { border-bottom: none; }
  .items tr > *:first-child { border-left: none; }
  .items tr > *:last-child { border-right: none; }
  .items th {
    background: #f0f0f0;
    color: #000; font-weight: 700; text-transform: uppercase;
    font-size: ${Math.max(size - 2, 7)}pt; letter-spacing: 0.06em;
    border-bottom: 1px solid #78716c;
    vertical-align: middle;
  }
  .items th .sr-stack {
    display: inline-flex; flex-direction: column; align-items: center; justify-content: center;
    line-height: 1.05; gap: 0;
  }
  .items col.col-sr { width: 7mm; }
  .items col.col-desc { width: auto; }
  .items col.col-make { width: 18mm; }
  .items col.col-hsn { width: 19mm; }
  .items col.col-qty { width: 8mm; }
  .items col.col-unit { width: 9mm; }
  .items col.col-rate { width: 24mm; }
  .items col.col-amt { width: 26mm; }
  .items tbody tr:nth-child(even) td { background: #fafaf9; }
  .c { text-align: center; }
  .r { text-align: right; }
  .finance {
    width: 100%; margin-top: ${gap2}px; ${boxFrame}
    border-collapse: separate; border-spacing: 0;
    break-inside: avoid; page-break-inside: avoid;
  }
  .finance > tbody > tr > td { vertical-align: stretch; padding: 0; height: 1px; }
  .finance-left { width: 62%; border-right: ${hair}; height: 100%; }
  .finance-left-inner { width: 100%; height: 100%; }
  .finance-left-inner td {
    padding: 6px 10px; vertical-align: top; border-bottom: none;
  }
  .finance-right { width: 38%; height: 100%; vertical-align: top; }
  .totals-fill {
    display: flex; flex-direction: column; height: 100%; width: 100%; min-height: 100%;
  }
  .totals-fill .tr {
    flex: 1 1 0;
    display: flex; align-items: center; width: 100%;
    border-bottom: ${hairSoft};
    font-size: ${size}pt; line-height: 1.15; min-height: 0;
  }
  .totals-fill .tr:last-child { border-bottom: none; }
  .totals-fill .tr.grand { font-weight: 700; }
  .totals-fill .k { flex: 1 1 auto; padding: 2px 6px; }
  .totals-fill .sep { flex: 0 0 10px; text-align: center; }
  .totals-fill .v {
    flex: 0 0 ${rateColPx}px; text-align: right; font-weight: 700; padding: 2px 6px;
  }
  .words, .bank-line { font-size: ${size}pt; line-height: 1.2; margin: 0 0 1px; }
  .bottom { width: 100%; margin-top: ${gap2}px; ${boxFrame} border-collapse: separate; border-spacing: 0; break-inside: avoid; page-break-inside: avoid; }
  .bottom-terms {
    width: 100%; padding: 6px 8px; border-bottom: ${hairSoft}; min-height: ${termsMinPx}px;
  }
  .bottom-body { width: 100%; height: 100%; }
  .bottom-body > tbody > tr > td { vertical-align: stretch; padding: 0; height: 1px; }
  .bottom .left-col { width: 50%; border-right: ${hair}; }
  .bottom .block { padding: 6px 8px; border-bottom: ${hairSoft}; min-height: ${blockMinPx}px; }
  .bottom .block:last-child { border-bottom: none; }
  .bottom .br {
    width: 50%; text-align: right; vertical-align: stretch; padding: 0;
    height: ${sealHpx}px; max-height: ${mmToPx(25)}px;
  }
  .body-text { font-size: ${size}pt; line-height: 1.4; white-space: pre-wrap; margin-top: 4px; }
  .sign-block {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-end;
    text-align: right;
    height: ${sealHpx}px;
    min-height: ${sealHpx}px;
    max-height: ${mmToPx(25)}px;
    padding: 4px 8px;
    overflow: hidden;
  }
  .sign-company {
    position: relative;
    z-index: 1;
    font-size: ${Math.max(size + 3, 13)}pt;
    font-weight: 700;
    line-height: 1.15;
  }
  .sign-stamp {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    max-height: ${signHpx}px;
    max-width: ${signWpx}px;
    width: auto;
    height: auto;
    object-fit: contain;
    z-index: 2;
    /* Drop white seal paper so company / Authorized text shows through */
    mix-blend-mode: multiply;
    opacity: 1;
    pointer-events: none;
    background: transparent;
  }
  .sign-text {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    z-index: 2;
    font-family: ${QUOTATION_SIGNATURE_FONT_FAMILY};
    font-size: 15px;
    font-style: italic;
    white-space: nowrap;
    opacity: 0.9;
    pointer-events: none;
  }
  .sign-caption {
    position: relative;
    z-index: 1;
    font-size: ${Math.max(size + 1, 11)}pt;
    font-weight: 700;
    line-height: 1.15;
    color: #a16207;
  }
  .letter-footer { width: 100%; height: ${footerHpx}px; text-align: center; vertical-align: middle; }
  .letter-footer img {
    width: 100%; max-width: ${contentWpx}px; height: auto; display: block; margin: 0 auto;
  }
  .letter-footer .ph { font-size: 11px; color: #333; font-weight: 700; }
  `
}

function buildOneQuotationHtml(
  row: QuotationRow,
  opts: {
    headerUrl: string | null
    footerUrl: string | null
    logoUrl: string | null
    bank: QuotationBankDetails
    signatureUrl: string | null
    companyName: string
    companyGstin: string
    template: FinanceDocumentTemplate
  },
  documentKind: BookDocumentKind,
): string {
  const tpl = opts.template
  // A voucher (receipt, payment made, refund) has no lines: it prints the amount, the mode and what it is against.
  const isPaymentReceipt = isMoneyBookKind(documentKind) || isPaymentReceiptDocumentTitle(tpl.documentTitle || '')
  const moneyAmountLabel =
    documentKind === 'paymentMade' ? 'Amount Paid' : documentKind === 'refund' ? 'Amount Refunded' : 'Amount Received'
  const moneyAgainstLabel =
    documentKind === 'paymentMade' ? 'Against Bill' : documentKind === 'refund' ? 'Against Receipt' : 'Against Invoice'
  const titleLabels = documentMetaFieldLabels(tpl.documentTitle || 'Document')
  const metaLabels = isPaymentReceipt ? { ...titleLabels, dueDate: 'Payment Mode', status: moneyAmountLabel } : titleLabels
  const savedSupplyMode =
    row.gst_supply_mode === 'intra' || row.gst_supply_mode === 'inter' ? row.gst_supply_mode : null
  const gstMode: 'intra' | 'inter' =
    savedSupplyMode ?? (tpl.showIgst && !tpl.showCgst && !tpl.showSgst ? 'inter' : 'intra')
  const showCgst = savedSupplyMode ? savedSupplyMode === 'intra' : tpl.showCgst
  const showSgst = savedSupplyMode ? savedSupplyMode === 'intra' : tpl.showSgst
  const showIgst = savedSupplyMode ? savedSupplyMode === 'inter' : tpl.showIgst

  // The rates the saved totals were made with, so the print always agrees with the saved document.
  const form = printForm(row, printLineForms(row, isPaymentReceipt))
  const totals = computeQuotationTotals(form, gstMode)
  const placeOfSupply = placeOfSupplyText(row, documentKind)
  const against = againstDocument(row, documentKind)
  const vendorInvoice = vendorInvoiceText(row, documentKind)
  const tdsAmount = Number(row.tds_amount) || 0
  const displayGstAmount = isPaymentReceipt ? 0 : totals.gstAmount
  const displayGrandTotal = isPaymentReceipt ? Number(row.grand_total) || 0 : totals.grandTotal

  const colCount =
    2 +
    Number(tpl.lineShowMake) +
    Number(tpl.lineShowHsn) +
    Number(tpl.lineShowQty) +
    Number(tpl.lineShowUnit) +
    Number(tpl.lineShowRate) +
    Number(tpl.lineShowAmount)

  const itemsHtml = (row.line_items ?? [])
    .map((l, idx) => {
      const amount = Number(l.amount)
      const lineAmt = Number.isFinite(amount) ? amount : Number(l.quantity) * Number(l.rate)
      return `<tr>
        <td class="c">${idx + 1}</td>
        <td>
          <div>${cell(l.description)}</div>
          ${l.details?.trim() ? `<div class="item-details">${esc(l.details)}</div>` : ''}
        </td>
        ${tpl.lineShowMake ? `<td class="c">${cell(l.make)}</td>` : ''}
        ${tpl.lineShowHsn ? `<td class="c">${cell(l.hsn_sac)}</td>` : ''}
        ${tpl.lineShowQty ? `<td class="c">${cell(String(l.quantity))}</td>` : ''}
        ${tpl.lineShowUnit ? `<td class="c">${cell(l.unit)}</td>` : ''}
        ${tpl.lineShowRate ? `<td class="c">${getCurrencySymbol()} ${esc(formatMoney(l.rate))}</td>` : ''}
        ${tpl.lineShowAmount ? `<td class="r">${getCurrencySymbol()} ${esc(formatMoney(lineAmt))}</td>` : ''}
      </tr>`
    })
    .join('')

  const itemsBodyHtml =
    itemsHtml || `<tr><td colspan="${colCount}" class="c">No line items</td></tr>`

  const bankHasAny =
    opts.bank.bankName ||
    opts.bank.branchName ||
    opts.bank.accountNumber ||
    opts.bank.ifsc ||
    opts.bank.upi

  const bankBody = bankHasAny
    ? [
        `<p class="bank-line">Bank Name: ${esc(opts.bank.bankName || '—')} :: Branch Name: ${esc(opts.bank.branchName || '—')}</p>`,
        `<p class="bank-line">A/c No: ${esc(opts.bank.accountNumber || '—')} :: IFSC Code: ${esc(opts.bank.ifsc || '—')}</p>`,
        opts.bank.upi ? `<p class="bank-line">UPI: ${esc(opts.bank.upi)}</p>` : '',
      ].join('')
    : `<p class="bank-line">—</p>`

  const signatureStamp = opts.signatureUrl
    ? `<img class="sign-stamp" src="${esc(opts.signatureUrl)}" alt="Company seal and signature" />`
    : row.signature_text?.trim()
      ? `<div class="sign-text">${esc(row.signature_text.trim())}</div>`
      : ''

  const sealSignBlock = tpl.showSealSign
    ? `<div class="sign-block"><div class="sign-company">${esc(opts.companyName.trim() || 'Company Name')}</div>${signatureStamp}<div class="sign-caption">Authorized Signatory</div></div>`
    : ''

  const totalRows: string[] = []
  if (tpl.showBasicAmount && !isPaymentReceipt) {
    totalRows.push(
      `<div class="tr"><span class="k">Basic Amount</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(totals.subtotal))}</span></div>`,
    )
  }
  if (tpl.showDiscount && totals.discountAmount > 0) {
    totalRows.push(
      `<div class="tr"><span class="k">Less: Discount</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(totals.discountAmount))}</span></div>`,
    )
  }
  if (totals.discountAmount > 0 && !isPaymentReceipt && (tpl.showDiscount || tpl.showBasicAmount)) {
    // GST is charged on this value (Basic Amount − Discount).
    totalRows.push(
      `<div class="tr"><span class="k">Taxable Value</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(totals.taxableValue))}</span></div>`,
    )
  }
  if (tpl.showTransportationCharges && totals.transportationCharges > 0) {
    totalRows.push(
      `<div class="tr"><span class="k">Transportation Charges</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(totals.transportationCharges))}</span></div>`,
    )
  }
  if (tpl.showPackagingCharge && totals.packagingCharges > 0) {
    totalRows.push(
      `<div class="tr"><span class="k">Packaging Charge</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(totals.packagingCharges))}</span></div>`,
    )
  }
  if (tpl.showGstAmount && !isPaymentReceipt) {
    totalRows.push(
      `<div class="tr"><span class="k">GST Amount</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(displayGstAmount))}</span></div>`,
    )
  }
  if (!isPaymentReceipt) {
    // One set of rows for each GST rate on the document, each naming its rate.
    for (const tax of taxRateRows(form, gstMode, { cgst: showCgst, sgst: showSgst, igst: showIgst })) {
      totalRows.push(
        `<div class="tr"><span class="k">${esc(tax.label)}</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(tax.value))}</span></div>`,
      )
    }
  }
  if (tpl.showGrandTotal) {
    totalRows.push(
      `<div class="tr grand"><span class="k">${isPaymentReceipt ? moneyAmountLabel : 'Grand Total'}</span><span class="sep">:</span><span class="v">${getCurrencySymbol()} ${esc(formatMoney(displayGrandTotal))}</span></div>`,
    )
  }

  const showMetaRow = tpl.showClientDetails || tpl.showDocumentMeta
  const showFinance =
    tpl.showAmountInWords || tpl.showBankDetails || totalRows.length > 0
  const showBottom = tpl.showTerms || tpl.showNotes || tpl.showSealSign

  return `
  <div class="page">
    ${
      tpl.showLetterHeader
        ? `<table width="100%" cellspacing="0" cellpadding="0"><tr><td class="letter-header">${
            opts.headerUrl
              ? `<img src="${esc(opts.headerUrl)}" alt="Letter Header" />`
              : `<div class="brand">${
                  opts.logoUrl
                    ? `<img class="logo" src="${esc(opts.logoUrl)}" alt="" />`
                    : ''
                }<span class="ph">${esc(opts.companyName.trim() || 'Company Name')}${
                  opts.companyGstin.trim() ? `<small>GSTIN: ${esc(opts.companyGstin.trim())}</small>` : ''
                }</span></div>`
          }</td></tr></table>`
        : ''
    }
    <div class="page-body">
    <div class="title-bar">${esc(tpl.documentTitle || 'Document')}</div>
    ${
      showMetaRow
        ? `<table class="meta-outer" cellspacing="0" cellpadding="0"><tr>
        ${
          tpl.showClientDetails
            ? `<td class="meta-client"${tpl.showDocumentMeta ? '' : ' colspan="2" style="border-right:none;width:100%;"'}>
          <div class="lbl">${esc(partyHeading(documentKind))}</div>
          <p class="client-line"><b>${cell(row.client_name)}</b></p>
          ${row.client_address ? `<p class="client-line">${esc(row.client_address)}</p>` : ''}
          ${
            row.client_gst_number || row.contact_mobile
              ? `<p class="client-line">${[
                  row.client_gst_number ? `GST No: ${esc(row.client_gst_number)}` : '',
                  row.contact_mobile ? `Mobile No: ${esc(row.contact_mobile)}` : '',
                ]
                  .filter(Boolean)
                  .join(' :: ')}</p>`
              : ''
          }
          ${row.contact_email ? `<p class="client-line">Email: ${esc(row.contact_email)}</p>` : ''}
        </td>`
            : ''
        }
        ${
          tpl.showDocumentMeta
            ? `<td class="meta-info"${tpl.showClientDetails ? '' : ' colspan="2" style="width:100%;"'}>
          <table class="kv" cellspacing="0" cellpadding="0">
            <colgroup>
              <col class="kv-k" />
              <col class="kv-sep" />
              <col class="kv-v" />
            </colgroup>
            <tr><td class="k">${esc(metaLabels.number)}</td><td class="sep">:</td><td class="v">${cell(row.quotation_number)}</td></tr>
            <tr><td class="k">${esc(metaLabels.date)}</td><td class="sep">:</td><td class="v">${esc(formatDate(row.quotation_date))}</td></tr>
            <tr><td class="k">${esc(metaLabels.dueDate)}</td><td class="sep">:</td><td class="v">${
              isPaymentReceipt
                ? cell(row.payment_method || 'Bank')
                : esc(formatDate(row.valid_until))
            }</td></tr>
            <tr><td class="k">${esc(metaLabels.status)}</td><td class="sep">:</td><td class="v">${
              isPaymentReceipt
                ? `${getCurrencySymbol()} ${esc(formatMoney(displayGrandTotal))}`
                : esc(statusLabelForKind(documentKind, row.status))
            }</td></tr>
            ${
              placeOfSupply
                ? `<tr><td class="k">Place of Supply</td><td class="sep">:</td><td class="v">${esc(placeOfSupply)}</td></tr>`
                : ''
            }
            ${
              against
                ? `<tr><td class="k">${esc(against.label)}</td><td class="sep">:</td><td class="v">${esc(against.value)}</td></tr>`
                : ''
            }
            ${
              vendorInvoice
                ? `<tr><td class="k">Vendor Invoice</td><td class="sep">:</td><td class="v">${esc(vendorInvoice)}</td></tr>`
                : ''
            }
          </table>
        </td>`
            : ''
        }
      </tr></table>`
        : ''
    }
    ${
      isPaymentReceipt && !tpl.showLineItems
        ? `<div class="items-wrap" style="padding:8px 10px;border:2px solid #000;">
        <div style="margin-bottom:4px;"><b>Payment Mode:</b> ${cell(row.payment_method || 'Bank')}</div>
        ${
          row.reference_no?.trim()
            ? `<div style="margin-bottom:4px;"><b>${moneyAgainstLabel}:</b> ${cell(row.reference_no)}</div>`
            : ''
        }
        <div style="font-size:1.05em;font-weight:700;margin-bottom:4px;">${moneyAmountLabel}: ${getCurrencySymbol()} ${esc(formatMoney(displayGrandTotal))}</div>
        ${
          tdsAmount > 0
            ? `<div style="margin-bottom:4px;"><b>TDS Deducted${row.tds_section?.trim() ? ` (${esc(row.tds_section.trim())})` : ''}:</b> ${getCurrencySymbol()} ${esc(formatMoney(tdsAmount))} &nbsp; <b>${documentKind === 'paymentReceipt' ? 'Net Received' : 'Net Amount'}:</b> ${getCurrencySymbol()} ${esc(formatMoney(Math.max(0, displayGrandTotal - tdsAmount)))}</div>`
            : ''
        }
        ${
          row.subject?.trim()
            ? `<div style="font-size:0.9em;color:#333;"><b>Towards:</b> ${esc(row.subject.trim())}</div>`
            : ''
        }
      </div>`
        : ''
    }
    ${
      tpl.showLineItems
        ? `<div class="items-wrap"><table class="items" cellspacing="0" cellpadding="0">
        <colgroup>
          <col class="col-sr" />
          <col class="col-desc" />
          ${tpl.lineShowMake ? '<col class="col-make" />' : ''}
          ${tpl.lineShowHsn ? '<col class="col-hsn" />' : ''}
          ${tpl.lineShowQty ? '<col class="col-qty" />' : ''}
          ${tpl.lineShowUnit ? '<col class="col-unit" />' : ''}
          ${tpl.lineShowRate ? '<col class="col-rate" />' : ''}
          ${tpl.lineShowAmount ? '<col class="col-amt" />' : ''}
        </colgroup>
        <thead><tr>
          <th class="c"><span class="sr-stack"><span>Sr.</span><span>No.</span></span></th>
          <th>Description</th>
          ${tpl.lineShowMake ? '<th class="c">Make</th>' : ''}
          ${tpl.lineShowHsn ? '<th class="c">HSN/SAC</th>' : ''}
          ${tpl.lineShowQty ? '<th class="c">Qty</th>' : ''}
          ${tpl.lineShowUnit ? '<th class="c">Unit</th>' : ''}
          ${tpl.lineShowRate ? '<th class="c">Rate</th>' : ''}
          ${tpl.lineShowAmount ? '<th class="r">Amount</th>' : ''}
        </tr></thead>
        <tbody>
          ${itemsBodyHtml}
        </tbody>
      </table></div>`
        : ''
    }
    ${
      showFinance
        ? `<table class="finance" cellspacing="0" cellpadding="0"><tr>
        <td class="finance-left"><table class="finance-left-inner" cellspacing="0" cellpadding="0">
          ${
            tpl.showAmountInWords
              ? `<tr><td style="height:5.5mm;padding:4px 8px;vertical-align:middle;border-bottom:none;box-sizing:border-box;line-height:1.15;">
              <p class="words" style="margin:0;"><span class="lbl" style="display:inline;margin:0;">Amount in Words:</span> ${esc(amountInIndianRupeesWords(displayGrandTotal))}</p>
            </td></tr>`
              : ''
          }
          ${
            tpl.showBankDetails
              ? `<tr><td style="height:auto;padding:2px 8px 6px;vertical-align:top;line-height:1.2;border-top:none;">
              <div class="lbl" style="margin:0 0 2px;">Bank Details</div>
              ${bankBody}
            </td></tr>`
              : ''
          }
        </table></td>
        <td class="finance-right"><div class="totals-fill">${totalRows.join('')}</div></td>
      </tr></table>`
        : ''
    }
    ${
      showBottom
        ? `<div class="bottom">
      ${
          tpl.showTerms
            ? `<div class="bottom-terms"${
                tpl.showNotes || tpl.showSealSign
                  ? ''
                  : ' style="border-bottom:none;"'
              }><div class="lbl">Term &amp; Condition</div><div class="body-text">${cell(row.payment_terms)}</div></div>`
            : ''
        }
      ${
        tpl.showNotes || tpl.showSealSign
          ? `<table class="bottom-body" cellspacing="0" cellpadding="0">
        <tr>
          <td class="left-col">
            ${tpl.showNotes ? `<div class="block"><div class="lbl">Notes</div><div class="body-text">${cell(row.notes)}</div></div>` : ''}
          </td>
          <td class="br">${sealSignBlock}</td>
        </tr>
      </table>`
          : ''
      }
    </div>`
        : ''
    }
    </div>
    ${
      tpl.showLetterFooter
        ? `<div class="letter-footer-wrap"><table width="100%" cellspacing="0" cellpadding="0"><tr><td class="letter-footer">${
            opts.footerUrl
              ? `<img src="${esc(opts.footerUrl)}" alt="Letter Footer" />`
              : ''
          }</td></tr></table></div>`
        : ''
    }
  </div>
  `
}

/** What every document of one print run shares: letterhead pictures, our name, logo, bank and default seal. */
export type DocumentPrintAssets = {
  headerUrl: string | null
  footerUrl: string | null
  logoUrl: string | null
  bank: QuotationBankDetails
  companyName: string
  /** Our GSTIN, printed with our name when the page carries no letterhead picture. */
  companyGstin: string
  /** Lab Settings seal, used by a document that carries no signature of its own. */
  sealSignPath: string | null
}

export async function loadDocumentPrintAssets(template: FinanceDocumentTemplate): Promise<DocumentPrintAssets> {
  const headerName = template.headerTemplateName || QUOTATION_LETTER_HEADER_NAME
  const footerName = template.footerTemplateName || QUOTATION_LETTER_FOOTER_NAME
  const [letterhead, bank, companySign] = await Promise.all([
    resolveNamedLetterheadTemplates(headerName, footerName),
    fetchQuotationBankDetails(),
    fetchLabCompanySignContext(),
  ])
  return {
    headerUrl: letterhead.headerUrl,
    footerUrl: letterhead.footerUrl,
    logoUrl: await resolveSignatureSignedUrl(companySign.logoPath),
    bank,
    companyName: companySign.labName,
    companyGstin: bank.gstin,
    sealSignPath: companySign.sealSignPath || null,
  }
}

/**
 * The whole print document, in the template's design. Needs no network, so the Templates screen can draw every
 * design from one set of assets. `signatureUrls` runs parallel to `rows`.
 */
export function renderDocumentHtml(
  rows: QuotationRow[],
  documentKind: BookDocumentKind,
  template: FinanceDocumentTemplate,
  assets: DocumentPrintAssets,
  signatureUrls: Array<string | null>,
): string {
  const design = designForKind(documentKind, template.designId).id
  const body = rows
    .map((row, i) => {
      const one = {
        headerUrl: template.showLetterHeader ? assets.headerUrl : null,
        footerUrl: template.showLetterFooter ? assets.footerUrl : null,
        logoUrl: assets.logoUrl,
        bank: assets.bank,
        signatureUrl: signatureUrls[i] ?? null,
        companyName: assets.companyName,
        companyGstin: assets.companyGstin,
        template,
      }
      return design === 'classic'
        ? buildOneQuotationHtml(row, one, documentKind)
        : buildDesignedDocumentHtml(row, one, documentKind, design)
    })
    .join('<div style="page-break-after:always;height:0;"></div>')

  const title =
    rows.length === 1
      ? `${template.documentTitle || 'Document'} ${rows[0]?.quotation_number ?? ''}`.trim()
      : template.documentTitle || 'Documents'

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<style>${design === 'classic' ? quotationStylesCss(template) : designedStylesCss(template, design)}</style>
</head>
<body>
${body}
</body>
</html>`
}

/** Full document HTML using Lab document_templates for the given kind. */
export async function prepareQuotationDocumentHtml(
  rows: QuotationRow[],
  documentKind: BookDocumentKind = 'quotation',
  templateOverride?: FinanceDocumentTemplate,
): Promise<PreparedQuotationDocument> {
  const template = templateOverride ?? templateForBook(await fetchLabDocumentTemplates(), documentKind)
  const assets = await loadDocumentPrintAssets(template)
  const signatureUrls = await Promise.all(
    rows.map((r) =>
      resolveSignatureSignedUrl(
        quotationSealStoragePath(r.signature_image_path, r.signature_text, assets.sealSignPath ?? ''),
      ),
    ),
  )

  return {
    html: renderDocumentHtml(rows, documentKind, template, assets, signatureUrls),
    template,
    margins: {
      top: template.pageMarginTopMm,
      right: template.pageMarginRightMm,
      bottom: template.pageMarginBottomMm,
      left: template.pageMarginLeftMm,
    },
  }
}
