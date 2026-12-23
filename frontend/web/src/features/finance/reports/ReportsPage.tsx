import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Download } from 'lucide-react'
import * as XLSX from 'xlsx'
import { limsPanelClass } from '@/lib/limsThemeUi'
import { listInvoiceAgeing } from '@/features/finance/sale/shared/invoiceBalanceApi'
import { formatSaleApiError } from '@/features/finance/sale/shared/saleDocumentsApi'
import { BookChrome, BookListSkeleton } from '../books/BookChrome'
import { bookDate, bookMoney, bookQuantity } from '../books/bookFormat'
import { useAppDateFormat } from '@/lib/AppDateFormatProvider'
import { useAppCurrency } from '@/lib/AppCurrencyProvider'
import {
  currentFinancialYear,
  listFinanceReport,
  listFinanceTdsPayableReport,
  listFinanceTdsReport,
  listGstPurchaseRegister,
  listGstSalesRegister,
  listHsnSummary,
  listProductStock,
  type FinanceTdsReportRow,
  type GstPurchaseRegisterRow,
  type GstSalesRegisterRow,
  type HsnSummaryRow,
  type ReportRow,
  type StockRow,
} from '../books/booksApi'
import { BooksLockPanel } from './BooksLockPanel'
import { GstReturnsPanel } from './GstReturnsPanel'
import type { GstReturnKind } from './gstReturns'

const REPORTS = [
  { id: 'gst_sales', label: 'GST Sales' },
  { id: 'b2b_b2c', label: 'B2B / B2C Sales' },
  { id: 'gst_purchase', label: 'GST Purchase' },
  { id: 'party_sales', label: 'Party-wise Sales' },
  { id: 'party_purchase', label: 'Party-wise Purchase' },
  { id: 'hsn_sales', label: 'SAC / HSN Sales' },
  { id: 'tds_receivable', label: 'TDS Receivable' },
  { id: 'tds_return', label: 'TDS Return Details' },
  { id: 'tds_payable', label: 'TDS Payable' },
  { id: 'ageing', label: 'Ageing' },
  { id: 'stock', label: 'Current Stock' },
  { id: 'gstr1', label: 'GSTR-1' },
  { id: 'gstr3b', label: 'GSTR-3B' },
  { id: 'gstr9', label: 'GSTR-9' },
]

/** GST return files (JSON) have their own period picker and no table. */
const GST_RETURNS = new Set(['gstr1', 'gstr3b', 'gstr9'])

export default function ReportsPage() {
  // Re-render when the date format or currency is changed in Company Settings.
  useAppDateFormat()
  useAppCurrency()
  const year = currentFinancialYear()
  const [report, setReport] = useState('gst_sales')
  const [from, setFrom] = useState(year.from)
  const [to, setTo] = useState(year.to)
  const [rows, setRows] = useState<ReportRow[]>([])
  const [stock, setStock] = useState<StockRow[]>([])
  const [ageing, setAgeing] = useState<Array<{ bucket: string; invoice_count: number; outstanding: number }>>([])
  const [tdsRows, setTdsRows] = useState<FinanceTdsReportRow[]>([])
  /** GST Sales with CGST / SGST / IGST; null while the database has no register (then the plain list shows). */
  const [gstRegister, setGstRegister] = useState<GstSalesRegisterRow[] | null>(null)
  /** GST Purchase with the vendor's GSTIN and invoice; null while the database has no register. */
  const [purchaseRegister, setPurchaseRegister] = useState<GstPurchaseRegisterRow[] | null>(null)
  /** SAC / HSN per GST rate; null while the database has no summary (then the plain list shows). */
  const [hsnSummary, setHsnSummary] = useState<HsnSummaryRow[] | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  // The request the figures on screen belong to; anything else means a request is still running.
  const requestKey = `${report}|${from}|${to}`
  // TDS deducted by customers (return details) and by us on payments made share one table.
  const isTdsList = report === 'tds_return' || report === 'tds_payable'
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const loading = loadedKey !== requestKey

  useEffect(() => {
    if (GST_RETURNS.has(report)) return
    let cancelled = false
    const key = `${report}|${from}|${to}`
    const request: Promise<() => void> =
      report === 'stock'
        ? listProductStock().then((next) => () => setStock(next))
        : report === 'ageing'
          ? listInvoiceAgeing().then((next) => () => setAgeing(next))
          : report === 'tds_return'
            ? listFinanceTdsReport(from, to).then((next) => () => setTdsRows(next))
            : report === 'tds_payable'
              ? listFinanceTdsPayableReport(from, to).then((next) => () => setTdsRows(next))
              : report === 'b2b_b2c'
                ? listGstSalesRegister(from, to).then((register) => () => setGstRegister(register))
                : report === 'gst_sales'
                  ? listGstSalesRegister(from, to).then(async (register) => {
                      if (register) return () => setGstRegister(register)
                      const plain = await listFinanceReport(report, from, to)
                      return () => {
                        setGstRegister(null)
                        setRows(plain)
                      }
                    })
                  : report === 'gst_purchase'
                    ? listGstPurchaseRegister(from, to).then(async (register) => {
                        if (register) return () => setPurchaseRegister(register)
                        const plain = await listFinanceReport(report, from, to)
                        return () => {
                          setPurchaseRegister(null)
                          setRows(plain)
                        }
                      })
                    : report === 'hsn_sales'
                      ? listHsnSummary(from, to).then(async (summary) => {
                          if (summary) return () => setHsnSummary(summary)
                          const plain = await listFinanceReport(report, from, to)
                          return () => {
                            setHsnSummary(null)
                            setRows(plain)
                          }
                        })
                      : listFinanceReport(report, from, to).then((next) => () => setRows(next))
    void request
      .then((apply) => {
        if (cancelled) return
        apply()
        setMessage(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const fallback = report === 'tds_return' || report === 'tds_payable' ? 'TDS report could not be loaded' : 'Report could not be loaded'
        setMessage(`${fallback}: ${formatSaleApiError(err)}`)
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(key)
      })
    return () => {
      cancelled = true
    }
  }, [report, from, to])

  const showsGstRegister = report === 'gst_sales' && gstRegister !== null
  const showsPurchaseRegister = report === 'gst_purchase' && purchaseRegister !== null
  const showsHsnSummary = report === 'hsn_sales' && hsnSummary !== null
  const supplyTypeCells = report === 'b2b_b2c' ? supplyTypeSummary(gstRegister ?? []) : []
  const hsnCells = showsHsnSummary ? hsnSummaryCells(hsnSummary ?? [], false) : []
  /** A report drawn by its own table; every other report shows the plain list. */
  const ownTable =
    GST_RETURNS.has(report) || isTdsList || report === 'ageing' || report === 'stock' || report === 'b2b_b2c' ||
    ((report === 'gst_sales' || report === 'gst_purchase' || report === 'hsn_sales') &&
      (loading || showsGstRegister || showsPurchaseRegister || showsHsnSummary))

  /** The rows on screen, as a sheet: the same columns, with numbers left as numbers. */
  const exportRows = (): Array<Record<string, string | number>> => {
    if (isTdsList) {
      return tdsRows.map((row) => ({
        Date: row.txn_date,
        PAN: row.pan,
        'Party Name': row.party_name,
        'TDS Section': row.tds_section,
        'Taxable Amount': row.taxable_amount,
        'TDS Amount': row.tds_amount,
      }))
    }
    if (report === 'ageing') {
      return ageing.map((row) => ({ Bucket: row.bucket, Invoices: row.invoice_count, Outstanding: row.outstanding }))
    }
    if (report === 'stock') {
      return stock.map((row) => ({
        Item: row.item_name,
        'Stock on Hand': row.stock_on_hand,
        'Low Stock': row.low_stock ? 'Yes' : 'No',
      }))
    }
    if (showsGstRegister) {
      return (gstRegister ?? []).map((row) => ({
        Date: row.document_date,
        'Document Type': documentTypeLabel(row.document_type),
        'Document No.': row.document_number,
        'Against Invoice': row.against_invoice ?? '',
        Party: row.party_name,
        GSTIN: row.party_gstin ?? '',
        Type: supplyType(row),
        Supply: row.supply_mode === 'inter' ? 'Inter-State' : row.supply_mode === 'intra' ? 'Intra-State' : '',
        'Taxable Value': row.taxable_value,
        CGST: row.cgst,
        SGST: row.sgst,
        IGST: row.igst,
        'Total GST': row.tax_total,
        'Document Value': row.document_total,
      }))
    }
    if (showsPurchaseRegister) {
      return (purchaseRegister ?? []).map((row) => ({
        Date: row.document_date,
        'Document Type': documentTypeLabel(row.document_type),
        'Document No.': row.document_number,
        'Vendor Invoice No.': row.vendor_invoice_no,
        'Vendor Invoice Date': row.vendor_invoice_date,
        'Against Bill': row.against_bill,
        Party: row.party_name,
        GSTIN: row.party_gstin,
        Supply: row.supply_mode === 'inter' ? 'Inter-State' : row.supply_mode === 'intra' ? 'Intra-State' : '',
        'Taxable Value': row.taxable_value,
        CGST: row.cgst,
        SGST: row.sgst,
        IGST: row.igst,
        'Total GST': row.tax_total,
        'Document Value': row.document_total,
      }))
    }
    if (report === 'b2b_b2c') return supplyTypeCells
    if (showsHsnSummary) return hsnSummaryCells(hsnSummary ?? [], true)
    return rows.map((row) => plainReportCells(report, row))
  }
  const exportCount = isTdsList
    ? tdsRows.length
    : report === 'ageing'
      ? ageing.length
      : report === 'stock'
        ? stock.length
        : showsGstRegister
          ? (gstRegister?.length ?? 0)
          : showsPurchaseRegister
            ? (purchaseRegister?.length ?? 0)
            : report === 'b2b_b2c'
              ? supplyTypeCells.length
              : showsHsnSummary
                ? hsnCells.length
                : rows.length

  const exportReport = (format: 'csv' | 'xlsx') => {
    const sheetRows = exportRows()
    const label = REPORTS.find((item) => item.id === report)?.label ?? 'Report'
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.json_to_sheet(sheetRows)
    XLSX.utils.book_append_sheet(workbook, sheet, label.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))
    const dated = report !== 'ageing' && report !== 'stock'
    const filename = `${report.replace(/_/g, '-')}${dated ? `-${from}-to-${to}` : ''}`
    if (format === 'xlsx') {
      XLSX.writeFile(workbook, `${filename}.xlsx`)
      return
    }
    const csv = XLSX.utils.sheet_to_csv(sheet)
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${filename}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <BookChrome title="Reports" hint="The date range starts as this financial year, 1 April to 31 March.">
      <BooksLockPanel />
      <div className={`${limsPanelClass} space-y-3 p-3 sm:p-4`}>
        <div className="flex flex-wrap gap-2">
          {REPORTS.map((item) => (
            <Button key={item.id} type="button" className="min-h-10" variant={report === item.id ? 'default' : 'outline'} onClick={() => setReport(item.id)}>
              {item.label}
            </Button>
          ))}
        </div>
        {GST_RETURNS.has(report) ? <GstReturnsPanel key={report} kind={report as GstReturnKind} /> : null}
        <div className={GST_RETURNS.has(report) ? 'hidden' : 'flex flex-wrap gap-3'}>
          <div className="space-y-2">
            <Label htmlFor="report-from">From</Label>
            <Input id="report-from" className="min-h-10" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="report-to">To</Label>
            <Input id="report-to" className="min-h-10" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        {message && !GST_RETURNS.has(report) ? <p className="text-sm text-red-700">{message}</p> : null}
        <div className={GST_RETURNS.has(report) ? 'hidden' : 'flex flex-wrap gap-2'}>
          <Button type="button" variant="outline" className="min-h-10" disabled={loading || !exportCount} onClick={() => exportReport('xlsx')}><Download size={15} /> Excel</Button>
          <Button type="button" variant="outline" className="min-h-10" disabled={loading || !exportCount} onClick={() => exportReport('csv')}><Download size={15} /> CSV</Button>
        </div>
        {isTdsList ? (
          <>
            <p className="text-xs text-stone-600">Draft report only. Confirm PAN, section and tax treatment with your tax professional before filing.</p>
            {loading ? <BookListSkeleton /> : tdsRows.length ? (
              <div className="overflow-x-auto">
                <table className="auto-cards list-cards w-full min-w-[760px] text-sm">
                  <thead><tr className="border-b border-stone-300 text-left"><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">PAN</th><th className="py-2 pr-3">Party Name</th><th className="py-2 pr-3">TDS Section</th><th className="py-2 pr-3 text-right">Taxable Amount</th><th className="py-2 pr-3 text-right">TDS Amount</th></tr></thead>
                  <tbody>{tdsRows.map((row, index) => <tr key={`${row.txn_date}-${row.party_name}-${index}`} className="border-b border-stone-200"><td className="py-2 pr-3">{bookDate(row.txn_date)}</td><td className="py-2 pr-3">{row.pan || '—'}</td><td className="py-2 pr-3">{row.party_name}</td><td className="py-2 pr-3">{row.tds_section}</td><td className="py-2 pr-3 text-right tabular-nums">{bookMoney(row.taxable_amount)}</td><td className="py-2 pr-3 text-right tabular-nums">{bookMoney(row.tds_amount)}</td></tr>)}</tbody>
                </table>
              </div>
            ) : <p className="text-sm text-stone-600">No TDS Rows for This Period.</p>}
          </>
        ) : null}
        {report === 'ageing' ? (
          loading ? <BookListSkeleton rows={3} /> : ageing.length === 0 ? <p className="text-sm text-stone-600">No Open Invoices.</p> : (
            <ul className="space-y-1 text-sm tabular-nums">
              {ageing.map((row) => (
                <li key={row.bucket}>{row.bucket}: {row.invoice_count} invoices, {bookMoney(row.outstanding)}</li>
              ))}
            </ul>
          )
        ) : null}
        {report === 'stock' ? (
          loading ? <BookListSkeleton /> : stock.length === 0 ? <p className="text-sm text-stone-600">No Stock Rows.</p> : (
            <ul className="space-y-1 text-sm tabular-nums">
              {stock.map((row) => (
                <li key={row.product_id}>{row.item_name}: {bookQuantity(row.stock_on_hand)}{row.low_stock ? ' · Low stock' : ''}</li>
              ))}
            </ul>
          )
        ) : null}
        {report === 'gst_sales' && (loading || gstRegister) ? (
          loading ? <BookListSkeleton /> : !gstRegister?.length ? <p className="text-sm text-stone-600">No Rows for This Report.</p> : (
            <GstSalesRegisterTable rows={gstRegister} />
          )
        ) : null}
        {report === 'gst_purchase' && (loading || purchaseRegister) ? (
          loading ? <BookListSkeleton /> : !purchaseRegister?.length ? <p className="text-sm text-stone-600">No Rows for This Report.</p> : (
            <GstPurchaseRegisterTable rows={purchaseRegister} />
          )
        ) : null}
        {report === 'b2b_b2c' ? (
          loading ? <BookListSkeleton rows={3} /> : supplyTypeCells.length === 0 ? <p className="text-sm text-stone-600">No Rows for This Report.</p> : (
            <CellsTable cells={supplyTypeCells} />
          )
        ) : null}
        {report === 'hsn_sales' && (loading || hsnSummary) ? (
          loading ? <BookListSkeleton /> : hsnCells.length === 0 ? <p className="text-sm text-stone-600">No Rows for This Report.</p> : (
            <CellsTable cells={hsnCells} minWidth="min-w-[920px]" />
          )
        ) : null}
        {!ownTable ? (
          loading ? <BookListSkeleton /> : rows.length === 0 ? <p className="text-sm text-stone-600">No Rows for This Report.</p> : (
            <PlainReportTable report={report} rows={rows} />
          )
        ) : null}
      </div>
    </BookChrome>
  )
}

const round2 = (value: number) => Math.round(value * 100) / 100

/**
 * One row of a plain report as named cells, the same on screen and in the export. The database gives
 * the document value including GST and the GST; the taxable value is the difference. TDS Receivable
 * gives the amount the TDS was worked on and the TDS.
 */
function plainReportCells(report: string, row: ReportRow): Record<string, string | number> {
  if (report === 'tds_receivable') {
    return { Party: row.party_name, Document: row.document_number, Amount: row.amount, TDS: row.tax_amount }
  }
  const money = {
    'Taxable Value': round2(row.amount - row.tax_amount),
    GST: row.tax_amount,
    Total: row.amount,
  }
  if (report === 'hsn_sales') return { 'SAC / HSN': row.document_number, ...money }
  if (report === 'party_sales' || report === 'party_purchase') return { Party: row.party_name, ...money }
  return { Party: row.party_name, Document: row.document_number, ...money }
}

function PlainReportTable({ report, rows }: { report: string; rows: ReportRow[] }) {
  return <CellsTable cells={rows.map((row) => plainReportCells(report, row))} />
}

/** B2B when the party has a GSTIN. Without one: B2C Large for an inter-State invoice above 1,00,000, else B2C. */
function supplyType(row: GstSalesRegisterRow): string {
  if (row.party_gstin.trim()) return 'B2B'
  const invoice = documentTypeLabel(row.document_type) === 'Tax Invoice'
  return invoice && row.supply_mode === 'inter' && row.document_total > 100000 ? 'B2C Large' : 'B2C'
}

/** The GST sales register added up per supply type, in the order B2B, B2C Large, B2C. */
function supplyTypeSummary(rows: GstSalesRegisterRow[]): Array<Record<string, string | number>> {
  return ['B2B', 'B2C Large', 'B2C']
    .map((type) => {
      const own = rows.filter((row) => supplyType(row) === type)
      const sum = (pick: (row: GstSalesRegisterRow) => number) => round2(own.reduce((total, row) => total + pick(row), 0))
      return {
        count: own.length,
        cells: {
          Type: type,
          Documents: String(own.length),
          'Taxable Value': sum((row) => row.taxable_value),
          CGST: sum((row) => row.cgst),
          SGST: sum((row) => row.sgst),
          IGST: sum((row) => row.igst),
          'Total GST': sum((row) => row.tax_total),
          'Document Value': sum((row) => row.document_total),
        } as Record<string, string | number>,
      }
    })
    .filter((group) => group.count > 0)
    .map((group) => group.cells)
}

/** SAC / HSN per GST rate and unit. On screen the rate and quantity are text, so only money is totalled. */
function hsnSummaryCells(rows: HsnSummaryRow[], forExport: boolean): Array<Record<string, string | number>> {
  return rows.map((row) => ({
    'SAC / HSN': row.hsn_sac,
    'GST Rate': forExport ? row.gst_rate : `${row.gst_rate}%`,
    Unit: row.unit,
    Quantity: forExport ? row.quantity : bookQuantity(row.quantity),
    'Taxable Value': row.taxable_value,
    CGST: row.cgst,
    SGST: row.sgst,
    IGST: row.igst,
    'Total GST': row.tax_total,
    Total: row.total_value,
  }))
}

/** A list of named cells as a table: numbers are money, right-aligned, with a totals row. */
function CellsTable({ cells, minWidth = 'min-w-[640px]' }: { cells: Array<Record<string, string | number>>; minWidth?: string }) {
  const columns = Object.keys(cells[0] ?? {})
  const isMoney = (column: string) => typeof cells[0]?.[column] === 'number'
  const firstMoney = columns.findIndex(isMoney)
  const total = (column: string) => round2(cells.reduce((sum, row) => sum + (Number(row[column]) || 0), 0))
  return (
    <div className="overflow-x-auto">
      <table className={`auto-cards list-cards w-full ${minWidth} text-sm`}>
        <thead>
          <tr className="border-b border-stone-300 text-left">
            {columns.map((column) => (
              <th key={column} className={`py-2 pr-3${isMoney(column) ? ' text-right' : ''}`}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cells.map((row, index) => (
            <tr key={index} className="border-b border-stone-200">
              {columns.map((column) => (
                <td key={column} className={`py-2 pr-3${isMoney(column) ? ' text-right tabular-nums' : ''}`}>
                  {isMoney(column) ? bookMoney(Number(row[column]) || 0) : row[column] || '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-stone-400 font-semibold">
            <td className="py-2 pr-3" colSpan={Math.max(firstMoney, 1)}>Total</td>
            {columns.slice(Math.max(firstMoney, 1)).map((column) => (
              <td key={column} className="py-2 pr-3 text-right tabular-nums">{bookMoney(total(column))}</td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

const GST_DOCUMENT_TYPE_LABEL: Record<string, string> = {
  tax_invoice: 'Tax Invoice',
  credit_note: 'Credit Note',
  sales_debit_note: 'Debit Note',
  purchase_bill: 'Purchase Bill',
  debit_note: 'Debit Note',
}

function documentTypeLabel(value: string): string {
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  return GST_DOCUMENT_TYPE_LABEL[key] ?? value
}

/** GST sales register: one row per document, credit notes negative, with a totals row. */
function GstSalesRegisterTable({ rows }: { rows: GstSalesRegisterRow[] }) {
  const sum = (pick: (row: GstSalesRegisterRow) => number) =>
    Math.round(rows.reduce((total, row) => total + pick(row), 0) * 100) / 100
  const money = 'whitespace-nowrap py-2 pr-3 text-right tabular-nums'
  return (
    <div className="overflow-x-auto">
      <table className="auto-cards list-cards w-full min-w-[1080px] text-sm">
        <thead>
          <tr className="border-b border-stone-300 text-left">
            <th className="py-2 pr-3">Date</th>
            <th className="py-2 pr-3">Document</th>
            <th className="py-2 pr-3">Party</th>
            <th className="py-2 pr-3">GSTIN</th>
            <th className="py-2 pr-3 text-right">Taxable Value</th>
            <th className="py-2 pr-3 text-right">CGST</th>
            <th className="py-2 pr-3 text-right">SGST</th>
            <th className="py-2 pr-3 text-right">IGST</th>
            <th className="py-2 pr-3 text-right">Total GST</th>
            <th className="py-2 pr-3 text-right">Document Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.document_type}-${row.document_number}-${index}`} className="border-b border-stone-200">
              <td className="py-2 pr-3">{bookDate(row.document_date)}</td>
              <td className="py-2 pr-3">
                <span className="block">{row.document_number || '—'}</span>
                <span className="block text-xs text-muted-foreground">
                  {documentTypeLabel(row.document_type)}
                  {row.against_invoice ? ` · Against ${row.against_invoice}` : ''}
                </span>
              </td>
              <td className="py-2 pr-3">{row.party_name || '—'}</td>
              <td className="py-2 pr-3">{row.party_gstin || '—'}</td>
              <td className={money}>{bookMoney(row.taxable_value)}</td>
              <td className={money}>{bookMoney(row.cgst)}</td>
              <td className={money}>{bookMoney(row.sgst)}</td>
              <td className={money}>{bookMoney(row.igst)}</td>
              <td className={money}>{bookMoney(row.tax_total)}</td>
              <td className={money}>{bookMoney(row.document_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-stone-400 font-semibold">
            <td className="py-2 pr-3" colSpan={4}>Total</td>
            <td className={money}>{bookMoney(sum((row) => row.taxable_value))}</td>
            <td className={money}>{bookMoney(sum((row) => row.cgst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.sgst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.igst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.tax_total))}</td>
            <td className={money}>{bookMoney(sum((row) => row.document_total))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** GST purchase register: one row per purchase bill, debit notes negative, with a totals row. */
function GstPurchaseRegisterTable({ rows }: { rows: GstPurchaseRegisterRow[] }) {
  const sum = (pick: (row: GstPurchaseRegisterRow) => number) =>
    Math.round(rows.reduce((total, row) => total + pick(row), 0) * 100) / 100
  const money = 'whitespace-nowrap py-2 pr-3 text-right tabular-nums'
  const detail = (row: GstPurchaseRegisterRow) =>
    [
      documentTypeLabel(row.document_type),
      row.vendor_invoice_no
        ? `Vendor Invoice ${row.vendor_invoice_no}${row.vendor_invoice_date ? ` dt. ${bookDate(row.vendor_invoice_date)}` : ''}`
        : '',
      row.against_bill ? `Against ${row.against_bill}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="overflow-x-auto">
      <table className="auto-cards list-cards w-full min-w-[1080px] text-sm">
        <thead>
          <tr className="border-b border-stone-300 text-left">
            <th className="py-2 pr-3">Date</th>
            <th className="py-2 pr-3">Document</th>
            <th className="py-2 pr-3">Party</th>
            <th className="py-2 pr-3">GSTIN</th>
            <th className="py-2 pr-3 text-right">Taxable Value</th>
            <th className="py-2 pr-3 text-right">CGST</th>
            <th className="py-2 pr-3 text-right">SGST</th>
            <th className="py-2 pr-3 text-right">IGST</th>
            <th className="py-2 pr-3 text-right">Total GST</th>
            <th className="py-2 pr-3 text-right">Document Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.document_type}-${row.document_number}-${index}`} className="border-b border-stone-200">
              <td className="py-2 pr-3">{bookDate(row.document_date)}</td>
              <td className="py-2 pr-3">
                <span className="block">{row.document_number || '—'}</span>
                <span className="block text-xs text-muted-foreground">{detail(row)}</span>
              </td>
              <td className="py-2 pr-3">{row.party_name || '—'}</td>
              <td className="py-2 pr-3">{row.party_gstin || '—'}</td>
              <td className={money}>{bookMoney(row.taxable_value)}</td>
              <td className={money}>{bookMoney(row.cgst)}</td>
              <td className={money}>{bookMoney(row.sgst)}</td>
              <td className={money}>{bookMoney(row.igst)}</td>
              <td className={money}>{bookMoney(row.tax_total)}</td>
              <td className={money}>{bookMoney(row.document_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-stone-400 font-semibold">
            <td className="py-2 pr-3" colSpan={4}>Total</td>
            <td className={money}>{bookMoney(sum((row) => row.taxable_value))}</td>
            <td className={money}>{bookMoney(sum((row) => row.cgst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.sgst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.igst))}</td>
            <td className={money}>{bookMoney(sum((row) => row.tax_total))}</td>
            <td className={money}>{bookMoney(sum((row) => row.document_total))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
