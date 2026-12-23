import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useConfirmDialog } from '@/components/ui/useConfirmDialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { limsPanelClass } from '@/lib/limsThemeUi'
import { BookChrome, BookListSkeleton } from '../books/BookChrome'
import { bookDate, latestEntriesNote } from '../books/bookFormat'
import {
  JOURNAL_LIST_LIMIT,
  deleteJournal,
  listAccounts,
  listJournals,
  previewJournalNumber,
  releaseJournalNumber,
  saveJournal,
  settleJournalNumber,
  type AccountRow,
  type JournalRow,
  type NumberPreview,
} from '../books/booksApi'
import { formatSaleApiError } from '../sale/shared/saleDocumentsApi'
import { isPreviewNumber } from '../sale/shared/documentSeriesApi'
import { useSeriesNumberForDate } from '../sale/shared/useSeriesNumber'
import { todayLocalIso } from '@/lib/localDate'
import { useAppDateFormat } from '@/lib/AppDateFormatProvider'

export default function JournalPage() {
  // Re-render when the date format is changed in Company Settings.
  useAppDateFormat()
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [loading, setLoading] = useState(true)
  const [rows, setRows] = useState<JournalRow[]>([])
  const [open, setOpen] = useState(false)
  const [number, setNumber] = useState('')
  const [date, setDate] = useState(() => todayLocalIso())
  const [name, setName] = useState('')
  const [debitAccount, setDebitAccount] = useState('')
  const [creditAccount, setCreditAccount] = useState('')
  const [amount, setAmount] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  /** The number shown on a new form while it is only a preview; it is taken from the series on save. */
  const shownNumber = useRef<NumberPreview | null>(null)
  const replaceNumber = useCallback(
    (from: string, to: string) => setNumber((prev) => (prev.trim() === from ? to : prev)),
    [],
  )
  useSeriesNumberForDate({ kind: 'journal', date, enabled: open, shownRef: shownNumber, replace: replaceNumber })
  const [confirm, confirmDialog] = useConfirmDialog()

  const load = () => {
    void Promise.all([listAccounts(), listJournals()])
      .then(([nextAccounts, journals]) => {
        setAccounts(nextAccounts)
        setRows(journals)
      })
      .catch((err: unknown) => setMessage(formatSaleApiError(err)))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    load()
  }, [])

  const start = () => {
    setName('')
    setAmount('')
    setDate(todayLocalIso())
    setDebitAccount(accounts[0]?.id ?? '')
    setCreditAccount(accounts[1]?.id ?? accounts[0]?.id ?? '')
    setOpen(true)
    shownNumber.current = null
    setNumber('')
    void previewJournalNumber(todayLocalIso())
      .then((next) => {
        shownNumber.current = next
        setNumber(next.number)
      })
      .catch((err: unknown) => setMessage(formatSaleApiError(err)))
  }

  const remove = (row: JournalRow) => {
    void confirm(`Delete Journal ${row.journal_number}?`, {
      title: 'Delete Journal',
      confirmLabel: 'Delete',
      destructive: true,
    }).then((ok) => {
      if (!ok) return
      void deleteJournal(row)
        .then(() => {
          setMessage('Journal deleted.')
          load()
        })
        .catch((err: unknown) => setMessage(formatSaleApiError(err)))
    })
  }

  const save = () => {
    if (saving) return
    // Accept Indian grouping ("1,25,000").
    const value = Number(amount.replace(/[,\s₹]/g, ''))
    if (!number.trim()) {
      setMessage('Enter a journal number.')
      return
    }
    if (!debitAccount || !creditAccount || debitAccount === creditAccount || !amount.trim() || !Number.isFinite(value) || value <= 0) {
      setMessage('Choose two different accounts and enter an amount.')
      return
    }
    setSaving(true)
    void (async () => {
      // The number is taken from the series only now; a number typed by hand stays as typed.
      const shown = shownNumber.current
      const fromSeries = isPreviewNumber(number, shown)
      const finalNumber = await settleJournalNumber(number, shown, date)
      shownNumber.current = null
      setNumber(finalNumber)
      try {
        await saveJournal({
          number: finalNumber,
          date,
          name,
          lines: [
            { account_id: debitAccount, debit: value, credit: 0 },
            { account_id: creditAccount, debit: 0, credit: value },
          ],
        })
      } catch (err) {
        if (fromSeries) {
          // Nothing was saved under this number: it goes back, so a failed save leaves no gap.
          await releaseJournalNumber(finalNumber)
          shownNumber.current = { number: finalNumber, preview: true }
        }
        throw err
      }
    })()
      .then(() => {
        setOpen(false)
        setMessage('Journal saved. Debit and credit balance.')
        load()
      })
      .catch((err: unknown) => setMessage(formatSaleApiError(err)))
      .finally(() => setSaving(false))
  }

  return (
    <BookChrome title="Manual Journal" hint="A journal is saved only when debit equals credit. It is for adjustments.">
      {confirmDialog}
      <div className={`${limsPanelClass} space-y-3 p-3 sm:p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" className="min-h-10" onClick={start}>Add New Journal</Button>
          {message ? <p className="text-sm text-stone-700">{message}</p> : null}
        </div>
        {loading ? <BookListSkeleton /> : rows.length === 0 ? <p className="text-sm text-stone-600">No Journals Added Yet.</p> : (
          <ul className="space-y-1 text-sm">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{row.journal_number} · {bookDate(row.journal_date)} · {row.journal_name || 'Adjustment'}</span>
                <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => remove(row)}>Delete</Button>
              </li>
            ))}
          </ul>
        )}
        {!loading && latestEntriesNote(rows.length, JOURNAL_LIST_LIMIT) ? (
          <p className="text-xs text-stone-600">{latestEntriesNote(rows.length, JOURNAL_LIST_LIMIT)}</p>
        ) : null}
        {open ? (
          <div className="grid grid-cols-1 gap-3 border border-stone-300 p-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="journal-number">Journal Number</Label>
              <Input id="journal-number" className="min-h-10" value={number} onChange={(e) => setNumber(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="journal-date">Date</Label>
              <Input id="journal-date" className="min-h-10" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="journal-name">Journal Name</Label>
              <Input id="journal-name" className="min-h-10" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Debit Account</Label>
              <Select value={debitAccount || 'none'} onValueChange={(value) => setDebitAccount(value === 'none' ? '' : value)}>
                <SelectTrigger className="min-h-10"><SelectValue placeholder="Select an Account" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select an Account</SelectItem>
                  {accounts.map((row) => <SelectItem key={row.id} value={row.id}>{row.account_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Credit Account</Label>
              <Select value={creditAccount || 'none'} onValueChange={(value) => setCreditAccount(value === 'none' ? '' : value)}>
                <SelectTrigger className="min-h-10"><SelectValue placeholder="Select an Account" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select an Account</SelectItem>
                  {accounts.map((row) => <SelectItem key={row.id} value={row.id}>{row.account_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="journal-amount">Amount</Label>
              <Input id="journal-amount" className="min-h-10" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="flex items-end gap-2">
              <Button type="button" className="min-h-10" disabled={saving} onClick={save}>Save Journal</Button>
              <Button type="button" variant="outline" className="min-h-10" onClick={() => setOpen(false)}>Close</Button>
            </div>
          </div>
        ) : null}
      </div>
    </BookChrome>
  )
}
