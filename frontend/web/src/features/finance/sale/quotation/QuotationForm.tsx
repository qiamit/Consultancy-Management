import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { getCurrencyCode, getCurrencySymbol } from '@/lib/appCurrency'
import { ChevronDown, ChevronUp, Columns3, Plus, Trash2, X } from 'lucide-react'
import { LimsFieldAddButton, LimsFieldWithAdd } from '@/components/lims/LimsFieldWithAdd'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  FilterCombobox,
  type FilterComboboxOption,
} from '@/features/sample-handling/receiving/FilterCombobox'
import { AddClientDialog } from '@/features/sample-handling/receiving/AddClientDialog'
import {
  AddProductServiceDialog,
  type SavedProductService,
} from '@/features/masters/products-services/AddProductServiceDialog'
import {
  formatMoneyInput,
  sanitizeMoneyInput,
} from '@/features/masters/products-services/types'
import {
  limsDialogClass,
  limsPrimaryBtnClass,
  limsRegistryFormClass,
} from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { ManageQuotationTermsDialog } from './ManageQuotationTermsDialog'
import { ManageQuotationNotesDialog } from './ManageQuotationNotesDialog'
import {
  fetchQuotationTerms,
  type QuotationTermRow,
} from './quotationTermsApi'
import {
  fetchQuotationNotes,
  type QuotationNoteRow,
} from './quotationNotesApi'
import { QuotationSignatureField } from './QuotationSignatureField'
import { ReceiptInvoiceSplit } from './ReceiptInvoiceSplit'
import {
  fetchDefaultSignatureForKind,
} from './quotationSignatureStorage'
import {
  computeLineTaxBreakdowns,
  computeQuotationTotals,
  defaultValidUntil,
  emptyQuotationLine,
  formatDate,
  formatMoney,
  lineGstSplit,
  lineTaxableAmount,
  lineAmount,
  parseMoney,
  statusLabelForKind,
  statusOptionsForDocumentKind,
  PAYMENT_METHOD_OPTIONS,
  type QuotationForm as QuotationFormType,
  type QuotationLineForm,
  type QuotationStatus,
  type PaymentMethod,
} from './types'
import { amountInIndianRupeesWords } from './amountInIndianRupeesWords'
import {
  chargesLineGst,
  companyStateCode,
  defaultHsnSacForLine,
  defaultLineGstForKind,
  formForDocumentKind,
  partyStateCode,
  resolvePlaceOfSupply,
  supplyModeForStates,
  tdsAmount,
} from '@/features/finance/sale/shared/financeRules'
import { INDIA_GST_STATES, OTHER_COUNTRY_GST_CODE } from '@/lib/indiaGstStates'
import {
  listClientInvoiceBalances,
  listClientReceipts,
  listInvoiceSettlements,
  listOpenPurchaseBills,
  listPurchaseSettlements,
  type InvoiceBalance,
  type InvoiceSettlement,
  type PurchaseBillOption,
  type PurchaseSettlement,
  type ReceiptOption,
} from '@/features/finance/sale/shared/invoiceBalanceApi'
import { parseLabSettingsRow } from '@/features/settings/lab-settings/labSettingsDb'
import { computeClientSaleBalance } from '@/features/finance/sale/shared/clientSaleBalance'
import { fetchLastItemDescription } from '@/features/finance/sale/shared/lastItemDescription'
import { formatSaleApiError, invoicePlaceOfSupply, refreshSaleLedgerCache } from '@/features/finance/sale/shared/saleDocumentsApi'
import { supabase } from '@/lib/supabaseClient'
import { toast } from 'sonner'
import { listBankAccounts, type BankAccountRow } from '@/features/finance/books/booksApi'

function ReceiptTdsSummary({ gross, taxableBase, percent, paid = false }: { gross: string; taxableBase: string; percent: string; paid?: boolean }) {
  const deducted = tdsAmount(parseMoney(taxableBase || gross), percent)
  const net = Math.round((parseMoney(gross) - deducted) * 100) / 100
  return (
    <div className="flex min-w-0 flex-col justify-end space-y-1 text-sm text-stone-800">
      <span>TDS amount: {getCurrencySymbol()} {formatMoney(deducted)}</span>
      <span>{paid ? 'Net paid' : 'Net received'}: {getCurrencySymbol()} {formatMoney(net)}</span>
    </div>
  )
}

export type QuotationClientContact = {
  contactPerson: string
  contactEmail: string
  contactMobile: string
  gstNumber: string
  address: string
  /** State name from the client master; decides the place of supply when there is no GSTIN. */
  state?: string
  /** Country from the client master; a client abroad has the place of supply "96 - Other Country". */
  country?: string
  openingBalance: number
  balanceType: 'Dr' | 'Cr'
}

export type QuotationProductDetails = {
  itemName: string
  itemCode?: string
  itemDescription?: string
  make?: string
  hsnCode: string
  unit: string
  salePrice: number
  gstPercent: number
}

const fieldClass = 'h-10 rounded-none'
/** Line-item inputs: ~10% shorter than form default h-10 (40px → 36px). */
const lineFieldClass = '!h-9 rounded-none border-stone-500 bg-white'
/** Sections under which customers commonly deduct tax on a lab or consultancy bill. */
const TDS_SECTIONS = ['194C', '194J', '194H', '194I', '194Q', '194O']

const sectionTitleClass =
  'border-b border-stone-300 pb-1.5 text-xs font-bold uppercase tracking-wide text-stone-800'

function CurrencyInrField({
  id,
  label,
  value,
  onChange,
  placeholder = '0.00',
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  const [focused, setFocused] = useState(false)
  const displayValue = focused ? value : formatMoneyInput(value || '0')

  return (
    <div className="flex min-w-0 flex-col space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex h-10 overflow-hidden rounded-none border border-stone-500 bg-stone-50 focus-within:border-amber-600 focus-within:bg-white focus-within:ring-2 focus-within:ring-amber-500/20">
        <span
          className="inline-flex shrink-0 items-center border-r border-stone-500 bg-stone-100 px-2.5 text-sm font-semibold text-stone-700"
          aria-hidden
        >
          {getCurrencySymbol()}
        </span>
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          value={displayValue}
          onFocus={() => setFocused(true)}
          onChange={(e) => onChange(sanitizeMoneyInput(e.target.value))}
          onBlur={() => {
            setFocused(false)
            onChange(formatMoneyInput(value || '0'))
          }}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent text-right tabular-nums shadow-none focus-visible:ring-0"
          aria-label={`${label} in ${getCurrencyCode()}`}
        />
      </div>
    </div>
  )
}

function CurrencyBalanceField({
  label,
  amount,
  balanceType,
  emptyText,
  highlight,
}: {
  label: string
  amount: number
  balanceType: 'Dr' | 'Cr'
  emptyText?: string
  highlight?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col space-y-2">
      <Label>{label}</Label>
      <div
        className={cn(
          'flex h-10 overflow-hidden rounded-none border border-stone-500',
          highlight ? 'bg-amber-50' : 'bg-white',
          emptyText && 'text-stone-400',
        )}
        aria-live="polite"
      >
        <span
          className="inline-flex shrink-0 items-center border-r border-stone-500 bg-stone-100 px-2.5 text-sm font-semibold text-stone-700"
          aria-hidden
        >
          {getCurrencySymbol()}
        </span>
        {emptyText ? (
          <span className="flex min-w-0 flex-1 items-center px-3 text-sm">{emptyText}</span>
        ) : (
          <>
            <span
              className={cn(
                'flex min-w-0 flex-1 items-center justify-end px-3 text-sm font-semibold tabular-nums',
                highlight && 'text-amber-950',
              )}
            >
              {formatMoney(amount)}
            </span>
            <span
              className={cn(
                'inline-flex shrink-0 items-center border-l border-stone-500 px-2.5 text-[11px] font-bold uppercase tracking-wide',
                balanceType === 'Cr' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-100 text-amber-900',
              )}
            >
              {balanceType}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

type LineColumnKey =
  | 'make'
  | 'hsnSac'
  | 'itemCode'
  | 'quantity'
  | 'unit'
  | 'rate'
  | 'discountPercent'
  | 'amount'
  | 'taxableAmount'
  | 'gstPercent'
  | 'cgstPercent'
  | 'sgstPercent'
  | 'igstPercent'
  | 'cgstAmount'
  | 'sgstAmount'
  | 'igstAmount'
  | 'lineRemarks'
  | 'deliveryPeriod'

const LINE_COLUMN_OPTIONS: { key: LineColumnKey; label: string }[] = [
  { key: 'make', label: 'Make' },
  { key: 'hsnSac', label: 'HSN/SAC' },
  { key: 'itemCode', label: 'Item Code' },
  { key: 'quantity', label: 'Qty' },
  { key: 'unit', label: 'Unit' },
  { key: 'rate', label: 'Rate' },
  { key: 'discountPercent', label: 'Discount %' },
  { key: 'amount', label: 'Amount' },
  { key: 'taxableAmount', label: 'Taxable Amount' },
  { key: 'gstPercent', label: 'GST %' },
  { key: 'cgstPercent', label: 'CGST %' },
  { key: 'sgstPercent', label: 'SGST %' },
  { key: 'igstPercent', label: 'IGST %' },
  { key: 'cgstAmount', label: 'CGST' },
  { key: 'sgstAmount', label: 'SGST' },
  { key: 'igstAmount', label: 'IGST' },
  { key: 'lineRemarks', label: 'Line Remarks' },
  { key: 'deliveryPeriod', label: 'Delivery Period' },
]

const DEFAULT_LINE_COLUMNS: Record<LineColumnKey, boolean> = {
  make: true,
  hsnSac: true,
  itemCode: false,
  quantity: true,
  unit: true,
  rate: true,
  discountPercent: false,
  amount: true,
  taxableAmount: false,
  gstPercent: false,
  cgstPercent: false,
  sgstPercent: false,
  igstPercent: false,
  cgstAmount: false,
  sgstAmount: false,
  igstAmount: false,
  lineRemarks: false,
  deliveryPeriod: false,
}

const LINE_COLUMNS_STORAGE_KEY = 'quotation-line-columns-v3'

function loadLineColumns(): Record<LineColumnKey, boolean> {
  try {
    const raw = localStorage.getItem(LINE_COLUMNS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_LINE_COLUMNS }
    const parsed = JSON.parse(raw) as Partial<Record<LineColumnKey, boolean>>
    return { ...DEFAULT_LINE_COLUMNS, ...parsed }
  } catch {
    return { ...DEFAULT_LINE_COLUMNS }
  }
}

/** The item and, under it, the description typed for it: one cell, as they print. */
function LineItemText({ line }: { line: QuotationLineForm }) {
  if (!line.description.trim() && !line.details.trim()) return <>—</>
  return (
    <>
      <span className="block font-semibold">{line.description.trim()}</span>
      {line.details.trim() ? (
        <span className="mt-0.5 block whitespace-pre-wrap text-xs font-normal text-stone-600">{line.details.trim()}</span>
      ) : null}
    </>
  )
}

export function QuotationFormView({
  form,
  onChange,
  clientOptions,
  clientContactById,
  productOptions,
  productById,
  onReloadClients,
  onReloadProducts,
  canSave,
  saveLoading,
  onSave,
  documentLabel = 'Quotation',
  formMode = 'standard',
  documentKind = 'quotation',
  excludeReceiptId = null,
}: {
  form: QuotationFormType
  onChange: Dispatch<SetStateAction<QuotationFormType>>
  clientOptions: FilterComboboxOption[]
  clientContactById: Record<string, QuotationClientContact>
  productOptions: FilterComboboxOption[]
  productById: Record<string, QuotationProductDetails>
  onReloadClients: () => Promise<
    | {
        options: FilterComboboxOption[]
        contacts: Record<string, QuotationClientContact>
      }
    | undefined
  >
  onReloadProducts: () => void | Promise<unknown>
  canSave: boolean
  saveLoading: boolean
  onSave: () => void
  /** Section labels for Sale modules (Proforma Invoice, Invoice, …). */
  documentLabel?: string
  /** Payment Receipt uses balance + amount instead of line items / totals. */
  formMode?: 'standard' | 'paymentReceipt'
  documentKind?: import('@/features/settings/lab-settings/documentTemplateTypes').BookDocumentKind
  excludeReceiptId?: string | null
}) {
  const isPaymentReceipt = formMode === 'paymentReceipt'
  const statusOptions = statusOptionsForDocumentKind(documentKind)
  const [clientQuery, setClientQuery] = useState(form.clientName)
  const [clientOpen, setClientOpen] = useState(false)
  const clientPicker = useMemo(() => {
    const query = clientQuery.trim().toLowerCase()
    const matched = query
      ? clientOptions.filter((opt) => opt.label.toLowerCase().includes(query))
      : clientOptions
    return { options: matched.slice(0, 80), matchCount: matched.length }
  }, [clientOptions, clientQuery])
  const [addClientOpen, setAddClientOpen] = useState(false)
  const [addClientInitialName, setAddClientInitialName] = useState('')
  const [descOpenByKey, setDescOpenByKey] = useState<Record<string, boolean>>({})
  const [descQueryByKey, setDescQueryByKey] = useState<Record<string, string>>({})
  const [rateFocusedKey, setRateFocusedKey] = useState<string | null>(null)
  /** An earlier line opened for correction; the last line is always open. */
  const [editLineKey, setEditLineKey] = useState<string | null>(null)
  const [addProductLineKey, setAddProductLineKey] = useState<string | null>(null)
  const [addProductInitialName, setAddProductInitialName] = useState('')
  const [visibleLineColumns, setVisibleLineColumns] = useState<Record<LineColumnKey, boolean>>(
    () => loadLineColumns(),
  )
  const [columnsDialogOpen, setColumnsDialogOpen] = useState(false)
  const [draftLineColumns, setDraftLineColumns] = useState<Record<LineColumnKey, boolean>>(
    () => loadLineColumns(),
  )
  const [terms, setTerms] = useState<QuotationTermRow[]>([])
  const [termsOpen, setTermsOpen] = useState(false)
  const [manageTermsOpen, setManageTermsOpen] = useState(false)
  const [notes, setNotes] = useState<QuotationNoteRow[]>([])
  const [notesOpen, setNotesOpen] = useState(false)
  const [ledgerVersion, setLedgerVersion] = useState(0)
  const [invoiceBalances, setInvoiceBalances] = useState<InvoiceBalance[]>([])
  const [settlements, setSettlements] = useState<InvoiceSettlement[]>([])
  const [purchaseBills, setPurchaseBills] = useState<PurchaseBillOption[]>([])
  const [purchaseSettlements, setPurchaseSettlements] = useState<PurchaseSettlement[]>([])
  const [clientReceipts, setClientReceipts] = useState<ReceiptOption[]>([])
  const [bankAccounts, setBankAccounts] = useState<BankAccountRow[]>([])
  const linksInvoice =
    documentKind === 'paymentReceipt' || documentKind === 'creditNote' || documentKind === 'salesDebitNote'
  const linksPurchase = documentKind === 'paymentMade' || documentKind === 'debitNote'
  const linksReceipt = documentKind === 'refund'
  const showReceiptTds = documentKind === 'paymentReceipt' || (isPaymentReceipt && !documentKind)
  // TDS is deducted by the customer on a receipt and by us on a payment made.
  const showTds = showReceiptTds || documentKind === 'paymentMade'
  const tdsRate = Number(form.tdsPercent)
  const canSaveReceipt = !showTds || !form.tdsPercent || (
    Number.isFinite(tdsRate) && tdsRate > 0 && tdsRate <= 100 &&
    parseMoney(form.tdsTaxableAmount) >= 0 && Boolean(form.tdsSection.trim())
  )

  useEffect(() => {
    if (!isPaymentReceipt) return
    let cancelled = false
    void listBankAccounts()
      .then((rows) => {
        if (!cancelled) setBankAccounts(rows)
      })
      .catch((err: unknown) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : 'Bank accounts could not be loaded')
      })
    return () => { cancelled = true }
  }, [isPaymentReceipt])

  useEffect(() => {
    if (!form.clientId || (documentKind !== 'invoice' && !linksInvoice)) {
      return
    }
    let cancelled = false
    void listClientInvoiceBalances(form.clientId)
      .then((rows) => {
        if (!cancelled) setInvoiceBalances(rows)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setInvoiceBalances([])
        toast.error(`Invoices of this client could not be loaded: ${formatSaleApiError(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [documentKind, form.clientId, linksInvoice])

  useEffect(() => {
    if (!form.clientId || !linksPurchase) return
    let cancelled = false
    void listOpenPurchaseBills(form.clientId)
      .then((rows) => {
        if (!cancelled) setPurchaseBills(rows)
      })
      .catch(() => {
        if (!cancelled) setPurchaseBills([])
      })
    return () => {
      cancelled = true
    }
  }, [form.clientId, linksPurchase])

  useEffect(() => {
    if (!form.clientId || !linksReceipt) return
    let cancelled = false
    void listClientReceipts(form.clientId)
      .then((rows) => {
        if (!cancelled) setClientReceipts(rows)
      })
      .catch(() => {
        if (!cancelled) setClientReceipts([])
      })
    return () => {
      cancelled = true
    }
  }, [form.clientId, linksReceipt])

  useEffect(() => {
    const billNumber = form.quotationNumber.trim()
    if (documentKind !== 'purchase' || !form.clientId || !billNumber) return
    let cancelled = false
    void listPurchaseSettlements(form.clientId, billNumber)
      .then((rows) => {
        if (!cancelled) setPurchaseSettlements(rows)
      })
      .catch(() => {
        if (!cancelled) setPurchaseSettlements([])
      })
    return () => {
      cancelled = true
    }
  }, [documentKind, form.clientId, form.quotationNumber])

  useEffect(() => {
    const invoiceNumber = form.quotationNumber.trim()
    if (documentKind !== 'invoice' || !form.clientId || !invoiceNumber) return
    let cancelled = false
    void listInvoiceSettlements(form.clientId, invoiceNumber)
      .then((rows) => {
        if (!cancelled) setSettlements(rows)
      })
      .catch(() => {
        if (!cancelled) setSettlements([])
      })
    return () => {
      cancelled = true
    }
  }, [documentKind, form.clientId, form.quotationNumber])

  useEffect(() => {
    let cancelled = false
    void refreshSaleLedgerCache()
      .then(() => {
        if (!cancelled) setLedgerVersion((v) => v + 1)
      })
      .catch(() => {
        /* balances fall back to opening balance only */
      })
    return () => {
      cancelled = true
    }
  }, [])
  const [manageNotesOpen, setManageNotesOpen] = useState(false)
  const [showDiscountRow, setShowDiscountRow] = useState(false)
  const [showTransportRow, setShowTransportRow] = useState(false)
  const [showPackagingRow, setShowPackagingRow] = useState(false)
  const [showCgstRow, setShowCgstRow] = useState(false)
  const [showSgstRow, setShowSgstRow] = useState(false)
  const [showIgstRow, setShowIgstRow] = useState(false)
  const [bankDetails, setBankDetails] = useState({
    bankName: '',
    branchName: '',
    accountNumber: '',
    ifsc: '',
    upi: '',
  })
  const [companyGstin, setCompanyGstin] = useState('')
  const [companyState, setCompanyState] = useState('')

  const isVendorParty =
    documentKind === 'purchase' ||
    documentKind === 'paymentMade' ||
    documentKind === 'debitNote' ||
    documentKind === 'purchaseOrder'
  const purchaseGst = documentKind === 'purchase' || documentKind === 'debitNote' || documentKind === 'purchaseOrder'
  // A quotation is an offer, not a tax document: its CGST / SGST / IGST rows stay a manual choice.
  const saleGst = chargesLineGst(documentKind) && documentKind !== 'quotation'
  const placeOfSupply = purchaseGst || saleGst
  // The same rule as the save (saleDocumentsApi): our state against the place of supply, or the vendor's state.
  const ourStateCode = companyStateCode(companyGstin, companyState)
  const partyState = { gstin: form.clientGstNumber, country: clientContactById[form.clientId]?.country, address: form.clientAddress }
  const placeOfSupplyCode = saleGst ? resolvePlaceOfSupply(form.placeOfSupply, partyState) : ''
  const supplyMode: 'intra' | 'inter' = placeOfSupply
    ? purchaseGst
      ? supplyModeForStates(partyStateCode(partyState), ourStateCode)
      : supplyModeForStates(ourStateCode, placeOfSupplyCode)
    : showIgstRow && !showCgstRow && !showSgstRow
      ? 'inter'
      : 'intra'
  const showCgst = placeOfSupply ? supplyMode === 'intra' : showCgstRow
  const showSgst = placeOfSupply ? supplyMode === 'intra' : showSgstRow
  const showIgst = placeOfSupply ? supplyMode === 'inter' : showIgstRow
  // Totals on screen use the form exactly as it will be saved (missing line GST defaults to 18% on
  // sale documents), so the figure shown here is the figure on the saved document and its PDF.
  const formAsSaved = formForDocumentKind(documentKind, form)
  const totals = computeQuotationTotals(formAsSaved, supplyMode)
  // Per-line GST after each line's share of the header discount (adds up to the totals).
  const lineTaxBreakdowns = computeLineTaxBreakdowns(formAsSaved, supplyMode)
  const showGstBreakdown = showCgst || showSgst || showIgst
  const visibleInvoiceBalances = form.clientId ? invoiceBalances : []
  const openInvoices = visibleInvoiceBalances.filter((row) => row.outstanding > 0.009)
  const splitOn = documentKind === 'paymentReceipt' && form.allocations.length > 0
  const matchedInvoiceBalance = visibleInvoiceBalances.find(
    (row) => row.invoice_number === form.quotationNumber.trim(),
  )
  const outstandingNow = matchedInvoiceBalance ? matchedInvoiceBalance.outstanding : totals.grandTotal
  const visibleSettlements =
    documentKind === 'invoice' && form.clientId && form.quotationNumber.trim() ? settlements : []
  const visiblePurchaseSettlements =
    documentKind === 'purchase' && form.clientId && form.quotationNumber.trim() ? purchaseSettlements : []
  const amountInWords = amountInIndianRupeesWords(totals.grandTotal)

  useEffect(() => {
    try {
      localStorage.setItem(LINE_COLUMNS_STORAGE_KEY, JSON.stringify(visibleLineColumns))
    } catch {
      /* ignore */
    }
  }, [visibleLineColumns])

  const openColumnsDialog = () => {
    setDraftLineColumns({ ...visibleLineColumns })
    setColumnsDialogOpen(true)
  }

  const applyColumnsDialog = () => {
    const anyOn = LINE_COLUMN_OPTIONS.some((c) => draftLineColumns[c.key])
    if (!anyOn) return
    setVisibleLineColumns({ ...draftLineColumns })
    setColumnsDialogOpen(false)
  }

  const toggleDraftColumn = (key: LineColumnKey, checked: boolean) => {
    setDraftLineColumns((prev) => ({ ...prev, [key]: checked }))
  }

  useEffect(() => {
    setClientQuery(form.clientName)
  }, [form.clientId, form.clientName])

  useEffect(() => {
    if (parseMoney(form.discountAmount) > 0 || parseMoney(form.discountPercent) > 0) {
      setShowDiscountRow(true)
    }
    if (parseMoney(form.transportationCharges) > 0) setShowTransportRow(true)
    if (parseMoney(form.packagingCharges) > 0) setShowPackagingRow(true)
  }, [form.discountAmount, form.discountPercent, form.transportationCharges, form.packagingCharges])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [termRows, noteRows, defaultSign] = await Promise.all([
          fetchQuotationTerms(documentKind),
          fetchQuotationNotes(documentKind),
          fetchDefaultSignatureForKind(documentKind).catch(() => ({
            signatureText: '',
            signatureImagePath: '',
          })),
        ])
        if (cancelled) return
        setTerms(termRows)
        setNotes(noteRows)
        const defTerm = termRows.find((t) => t.isDefault)?.content ?? ''
        const defNote = noteRows.find((n) => n.isDefault)?.content ?? ''
        if (defTerm || defNote || defaultSign.signatureImagePath || defaultSign.signatureText) {
          onChange((prev) => ({
            ...prev,
            paymentTerms: prev.paymentTerms.trim() ? prev.paymentTerms : defTerm || prev.paymentTerms,
            notes: prev.notes.trim() ? prev.notes : defNote || prev.notes,
            signatureText: prev.signatureText.trim()
              ? prev.signatureText
              : defaultSign.signatureText || prev.signatureText,
            signatureImagePath: prev.signatureImagePath.trim()
              ? prev.signatureImagePath
              : defaultSign.signatureImagePath || prev.signatureImagePath,
          }))
        }
      } catch (err) {
        if (!cancelled) {
          console.warn('Quotation terms/notes could not be loaded.', err)
          setTerms([])
          setNotes([])
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [onChange, documentKind])

  const termOptions = useMemo<FilterComboboxOption[]>(
    () =>
      terms.map((t) => ({
        id: t.id,
        label: t.isDefault ? `${t.label} (Default)` : t.label,
      })),
    [terms],
  )

  const selectedTermDisplay = useMemo(() => {
    const match = terms.find((t) => t.content === form.paymentTerms)
    if (!match) return form.paymentTerms
    return match.isDefault ? `${match.label} (Default)` : match.label
  }, [terms, form.paymentTerms])

  const noteOptions = useMemo<FilterComboboxOption[]>(
    () =>
      notes.map((n) => ({
        id: n.id,
        label: n.isDefault ? `${n.label} (Default)` : n.label,
      })),
    [notes],
  )

  const selectedNoteDisplay = useMemo(() => {
    const match = notes.find((n) => n.content === form.notes)
    if (!match) return form.notes
    return match.isDefault ? `${match.label} (Default)` : match.label
  }, [notes, form.notes])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('lab_settings')
          .select('bank_name, branch_name, account_number, ifsc, upi, gst_number, state')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (error) throw error
        if (cancelled) return
        const parsed = parseLabSettingsRow((data ?? {}) as Record<string, unknown>)
        setCompanyGstin(parsed.gstNumber)
        setCompanyState(parsed.state)
        setBankDetails({
          bankName: parsed.bankName,
          branchName: parsed.branchName,
          accountNumber: parsed.accountNumber,
          ifsc: parsed.ifsc,
          upi: parsed.upi,
        })
      } catch {
        if (!cancelled) {
          setBankDetails({
            bankName: '',
            branchName: '',
            accountNumber: '',
            ifsc: '',
            upi: '',
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const set = <K extends keyof QuotationFormType>(key: K, value: QuotationFormType[K]) => {
    onChange({ ...form, [key]: value })
  }

  const setTdsRate = (value: string) => {
    const nextPercent = value === '0' ? '' : value === 'custom'
      ? (form.tdsPercent && form.tdsPercent !== '2' && form.tdsPercent !== '10' ? form.tdsPercent : '0')
      : value
    onChange({
      ...form,
      tdsPercent: nextPercent,
      tdsTaxableAmount: nextPercent && !form.tdsPercent ? form.paymentAmount : form.tdsTaxableAmount,
      tdsSection: nextPercent ? form.tdsSection : '',
    })
  }

  const patchLine = (key: string, patch: Partial<QuotationLineForm>) => {
    onChange({
      ...form,
      lines: form.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)),
    })
  }

  const applyProductToLine = (
    lineKey: string,
    product: QuotationProductDetails | SavedProductService,
  ) => {
    const itemName = 'itemName' in product ? product.itemName : ''
    const itemDescription =
      'itemDescription' in product && typeof product.itemDescription === 'string'
        ? product.itemDescription
        : ''
    const hsnCode = 'hsnCode' in product ? product.hsnCode : ''
    const itemCode =
      'itemCode' in product && typeof product.itemCode === 'string' ? product.itemCode : ''
    const make =
      'make' in product && typeof product.make === 'string' ? product.make.trim() : ''
    const unit = 'unit' in product ? product.unit : ''
    const salePrice = 'salePrice' in product ? product.salePrice : 0
    const gstPercent =
      'gstPercent' in product && typeof product.gstPercent === 'number' ? product.gstPercent : null
    const description =
      itemName.trim() || form.lines.find((l) => l.key === lineKey)?.description || ''
    const details = itemDescription.trim()
    patchLine(lineKey, {
      description,
      details,
      make: make || 'QIRLPL',
      hsnSac: hsnCode.trim() || (chargesLineGst(documentKind) ? defaultHsnSacForLine(itemCode) : ''),
      itemCode: itemCode.trim(),
      unit: unit.trim() || form.lines.find((l) => l.key === lineKey)?.unit || 'Nos',
      rate: String(Number.isFinite(salePrice) ? salePrice : 0),
      // The master's rate is the line's rate, 0% included (a nil-rated or exempt item, or a
      // reimbursement at cost).
      ...(gstPercent != null && Number.isFinite(gstPercent) && gstPercent >= 0
        ? { gstPercent: String(gstPercent) }
        : {}),
    })
    setDescQueryByKey((prev) => ({ ...prev, [lineKey]: description }))
    setDescOpenByKey((prev) => ({ ...prev, [lineKey]: false }))
    // The description last saved with this item for this client takes the master's place, unless something was
    // typed meanwhile.
    void fetchLastItemDescription(documentKind, description, itemCode, form.clientId)
      .then((last) => {
        if (!last || last === details) return
        onChange((prev) => ({
          ...prev,
          lines: prev.lines.map((l) =>
            l.key === lineKey && l.description === description && l.details === details ? { ...l, details: last } : l,
          ),
        }))
      })
      .catch(() => undefined)
  }

  const addLine = () => {
    setEditLineKey(null)
    onChange({ ...form, lines: [...form.lines, emptyQuotationLine(defaultLineGstForKind(documentKind))] })
  }

  const removeLine = (key: string) => {
    if (form.lines.length <= 1) return
    onChange({ ...form, lines: form.lines.filter((l) => l.key !== key) })
  }

  const moveLine = (key: string, direction: -1 | 1) => {
    onChange((prev) => {
      const index = prev.lines.findIndex((l) => l.key === key)
      if (index < 0) return prev
      const target = index + direction
      if (target < 0 || target >= prev.lines.length) return prev
      const lines = prev.lines.slice()
      const [item] = lines.splice(index, 1)
      lines.splice(target, 0, item)
      return { ...prev, lines }
    })
  }

  /** An invoice, bill or receipt chosen for one party never stays on the form for another. */
  const linkedDocumentCleared = (prev: QuotationFormType, clientId: string): Partial<QuotationFormType> =>
    prev.clientId !== clientId && (linksInvoice || linksPurchase || linksReceipt)
      ? { referenceNo: '', allocations: [] }
      : {}

  const applyClientSelection = (
    clientId: string,
    clientName: string,
    contactOverride?: QuotationClientContact,
  ) => {
    const contact = contactOverride ?? (clientId ? clientContactById[clientId] : undefined)
    onChange((prev) => ({
      ...prev,
      clientId,
      clientName,
      contactPerson: contact?.contactPerson ?? '',
      contactEmail: contact?.contactEmail ?? '',
      contactMobile: contact?.contactMobile ?? '',
      clientAddress: contact?.address ?? '',
      clientGstNumber: contact?.gstNumber ?? '',
      // The new party's own state; it can still be changed on the form.
      placeOfSupply: partyStateCode({
        gstin: contact?.gstNumber,
        state: contact?.state,
        country: contact?.country,
        address: contact?.address,
      }),
      ...linkedDocumentCleared(prev, clientId),
    }))
  }

  const openAddClient = (initialName?: string) => {
    setAddClientInitialName((initialName ?? clientQuery).trim())
    setClientOpen(false)
    setAddClientOpen(true)
  }

  const clearClientSelection = () => {
    onChange((prev) => ({
      ...prev,
      clientId: '',
      clientName: '',
      contactPerson: '',
      contactEmail: '',
      contactMobile: '',
      clientAddress: '',
      clientGstNumber: '',
      placeOfSupply: '',
      ...linkedDocumentCleared(prev, ''),
    }))
  }

  const selectedClientLabel =
    clientOptions.find((o) => o.id === form.clientId)?.label ?? form.clientName

  const selectedClientBalance = useMemo(() => {
    const contact = form.clientId ? clientContactById[form.clientId] : undefined
    if (!form.clientId && !form.clientName.trim()) {
      return { amount: 0, type: 'Dr' as const }
    }
    return computeClientSaleBalance({
      clientId: form.clientId,
      clientName: form.clientName,
      openingBalance: contact?.openingBalance ?? 0,
      openingType: contact?.balanceType === 'Cr' ? 'Cr' : 'Dr',
      excludeReceiptId,
    })
  }, [
    clientContactById,
    excludeReceiptId,
    form.clientId,
    form.clientName,
    ledgerVersion,
  ])

  const paymentAmountValue = parseMoney(form.paymentAmount)
  const balanceAfterPayment = useMemo(() => {
    const signed =
      selectedClientBalance.type === 'Cr'
        ? -Math.abs(selectedClientBalance.amount)
        : Math.abs(selectedClientBalance.amount)
    const next = signed - Math.max(0, paymentAmountValue)
    if (next < 0) return { amount: Math.abs(next), type: 'Cr' as const }
    return { amount: Math.abs(next), type: 'Dr' as const }
  }, [paymentAmountValue, selectedClientBalance.amount, selectedClientBalance.type])

  const filteredProductsByQuery = useMemo(() => {
    const map: Record<string, FilterComboboxOption[]> = {}
    for (const line of form.lines) {
      const open = Boolean(descOpenByKey[line.key])
      const raw = open ? (descQueryByKey[line.key] ?? line.description) : line.description
      const q = raw.trim().toLowerCase()
      map[line.key] = !q
        ? productOptions
        : productOptions.filter((opt) => {
            const details = productById[opt.id]
            const hay = [
              opt.label,
              details?.itemName,
              details?.itemCode,
              details?.itemDescription,
              details?.hsnCode,
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
            return hay.includes(q)
          })
    }
    return map
  }, [form.lines, descOpenByKey, descQueryByKey, productOptions, productById])

  return (
    <div className={cn(limsRegistryFormClass, 'space-y-5')}>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start">
        {/* Document meta */}
        <section className="min-w-0 space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>{documentLabel} Details</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col space-y-2">
              <Label htmlFor="quotation-number">{documentLabel} Number</Label>
              <Input
                id="quotation-number"
                value={form.quotationNumber}
                onChange={(e) => set('quotationNumber', e.target.value)}
                className={fieldClass}
                aria-label={`${documentLabel} number`}
              />
            </div>
            <div className="flex min-w-0 flex-col space-y-2">
              <Label htmlFor="quotation-status">Status</Label>
              <Select
                value={form.status}
                onValueChange={(v) => set('status', v as QuotationStatus)}
              >
                <SelectTrigger id="quotation-status" className={cn(fieldClass, 'w-full')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {statusOptions.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                  {!statusOptions.some((o) => o.value === form.status) ? (
                    <SelectItem value={form.status}>
                      {statusLabelForKind(documentKind, form.status)}
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            </div>
            {isPaymentReceipt && form.paymentMethod === 'Bank' ? (
              <div className="flex min-w-0 flex-col space-y-2">
                <Label htmlFor="payment-bank-account">Bank Account</Label>
                <Select value={form.bankAccountId || 'none'} onValueChange={(value) => set('bankAccountId', value === 'none' ? '' : value)}>
                  <SelectTrigger id="payment-bank-account" className={cn(fieldClass, 'w-full')}>
                    <SelectValue placeholder="Select Bank Account" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Unassigned</SelectItem>
                    {bankAccounts.map((account) => (
                      <SelectItem key={account.id} value={account.id}>
                        {account.account_name}{account.bank_name ? ` — ${account.bank_name}` : ''}{account.account_number_last4 ? ` ·•••• ${account.account_number_last4}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="flex min-w-0 flex-col space-y-2">
              <Label htmlFor="quotation-date">Date of {documentLabel}</Label>
              <Input
                id="quotation-date"
                type="date"
                value={form.quotationDate}
                onChange={(e) => {
                  const quotationDate = e.target.value
                  onChange({
                    ...form,
                    quotationDate,
                    validUntil: defaultValidUntil(quotationDate || undefined),
                  })
                }}
                className={fieldClass}
              />
            </div>
            {!isPaymentReceipt ? (
              <div className="flex min-w-0 flex-col space-y-2">
                <Label htmlFor="quotation-due">{documentLabel} Due Date</Label>
                <Input
                  id="quotation-due"
                  type="date"
                  value={form.validUntil}
                  onChange={(e) => set('validUntil', e.target.value)}
                  className={fieldClass}
                />
              </div>
            ) : null}
            {documentKind === 'purchase' ? (
              <>
                <div className="flex min-w-0 flex-col space-y-2">
                  <Label htmlFor="vendor-invoice-no">Vendor Invoice Number</Label>
                  <Input
                    id="vendor-invoice-no"
                    value={form.vendorInvoiceNo}
                    onChange={(e) => set('vendorInvoiceNo', e.target.value)}
                    className={fieldClass}
                  />
                </div>
                <div className="flex min-w-0 flex-col space-y-2">
                  <Label htmlFor="vendor-invoice-date">Vendor Invoice Date</Label>
                  <Input
                    id="vendor-invoice-date"
                    type="date"
                    value={form.vendorInvoiceDate}
                    onChange={(e) => set('vendorInvoiceDate', e.target.value)}
                    className={fieldClass}
                  />
                </div>
              </>
            ) : null}
          </div>
        </section>

        {/* Client */}
        <section className="min-w-0 space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>{isVendorParty ? 'Vendor Details' : 'Client Details'}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col space-y-2 sm:col-span-2">
              <Label htmlFor="quotation-client">{isVendorParty ? 'Vendor' : 'Client'}</Label>
              <LimsFieldWithAdd
                addButton={
                  <LimsFieldAddButton
                    aria-label={isVendorParty ? 'Add new vendor' : 'Add new client'}
                    title={isVendorParty ? 'Add New Vendor' : 'Add New Client'}
                    onClick={() => openAddClient()}
                  />
                }
              >
                <FilterCombobox
                  value={clientOpen ? clientQuery : selectedClientLabel}
                  onValueChange={(v) => {
                    setClientQuery(v)
                    if (!clientOpen) setClientOpen(true)
                    if (!v.trim()) {
                      clearClientSelection()
                      return
                    }
                    const match = clientOptions.find((opt) => opt.label === v)
                    if (match) applyClientSelection(match.id, match.label)
                  }}
                  options={clientPicker.options}
                  matchCount={clientPicker.matchCount}
                  onSelectOption={(opt) => {
                    applyClientSelection(opt.id, opt.label)
                    setClientQuery(opt.label)
                    setClientOpen(false)
                  }}
                  open={clientOpen}
                  onOpenChange={(open) => {
                    setClientOpen(open)
                    if (open) setClientQuery((prev) => prev || selectedClientLabel)
                    else setClientQuery(selectedClientLabel)
                  }}
                  placeholder={isVendorParty ? 'Search Vendor' : 'Search Client'}
                  listId="quotation-client-combobox"
                  inputId="quotation-client"
                  inputClassName="h-10 border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0"
                  extraActions={[
                    {
                      key: 'add-client',
                      label: isVendorParty ? 'Add New Vendor' : 'Add New Client',
                      onSelect: () => openAddClient(clientQuery),
                    },
                  ]}
                />
              </LimsFieldWithAdd>
              {isVendorParty ? (
                <p className="text-xs text-stone-600">Only Clients Marked Vendor or Both Are Listed.</p>
              ) : null}
            </div>
            {saleGst ? (
              <div className="flex min-w-0 flex-col space-y-2 sm:col-span-2">
                <Label htmlFor="place-of-supply">Place of Supply</Label>
                <Select
                  value={placeOfSupplyCode || 'none'}
                  onValueChange={(value) => set('placeOfSupply', value === 'none' ? '' : value)}
                >
                  <SelectTrigger id="place-of-supply" className={cn(fieldClass, 'w-full')}>
                    <SelectValue placeholder="Select State" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Select State</SelectItem>
                    {placeOfSupplyCode && !INDIA_GST_STATES.some((state) => state.code === placeOfSupplyCode) ? (
                      <SelectItem value={placeOfSupplyCode}>{placeOfSupplyCode}</SelectItem>
                    ) : null}
                    {INDIA_GST_STATES.map((state) => (
                      <SelectItem key={state.code} value={state.code}>
                        {state.code} - {state.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {(form.clientId ||
              form.clientAddress ||
              form.clientGstNumber ||
              form.contactMobile ||
              form.contactEmail) && (
              <div className="sm:col-span-2 space-y-0.5 rounded-none border border-stone-400 bg-white px-3 py-2.5 text-sm leading-relaxed text-stone-800">
                {form.clientAddress.trim() ? (
                  <p className="whitespace-pre-wrap break-words">{form.clientAddress.trim()}</p>
                ) : null}
                {(form.clientGstNumber.trim() || form.contactMobile.trim()) && (
                  <p className="whitespace-pre-wrap break-words">
                    {[
                      form.clientGstNumber.trim() || '',
                      form.contactMobile.trim() || '',
                    ]
                      .filter(Boolean)
                      .join('  |  ')}
                  </p>
                )}
                {form.contactEmail.trim() ? (
                  <p className="whitespace-pre-wrap break-words">{form.contactEmail.trim()}</p>
                ) : null}
              </div>
            )}
          </div>
        </section>
      </div>

      {linksInvoice ? (
        <section className="space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>Against Invoice</h3>
          {documentKind === 'paymentReceipt' && form.clientId ? (
            <Button
              type="button"
              variant="outline"
              className="h-9 rounded-none"
              disabled={!splitOn && openInvoices.length === 0}
              onClick={() =>
                onChange({
                  ...form,
                  referenceNo: '',
                  allocations: splitOn
                    ? []
                    : openInvoices.map((row) => ({
                        invoice: row.invoice_number,
                        amount:
                          row.invoice_number === form.referenceNo.trim() && paymentAmountValue > 0
                            ? String(Math.min(row.outstanding, paymentAmountValue))
                            : '',
                      })),
                })
              }
            >
              {splitOn ? 'Use One Invoice Only' : 'Split over Several Invoices'}
            </Button>
          ) : null}
          {splitOn ? (
            <ReceiptInvoiceSplit
              invoices={visibleInvoiceBalances}
              allocations={form.allocations}
              gross={paymentAmountValue}
              receiptId={excludeReceiptId}
              onChange={(allocations) => set('allocations', allocations)}
            />
          ) : (
          <div className="flex min-w-0 max-w-xl flex-col space-y-2">
            <Label htmlFor="against-invoice">Tax Invoice</Label>
            <Select
              value={form.referenceNo.trim() || 'none'}
              onValueChange={(value) => {
                const referenceNo = value === 'none' ? '' : value
                set('referenceNo', referenceNo)
                if (!referenceNo || !saleGst) return
                // The note is taxed as the invoice was: same place of supply.
                void invoicePlaceOfSupply(referenceNo, form.clientId).then((code) => {
                  if (!code) return
                  onChange((prev) => (prev.referenceNo === referenceNo ? { ...prev, placeOfSupply: code } : prev))
                })
              }}
            >
              <SelectTrigger id="against-invoice" className={cn(fieldClass, 'w-full min-h-10')}>
                <SelectValue placeholder="Not Linked to an Invoice" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not Linked to an Invoice</SelectItem>
                {form.referenceNo.trim() &&
                !visibleInvoiceBalances.some((row) => row.invoice_number === form.referenceNo.trim()) ? (
                  <SelectItem value={form.referenceNo.trim()}>{form.referenceNo.trim()}</SelectItem>
                ) : null}
                {visibleInvoiceBalances.map((row) => (
                  <SelectItem key={row.invoice_id || row.invoice_number} value={row.invoice_number}>
                    {row.invoice_number} — due {getCurrencySymbol()} {formatMoney(row.outstanding)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-stone-600">
              {form.clientId
                ? documentKind === 'salesDebitNote'
                  ? 'This extra charge increases the invoice outstanding.'
                  : documentKind === 'creditNote'
                    ? 'This credit note reduces the invoice outstanding.'
                    : 'The gross amount reduces this invoice. TDS stays on the receipt.'
                : 'Select a client to see open invoices.'}
            </p>
          </div>
          )}
        </section>
      ) : null}

      {linksPurchase ? (
        <section className="space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>Against Purchase Bill</h3>
          <div className="flex min-w-0 max-w-xl flex-col space-y-2">
            <Label htmlFor="against-bill">Purchase Bill</Label>
            <Select
              value={form.referenceNo.trim() || 'none'}
              onValueChange={(value) => set('referenceNo', value === 'none' ? '' : value)}
            >
              <SelectTrigger id="against-bill" className={cn(fieldClass, 'w-full min-h-10')}>
                <SelectValue placeholder="Not Linked to a Purchase Bill" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not Linked to a Purchase Bill</SelectItem>
                {form.referenceNo.trim() &&
                !purchaseBills.some((row) => row.bill_number === form.referenceNo.trim()) ? (
                  <SelectItem value={form.referenceNo.trim()}>{form.referenceNo.trim()}</SelectItem>
                ) : null}
                {purchaseBills.map((row) => (
                  <SelectItem key={row.bill_id} value={row.bill_number}>
                    {row.bill_number} — due {getCurrencySymbol()} {formatMoney(row.outstanding)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-stone-600">
              {form.clientId
                ? documentKind === 'debitNote'
                  ? 'This debit note reduces the purchase bill outstanding.'
                  : 'The gross amount reduces this purchase bill. TDS stays on the payment.'
                : 'Select a vendor to see open purchase bills.'}
            </p>
          </div>
        </section>
      ) : null}

      {linksReceipt ? (
        <section className="space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>Against Receipt</h3>
          <div className="flex min-w-0 max-w-xl flex-col space-y-2">
            <Label htmlFor="against-receipt">Payment Receipt</Label>
            <Select
              value={form.referenceNo.trim() || 'none'}
              onValueChange={(value) => set('referenceNo', value === 'none' ? '' : value)}
            >
              <SelectTrigger id="against-receipt" className={cn(fieldClass, 'w-full min-h-10')}>
                <SelectValue placeholder="Not Linked to a Receipt" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not Linked to a Receipt</SelectItem>
                {form.referenceNo.trim() &&
                !clientReceipts.some((row) => row.receipt_number === form.referenceNo.trim()) ? (
                  <SelectItem value={form.referenceNo.trim()}>{form.referenceNo.trim()}</SelectItem>
                ) : null}
                {clientReceipts.map((row) => (
                  <SelectItem key={row.receipt_number} value={row.receipt_number}>
                    {row.receipt_number} — {getCurrencySymbol()} {formatMoney(row.amount)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-stone-600">
              A refund returns money to the client. It is not a GST document.
            </p>
          </div>
        </section>
      ) : null}

      {isPaymentReceipt ? (
        <section className="space-y-3 rounded-none border border-stone-500 bg-stone-50/60 p-3">
          <h3 className={sectionTitleClass}>Payment</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {showReceiptTds ? (
            <CurrencyBalanceField
              label="Current Balance"
              amount={selectedClientBalance.amount}
              balanceType={selectedClientBalance.type}
              emptyText={form.clientId ? undefined : 'Select a client'}
            />
            ) : null}
            <div className="flex min-w-0 flex-col space-y-2">
              <Label htmlFor="payment-method">
                {documentKind === 'paymentMade' ? 'Payment Out' : documentKind === 'refund' ? 'Refund Mode' : 'Payment In'}
              </Label>
              <Select
                value={form.paymentMethod || 'Bank'}
                onValueChange={(v) => set('paymentMethod', v as PaymentMethod)}
              >
                <SelectTrigger id="payment-method" className={cn(fieldClass, 'w-full')}>
                  <SelectValue placeholder="Select Payment Mode" />
                </SelectTrigger>
                <SelectContent>
                  {PAYMENT_METHOD_OPTIONS.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {mode}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <CurrencyInrField
              id="payment-amount"
              label="Gross Amount"
              value={form.paymentAmount}
              onChange={(v) => set('paymentAmount', v)}
            />
            {showTds ? (
            <div className="flex min-w-0 flex-col space-y-2">
              <Label htmlFor="payment-tds">TDS</Label>
              <Select value={form.tdsPercent ? (form.tdsPercent === '2' || form.tdsPercent === '10' ? form.tdsPercent : 'custom') : '0'} onValueChange={setTdsRate}>
                <SelectTrigger id="payment-tds" className={cn(fieldClass, 'w-full min-h-10')}>
                  <SelectValue placeholder="No TDS" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">No TDS</SelectItem>
                  <SelectItem value="2">2%</SelectItem>
                  <SelectItem value="10">10%</SelectItem>
                  <SelectItem value="custom">Custom Rate</SelectItem>
                </SelectContent>
              </Select>
              {form.tdsPercent && form.tdsPercent !== '2' && form.tdsPercent !== '10' ? (
                <Input
                  aria-label="Custom TDS Rate Percent"
                  className={cn(fieldClass, 'w-full')}
                  type="number"
                  min="0.01"
                  max="100"
                  step="0.01"
                  placeholder="Rate %"
                  value={form.tdsPercent === '0' ? '' : form.tdsPercent}
                  onChange={(event) => set('tdsPercent', event.target.value)}
                />
              ) : null}
              {form.tdsPercent ? (
                <CurrencyInrField
                  id="payment-tds-taxable-base"
                  label="TDS Taxable Amount"
                  value={form.tdsTaxableAmount}
                  onChange={(v) => set('tdsTaxableAmount', v)}
                />
              ) : null}
              {form.tdsPercent ? (
                <Input
                  aria-label="TDS Section"
                  className={cn(fieldClass, 'w-full')}
                  maxLength={32}
                  placeholder="TDS Section (e.g. 194C)"
                  list="tds-section-options"
                  value={form.tdsSection}
                  onChange={(event) => set('tdsSection', event.target.value)}
                />
              ) : null}
            </div>
            ) : null}
            {showTds ? (
              <datalist id="tds-section-options">
                {TDS_SECTIONS.map((section) => (
                  <option key={section} value={section} />
                ))}
              </datalist>
            ) : null}
            {showTds ? <ReceiptTdsSummary gross={form.paymentAmount} taxableBase={form.tdsTaxableAmount} percent={form.tdsPercent} paid={documentKind === 'paymentMade'} /> : null}
            {showReceiptTds ? (
            <CurrencyBalanceField
              label="Balance After Payment"
              amount={balanceAfterPayment.amount}
              balanceType={balanceAfterPayment.type}
              emptyText={form.clientId ? undefined : '—'}
              highlight
            />
            ) : null}
          </div>
        </section>
      ) : (
        <>
      {/* Line items */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-stone-300 pb-1.5">
          <h3 className="text-xs font-bold uppercase tracking-wide text-stone-800">Line Items</h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 rounded-none border-stone-500 px-2 text-[11px] font-semibold uppercase tracking-wide text-stone-700"
            aria-label="Select Table Columns"
            onClick={openColumnsDialog}
          >
            <Columns3 size={14} aria-hidden />
            Columns
          </Button>
        </div>

        {/* Cards — ≤~10″ / below xl (1280px) */}
        <div className="space-y-2.5 xl:hidden">
          {form.lines.map((line, index) => {
            const isLastRow = index === form.lines.length - 1
            const isLast = isLastRow || line.key === editLineKey
            const descOpen = Boolean(descOpenByKey[line.key])
            const descValue = descOpen ? (descQueryByKey[line.key] ?? line.description) : line.description
            const gstSplit = lineTaxBreakdowns[index] ?? lineGstSplit(line, supplyMode)
            return (
              <article
                key={`card-${line.key}`}
                className="overflow-hidden border-2 border-stone-500 bg-[#fffcf7] shadow-sm ring-1 ring-amber-700/20"
              >
                <div className="flex items-stretch">
                  <div className="w-1 shrink-0 bg-gradient-to-b from-amber-500 via-amber-600 to-stone-700" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 border-b border-[#e7e0d4] bg-stone-800 px-2.5 py-2 text-amber-200">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="inline-flex h-7 w-7 items-center justify-center text-amber-200/80 hover:bg-white/10 hover:text-white disabled:opacity-30"
                          aria-label={`Move line ${index + 1} up`}
                          disabled={index === 0}
                          onClick={() => moveLine(line.key, -1)}
                        >
                          <ChevronUp size={14} />
                        </button>
                        <span className="min-w-[1.25rem] text-center text-[11px] font-bold tabular-nums">
                          #{index + 1}
                        </span>
                        <button
                          type="button"
                          className="inline-flex h-7 w-7 items-center justify-center text-amber-200/80 hover:bg-white/10 hover:text-white disabled:opacity-30"
                          aria-label={`Move line ${index + 1} down`}
                          disabled={index >= form.lines.length - 1}
                          onClick={() => moveLine(line.key, 1)}
                        >
                          <ChevronDown size={14} />
                        </button>
                      </div>
                      {isLastRow ? (
                        <Button
                          type="button"
                          size="sm"
                          className={cn(limsPrimaryBtnClass, 'h-7 gap-1 px-2 text-[11px]')}
                          onClick={addLine}
                          disabled={!line.description.trim()}
                        >
                          <Plus size={14} />
                          Add
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 rounded-none text-red-300 hover:bg-red-500/20 hover:text-red-100"
                          onClick={() => removeLine(line.key)}
                          disabled={form.lines.length <= 1}
                          aria-label="Remove Line"
                        >
                          <Trash2 size={14} />
                        </Button>
                      )}
                    </div>

                    <div className="space-y-2.5 p-2.5">
                      <div className="min-w-0 space-y-1">
                        <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                          Item / Description
                        </p>
                        {isLast ? (
                          <>
                          <FilterCombobox
                            value={descValue}
                            onValueChange={(v) => {
                              setDescQueryByKey((prev) => ({ ...prev, [line.key]: v }))
                              setDescOpenByKey((prev) => ({ ...prev, [line.key]: true }))
                              patchLine(line.key, { description: v })
                            }}
                            options={filteredProductsByQuery[line.key] ?? productOptions}
                            onSelectOption={(opt) => {
                              const details = productById[opt.id]
                              if (details) applyProductToLine(line.key, details)
                              else {
                                patchLine(line.key, { description: opt.label, details: '' })
                                setDescQueryByKey((prev) => ({ ...prev, [line.key]: opt.label }))
                              }
                            }}
                            open={descOpen}
                            onOpenChange={(open) => {
                              setDescOpenByKey((prev) => ({ ...prev, [line.key]: open }))
                              if (open) {
                                setDescQueryByKey((prev) => ({
                                  ...prev,
                                  [line.key]: prev[line.key] ?? line.description,
                                }))
                                if (productOptions.length === 0) void onReloadProducts()
                              }
                            }}
                            onInputFocus={() => {
                              if (productOptions.length === 0) void onReloadProducts()
                            }}
                            placeholder="Type to Search Item"
                            listId={`quotation-line-desc-card-${line.key}`}
                            inputClassName="!h-9 rounded-none border-stone-500 bg-white text-left text-sm"
                            extraActions={[
                              {
                                key: 'add-product',
                                label: 'Add New Product / Service',
                                onSelect: () => {
                                  setAddProductLineKey(line.key)
                                  setAddProductInitialName((descQueryByKey[line.key] ?? line.description).trim())
                                },
                              },
                            ]}
                          />
                          <Textarea
                            className="mt-1.5 !min-h-[52px] resize-y border-stone-500 bg-white px-2 py-1.5 text-left text-sm"
                            rows={2}
                            value={line.details}
                            onChange={(e) => patchLine(line.key, { details: e.target.value })}
                            aria-label="Item Description"
                            placeholder="Description"
                          />
                          </>
                        ) : (
                          <p
                            className="cursor-pointer whitespace-pre-wrap break-words text-sm font-semibold text-[#1c1917]"
                            title="Edit Line"
                            onClick={() => setEditLineKey(line.key)}
                          >
                            <LineItemText line={line} />
                          </p>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {visibleLineColumns.make ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Make
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                value={line.make}
                                onChange={(e) => patchLine(line.key, { make: e.target.value })}
                                placeholder="Make"
                              />
                            ) : (
                              <p className="text-sm font-medium text-[#292524]">{line.make.trim() || '—'}</p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.hsnSac ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              HSN/SAC
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                value={line.hsnSac}
                                onChange={(e) => patchLine(line.key, { hsnSac: e.target.value })}
                              />
                            ) : (
                              <p className="text-sm font-medium text-[#292524]">{line.hsnSac.trim() || '—'}</p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.itemCode ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Item Code
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                value={line.itemCode}
                                onChange={(e) => patchLine(line.key, { itemCode: e.target.value })}
                                placeholder="Code"
                              />
                            ) : (
                              <p className="text-sm font-medium text-[#292524]">{line.itemCode.trim() || '—'}</p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.quantity ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Qty
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                type="number"
                                min={0}
                                step="0.001"
                                value={line.quantity}
                                onChange={(e) => patchLine(line.key, { quantity: e.target.value })}
                              />
                            ) : (
                              <p className="text-sm font-medium tabular-nums text-[#292524]">
                                {line.quantity.trim() || '—'}
                              </p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.unit ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Unit
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                value={line.unit}
                                onChange={(e) => patchLine(line.key, { unit: e.target.value })}
                              />
                            ) : (
                              <p className="text-sm font-medium text-[#292524]">{line.unit.trim() || '—'}</p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.rate ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Rate
                            </p>
                            {isLast ? (
                              <div className="flex !h-9 items-stretch overflow-hidden rounded-none border border-stone-500 bg-white">
                                <span
                                  className="inline-flex shrink-0 items-center border-r border-stone-500 bg-stone-100 px-1.5 text-xs font-semibold text-stone-700"
                                  aria-hidden
                                >
                                  {getCurrencySymbol()}
                                </span>
                                <Input
                                  className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-1 text-center tabular-nums shadow-none focus-visible:ring-0"
                                  type="text"
                                  inputMode="decimal"
                                  aria-label={`Rate in ${getCurrencyCode()}`}
                                  value={
                                    rateFocusedKey === line.key
                                      ? line.rate
                                      : formatMoney(parseMoney(line.rate))
                                  }
                                  onFocus={() => {
                                    setRateFocusedKey(line.key)
                                    patchLine(line.key, {
                                      rate: sanitizeMoneyInput(line.rate) || '0',
                                    })
                                  }}
                                  onChange={(e) =>
                                    patchLine(line.key, { rate: sanitizeMoneyInput(e.target.value) })
                                  }
                                  onBlur={() => {
                                    setRateFocusedKey(null)
                                    patchLine(line.key, {
                                      rate: formatMoneyInput(line.rate || '0'),
                                    })
                                  }}
                                />
                              </div>
                            ) : (
                              <p className="text-sm font-medium tabular-nums text-[#292524]">
                                {getCurrencySymbol()} {formatMoney(parseMoney(line.rate))}
                              </p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.discountPercent ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Disc %
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center tabular-nums')}
                                type="number"
                                min={0}
                                max={100}
                                step="0.01"
                                value={line.discountPercent}
                                onChange={(e) =>
                                  patchLine(line.key, { discountPercent: e.target.value })
                                }
                              />
                            ) : (
                              <p className="text-sm font-medium tabular-nums text-[#292524]">
                                {line.discountPercent.trim() || '0'}
                              </p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.gstPercent ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              GST %
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center tabular-nums')}
                                type="number"
                                min={0}
                                max={100}
                                step="0.01"
                                value={line.gstPercent}
                                onChange={(e) => patchLine(line.key, { gstPercent: e.target.value })}
                              />
                            ) : (
                              <p className="text-sm font-medium tabular-nums text-[#292524]">
                                {line.gstPercent.trim() || '0'}
                              </p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.lineRemarks ? (
                          <div className="col-span-2 min-w-0 space-y-1 sm:col-span-3">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Remarks
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-left')}
                                value={line.lineRemarks}
                                onChange={(e) =>
                                  patchLine(line.key, { lineRemarks: e.target.value })
                                }
                                placeholder="Remarks"
                              />
                            ) : (
                              <p className="text-sm text-[#292524]">{line.lineRemarks.trim() || '—'}</p>
                            )}
                          </div>
                        ) : null}
                        {visibleLineColumns.deliveryPeriod ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                              Delivery
                            </p>
                            {isLast ? (
                              <Input
                                className={cn(lineFieldClass, 'text-center')}
                                value={line.deliveryPeriod}
                                onChange={(e) =>
                                  patchLine(line.key, { deliveryPeriod: e.target.value })
                                }
                                placeholder="e.g. 7 Days"
                              />
                            ) : (
                              <p className="text-sm font-medium text-[#292524]">
                                {line.deliveryPeriod.trim() || '—'}
                              </p>
                            )}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e7e0d4] pt-2">
                        {visibleLineColumns.amount ? (
                          <p className="text-sm font-bold tabular-nums text-[#1c1917]">
                            Amount: {getCurrencySymbol()} {formatMoney(lineAmount(line))}
                          </p>
                        ) : (
                          <span />
                        )}
                        {visibleLineColumns.taxableAmount ? (
                          <p className="text-xs font-semibold tabular-nums text-[#78716c]">
                            Taxable: {getCurrencySymbol()} {formatMoney(lineTaxBreakdowns[index]?.taxableValue ?? lineTaxableAmount(line))}
                          </p>
                        ) : null}
                        {visibleLineColumns.cgstAmount ||
                        visibleLineColumns.sgstAmount ||
                        visibleLineColumns.igstAmount ? (
                          <p className="w-full text-[11px] tabular-nums text-[#78716c]">
                            {[
                              visibleLineColumns.cgstAmount
                                ? `CGST ${getCurrencySymbol()} ${formatMoney(gstSplit.cgstAmount)}`
                                : null,
                              visibleLineColumns.sgstAmount
                                ? `SGST ${getCurrencySymbol()} ${formatMoney(gstSplit.sgstAmount)}`
                                : null,
                              visibleLineColumns.igstAmount
                                ? `IGST ${getCurrencySymbol()} ${formatMoney(gstSplit.igstAmount)}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            )
          })}
        </div>

        {/* Desktop table — xl+ (~10″ landscape and up) */}
        <div className="hidden overflow-x-auto overscroll-x-contain rounded-none border-2 border-stone-500 [-webkit-overflow-scrolling:touch] xl:block">
          <table className="w-full min-w-[780px] border-collapse text-sm">
            <thead>
              <tr className="bg-stone-800 text-white">
                <th className="sticky left-0 z-[1] w-12 bg-stone-800 px-0.5 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                  #
                </th>
                <th className="sticky left-12 z-[1] min-w-[200px] bg-stone-800 px-2 py-2 text-left text-[10px] font-bold uppercase tracking-wider">
                  Item / Description
                </th>
                {visibleLineColumns.make ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Make
                  </th>
                ) : null}
                {visibleLineColumns.hsnSac ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    HSN/SAC
                  </th>
                ) : null}
                {visibleLineColumns.itemCode ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Item Code
                  </th>
                ) : null}
                {visibleLineColumns.quantity ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Qty
                  </th>
                ) : null}
                {visibleLineColumns.unit ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Unit
                  </th>
                ) : null}
                {visibleLineColumns.rate ? (
                  <th className="w-28 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Rate
                  </th>
                ) : null}
                {visibleLineColumns.discountPercent ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Disc %
                  </th>
                ) : null}
                {visibleLineColumns.amount ? (
                  <th className="w-28 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Amount
                  </th>
                ) : null}
                {visibleLineColumns.taxableAmount ? (
                  <th className="w-28 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Taxable
                  </th>
                ) : null}
                {visibleLineColumns.gstPercent ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    GST %
                  </th>
                ) : null}
                {visibleLineColumns.cgstPercent ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    CGST %
                  </th>
                ) : null}
                {visibleLineColumns.sgstPercent ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    SGST %
                  </th>
                ) : null}
                {visibleLineColumns.igstPercent ? (
                  <th className="w-20 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    IGST %
                  </th>
                ) : null}
                {visibleLineColumns.cgstAmount ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    CGST
                  </th>
                ) : null}
                {visibleLineColumns.sgstAmount ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    SGST
                  </th>
                ) : null}
                {visibleLineColumns.igstAmount ? (
                  <th className="w-24 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    IGST
                  </th>
                ) : null}
                {visibleLineColumns.lineRemarks ? (
                  <th className="min-w-[120px] px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Remarks
                  </th>
                ) : null}
                {visibleLineColumns.deliveryPeriod ? (
                  <th className="w-28 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                    Delivery
                  </th>
                ) : null}
                <th className="w-12 px-2 py-2 text-center text-[10px] font-bold uppercase tracking-wider">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="bg-[#f7f3eb]">
              {form.lines.map((line, index) => {
                const isLastRow = index === form.lines.length - 1
                const isLast = isLastRow || line.key === editLineKey
                const descOpen = Boolean(descOpenByKey[line.key])
                const descValue = descOpen ? (descQueryByKey[line.key] ?? line.description) : line.description
                const cellTextClass =
                  'align-middle px-2 py-1.5 text-center text-sm text-stone-800'
                const gstSplit = lineTaxBreakdowns[index] ?? lineGstSplit(line, supplyMode)
                const moneyCellClass =
                  'align-middle px-2 py-1.5 text-center tabular-nums font-medium text-stone-900'
                return (
                  <tr
                    key={line.key}
                    className={cn('align-middle border-t border-stone-300', !isLast && 'cursor-pointer')}
                    title={isLast ? undefined : 'Edit Line'}
                    onClick={
                      isLast
                        ? undefined
                        : (e) => {
                            if ((e.target as HTMLElement).closest('button')) return
                            setEditLineKey(line.key)
                          }
                    }
                  >
                    <td className="sticky left-0 z-[1] w-12 bg-[#f7f3eb] align-middle px-0.5 py-1.5">
                      <div className="flex items-center justify-center gap-0">
                        <button
                          type="button"
                          className="inline-flex h-6 w-4 items-center justify-center text-stone-500 hover:bg-stone-200 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-30"
                          aria-label={`Move line ${index + 1} up`}
                          title="Move Up"
                          disabled={index === 0}
                          onClick={() => moveLine(line.key, -1)}
                        >
                          <ChevronUp size={12} strokeWidth={2.25} aria-hidden />
                        </button>
                        <span className="min-w-[0.75rem] text-center text-[11px] font-medium tabular-nums text-stone-600">
                          {index + 1}
                        </span>
                        <button
                          type="button"
                          className="inline-flex h-6 w-4 items-center justify-center text-stone-500 hover:bg-stone-200 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-30"
                          aria-label={`Move line ${index + 1} down`}
                          title="Move Down"
                          disabled={index >= form.lines.length - 1}
                          onClick={() => moveLine(line.key, 1)}
                        >
                          <ChevronDown size={12} strokeWidth={2.25} aria-hidden />
                        </button>
                      </div>
                    </td>

                    {isLast ? (
                      <>
                        <td className="sticky left-12 z-[1] min-w-[220px] bg-[#f7f3eb] px-2 py-1.5 align-middle">
                          <FilterCombobox
                            value={descValue}
                            onValueChange={(v) => {
                              setDescQueryByKey((prev) => ({ ...prev, [line.key]: v }))
                              setDescOpenByKey((prev) => ({ ...prev, [line.key]: true }))
                              patchLine(line.key, { description: v })
                            }}
                            options={filteredProductsByQuery[line.key] ?? productOptions}
                            onSelectOption={(opt) => {
                              const details = productById[opt.id]
                              if (details) applyProductToLine(line.key, details)
                              else {
                                patchLine(line.key, { description: opt.label, details: '' })
                                setDescQueryByKey((prev) => ({ ...prev, [line.key]: opt.label }))
                              }
                            }}
                            open={descOpen}
                            onOpenChange={(open) => {
                              setDescOpenByKey((prev) => ({ ...prev, [line.key]: open }))
                              if (open) {
                                setDescQueryByKey((prev) => ({
                                  ...prev,
                                  [line.key]: prev[line.key] ?? line.description,
                                }))
                                if (productOptions.length === 0) void onReloadProducts()
                              }
                            }}
                            onInputFocus={() => {
                              if (productOptions.length === 0) void onReloadProducts()
                            }}
                            placeholder="Type to Search Item"
                            listId={`quotation-line-desc-${line.key}`}
                            inputClassName="!h-9 rounded-none border-stone-500 bg-white text-left text-sm"
                            extraActions={[
                              {
                                key: 'add-product',
                                label: 'Add New Product / Service',
                                onSelect: () => {
                                  setAddProductLineKey(line.key)
                                  setAddProductInitialName((descQueryByKey[line.key] ?? line.description).trim())
                                },
                              },
                            ]}
                          />
                          <Textarea
                            className="mt-1.5 !min-h-[52px] resize-y border-stone-500 bg-white px-2 py-1.5 text-left text-sm"
                            rows={2}
                            value={line.details}
                            onChange={(e) => patchLine(line.key, { details: e.target.value })}
                            aria-label="Item Description"
                            placeholder="Description"
                          />
                        </td>
                        {visibleLineColumns.make ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              value={line.make}
                              onChange={(e) => patchLine(line.key, { make: e.target.value })}
                              aria-label="Make"
                              placeholder="Make"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.hsnSac ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              value={line.hsnSac}
                              onChange={(e) => patchLine(line.key, { hsnSac: e.target.value })}
                              aria-label="HSN SAC"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.itemCode ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              value={line.itemCode}
                              onChange={(e) => patchLine(line.key, { itemCode: e.target.value })}
                              aria-label="Item Code"
                              placeholder="Code"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.quantity ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              type="number"
                              min={0}
                              step="0.001"
                              value={line.quantity}
                              onChange={(e) => patchLine(line.key, { quantity: e.target.value })}
                              aria-label="Quantity"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.unit ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              value={line.unit}
                              onChange={(e) => patchLine(line.key, { unit: e.target.value })}
                              aria-label="Unit"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.rate ? (
                          <td className="align-middle px-2 py-1.5">
                            <div className="flex !h-9 items-stretch overflow-hidden rounded-none border border-stone-500 bg-white">
                              <span
                                className="inline-flex shrink-0 items-center border-r border-stone-500 bg-stone-100 px-1.5 text-xs font-semibold text-stone-700"
                                aria-hidden
                              >
                                {getCurrencySymbol()}
                              </span>
                              <Input
                                className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-1 text-center tabular-nums shadow-none focus-visible:ring-0"
                                type="text"
                                inputMode="decimal"
                                value={
                                  rateFocusedKey === line.key
                                    ? line.rate
                                    : formatMoney(parseMoney(line.rate))
                                }
                                onFocus={() => {
                                  setRateFocusedKey(line.key)
                                  patchLine(line.key, {
                                    rate: sanitizeMoneyInput(line.rate) || '0',
                                  })
                                }}
                                onChange={(e) =>
                                  patchLine(line.key, { rate: sanitizeMoneyInput(e.target.value) })
                                }
                                onBlur={() => {
                                  setRateFocusedKey(null)
                                  patchLine(line.key, {
                                    rate: formatMoneyInput(line.rate || '0'),
                                  })
                                }}
                                aria-label={`Rate in ${getCurrencyCode()}`}
                              />
                            </div>
                          </td>
                        ) : null}
                        {visibleLineColumns.discountPercent ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center tabular-nums')}
                              type="number"
                              min={0}
                              max={100}
                              step="0.01"
                              value={line.discountPercent}
                              onChange={(e) =>
                                patchLine(line.key, { discountPercent: e.target.value })
                              }
                              aria-label="Discount Percent"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.amount ? (
                          <td className="align-middle px-2 py-1.5 text-center tabular-nums font-medium text-stone-900">
                            {getCurrencySymbol()} {formatMoney(lineAmount(line))}
                          </td>
                        ) : null}
                        {visibleLineColumns.taxableAmount ? (
                          <td className="align-middle px-2 py-1.5 text-center tabular-nums font-medium text-stone-900">
                            {getCurrencySymbol()} {formatMoney(lineTaxBreakdowns[index]?.taxableValue ?? lineTaxableAmount(line))}
                          </td>
                        ) : null}
                        {visibleLineColumns.gstPercent ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center tabular-nums')}
                              type="number"
                              min={0}
                              max={100}
                              step="0.01"
                              value={line.gstPercent}
                              onChange={(e) => patchLine(line.key, { gstPercent: e.target.value })}
                              aria-label="GST Percent"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.cgstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.cgstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.sgstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.sgstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.igstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.igstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.cgstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.cgstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.sgstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.sgstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.igstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.igstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.lineRemarks ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-left')}
                              value={line.lineRemarks}
                              onChange={(e) =>
                                patchLine(line.key, { lineRemarks: e.target.value })
                              }
                              aria-label="Line Remarks"
                              placeholder="Remarks"
                            />
                          </td>
                        ) : null}
                        {visibleLineColumns.deliveryPeriod ? (
                          <td className="align-middle px-2 py-1.5">
                            <Input
                              className={cn(lineFieldClass, 'text-center')}
                              value={line.deliveryPeriod}
                              onChange={(e) =>
                                patchLine(line.key, { deliveryPeriod: e.target.value })
                              }
                              aria-label="Delivery Period"
                              placeholder="e.g. 7 Days"
                            />
                          </td>
                        ) : null}
                        <td className="align-middle px-2 py-1.5 text-center">
                          {isLastRow ? (
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 rounded-none text-amber-800 hover:bg-amber-500/15 hover:text-amber-950"
                              onClick={addLine}
                              disabled={!line.description.trim()}
                              aria-label="Add Line"
                              title="Add Line"
                            >
                              <Plus size={16} strokeWidth={2.25} />
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 rounded-none text-destructive hover:bg-destructive/10"
                              onClick={() => removeLine(line.key)}
                              aria-label="Remove Line"
                            >
                              <Trash2 size={14} />
                            </Button>
                          )}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="sticky left-12 z-[1] min-w-[220px] bg-[#f7f3eb] px-2 py-1.5 text-left align-middle text-sm text-stone-800">
                          <p className="whitespace-pre-wrap break-words leading-snug">
                            <LineItemText line={line} />
                          </p>
                        </td>
                        {visibleLineColumns.make ? (
                          <td className={cellTextClass}>{line.make.trim() || '—'}</td>
                        ) : null}
                        {visibleLineColumns.hsnSac ? (
                          <td className={cellTextClass}>{line.hsnSac.trim() || '—'}</td>
                        ) : null}
                        {visibleLineColumns.itemCode ? (
                          <td className={cellTextClass}>{line.itemCode.trim() || '—'}</td>
                        ) : null}
                        {visibleLineColumns.quantity ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {line.quantity.trim() || '—'}
                          </td>
                        ) : null}
                        {visibleLineColumns.unit ? (
                          <td className={cellTextClass}>{line.unit.trim() || '—'}</td>
                        ) : null}
                        {visibleLineColumns.rate ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {getCurrencySymbol()} {formatMoney(parseMoney(line.rate))}
                          </td>
                        ) : null}
                        {visibleLineColumns.discountPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {line.discountPercent.trim() || '0'}
                          </td>
                        ) : null}
                        {visibleLineColumns.amount ? (
                          <td className="align-middle px-2 py-1.5 text-center tabular-nums font-medium text-stone-900">
                            {getCurrencySymbol()} {formatMoney(lineAmount(line))}
                          </td>
                        ) : null}
                        {visibleLineColumns.taxableAmount ? (
                          <td className="align-middle px-2 py-1.5 text-center tabular-nums font-medium text-stone-900">
                            {getCurrencySymbol()} {formatMoney(lineTaxBreakdowns[index]?.taxableValue ?? lineTaxableAmount(line))}
                          </td>
                        ) : null}
                        {visibleLineColumns.gstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {line.gstPercent.trim() || '0'}
                          </td>
                        ) : null}
                        {visibleLineColumns.cgstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.cgstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.sgstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.sgstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.igstPercent ? (
                          <td className={cn(cellTextClass, 'tabular-nums')}>
                            {formatMoney(gstSplit.igstPercent)}
                          </td>
                        ) : null}
                        {visibleLineColumns.cgstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.cgstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.sgstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.sgstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.igstAmount ? (
                          <td className={moneyCellClass}>{getCurrencySymbol()} {formatMoney(gstSplit.igstAmount)}</td>
                        ) : null}
                        {visibleLineColumns.lineRemarks ? (
                          <td className={cn(cellTextClass, 'text-left')}>
                            {line.lineRemarks.trim() || '—'}
                          </td>
                        ) : null}
                        {visibleLineColumns.deliveryPeriod ? (
                          <td className={cellTextClass}>{line.deliveryPeriod.trim() || '—'}</td>
                        ) : null}
                        <td className="align-middle px-2 py-1.5 text-center">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 rounded-none text-destructive hover:bg-destructive/10"
                            onClick={() => removeLine(line.key)}
                            disabled={form.lines.length <= 1}
                            aria-label="Remove Line"
                          >
                            <Trash2 size={14} />
                          </Button>
                        </td>
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Totals + bank — stack below ~10″ */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="space-y-3 rounded-none border border-stone-500 bg-stone-50 p-3">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3 className="shrink-0 text-xs font-bold uppercase tracking-wide text-stone-800">
              Amount in Words:
            </h3>
            <p className="min-w-0 flex-1 break-words text-sm font-medium leading-snug text-stone-900">
              {amountInWords}
            </p>
          </div>
          <h3 className="pt-2 text-xs font-bold uppercase tracking-wide text-stone-800">
            Bank Details
          </h3>
          <div className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm text-stone-800 sm:grid-cols-2">
            <p className="min-w-0">
              <span className="font-medium">Bank Name: </span>
              {bankDetails.bankName || '—'}
            </p>
            <p className="min-w-0">
              <span className="font-medium">Branch: </span>
              {bankDetails.branchName || '—'}
            </p>
            <p className="min-w-0">
              <span className="font-medium">A/C No.: </span>
              {bankDetails.accountNumber || '—'}
            </p>
            <p className="min-w-0">
              <span className="font-medium">IFSC: </span>
              {bankDetails.ifsc || '—'}
            </p>
            {bankDetails.upi ? (
              <p className="col-span-2 min-w-0">
                <span className="font-medium">UPI: </span>
                {bankDetails.upi}
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-2 rounded-none border border-stone-500 bg-stone-50 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-stone-700">
              Totals
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 rounded-none border-stone-500 bg-white px-2 text-[11px] font-semibold uppercase tracking-wide text-stone-700"
                >
                  <Plus size={12} aria-hidden />
                  Add Charge
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="rounded-none border-stone-500">
                <DropdownMenuItem
                  disabled={showDiscountRow}
                  onSelect={() => {
                    setShowDiscountRow(true)
                    if (!form.discountAmount.trim()) set('discountAmount', '0')
                  }}
                >
                  Discount
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={showTransportRow}
                  onSelect={() => {
                    setShowTransportRow(true)
                    if (!form.transportationCharges.trim()) set('transportationCharges', '0')
                  }}
                >
                  Transportation Charges
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={showPackagingRow}
                  onSelect={() => {
                    setShowPackagingRow(true)
                    if (!form.packagingCharges.trim()) set('packagingCharges', '0')
                  }}
                >
                  Packaging Charge
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={placeOfSupply || showCgst}
                  onSelect={() => {
                    setShowIgstRow(false)
                    setShowCgstRow(true)
                  }}
                >
                  CGST
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={placeOfSupply || showSgst}
                  onSelect={() => {
                    setShowIgstRow(false)
                    setShowSgstRow(true)
                  }}
                >
                  SGST
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={placeOfSupply || showIgst}
                  onSelect={() => {
                    setShowCgstRow(false)
                    setShowSgstRow(false)
                    setShowIgstRow(true)
                  }}
                >
                  IGST
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-stone-600">Basic Amount</span>
            <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.subtotal)}</span>
          </div>

          {showDiscountRow ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">Less: Discount</span>
              <div className="flex items-center gap-1">
                <span className="text-stone-500">{getCurrencySymbol()}</span>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={form.discountAmount}
                  onChange={(e) =>
                    set('discountAmount', sanitizeMoneyInput(e.target.value))
                  }
                  className="!h-7 w-24 rounded-none border-stone-500 bg-white px-2 text-right tabular-nums"
                  aria-label="Discount Amount"
                />
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove Discount"
                  title="Remove"
                  onClick={() => {
                    setShowDiscountRow(false)
                    // One update: two set() calls both spread the same old form, so the second undid the first.
                    onChange({ ...form, discountAmount: '0', discountPercent: '0' })
                  }}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {totals.discountAmount > 0 ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-stone-600" title="GST Is Charged on This Value">
                Taxable Value
              </span>
              <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.taxableValue)}</span>
            </div>
          ) : null}

          {showTransportRow ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">Transportation Charges</span>
              <div className="flex items-center gap-1">
                <span className="text-stone-500">{getCurrencySymbol()}</span>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={form.transportationCharges}
                  onChange={(e) =>
                    set('transportationCharges', sanitizeMoneyInput(e.target.value))
                  }
                  className="!h-7 w-24 rounded-none border-stone-500 bg-white px-2 text-right tabular-nums"
                  aria-label="Transportation Charges"
                />
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove Transportation Charges"
                  title="Remove"
                  onClick={() => {
                    setShowTransportRow(false)
                    set('transportationCharges', '0')
                  }}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {showPackagingRow ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">Packaging Charge</span>
              <div className="flex items-center gap-1">
                <span className="text-stone-500">{getCurrencySymbol()}</span>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={form.packagingCharges}
                  onChange={(e) =>
                    set('packagingCharges', sanitizeMoneyInput(e.target.value))
                  }
                  className="!h-7 w-24 rounded-none border-stone-500 bg-white px-2 text-right tabular-nums"
                  aria-label="Packaging Charge"
                />
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove Packaging Charge"
                  title="Remove"
                  onClick={() => {
                    setShowPackagingRow(false)
                    set('packagingCharges', '0')
                  }}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          {showTransportRow || showPackagingRow || form.chargesGst ? (
            <label className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-stone-600">
                <input
                  type="checkbox"
                  checked={form.chargesGst}
                  onChange={(e) => set('chargesGst', e.target.checked)}
                  className="h-4 w-4 rounded-none border-stone-500 text-amber-700 focus:ring-amber-500/30"
                />
                GST on Charges{form.chargesGst ? ` @ ${totals.chargesGstPercent} %` : ''}
              </span>
              {form.chargesGst ? (
                <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.chargesGstAmount)}</span>
              ) : null}
            </label>
          ) : null}

          {placeOfSupply ? (
            <p className="text-xs text-stone-600">
              Place of supply: {placeOfSupplyCode === OTHER_COUNTRY_GST_CODE
                ? 'outside India, an export. GST is 0% under the LUT; without an LUT it is IGST'
                : supplyMode === 'inter' ? 'other state, IGST' : 'same state, CGST + SGST'}.
              {!ourStateCode || !(purchaseGst ? partyStateCode(partyState) : placeOfSupplyCode)
                ? ' State not known, so this stays intra-state.'
                : ''}
            </p>
          ) : null}

          {showCgst ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">CGST</span>
              <div className="flex items-center gap-1">
                <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.cgstAmount)}</span>
                {placeOfSupply ? null : (
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove CGST"
                  title="Remove"
                  onClick={() => setShowCgstRow(false)}
                >
                  <X size={14} aria-hidden />
                </button>
                )}
              </div>
            </div>
          ) : null}

          {showSgst ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">SGST</span>
              <div className="flex items-center gap-1">
                <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.sgstAmount)}</span>
                {placeOfSupply ? null : (
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove SGST"
                  title="Remove"
                  onClick={() => setShowSgstRow(false)}
                >
                  <X size={14} aria-hidden />
                </button>
                )}
              </div>
            </div>
          ) : null}

          {showIgst ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-stone-600">IGST</span>
              <div className="flex items-center gap-1">
                <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.igstAmount)}</span>
                {placeOfSupply ? null : (
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center text-stone-500 hover:text-red-700"
                  aria-label="Remove IGST"
                  title="Remove"
                  onClick={() => setShowIgstRow(false)}
                >
                  <X size={14} aria-hidden />
                </button>
                )}
              </div>
            </div>
          ) : null}

          {!showGstBreakdown ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-stone-600">GST Amount</span>
              <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(totals.gstAmount)}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3 border-t-2 border-stone-800 pt-2 text-base font-semibold">
            <span>Grand Total</span>
            <span className="tabular-nums text-amber-900">{getCurrencySymbol()} {formatMoney(totals.grandTotal)}</span>
          </div>
          {documentKind === 'invoice' || documentKind === 'purchase' ? (
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-stone-600">Outstanding</span>
              <span className="tabular-nums">{getCurrencySymbol()} {formatMoney(outstandingNow)}</span>
            </div>
          ) : null}
          {documentKind === 'purchase' && form.clientId && form.quotationNumber.trim() ? (
            <div className="space-y-1 border-t border-stone-300 pt-2 text-sm">
              <p className="text-stone-600">Settlements</p>
              {visiblePurchaseSettlements.length === 0 ? (
                <p className="text-xs text-stone-500">No Payment or Debit Note Is Linked.</p>
              ) : (
                <ul className="max-h-40 space-y-1 overflow-y-auto">
                  {visiblePurchaseSettlements.map((row) => (
                    <li key={`${row.kind}-${row.document_id}`} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        {row.kind === 'debit_note' ? 'Debit Note' : 'Payment Made'} {row.document_number}
                        {row.document_date ? ` · ${formatDate(row.document_date)}` : ''}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {getCurrencySymbol()} {formatMoney(row.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
          {documentKind === 'invoice' && form.clientId && form.quotationNumber.trim() ? (
            <div className="space-y-1 border-t border-stone-300 pt-2 text-sm">
              <p className="text-stone-600">Settlements</p>
              {visibleSettlements.length === 0 ? (
                <p className="text-xs text-stone-500">No Receipt or Credit Note Is Linked.</p>
              ) : (
                <ul className="max-h-40 space-y-1 overflow-y-auto">
                  {visibleSettlements.map((row) => (
                    <li key={`${row.kind}-${row.document_id}`} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        {row.kind === 'credit_note'
                          ? 'Credit Note'
                          : row.kind === 'sales_debit_note'
                            ? 'Sales Debit Note'
                            : 'Receipt'}{' '}
                        {row.document_number}
                        {row.document_date ? ` · ${formatDate(row.document_date)}` : ''}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {getCurrencySymbol()} {formatMoney(row.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      </section>
        </>
      )}

      {/* Other — stack below ~10″ (xl); 3-up only on wide desktop */}
      <section className="space-y-3">
        <h3 className={sectionTitleClass}>Other</h3>
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-3 xl:gap-2">
          <div className="flex min-w-0 flex-col space-y-2">
            <Label htmlFor="term-condition">Term &amp; Condition</Label>
            <LimsFieldWithAdd
              addButton={
                <LimsFieldAddButton
                  aria-label="Manage Terms and Conditions"
                  title="Manage Terms & Conditions"
                  onClick={() => setManageTermsOpen(true)}
                />
              }
            >
              <FilterCombobox
                value={termsOpen ? form.paymentTerms : selectedTermDisplay}
                onValueChange={(v) => {
                  set('paymentTerms', v)
                  if (!termsOpen) setTermsOpen(true)
                }}
                options={
                  !form.paymentTerms.trim()
                    ? termOptions
                    : termOptions.filter((opt) => {
                        const term = terms.find((t) => t.id === opt.id)
                        const q = form.paymentTerms.trim().toLowerCase()
                        return (
                          opt.label.toLowerCase().includes(q) ||
                          (term?.content ?? '').toLowerCase().includes(q) ||
                          (term?.label ?? '').toLowerCase().includes(q)
                        )
                      })
                }
                onSelectOption={(opt) => {
                  const term = terms.find((t) => t.id === opt.id)
                  set('paymentTerms', term?.content ?? opt.label)
                  setTermsOpen(false)
                }}
                open={termsOpen}
                onOpenChange={(open) => {
                  setTermsOpen(open)
                  if (open) {
                    const match = terms.find((t) => t.content === form.paymentTerms)
                    if (match) set('paymentTerms', match.label)
                  } else {
                    const byLabel = terms.find(
                      (t) =>
                        t.label === form.paymentTerms.trim() ||
                        `${t.label} (Default)` === form.paymentTerms.trim(),
                    )
                    if (byLabel) set('paymentTerms', byLabel.content)
                  }
                }}
                placeholder="Select Term & Condition"
                listId="quotation-terms-combobox"
                inputId="term-condition"
                inputClassName="h-10 border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0"
                extraActions={[
                  {
                    key: 'manage-terms',
                    label: 'Manage Terms & Conditions',
                    onSelect: () => setManageTermsOpen(true),
                  },
                ]}
              />
            </LimsFieldWithAdd>
          </div>

          <div className="flex min-w-0 flex-col space-y-2">
            <Label htmlFor="quotation-notes">Notes</Label>
            <LimsFieldWithAdd
              addButton={
                <LimsFieldAddButton
                  aria-label="Manage Notes"
                  title="Manage Notes"
                  onClick={() => setManageNotesOpen(true)}
                />
              }
            >
              <FilterCombobox
                value={notesOpen ? form.notes : selectedNoteDisplay}
                onValueChange={(v) => {
                  set('notes', v)
                  if (!notesOpen) setNotesOpen(true)
                }}
                options={
                  !form.notes.trim()
                    ? noteOptions
                    : noteOptions.filter((opt) => {
                        const note = notes.find((n) => n.id === opt.id)
                        const q = form.notes.trim().toLowerCase()
                        return (
                          opt.label.toLowerCase().includes(q) ||
                          (note?.content ?? '').toLowerCase().includes(q) ||
                          (note?.label ?? '').toLowerCase().includes(q)
                        )
                      })
                }
                onSelectOption={(opt) => {
                  const note = notes.find((n) => n.id === opt.id)
                  set('notes', note?.content ?? opt.label)
                  setNotesOpen(false)
                }}
                open={notesOpen}
                onOpenChange={(open) => {
                  setNotesOpen(open)
                  if (open) {
                    const match = notes.find((n) => n.content === form.notes)
                    if (match) set('notes', match.label)
                  } else {
                    const byLabel = notes.find(
                      (n) =>
                        n.label === form.notes.trim() ||
                        `${n.label} (Default)` === form.notes.trim(),
                    )
                    if (byLabel) set('notes', byLabel.content)
                  }
                }}
                placeholder="Select Notes"
                listId="quotation-notes-combobox"
                inputId="quotation-notes"
                inputClassName="h-10 border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0"
                extraActions={[
                  {
                    key: 'manage-notes',
                    label: 'Manage Notes',
                    onSelect: () => setManageNotesOpen(true),
                  },
                ]}
              />
            </LimsFieldWithAdd>
          </div>

          <QuotationSignatureField
            text={form.signatureText}
            imagePath={form.signatureImagePath}
            onTextChange={(signatureText) => set('signatureText', signatureText)}
            onImagePathChange={(signatureImagePath) => set('signatureImagePath', signatureImagePath)}
            documentKind={documentKind}
            documentLabel={documentLabel}
          />
        </div>
      </section>

      <div className="mt-1 flex items-center justify-end gap-2 border-t border-stone-200 pt-2.5">
        <Button
          type="button"
          className={cn(limsPrimaryBtnClass, 'h-9 px-4 text-sm')}
          disabled={saveLoading || !canSave || !canSaveReceipt}
          onClick={onSave}
        >
          {saveLoading ? 'Saving…' : 'Save & Close'}
        </Button>
      </div>

      <Dialog open={columnsDialogOpen} onOpenChange={setColumnsDialogOpen}>
        <DialogContent
          className={cn(
            limsDialogClass,
            'max-h-[min(90dvh,640px)] w-[min(30rem,calc(100vw-1.5rem))] max-w-lg',
          )}
          aria-describedby={undefined}
          layer="nested"
          persistOnFocusLoss
        >
          <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
            <div
              className="pointer-events-none absolute inset-0 opacity-[0.18]"
              style={{
                backgroundImage:
                  'radial-gradient(circle at 12% 20%, rgba(217,119,6,0.45), transparent 42%), radial-gradient(circle at 88% 0%, rgba(251,191,36,0.25), transparent 35%)',
              }}
            />
            <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
            <DialogHeader className="relative pr-10 text-left">
              <DialogTitle className="text-base font-semibold tracking-tight text-white">
                Select Columns
              </DialogTitle>
            </DialogHeader>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-gradient-to-b from-stone-100/80 to-white px-4 py-4">
            <div className="overflow-hidden rounded-none border border-stone-500">
              <table className="w-full border-collapse text-sm">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-stone-800 text-amber-200">
                    <th className="px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wider">
                      Column Name
                    </th>
                    <th className="w-24 px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-[#f7f3eb]">
                  {LINE_COLUMN_OPTIONS.map((col) => {
                    const checked = draftLineColumns[col.key]
                    const id = `quotation-col-${col.key}`
                    return (
                      <tr key={col.key} className="border-t border-stone-300">
                        <td className="px-3 py-2 font-medium text-stone-800">
                          <label htmlFor={id} className="cursor-pointer">
                            {col.label}
                          </label>
                        </td>
                        <td className="px-3 py-2 text-center">
                          <input
                            id={id}
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => toggleDraftColumn(col.key, e.target.checked)}
                            className="h-4 w-4 rounded-none border-stone-500 text-amber-700 focus:ring-amber-500/30"
                            aria-label={`Show ${col.label}`}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {!LINE_COLUMN_OPTIONS.some((c) => draftLineColumns[c.key]) ? (
              <p className="pt-2 text-xs text-destructive">Select at Least One Column.</p>
            ) : null}
          </div>

          <DialogFooter className="shrink-0 border-t border-stone-200 bg-stone-50 px-4 py-3 sm:justify-end">
            <Button
              type="button"
              className={limsPrimaryBtnClass}
              disabled={!LINE_COLUMN_OPTIONS.some((c) => draftLineColumns[c.key])}
              onClick={applyColumnsDialog}
            >
              Save & Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ManageQuotationTermsDialog
        open={manageTermsOpen}
        onOpenChange={setManageTermsOpen}
        onChanged={(rows) => setTerms(rows)}
        onDefaultSet={(content) => set('paymentTerms', content)}
        documentKind={documentKind}
        documentLabel={documentLabel}
      />

      <ManageQuotationNotesDialog
        open={manageNotesOpen}
        onOpenChange={setManageNotesOpen}
        onChanged={(rows) => setNotes(rows)}
        onDefaultSet={(content) => set('notes', content)}
        documentKind={documentKind}
        documentLabel={documentLabel}
      />

      <AddClientDialog
        nested
        open={addClientOpen}
        onOpenChange={(open) => {
          setAddClientOpen(open)
          if (!open) setAddClientInitialName('')
        }}
        initialCompanyName={addClientInitialName}
        vendor={isVendorParty}
        title={isVendorParty ? 'Add New Vendor' : 'Add New Client'}
        onSaved={(id) => {
          void (async () => {
            const result = await onReloadClients()
            const label =
              result?.options.find((opt) => opt.id === id)?.label ||
              addClientInitialName.trim() ||
              'Unnamed'
            const contact = result?.contacts[id]
            applyClientSelection(id, label, contact)
            setClientQuery(label)
            setAddClientInitialName('')
          })()
        }}
      />

      <AddProductServiceDialog
        nested
        open={addProductLineKey != null}
        onOpenChange={(open) => {
          if (!open) {
            setAddProductLineKey(null)
            setAddProductInitialName('')
          }
        }}
        initialItemName={addProductInitialName}
        onSaved={(item) => {
          const lineKey = addProductLineKey
          void onReloadProducts()
          if (lineKey) applyProductToLine(lineKey, item)
          setAddProductLineKey(null)
          setAddProductInitialName('')
        }}
      />
    </div>
  )
}
