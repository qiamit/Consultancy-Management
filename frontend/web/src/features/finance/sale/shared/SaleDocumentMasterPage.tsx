import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { limsDarkBarGlowStyle, limsPageShellClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { activePickerClients, getPickerClients, isVendorClient, type PickerClientRow } from '@/lib/clientsCache'
import { useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabaseClient'
import { scrollToMessage } from '@/lib/scrollToMessage'
import { UNSAVED_CLOSE_MESSAGE, useUnsavedChangesGuard } from '@/lib/useUnsavedChangesGuard'
import { useFormDialogOpenChange } from '@/lib/formDialogOpenChange'
import { useMasterUiSearchState } from '@/lib/useMasterUiSearchState'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { FilterComboboxOption } from '@/features/sample-handling/receiving/FilterCombobox'
import { QuotationTemplatesDialog } from '../quotation/QuotationTemplatesDialog'
import { QuotationFooterBar } from '../quotation/QuotationFooterBar'
import { QuotationHeaderBar } from '../quotation/QuotationHeaderBar'
import { QuotationTable } from '../quotation/QuotationTable'
import { BankStatementDialog } from '../bank-statement/BankStatementDialog'
import type { BankStatement } from '../bank-statement/bankStatement'
import {
  QuotationFormView,
  type QuotationClientContact,
  type QuotationProductDetails,
} from '../quotation/QuotationForm'
import {
  computeQuotationTotals,
  emptyQuotationForm,
  fillUntouched,
  emptyQuotationLine,
  parseMoney,
  receiptAllocations,
  rowToForm,
  statusLabelForKind,
  todayIsoDate,
  type QuotationForm as QuotationFormType,
  type QuotationRow,
  type QuotationStatus,
} from '../quotation/types'
import { DEFAULT_CONSULTANCY_GST, DEFAULT_CONSULTANCY_SAC, defaultLineGstForKind, formForDocumentKind } from './financeRules'
import { isPreviewNumber, previewDocumentNumber, type NumberPreview } from './documentSeriesApi'
import { InvoiceAgeingStrip } from './InvoiceAgeingStrip'
import {
  emptyInvoiceAgeing,
  INVOICE_AGE_BUCKETS,
  listInvoiceAgeBucketPage,
  listInvoiceAgeing,
  listInvoiceOutstanding,
  listPurchaseOutstanding,
  type InvoiceAgeBucket,
  type InvoiceAgeingRow,
} from './invoiceBalanceApi'
import {
  deleteSaleDocuments,
  fetchSaleDocumentById,
  fetchSaleDocumentsPage,
  formatSaleApiError,
  refreshSaleLedgerCache,
  releaseSaleDocumentNumber,
  saveSaleDocument,
  updateSaleDocumentStatus,
  type SaleDocumentKind,
} from './saleDocumentsApi'
import {
  convertInvoiceToCreditNoteIfNeeded,
  convertInvoiceToPaymentReceiptIfNeeded,
  convertPurchaseOrderToBillIfNeeded,
  convertQuotationIfNeeded,
} from './convertQuotationToSaleDocument'
import { emailOverdueInvoiceReminders, emailSaleDocumentToClient } from './emailSaleDocument'
import { exportSaleDocumentsCsv } from './exportSaleDocumentsCsv'
import { fetchDefaultQuotationTerm } from '../quotation/quotationTermsApi'
import { fetchDefaultQuotationNote } from '../quotation/quotationNotesApi'
import { fetchDefaultSignatureForKind } from '../quotation/quotationSignatureStorage'
import {
  downloadQuotationPdfWithTemplate,
  printQuotationsWithTemplate,
} from '../quotation/outputQuotationDocument'
import { SaleDocumentPreviewDialog } from './SaleDocumentPreviewDialog'
import { useSeriesNumberForDate } from './useSeriesNumber'

/** What another page hands to a new payment receipt (navigation state). */
type ReceiptFor = {
  /** Client id. */
  party: string
  invoice: string
  /** With the TDS. */
  amount: number
  date?: string
  tdsPercent?: number
  tdsTaxable?: number
  remarks?: string
}

export type SaleDocumentModuleConfig = {
  title: string
  documentKind: SaleDocumentKind
  addLabel: string
  emptyHint: string
  numberColumnLabel: string
}

function defaultStatus(kind: SaleDocumentKind): QuotationStatus {
  switch (kind) {
    case 'proformaInvoice':
      return 'Proforma'
    case 'invoice':
      return 'Invoice'
    // A note or a purchase bill is entered when it is issued or received, so it starts in the books.
    // Money is entered when it has come in or gone out. Draft keeps it out of every figure until it is finalized.
    case 'creditNote':
    case 'salesDebitNote':
    case 'purchase':
    case 'debitNote':
    case 'paymentReceipt':
    case 'paymentMade':
    case 'refund':
      return 'Finalized'
    default:
      return 'Draft'
  }
}

/**
 * GST documents with a running number. Once issued they are never deleted, only cancelled, so the
 * number series stays complete; a draft (never issued) can still be deleted.
 */
function keepsCancelledRecord(kind: SaleDocumentKind): boolean {
  return kind === 'invoice' || kind === 'creditNote' || kind === 'salesDebitNote'
}

function isAbortOrLockError(err: unknown): boolean {
  const message =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : String(err ?? '')
  const name =
    err instanceof Error
      ? err.name
      : typeof err === 'object' && err !== null && 'name' in err
        ? String((err as { name?: unknown }).name ?? '')
        : ''
  const lower = `${name} ${message}`.toLowerCase()
  return (
    name === 'AbortError' ||
    lower.includes('aborterror') ||
    lower.includes('lock broken by another request') ||
    lower.includes("steal' option") ||
    lower.includes('request was aborted') ||
    lower.includes('signal is aborted')
  )
}

/**
 * Quotation-matching chrome for other Sale modules (same theme, header, table, footer, form).
 * Records persist in Postgres (finance_* tables; receipts in `transactions`).
 */
export function SaleDocumentMasterPage({ config }: { config: SaleDocumentModuleConfig }) {
  const { editId, setEdit } = useMasterUiSearchState()
  const navigate = useNavigate()
  const [confirm, confirmDialog] = useConfirmDialog()
  const hydratedEditRef = useRef<string | null>(null)
  const [rows, setRows] = useState<QuotationRow[]>([])
  const [outstandingById, setOutstandingById] = useState<Record<string, number>>({})
  const [ageing, setAgeing] = useState<InvoiceAgeingRow[] | null>(null)
  const [ageBucket, setAgeBucket] = useState<InvoiceAgeBucket | null>(null)
  const [reminderAsk, setReminderAsk] = useState(false)
  const [reminderBusy, setReminderBusy] = useState(false)
  const [total, setTotal] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [pageSize, setPageSize] = useState(10)
  const [page, setPage] = useState(1)
  const requestRef = useRef(0)
  const [jumpTo, setJumpTo] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [showTemplates, setShowTemplates] = useState(false)
  const [bankStatement, setBankStatement] = useState<{ open: boolean; statement: BankStatement | null }>({ open: false, statement: null })
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewRow, setPreviewRow] = useState<QuotationRow | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())

  const showForm = editId != null
  const editingId = editId && editId !== 'new' ? editId : null
  const handleFormOpenChange = useFormDialogOpenChange((open) => {
    if (!open) {
      hydratedEditRef.current = null
      setEdit(null)
    }
  })
  const [form, setForm] = useState<QuotationFormType>(() => emptyQuotationForm())
  /** The number shown on a New form while it is still only a preview; it is taken from the series on save. */
  const shownNumberRef = useRef<NumberPreview | null>(null)
  const newFormRunRef = useRef(0)
  const replaceNumber = useCallback(
    (from: string, to: string) =>
      setForm((prev) => (prev.quotationNumber.trim() === from ? { ...prev, quotationNumber: to } : prev)),
    [],
  )
  useSeriesNumberForDate({
    kind: config.documentKind,
    date: form.quotationDate,
    enabled: editId === 'new',
    shownRef: shownNumberRef,
    replace: replaceNumber,
  })
  // Closing with X or Escape asks first when something was changed and not saved.
  const unsaved = useUnsavedChangesGuard(form, showForm)
  const resetUnsaved = unsaved.reset
  useEffect(() => {
    resetUnsaved()
  }, [editId, resetUnsaved])
  const requestFormOpenChange = (open: boolean) => {
    if (open || !unsaved.isDirty()) {
      handleFormOpenChange(open)
      return
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void confirm(UNSAVED_CLOSE_MESSAGE, {
      title: 'Unsaved Changes',
      confirmLabel: 'Close Without Saving',
      destructive: true,
    }).then((ok) => {
      if (ok) handleFormOpenChange(false)
    })
  }
  const [saveLoading, setSaveLoading] = useState(false)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null)
  const [emailBusyId, setEmailBusyId] = useState<string | null>(null)

  const [pickerRows, setPickerRows] = useState<PickerClientRow[]>([])
  const isVendorParty =
    config.documentKind === 'purchase' ||
    config.documentKind === 'paymentMade' ||
    config.documentKind === 'debitNote' ||
    config.documentKind === 'purchaseOrder'
  const clientOptions = useMemo(
    () =>
      activePickerClients(pickerRows, form.clientId)
        .filter((c) => {
          if (!isVendorParty) return true
          if (c.id === form.clientId) return true
          return isVendorClient(c)
        })
        .map((c) => ({
          id: String(c.id),
          label: String(c.company_name ?? '').trim() || 'Unnamed',
        })),
    [form.clientId, isVendorParty, pickerRows],
  )
  const [clientContactById, setClientContactById] = useState<Record<string, QuotationClientContact>>(
    {},
  )
  const [productOptions, setProductOptions] = useState<FilterComboboxOption[]>([])
  const [productById, setProductById] = useState<Record<string, QuotationProductDetails>>({})

  const isPaymentReceipt = config.documentKind === 'paymentReceipt'
  const isMoneyForm =
    config.documentKind === 'paymentReceipt' ||
    config.documentKind === 'paymentMade' ||
    config.documentKind === 'refund'
  const canSave =
    !saveLoading &&
    form.quotationNumber.trim().length > 0 &&
    (form.clientName.trim().length > 0 || form.clientId.trim().length > 0) &&
    (isMoneyForm
      ? parseMoney(String(form.paymentAmount ?? '')) > 0
      : form.lines.some((l) => l.description.trim().length > 0))

  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const safePage = Math.min(Math.max(1, page), pageCount)
  const pagedRows = rows

  const ageBucketLabel = INVOICE_AGE_BUCKETS.find((bucket) => bucket.id === ageBucket)?.label
  const emptyPrimary = ageBucketLabel
    ? search.trim()
      ? `No open invoices in ${ageBucketLabel} match your search.`
      : `No open invoices in ${ageBucketLabel}.`
    : search.trim()
      ? `No ${config.title.toLowerCase()} records match your search.`
      : config.emptyHint
  const emptySecondary = ageBucketLabel
    ? 'Select Show all invoices to see every invoice.'
    : search.trim()
      ? undefined
      : `Use "${config.addLabel}" to create your first record.`

  const reload = useCallback(() => setReloadKey((k) => k + 1), [])

  useEffect(() => {
    const id = window.setTimeout(() => {
      setSearch((prev) => {
        const next = searchInput.trim()
        if (prev !== next) setPage(1)
        return next
      })
    }, 350)
    return () => window.clearTimeout(id)
  }, [searchInput])

  useEffect(() => {
    const requestId = ++requestRef.current
    setListLoading(true)
    setListError(null)
    void (async () => {
      try {
        const loadList = async () => {
          if (config.documentKind === 'invoice' && ageBucket) {
            const bucketPage = await listInvoiceAgeBucketPage({
              bucket: ageBucket,
              search,
              page,
              pageSize,
            })
            if (bucketPage.ids.length === 0) return { rows: [], total: bucketPage.total }
            const loaded = await fetchSaleDocumentsPage({
              kind: 'invoice',
              search: '',
              page: 1,
              pageSize: bucketPage.ids.length,
              ids: bucketPage.ids,
            })
            const byId = new Map(loaded.rows.map((row) => [row.id, row]))
            return {
              rows: bucketPage.ids.flatMap((id) => {
                const row = byId.get(id)
                return row ? [row] : []
              }),
              total: bucketPage.total,
            }
          }
          return fetchSaleDocumentsPage({ kind: config.documentKind, search, page, pageSize })
        }
        const [result] = await Promise.all([
          loadList(),
          isMoneyForm ? refreshSaleLedgerCache().catch(() => undefined) : Promise.resolve(),
        ])
        if (requestId !== requestRef.current) return
        const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
        if (result.rows.length === 0 && result.total > 0 && page > lastPage) {
          setPage(lastPage)
          return
        }
        setRows(result.rows)
        setTotal(result.total)
        if (config.documentKind === 'invoice') {
          const [balances, summary] = await Promise.all([
            listInvoiceOutstanding(result.rows.map((row) => row.id)).catch((err: unknown) => {
              setMessage(`Outstanding amounts could not be loaded: ${formatSaleApiError(err)}`)
              return []
            }),
            listInvoiceAgeing().catch(() => emptyInvoiceAgeing()),
          ])
          if (requestId !== requestRef.current) return
          const next: Record<string, number> = {}
          for (const balance of balances) next[balance.invoice_id] = balance.outstanding
          setOutstandingById(next)
          setAgeing(summary)
        } else if (config.documentKind === 'purchase') {
          const balances = await listPurchaseOutstanding(result.rows.map((row) => row.id)).catch(() => [])
          if (requestId !== requestRef.current) return
          const next: Record<string, number> = {}
          for (const balance of balances) next[balance.bill_id] = balance.outstanding
          setOutstandingById(next)
          setAgeing(null)
        } else if (requestId === requestRef.current) {
          setOutstandingById({})
          setAgeing(null)
        }
      } catch (err) {
        if (requestId !== requestRef.current) return
        const missingBook = /PGRST205|42P01|schema cache/i.test(formatSaleApiError(err))
        if (missingBook) {
          setRows([])
          setTotal(0)
          setOutstandingById({})
          setAgeing(null)
        } else {
          setListError(formatSaleApiError(err))
          setRows([])
          setTotal(0)
        }
      } finally {
        if (requestId === requestRef.current) setListLoading(false)
      }
    })()
  }, [ageBucket, config.documentKind, isMoneyForm, search, page, pageSize, reloadKey])

  const loadClients = useCallback(async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const data = await getPickerClients()
        const list = Array.isArray(data) ? data : []
        setPickerRows(list)
        const options = activePickerClients(list).map((c) => ({
          id: String(c.id),
          label: String(c.company_name ?? '').trim() || 'Unnamed',
        }))
        const contacts: Record<string, QuotationClientContact> = {}
        for (const c of list) {
          const id = String((c as { id: string }).id)
          const row = c as {
            contact_person_name?: string | null
            email?: string | null
            country_code?: string | null
            mobile?: string | null
            gst_number?: string | null
            address?: string | null
            district?: string | null
            pin_code?: string | null
            state?: string | null
            country?: string | null
            opening_balance?: number | null
            balance_type?: string | null
          }
          const contactMobile = [row.country_code, row.mobile]
            .map((x) => String(x ?? '').trim())
            .filter(Boolean)
            .join(' ')
          const addressParts = [row.address, row.district, row.pin_code, row.state, row.country]
            .map((x) => String(x ?? '').trim())
            .filter(Boolean)
          contacts[id] = {
            contactPerson: String(row.contact_person_name ?? '').trim(),
            contactEmail: String(row.email ?? '').trim(),
            contactMobile,
            gstNumber: String(row.gst_number ?? '').trim(),
            address: addressParts.join(', '),
            state: String(row.state ?? '').trim(),
            country: String(row.country ?? '').trim(),
            openingBalance: Number(row.opening_balance ?? 0) || 0,
            balanceType: String(row.balance_type ?? 'Dr').trim() === 'Cr' ? 'Cr' : 'Dr',
          }
        }
        setClientContactById(contacts)
        return { options, contacts }
      } catch (err) {
        if (isAbortOrLockError(err) && attempt < 3) {
          await new Promise((r) => window.setTimeout(r, 200 * attempt))
          continue
        }
        return undefined
      }
    }
    return undefined
  }, [])

  const loadProducts = useCallback(async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const { data, error } = await supabase
          .from('products_services_master')
          .select(
            'id, item_code, item_name, item_description, make, hsn_code, unit_of_measurement, sale_price, gst_percent',
          )
          .order('item_name', { ascending: true })
        if (error) throw error
        const list = Array.isArray(data) ? data : []
        const options: FilterComboboxOption[] = []
        const byId: Record<string, QuotationProductDetails> = {}
        for (const row of list) {
          const r = row as {
            id: string
            item_code?: string | null
            item_name?: string | null
            item_description?: string | null
            make?: string | null
            hsn_code?: string | null
            unit_of_measurement?: string | null
            sale_price?: number | null
            gst_percent?: number | null
          }
          const id = String(r.id)
          const itemName = String(r.item_name ?? '')
            .trim()
            .replace(/\s+/g, ' ')
          const itemCode = String(r.item_code ?? '')
            .trim()
            .replace(/\s+/g, ' ')
          const itemDescription = String(r.item_description ?? '')
            .trim()
            .replace(/\s+/g, ' ')
          const label =
            [itemName || itemCode, itemDescription].filter(Boolean).join(' — ') || 'Unnamed item'
          options.push({ id, label })
          byId[id] = {
            itemName: itemName || itemCode,
            itemCode,
            itemDescription,
            make: String(r.make ?? '').trim(),
            hsnCode: String(r.hsn_code ?? '').trim(),
            unit: String(r.unit_of_measurement ?? '').trim(),
            salePrice: Number(r.sale_price ?? 0) || 0,
            gstPercent: Number(r.gst_percent ?? 0) || 0,
          }
        }
        setProductOptions(options)
        setProductById(byId)
        return options
      } catch (err) {
        if (isAbortOrLockError(err) && attempt < 3) {
          await new Promise((r) => window.setTimeout(r, 200 * attempt))
          continue
        }
        return undefined
      }
    }
    return undefined
  }, [])

  useEffect(() => {
    void loadClients()
    void loadProducts()
  }, [loadClients, loadProducts])

  useEffect(() => {
    setSelectedIds(new Set())
    setPage(1)
    setSearch('')
    setSearchInput('')
  }, [config.documentKind])

  const bootstrapNewForm = useCallback(async () => {
    const run = ++newFormRunRef.current
    let numberError: string | null = null
    shownNumberRef.current = null
    const start = emptyQuotationForm()
    start.status = defaultStatus(config.documentKind)
    start.lines = [emptyQuotationLine(defaultLineGstForKind(config.documentKind))]
    if (config.documentKind === 'invoice') {
      start.gstPercent = DEFAULT_CONSULTANCY_GST
      start.lines = start.lines.map((line) => ({
        ...line,
        hsnSac: DEFAULT_CONSULTANCY_SAC,
        gstPercent: DEFAULT_CONSULTANCY_GST,
      }))
    } else if (
      config.documentKind === 'purchase' ||
      config.documentKind === 'debitNote' ||
      config.documentKind === 'purchaseOrder'
    ) {
      start.gstPercent = DEFAULT_CONSULTANCY_GST
      start.lines = start.lines.map((line) => ({
        ...line,
        gstPercent: DEFAULT_CONSULTANCY_GST,
      }))
    } else if (config.documentKind === 'salesDebitNote') {
      start.gstPercent = DEFAULT_CONSULTANCY_GST
      start.lines = start.lines.map((line) => ({
        ...line,
        hsnSac: DEFAULT_CONSULTANCY_SAC,
        gstPercent: DEFAULT_CONSULTANCY_GST,
      }))
    }
    // The empty form is ready at once. What is loaded below only fills the fields nobody has typed in meanwhile.
    setForm(start)
    const [shown, defaultTerm, defaultNote, defaultSign] = await Promise.all([
      previewDocumentNumber(config.documentKind, todayIsoDate()).catch((err: unknown) => {
        numberError = `The next number could not be read: ${formatSaleApiError(err)}`
        return null
      }),
      fetchDefaultQuotationTerm(config.documentKind).catch(() => ''),
      fetchDefaultQuotationNote(config.documentKind).catch(() => ''),
      fetchDefaultSignatureForKind(config.documentKind).catch(() => ({
        signatureText: '',
        signatureImagePath: '',
      })),
    ])
    const draft: QuotationFormType = {
      ...start,
      quotationNumber: shown?.number ?? '',
      paymentTerms: defaultTerm,
      notes: defaultNote,
      signatureText: defaultSign.signatureText,
      signatureImagePath: defaultSign.signatureImagePath,
    }
    // Opened from an invoice's Receipt Entry button or from the bank statement: what is known comes filled in.
    const asked =
      config.documentKind === 'paymentReceipt'
        ? ((window.history.state as { usr?: { receiptFor?: ReceiptFor } } | null)?.usr?.receiptFor ?? null)
        : null
    const amount = Number(asked?.amount)
    if (Number.isFinite(amount) && amount > 0) draft.paymentAmount = String(amount)
    if (asked?.date) draft.quotationDate = asked.date
    if (asked?.remarks) draft.remarks = asked.remarks
    if (asked?.tdsPercent) {
      draft.tdsPercent = String(asked.tdsPercent)
      draft.tdsTaxableAmount = String(asked.tdsTaxable ?? asked.amount ?? '')
    }
    const partyId = String(asked?.party ?? '').trim()
    const invoiceNo = String(asked?.invoice ?? '').trim()
    if (partyId) {
      const { data: party } = await supabase
        .from('clients')
        .select('company_name, gst_number, address, district, pin_code, state, country')
        .eq('id', partyId)
        .maybeSingle()
      const p = party as Record<string, string | null> | null
      if (p) {
        draft.clientId = partyId
        draft.clientName = String(p.company_name ?? '').trim()
        draft.clientGstNumber = String(p.gst_number ?? '').trim()
        draft.clientAddress = [p.address, p.district, p.pin_code, p.state, p.country]
          .map((part) => String(part ?? '').trim())
          .filter(Boolean)
          .join(', ')
        draft.referenceNo = invoiceNo
      }
    }
    if (run !== newFormRunRef.current || hydratedEditRef.current !== 'new') return
    shownNumberRef.current = shown
    setForm((prev) => fillUntouched(prev, start, draft))
    if (numberError) setSaveMessage(numberError)
  }, [config.documentKind])

  useEffect(() => {
    if (!editId) {
      hydratedEditRef.current = null
      return
    }
    if (hydratedEditRef.current === editId) return

    if (editId === 'new') {
      // Marked first: the list finishing its load runs this effect again, and must not start the form over.
      hydratedEditRef.current = 'new'
      void bootstrapNewForm()
      return
    }

    const fromPage = rows.find((r) => r.id === editId)
    if (fromPage) {
      setForm(rowToForm(fromPage, false))
      setSaveMessage(null)
      hydratedEditRef.current = editId
      return
    }

    if (listLoading) return
    // Not on the page that is loaded (for example opened from global search): load that one document.
    const wanted = editId
    hydratedEditRef.current = wanted
    void fetchSaleDocumentById(config.documentKind, wanted)
      .then((row) => {
        if (hydratedEditRef.current !== wanted) return
        if (row) {
          setForm(rowToForm(row, false))
          setSaveMessage(null)
        } else {
          hydratedEditRef.current = null
          setMessage(`This ${config.title} could not be found. It may have been deleted.`)
          setEdit(null)
        }
      })
      .catch((err: unknown) => {
        if (hydratedEditRef.current !== wanted) return
        hydratedEditRef.current = null
        setMessage(formatSaleApiError(err))
        setEdit(null)
      })
  }, [editId, rows, listLoading, bootstrapNewForm, setEdit, config.documentKind, config.title])

  const openNew = () => {
    setSaveMessage(null)
    setEdit('new')
  }

  const openEdit = (row: QuotationRow) => {
    setForm(rowToForm(row, false))
    setSaveMessage(null)
    hydratedEditRef.current = row.id
    setEdit(row.id)
  }

  const openPreview = (row: QuotationRow) => {
    setMessage(null)
    setPreviewRow(row)
    setPreviewOpen(true)
  }

  const handleSave = async () => {
    if (!form.quotationNumber.trim()) {
      setSaveMessage(`${config.title} number is required.`)
      return
    }
    if (!form.clientName.trim() && !form.clientId.trim()) {
      setSaveMessage(isVendorParty ? 'Select a vendor.' : 'Select a client.')
      return
    }
    // Payment Made and Refund are money forms too (no line items on screen).
    if (isMoneyForm && parseMoney(String(form.paymentAmount ?? '')) <= 0) {
      setSaveMessage('Enter a payment amount greater than 0.')
      return
    }
    const onInvoices = receiptAllocations(form).reduce((sum, row) => sum + row.amount, 0)
    if (isMoneyForm && onInvoices > parseMoney(String(form.paymentAmount ?? '')) + 0.009) {
      setSaveMessage('The amounts on the invoices are more than the Gross Amount.')
      return
    }
    if (!isMoneyForm && !form.lines.some((l) => l.description.trim().length > 0)) {
      setSaveMessage('Add at least one line item.')
      return
    }
    setSaveLoading(true)
    setSaveMessage(null)
    const formOnScreen = form
    try {
      const convertAction = formOnScreen.status
      const persistStatus: QuotationStatus =
        ((convertAction === 'CreditNote' || convertAction === 'Payment') &&
          config.documentKind === 'invoice') ||
        (convertAction === 'Invoice' && config.documentKind === 'proformaInvoice')
          ? 'Finalized'
          : formOnScreen.status
      // A new document takes its number from the series only now. A number typed by hand stays as typed.
      const saved = await saveSaleDocument(
        config.documentKind,
        { ...formOnScreen, status: persistStatus },
        editingId,
        { takeNumber: isPreviewNumber(formOnScreen.quotationNumber, shownNumberRef.current) },
      )
      // This save's copy, with the number it was really given.
      const form = { ...formOnScreen, quotationNumber: saved.number }
      const totals = computeQuotationTotals(formForDocumentKind(config.documentKind, form))
      const convertSource: QuotationRow = {
        id: saved.id,
        quotation_number: form.quotationNumber,
        quotation_date: form.quotationDate,
        valid_until: form.validUntil || null,
        client_id: form.clientId || null,
        client_name: form.clientName,
        contact_person: form.contactPerson || null,
        contact_email: form.contactEmail || null,
        contact_mobile: form.contactMobile || null,
        client_address: form.clientAddress || null,
        client_gst_number: form.clientGstNumber || null,
        place_of_supply: form.placeOfSupply || null,
        subject: form.subject || null,
        reference_no: form.referenceNo || null,
        status: persistStatus,
        payment_terms: form.paymentTerms || null,
        notes: form.notes || null,
        remarks: form.remarks || null,
        signature_text: form.signatureText || null,
        signature_image_path: form.signatureImagePath || null,
        discount_percent: parseMoney(form.discountPercent),
        discount_amount: totals.discountAmount,
        transportation_charges: totals.transportationCharges,
        packaging_charges: totals.packagingCharges,
        charges_gst: form.chargesGst,
        gst_percent: totals.effectiveGstPercent,
        gst_amount: totals.gstAmount,
        subtotal: totals.subtotal,
        grand_total: totals.grandTotal,
        line_items: form.lines
          .filter((l) => l.description.trim())
          .map((l, index) => ({
            id: `tmp-${index}`,
            quotation_id: saved.id,
            line_no: index + 1,
            description: l.description,
            details: l.details || null,
            make: l.make || null,
            hsn_sac: l.hsnSac || null,
            item_code: l.itemCode || null,
            quantity: parseMoney(l.quantity),
            unit: l.unit,
            rate: parseMoney(l.rate),
            amount: parseMoney(l.quantity) * parseMoney(l.rate),
            discount_percent: parseMoney(l.discountPercent),
            gst_percent: parseMoney(l.gstPercent),
          })),
      }
      let convertMsg: string | null = null
      try {
        if (config.documentKind === 'invoice') {
          convertMsg =
            (await convertInvoiceToCreditNoteIfNeeded(convertSource, convertAction)) ??
            (await convertInvoiceToPaymentReceiptIfNeeded(convertSource, convertAction))
        } else if (config.documentKind === 'proformaInvoice' && convertAction === 'Invoice') {
          // A proforma's own status is "Proforma"; only "Convert to Invoice" creates another document.
          convertMsg = await convertQuotationIfNeeded(convertSource, convertAction)
        }
      } catch (err) {
        // This document is saved, so the form must close: saving it again would make a second one.
        convertMsg = `Saved ${saved.number}, but the next document was not created: ${formatSaleApiError(err)}`
      }
      setMessage(convertMsg ?? `Saved ${saved.number}.`)
      hydratedEditRef.current = null
      setEdit(null)
      reload()
    } catch (err) {
      setSaveMessage(formatSaleApiError(err))
    } finally {
      setSaveLoading(false)
    }
  }

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllOnPage = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (!checked) pagedRows.forEach((r) => next.delete(r.id))
      else pagedRows.forEach((r) => next.add(r.id))
      return next
    })
  }

  const handleDeleteSelected = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const selected = rows.filter((r) => selectedIds.has(r.id))
    // An issued GST document is cancelled and kept; only a draft is really deleted.
    const toCancel = keepsCancelledRecord(config.documentKind) ? selected.filter((r) => r.status !== 'Draft') : []
    const cancelIds = new Set(toCancel.map((r) => r.id))
    const deleteIds = ids.filter((id) => !cancelIds.has(id))
    const question =
      toCancel.length === 0
        ? `Delete ${ids.length} ${config.title} Record(s)?`
        : deleteIds.length === 0
          ? `Cancel ${toCancel.length} ${config.title} Record(s)? An issued ${config.title.toLowerCase()} is kept as Cancelled so its number is not lost.`
          : `Delete ${deleteIds.length} draft(s) and cancel ${toCancel.length} issued ${config.title} Record(s)? An issued ${config.title.toLowerCase()} is kept as Cancelled so its number is not lost.`
    if (
      !(await confirm(question, {
        title: deleteIds.length === 0 ? `Cancel ${config.title} Records` : `Delete ${config.title} Records`,
        confirmLabel: deleteIds.length === 0 ? 'Cancel Records' : 'Delete',
        destructive: true,
      }))
    )
      return
    try {
      for (const row of toCancel) {
        if (row.status !== 'Rejected') await updateSaleDocumentStatus(config.documentKind, row, 'Rejected')
      }
      await deleteSaleDocuments(config.documentKind, deleteIds)
      // Hand back the numbers of deleted documents, latest first, so the series has no gap at its end.
      const freed = selected
        .filter((r) => !cancelIds.has(r.id))
        .map((r) => r.quotation_number)
        .sort()
        .reverse()
      for (const number of freed) await releaseSaleDocumentNumber(config.documentKind, number)
      setSelectedIds(new Set())
      setMessage(
        toCancel.length === 0
          ? `Deleted ${ids.length} record(s).`
          : deleteIds.length === 0
            ? `Cancelled ${toCancel.length} record(s).`
            : `Deleted ${deleteIds.length} and cancelled ${toCancel.length} record(s).`,
      )
      reload()
    } catch (err) {
      setMessage(formatSaleApiError(err))
    }
  }

  const handleStatusChange = async (row: QuotationRow, status: QuotationStatus) => {
    if (row.status === status) return
    setStatusUpdatingId(row.id)
    const previous = row.status
    try {
      let convertMsg: string | null = null
      if (config.documentKind === 'invoice') {
        convertMsg =
          (await convertInvoiceToCreditNoteIfNeeded(row, status)) ??
          (await convertInvoiceToPaymentReceiptIfNeeded(row, status))
      } else if (config.documentKind === 'proformaInvoice') {
        convertMsg = await convertQuotationIfNeeded(row, status)
      } else if (config.documentKind === 'purchaseOrder') {
        convertMsg = await convertPurchaseOrderToBillIfNeeded(row, status)
      }
      const persistStatus: QuotationStatus =
        ((status === 'CreditNote' || status === 'Payment') && config.documentKind === 'invoice') ||
        (status === 'Invoice' && config.documentKind === 'proformaInvoice') ||
        (status === 'Converted' && config.documentKind === 'purchaseOrder')
          ? 'Finalized'
          : status
      await updateSaleDocumentStatus(config.documentKind, row, persistStatus)
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: persistStatus } : r)))
      setMessage(convertMsg ?? `Status updated to ${statusLabelForKind(config.documentKind, persistStatus)}.`)
      // An invoice's status decides whether it is in the books, so its ageing and outstanding change too.
      if (convertMsg || config.documentKind === 'invoice') reload()
    } catch (err) {
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: previous } : r)))
      setMessage(formatSaleApiError(err))
    } finally {
      setStatusUpdatingId(null)
    }
  }

  const handlePrintSelected = () => {
    const selected = rows.filter((r) => selectedIds.has(r.id))
    if (selected.length === 0) {
      setMessage('Select a record to print.')
      return
    }
    void printQuotationsWithTemplate(selected, config.documentKind).then(
      () => setMessage(null),
      (err) => setMessage(err instanceof Error ? err.message : 'Print failed.'),
    )
  }

  const handleExport = () => {
    const source = selectedIds.size > 0 ? rows.filter((r) => selectedIds.has(r.id)) : pagedRows
    if (source.length === 0) {
      setMessage('Nothing to export on this page.')
      return
    }
    const count = exportSaleDocumentsCsv(source, {
      filename: `${config.documentKind}.csv`,
      numberLabel: config.numberColumnLabel.replace(/\s+/g, '_').toLowerCase(),
    })
    setMessage(`Exported ${count} row(s).`)
  }

  const handleEmailClient = (row: QuotationRow) => {
    void (async () => {
      setEmailBusyId(row.id)
      setMessage(null)
      try {
        setMessage(await emailSaleDocumentToClient(row, config.documentKind))
      } catch (err) {
        setMessage(formatSaleApiError(err))
      } finally {
        setEmailBusyId(null)
      }
    })()
  }

  return (
    <div
      data-master-scroll="table"
      className={cn(
        limsPageShellClass,
        'flex h-full min-h-0 flex-col overflow-hidden !space-y-0 gap-2 sm:gap-3 md:gap-3',
      )}
    >
      {confirmDialog}
      <div className="shrink-0">
        <QuotationHeaderBar
          title={config.title}
          addLabel={config.addLabel}
          searchAriaLabel={`Search ${config.title.toLowerCase()}`}
          search={searchInput}
          onSearchChange={setSearchInput}
          pageSize={pageSize}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
          onNew={openNew}
        />
      </div>

      {config.documentKind === 'invoice' && ageing ? (
        <div className="shrink-0">
          <InvoiceAgeingStrip
            rows={ageing}
            selected={ageBucket}
            onSelect={(bucket) => {
              setAgeBucket((current) => (current === bucket ? null : bucket))
              setReminderAsk(false)
              setPage(1)
            }}
            onClear={() => {
              setAgeBucket(null)
              setReminderAsk(false)
              setPage(1)
            }}
            onRemind={() => setReminderAsk(true)}
          />
          {reminderAsk && ageBucket === 'over_90' ? (
            <div className="mt-2 border border-amber-600 bg-amber-50 p-3">
              <p className="text-[13px] text-[#1c1917]">
                Send a payment reminder for each open invoice on this page? Nothing is sent until you confirm.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="min-h-10 border border-stone-500 bg-white px-3 text-[12px] font-semibold"
                  disabled={reminderBusy}
                  onClick={() => setReminderAsk(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="min-h-10 border border-amber-700 bg-amber-700 px-3 text-[12px] font-semibold text-white disabled:opacity-50"
                  disabled={reminderBusy}
                  onClick={() => {
                    void (async () => {
                      setReminderBusy(true)
                      setMessage(null)
                      try {
                        const note = await emailOverdueInvoiceReminders(
                          // Only invoices whose amount due is known: a cancelled one has none.
                          pagedRows.flatMap((row) =>
                            row.id in outstandingById ? [{ row, outstanding: outstandingById[row.id] }] : [],
                          ),
                        )
                        setMessage(note)
                      } catch (err) {
                        setMessage(formatSaleApiError(err))
                      } finally {
                        setReminderBusy(false)
                        setReminderAsk(false)
                      }
                    })()
                  }}
                >
                  {reminderBusy ? 'Sending…' : 'Confirm reminders'}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden">
        <QuotationTable
          rows={pagedRows}
          loading={listLoading}
          error={listError}
          searchActive={Boolean(search.trim())}
          selectedIds={selectedIds}
          statusUpdatingId={statusUpdatingId}
          onToggle={toggleRow}
          onToggleAll={toggleAllOnPage}
          onEdit={openEdit}
          onPreview={openPreview}
          onPrint={(row) => {
            void printQuotationsWithTemplate([row], config.documentKind).then(
              () => setMessage(null),
              (err) => setMessage(err instanceof Error ? err.message : 'Print failed.'),
            )
          }}
          onDownloadPdf={(row) => {
            setMessage('Preparing PDF…')
            void downloadQuotationPdfWithTemplate(
              row,
              `${row.quotation_number || config.title}.pdf`,
              config.documentKind,
            ).then(
              () => setMessage('PDF downloaded.'),
              (err) => setMessage(err instanceof Error ? err.message : 'PDF failed.'),
            )
          }}
          onEmailClient={handleEmailClient}
          onReceivePayment={
            config.documentKind === 'invoice'
              ? (row) => {
                  // A new receipt for this party, against this invoice, for what is still due.
                  const due = outstandingById[row.id]
                  // Sent as navigation state, not in the address: it is gone once the form is closed,
                  // so the next Add New on the receipt page starts empty.
                  navigate('/finance/sale/payment-receipt?edit=new', {
                    state: { receiptFor: { party: row.client_id ?? '', invoice: row.quotation_number, amount: due } satisfies ReceiptFor },
                  })
                }
              : undefined
          }
          onViewLedger={
            config.documentKind === 'invoice'
              ? (row) => navigate(`/finance/ledger?party=${encodeURIComponent(row.client_id ?? '')}`)
              : undefined
          }
          emailBusyId={emailBusyId}
          onStatusChange={(row, status) => void handleStatusChange(row, status)}
          emptyPrimary={emptyPrimary}
          emptySecondary={emptySecondary}
          hideValidUntil={isMoneyForm}
          paymentLedger={isPaymentReceipt}
          documentKind={config.documentKind}
          outstandingById={
            config.documentKind === 'invoice' || config.documentKind === 'purchase'
              ? outstandingById
              : undefined
          }
          paymentOpeningByClientId={
            isPaymentReceipt
              ? Object.fromEntries(
                  Object.entries(clientContactById).map(([id, c]) => [
                    id,
                    { amount: c.openingBalance, type: c.balanceType },
                  ]),
                )
              : undefined
          }
        />
      </div>

      <div className="shrink-0">
        <QuotationFooterBar
          message={message}
          loading={listLoading || saveLoading}
          selectedCount={selectedIds.size}
          page={safePage}
          pageCount={pageCount}
          onTemplates={() => setShowTemplates(true)}
          onExport={handleExport}
          onBankStatement={isPaymentReceipt ? () => setBankStatement((old) => ({ ...old, open: true })) : undefined}
          onPrintSelected={handlePrintSelected}
          onDeleteSelected={() => void handleDeleteSelected()}
          onPrevPage={() => setPage((p) => Math.max(1, p - 1))}
          onNextPage={() => setPage((p) => Math.min(pageCount, p + 1))}
          jumpTo={jumpTo}
          onJumpToChange={setJumpTo}
          onJumpToGo={() => {
            const n = Number.parseInt(jumpTo, 10)
            if (Number.isFinite(n) && n >= 1 && n <= pageCount) setPage(n)
          }}
        />
      </div>

      <QuotationTemplatesDialog
        open={showTemplates}
        onOpenChange={setShowTemplates}
        documentKind={config.documentKind}
      />

      {/* It steps aside while a receipt is entered and comes back with that payment found. */}
      {bankStatement.open && !showForm ? (
        <BankStatementDialog
          statement={bankStatement.statement}
          onStatement={(statement) => setBankStatement({ open: true, statement })}
          onOpenChange={(open) => setBankStatement((old) => ({ ...old, open }))}
          onAdd={(credit) => {
            const s = credit.suggestion
            navigate('/finance/sale/payment-receipt?edit=new', {
              state: {
                receiptFor: {
                  party: s?.clientId ?? '',
                  invoice: s?.invoice ?? '',
                  amount: s?.gross ?? credit.amount,
                  date: credit.date,
                  tdsPercent: s?.tdsPercent ?? 0,
                  tdsTaxable: s?.taxable ?? 0,
                  remarks: credit.details,
                } satisfies ReceiptFor,
              },
            })
          }}
        />
      ) : null}

      <SaleDocumentPreviewDialog
        open={previewOpen}
        onOpenChange={(open) => {
          setPreviewOpen(open)
          if (!open) setPreviewRow(null)
        }}
        row={previewRow}
        documentKind={config.documentKind}
      />

      <Dialog open={showForm} onOpenChange={requestFormOpenChange}>
        <DialogContent
          onPointerDownCapture={unsaved.markTouched}
          onKeyDownCapture={unsaved.markTouched}
          persistOnFocusLoss
          aria-describedby={undefined}
          className={cn(
            '!flex z-50 h-[100dvh] max-h-[100dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-white p-0 shadow-none sm:rounded-none',
            'left-[var(--app-dialog-overlay-left,0px)] top-0 right-0',
            'w-[calc(100vw-var(--app-dialog-overlay-left,0px))] max-w-none',
            'border-stone-600 ring-1 ring-amber-700/20',
            '[&>button]:!rounded-none [&>button]:text-white [&>button]:opacity-100 [&>button]:hover:bg-white/10',
          )}
        >
          <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white sm:px-5 sm:py-3">
            <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
            <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
            <DialogHeader className="relative pr-10 text-left">
              <DialogTitle className="text-base font-semibold tracking-tight text-white sm:text-lg">
                {editingId ? `Edit ${config.title}` : config.addLabel}
              </DialogTitle>
            </DialogHeader>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-gradient-to-b from-stone-100/80 to-white px-3 py-3 sm:px-5 sm:py-4 md:px-6 md:py-5">
            <div className="w-full">
              {saveMessage && showForm ? (
                <p
                  key={saveMessage}
                  ref={scrollToMessage}
                  role="alert"
                  className="mb-4 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive"
                >
                  {saveMessage}
                </p>
              ) : null}
              <QuotationFormView
                key={editingId ?? 'new'}
                form={form}
                onChange={setForm}
                clientOptions={clientOptions}
                clientContactById={clientContactById}
                productOptions={productOptions}
                productById={productById}
                onReloadClients={loadClients}
                onReloadProducts={() => loadProducts()}
                canSave={canSave}
                saveLoading={saveLoading}
                onSave={() => void handleSave()}
                documentLabel={config.title}
                formMode={isMoneyForm ? 'paymentReceipt' : 'standard'}
                documentKind={config.documentKind}
                excludeReceiptId={editingId}
              />
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
