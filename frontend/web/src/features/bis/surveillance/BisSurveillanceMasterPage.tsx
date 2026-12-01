import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { limsPageShellClass } from '@/lib/limsThemeUi'
import { useFormDialogOpenChange } from '@/lib/formDialogOpenChange'
import { useMasterUiSearchState } from '@/lib/useMasterUiSearchState'
import { BisProjectsHeaderBar } from '../projects/BisProjectsHeaderBar'
import { BisProjectsFooterBar } from '../projects/BisProjectsFooterBar'
import { SurveillanceForm } from './SurveillanceForm'
import { SurveillanceTable } from './SurveillanceTable'
import {
  deleteSurveillance,
  fetchSurveillancePage,
  formatBisApiError,
  saveSurveillance,
} from './surveillanceApi'
import { downloadCsv } from '../shared/downloadCsv'
import { toast } from 'sonner'
import { collectExportRows, exportDoneNote, exportProgressNote } from '@/lib/exportAllPages'
import { formatDateByPreference } from '@/lib/appDateFormat'
import { formatCmL } from '../projects/types'
import { emailSurveillanceFormToClient, printSurveillanceForm } from './printSurveillanceForm'
import {
  emptySurveillanceForm,
  rowToSurveillanceForm,
  surveillanceClientName,
  surveillanceIsCodeLabel,
  type SurveillanceForm as SurveillanceFormValue,
  type SurveillanceRow,
} from './types'

const SEARCH_DEBOUNCE_MS = 350

export default function BisSurveillanceMasterPage() {
  const { editId, setEdit } = useMasterUiSearchState()
  const [confirm, confirmDialog] = useConfirmDialog()
  const [rows, setRows] = useState<SurveillanceRow[]>([])
  const [total, setTotal] = useState(0)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [jumpTo, setJumpTo] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())

  const [form, setForm] = useState<SurveillanceFormValue>(() => emptySurveillanceForm())
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [emailBusy, setEmailBusy] = useState(false)

  const showForm = editId != null
  const editingId = editId && editId !== 'new' ? editId : null
  const handleFormOpenChange = useFormDialogOpenChange((open) => {
    if (!open) {
      hydratedEditRef.current = null
      setEdit(null)
    }
  })

  const requestRef = useRef(0)
  const [exporting, setExporting] = useState(false)
  const hydratedEditRef = useRef<string | null>(null)

  useEffect(() => {
    const id = window.setTimeout(() => {
      setSearch((prev) => {
        const next = searchInput.trim()
        if (prev !== next) setPage(1)
        return next
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [searchInput])

  useEffect(() => {
    const requestId = ++requestRef.current
    setListLoading(true)
    setListError(null)
    void (async () => {
      try {
        const result = await fetchSurveillancePage({ search, page, pageSize })
        if (requestId !== requestRef.current) return
        const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
        if (result.rows.length === 0 && result.total > 0 && page > lastPage) {
          setPage(lastPage)
          return
        }
        setRows(result.rows)
        setTotal(result.total)
      } catch (err) {
        if (requestId !== requestRef.current) return
        setListError(formatBisApiError(err))
        setRows([])
        setTotal(0)
      } finally {
        if (requestId === requestRef.current) setListLoading(false)
      }
    })()
  }, [search, page, pageSize, reloadKey])

  const reload = useCallback(() => setReloadKey((k) => k + 1), [])

  useEffect(() => {
    if (!editId) {
      hydratedEditRef.current = null
      return
    }
    if (hydratedEditRef.current === editId) return

    if (editId === 'new') {
      setForm(emptySurveillanceForm())
      setFormError(null)
      hydratedEditRef.current = 'new'
      return
    }

    const fromPage = rows.find((r) => r.id === editId)
    if (fromPage) {
      setForm(rowToSurveillanceForm(fromPage))
      setFormError(null)
      hydratedEditRef.current = editId
      return
    }

    if (!listLoading) setEdit(null)
  }, [editId, rows, listLoading, setEdit])

  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const canSave =
    !saving &&
    form.clientId.length > 0 &&
    form.isCodeId.length > 0 &&
    form.surveillanceDate.length > 0 &&
    form.allottedEmployeeName.trim().length > 0

  const openNew = () => {
    setForm(emptySurveillanceForm())
    setFormError(null)
    hydratedEditRef.current = 'new'
    setEdit('new')
  }

  const openEdit = (row: SurveillanceRow) => {
    setForm(rowToSurveillanceForm(row))
    setFormError(null)
    hydratedEditRef.current = row.id
    setEdit(row.id)
  }

  const handleSave = async () => {
    if (!canSave) return
    setSaving(true)
    setFormError(null)
    try {
      await saveSurveillance(form, editingId)
      hydratedEditRef.current = null
      setEdit(null)
      setMessage(editingId ? 'Saved changes.' : 'Saved new surveillance.')
      reload()
    } catch (err) {
      setFormError(formatBisApiError(err))
    } finally {
      setSaving(false)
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
      for (const r of rows) {
        if (checked) next.add(r.id)
        else next.delete(r.id)
      }
      return next
    })
  }

  const handleDeleteSelected = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    if (!(await confirm(`Delete ${ids.length} Surveillance Record(s)? This Cannot Be Undone.`, { title: 'Delete Surveillance Records', confirmLabel: 'Delete', destructive: true }))) return
    setMessage(null)
    try {
      await deleteSurveillance(ids)
      setSelectedIds(new Set())
      setMessage(`Deleted ${ids.length} record(s).`)
      reload()
    } catch (err) {
      setMessage(formatBisApiError(err))
    }
  }

  const handlePrintSurveillance = () => {
    if (selectedIds.size !== 1) {
      setMessage('Select exactly one surveillance record to print.')
      return
    }
    const id = [...selectedIds][0]
    const row = rows.find((r) => r.id === id)
    if (!row) {
      setMessage('Selected surveillance is not on this page. Open it or change page.')
      return
    }
    void (async () => {
      setMessage(null)
      setMessage(await printSurveillanceForm(row))
    })()
  }

  const handleEmailSurveillance = () => {
    if (selectedIds.size !== 1) {
      setMessage('Select exactly one surveillance record to email the client.')
      return
    }
    const id = [...selectedIds][0]
    const row = rows.find((r) => r.id === id)
    if (!row) {
      setMessage('Selected surveillance is not on this page. Open it or change page.')
      return
    }
    void (async () => {
      setEmailBusy(true)
      setMessage(null)
      try {
        setMessage(await emailSurveillanceFormToClient(row))
      } catch (err) {
        setMessage(formatBisApiError(err))
      } finally {
        setEmailBusy(false)
      }
    })()
  }

  const handleExport = async () => {
    if (exporting) return
    const tickedOnly = selectedIds.size > 0
    setExporting(true)
    setMessage('Preparing Export…')
    try {
      // Same search and filters as the list on screen, every page.
      const source = await collectExportRows({
        selectedIds,
        pageRows: rows,
        getId: (r) => r.id,
        fetchPage: (exportPage, exportPageSize) =>
          fetchSurveillancePage({ search, page: exportPage, pageSize: exportPageSize }),
        onProgress: (loaded, all) => setMessage(exportProgressNote(loaded, all)),
      })
      if (source.length === 0) {
        setMessage('Nothing to Export.')
        return
      }
      const date = (value: string | null | undefined) =>
        value ? (formatDateByPreference(value) ?? value) : ''
      downloadCsv(
        'bis_surveillance.csv',
        ['Client', 'CM/L Number', 'IS Code', 'Surveillance Date', 'Allotted Employee'],
        source.map((r) => ({
          Client: surveillanceClientName(r),
          'CM/L Number': formatCmL(r.cm_l_digits),
          'IS Code': surveillanceIsCodeLabel(r),
          'Surveillance Date': date(r.surveillance_date),
          'Allotted Employee': r.allotted_employee_name ?? '',
        })),
      )
      const note = exportDoneNote(source.length, tickedOnly)
      toast.success(note)
      setMessage(note)
    } catch (err) {
      setMessage(`Export Failed: ${formatBisApiError(err)}`)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className={limsPageShellClass}>
      {confirmDialog}
      <BisProjectsHeaderBar
        title="BIS Surveillances"
        search={searchInput}
        onSearchChange={setSearchInput}
        pageSize={pageSize}
        onPageSizeChange={(size) => {
          setPageSize(size)
          setPage(1)
        }}
        onNew={openNew}
        addLabel="Add Surveillance"
        searchPlaceholder="Search client, IS code, CM/L, employee…"
        searchAriaLabel="Search by client, IS code, CM/L number or allotted employee"
      />
      <SurveillanceTable
        rows={rows}
        loading={listLoading}
        error={listError}
        searchActive={search.length > 0}
        selectedIds={selectedIds}
        onToggle={toggleRow}
        onToggleAll={toggleAllOnPage}
        onEdit={openEdit}
        onRetry={reload}
      />
      <BisProjectsFooterBar
        message={message}
        loading={listLoading || saving}
        selectedCount={selectedIds.size}
        totalCount={total}
        page={Math.min(page, pageCount)}
        pageCount={pageCount}
        onDeleteSelected={() => void handleDeleteSelected()}
        onExport={() => void handleExport()}
        exportBusy={exporting}
        onPrintList={handlePrintSurveillance}
        printListLabel="Print Surveillance"
        onEmailClient={handleEmailSurveillance}
        emailClientLabel="Email Surveillance"
        printDocsBusy={emailBusy}
        onPrevPage={() => setPage((p) => Math.max(1, p - 1))}
        onNextPage={() => setPage((p) => Math.min(pageCount, p + 1))}
        jumpTo={jumpTo}
        onJumpToChange={setJumpTo}
        onJumpToGo={() => {
          const n = Number.parseInt(jumpTo, 10)
          if (Number.isFinite(n) && n >= 1 && n <= pageCount) setPage(n)
        }}
      />
      <SurveillanceForm
        open={showForm}
        onOpenChange={handleFormOpenChange}
        editing={editingId != null}
        form={form}
        onChange={setForm}
        canSave={canSave}
        saving={saving}
        errorMessage={formError}
        onSave={() => void handleSave()}
      />
    </div>
  )
}
