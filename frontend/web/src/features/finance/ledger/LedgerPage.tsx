import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Download, Search } from 'lucide-react'
import * as XLSX from 'xlsx'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { limsPanelClass } from '@/lib/limsThemeUi'
import { supabase } from '@/lib/supabaseClient'
import { BookChrome, BookListSkeleton } from '../books/BookChrome'
import { bookDate, bookMoney, latestEntriesNote } from '../books/bookFormat'
import { useAppDateFormat } from '@/lib/AppDateFormatProvider'
import { useAppCurrency } from '@/lib/AppCurrencyProvider'
import { listBankAccounts, listLedger, type BankAccountRow, type LedgerRow } from '../books/booksApi'
import { buildPartyStatement, fetchPartyLedger, type PartyLedger, type PartyLedgerSide } from './partyLedger'

const TABS = [
  { id: 'debtors', label: 'Debtors' },
  { id: 'creditors', label: 'Creditors' },
  { id: 'both', label: 'Both' },
  { id: 'cash', label: 'Cash' },
  { id: 'bank:unassigned', label: 'Unassigned Bank' },
  { id: 'tds_receivable', label: 'TDS Receivable' },
  { id: 'tds_payable', label: 'TDS Payable' },
  { id: 'other', label: 'Other Accounts' },
]

/** A ledger's entry list shows at most this many transactions (latest first). */
const LEDGER_ENTRY_LIMIT = 500

type LedgerEntry = {
  id: string
  receipt_number: string | null
  txn_date: string
  amount: number
  mode_of_payment: string | null
  payment_flow: string
  description: string | null
  bank_account_id: string | null
  client_name: string
  tds_amount: number
  tds_percent: number
  book: string
}

/** Tabs whose rows are parties: clicking one opens the party's full account. */
const PARTY_TABS: Record<string, PartyLedgerSide> = { debtors: 'sale', creditors: 'purchase', both: 'both' }
const SIDE_LABEL: Record<PartyLedgerSide, string> = { sale: 'Sale', purchase: 'Purchase', both: 'Sale + Purchase' }

/** A balance as the books write it: the amount with Dr or Cr. */
function drCr(balance: number): string {
  return `${bookMoney(Math.abs(balance))} ${balance < 0 ? 'Cr' : 'Dr'}`
}

export default function LedgerPage() {
  // Re-render when the date format or currency is changed in Company Settings.
  useAppDateFormat()
  useAppCurrency()
  const [tab, setTab] = useState('debtors')
  // The tab the rows on screen belong to; another tab means its request is still running.
  const [loadedTab, setLoadedTab] = useState<string | null>(null)
  const loading = loadedTab !== tab
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [bankAccounts, setBankAccounts] = useState<BankAccountRow[]>([])
  const [selectedLedger, setSelectedLedger] = useState<LedgerRow | null>(null)
  const [entries, setEntries] = useState<LedgerEntry[]>([])
  const [entriesLoading, setEntriesLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const shownRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) => `${row.party_name} ${row.detail}`.toLowerCase().includes(q))
  }, [rows, search])

  // A party's full account (statement), opened from a party row or with ?party=<id> (the invoice list's Ledger button).
  const [searchParams, setSearchParams] = useSearchParams()
  const partyId = (searchParams.get('party') ?? '').trim()
  const sideParam = searchParams.get('side')
  const partySide: PartyLedgerSide = sideParam === 'purchase' || sideParam === 'both' ? sideParam : 'sale'
  const [partyLedger, setPartyLedger] = useState<PartyLedger | null>(null)
  const [partyLoadedKey, setPartyLoadedKey] = useState<string | null>(null)
  const partyKey = partyId ? `${partyId}|${partySide}` : null
  const partyLoading = partyKey !== null && partyLoadedKey !== partyKey
  const [stmtFrom, setStmtFrom] = useState('')
  const [stmtTo, setStmtTo] = useState('')
  const [stmtSearch, setStmtSearch] = useState('')

  useEffect(() => {
    if (!partyId) return
    let cancelled = false
    const key = `${partyId}|${partySide}`
    void fetchPartyLedger(partyId, partySide)
      .then((next) => {
        if (!cancelled) setPartyLedger(next)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setPartyLedger(null)
        toast.error(err instanceof Error ? err.message : 'Party ledger could not be loaded')
      })
      .finally(() => {
        if (!cancelled) setPartyLoadedKey(key)
      })
    return () => {
      cancelled = true
    }
  }, [partyId, partySide])

  const setParty = (id: string | null, side?: PartyLedgerSide) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (id) {
          next.set('party', id)
          if (side && side !== 'sale') next.set('side', side)
          else next.delete('side')
        } else {
          next.delete('party')
          next.delete('side')
        }
        return next
      },
      { replace: true },
    )
    if (!id) {
      setStmtFrom('')
      setStmtTo('')
      setStmtSearch('')
    }
  }

  const statement = useMemo(
    () => (partyLedger && !partyLoading ? buildPartyStatement(partyLedger, stmtFrom, stmtTo) : null),
    [partyLedger, partyLoading, stmtFrom, stmtTo],
  )
  const statementLines = useMemo(() => {
    const q = stmtSearch.trim().toLowerCase()
    if (!statement) return []
    if (!q) return statement.lines
    return statement.lines.filter((line) => `${line.voucherNumber} ${line.voucherType} ${line.particulars}`.toLowerCase().includes(q))
  }, [statement, stmtSearch])

  const exportStatement = () => {
    if (!statement || !partyLedger) return
    const sheet = XLSX.utils.aoa_to_sheet([
      [partyLedger.partyName || 'Party', `${SIDE_LABEL[partySide]} Ledger`],
      [stmtFrom || stmtTo ? `${stmtFrom ? bookDate(stmtFrom) : 'Start'} to ${stmtTo ? bookDate(stmtTo) : 'Today'}` : 'All Dates'],
      [],
      ['Date', 'Voucher Type', 'Invoice / Voucher No.', 'Particulars', 'Debit', 'Credit', 'Balance', 'Dr / Cr'],
      ['', 'Opening Balance', '', '', '', '', Math.abs(statement.broughtForward), statement.broughtForward < 0 ? 'Cr' : 'Dr'],
      ...statement.lines.map((line) => [
        bookDate(line.date), line.voucherType, line.voucherNumber, line.particulars,
        line.debit || '', line.credit || '', Math.abs(line.balance), line.balance < 0 ? 'Cr' : 'Dr',
      ]),
      ['', 'Total', '', '', statement.totalDebit, statement.totalCredit, '', ''],
      ['', 'Closing Balance', '', '', '', '', Math.abs(statement.closing), statement.closing < 0 ? 'Cr' : 'Dr'],
    ])
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Ledger')
    XLSX.writeFile(book, `Ledger ${(partyLedger.partyName || 'Party').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.xlsx`)
  }

  useEffect(() => {
    void listBankAccounts().then(setBankAccounts).catch((err: unknown) => {
      setMessage(err instanceof Error ? err.message : 'Bank accounts could not be loaded')
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    void listLedger(tab)
      .then((next) => {
        if (cancelled) return
        setRows(next)
        setMessage(null)
      })
      .catch((err: unknown) => {
        if (!cancelled) setMessage(err instanceof Error ? err.message : 'Ledger could not be loaded')
      })
      .finally(() => {
        if (!cancelled) setLoadedTab(tab)
      })
    return () => {
      cancelled = true
    }
  }, [tab])

  const openLedger = (row: LedgerRow) => {
    // A party row opens the full account; a party that is not linked has no account to build.
    if (PARTY_TABS[tab] && row.party_id) {
      setParty(row.party_id, PARTY_TABS[tab])
      return
    }
    setSelectedLedger(row)
    setEntries([])
    setEntriesLoading(true)
    let query = supabase
      .from('finance_booked_transactions')
      .select('id, receipt_number, txn_date, amount, mode_of_payment, payment_flow, description, bank_account_id, tds_amount, tds_percent, tds_taxable_amount, extra, client:clients(company_name)')
      .order('txn_date', { ascending: false })
      .limit(LEDGER_ENTRY_LIMIT)
    if (tab === 'cash') query = query.eq('mode_of_payment', 'cash')
    else if (tab.startsWith('bank:')) {
      const bankId = tab.slice(5)
      query = bankId === 'unassigned'
        ? query.in('mode_of_payment', ['bank', 'neft_rtgs']).is('bank_account_id', null)
        : query.eq('bank_account_id', bankId)
    } else if (tab === 'tds_receivable' || tab === 'tds_payable' || tab === 'debtors' || tab === 'both' || tab === 'creditors') {
      // A "party not linked" row has no party id: its entries are the ones with no client.
      query = row.party_id ? query.eq('client_id', row.party_id) : query.is('client_id', null)
      query = query.eq('payment_flow', tab === 'creditors' || tab === 'tds_payable' ? 'out' : 'in')
    }
    void (async () => {
      try {
        const { data, error } = await query
        if (error) throw error
        setEntries((data ?? []).map((raw) => {
          const row = raw as Record<string, unknown>
          const client = row.client as { company_name?: string | null } | null
          const extra = row.extra as Record<string, unknown> | null
          return {
            id: String(row.id ?? ''),
            receipt_number: typeof row.receipt_number === 'string' ? row.receipt_number : null,
            txn_date: String(row.txn_date ?? '').slice(0, 10),
            amount: Number(row.amount) || 0,
            mode_of_payment: typeof row.mode_of_payment === 'string' ? row.mode_of_payment : null,
            payment_flow: String(row.payment_flow ?? ''),
            description: typeof row.description === 'string' ? row.description : null,
            bank_account_id: typeof row.bank_account_id === 'string' ? row.bank_account_id : null,
            client_name: client?.company_name ?? '',
            tds_amount: Number(row.tds_amount) || (Number(row.tds_taxable_amount ?? row.amount) * (Number(row.tds_percent) || 0) / 100),
            tds_percent: Number(row.tds_percent) || 0,
            book: String(extra?.book ?? ''),
          }
        }))
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Ledger entries could not be loaded')
      } finally {
        setEntriesLoading(false)
      }
    })()
  }

  return (
    <BookChrome title="Ledger" hint="Debtors follow sale outstanding. Creditors follow purchase outstanding. Other accounts stay empty until the chart of accounts is used.">
      <div className={`${limsPanelClass} space-y-3 p-3 sm:p-4`}>
        <div className="flex flex-wrap gap-2">
          {TABS.map((item) => (
            <Button
              key={item.id}
              type="button"
              variant={tab === item.id ? 'default' : 'outline'}
              className="min-h-10"
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </Button>
          ))}
          {bankAccounts.map((account) => (
            <Button key={account.id} type="button" variant={tab === `bank:${account.id}` ? 'default' : 'outline'} className="min-h-10" onClick={() => setTab(`bank:${account.id}`)}>
              {account.account_name}
            </Button>
          ))}
        </div>
        <div className="relative max-w-md">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
          <Input
            type="search"
            aria-label="Search Ledger"
            placeholder="Search Party or Account"
            className="min-h-10 rounded-none pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {message ? <p className="text-sm text-red-700">{message}</p> : null}
        {loading ? (
          <BookListSkeleton />
        ) : rows.length === 0 ? (
          <p className="text-sm text-stone-600">No Ledger Rows for This Tab.</p>
        ) : shownRows.length === 0 ? (
          <p className="text-sm text-stone-600">No Ledger Matches "{search.trim()}" in This Tab.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="auto-cards list-cards w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-stone-300 text-left">
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Detail</th>
                  <th className="py-2 pr-3 text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {shownRows.map((row) => (
                  <tr key={`${row.party_id}-${row.party_name}-${row.balance_side}`} className="border-b border-stone-200">
                    <td className="py-2 pr-3"><button type="button" className="font-medium underline decoration-stone-400 underline-offset-2" onClick={() => openLedger(row)}>{row.party_name || row.party_id || 'Unnamed party'}</button></td>
                    <td className="py-2 pr-3">{row.detail}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{bookMoney(row.balance)} {row.balance_side}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Dialog open={partyId !== ''} onOpenChange={(open) => { if (!open) setParty(null) }}>
        <DialogContent className="max-h-[90dvh] w-[96vw] max-w-5xl overflow-y-auto rounded-none sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{partyLoading ? 'Ledger' : `${partyLedger?.partyName || 'Party'}: ${SIDE_LABEL[partySide]} Ledger`}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="ledger-from">From</Label>
              <Input id="ledger-from" type="date" className="min-h-10 rounded-none" value={stmtFrom} onChange={(e) => setStmtFrom(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="ledger-to">To</Label>
              <Input id="ledger-to" type="date" className="min-h-10 rounded-none" value={stmtTo} onChange={(e) => setStmtTo(e.target.value)} />
            </div>
            <div className="relative min-w-[200px] flex-1">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
              <Input type="search" aria-label="Search Entries" placeholder="Search Invoice or Voucher No." className="min-h-10 rounded-none pl-9" value={stmtSearch} onChange={(e) => setStmtSearch(e.target.value)} />
            </div>
            <div className="flex gap-1">
              {(['sale', 'purchase', 'both'] as PartyLedgerSide[]).map((side) => (
                <Button key={side} type="button" variant={partySide === side ? 'default' : 'outline'} className="min-h-10" onClick={() => setParty(partyId, side)}>
                  {SIDE_LABEL[side]}
                </Button>
              ))}
            </div>
            <Button type="button" variant="outline" className="min-h-10" disabled={!statement} onClick={exportStatement}><Download size={15} /> Excel</Button>
          </div>
          {partyLoading ? <BookListSkeleton /> : null}
          {statement ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                  <thead>
                    <tr className="border-b border-stone-300 text-left">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Voucher Type</th>
                      <th className="py-2 pr-3">Invoice / Voucher No.</th>
                      <th className="py-2 pr-3">Particulars</th>
                      <th className="py-2 pr-3 text-right">Debit</th>
                      <th className="py-2 pr-3 text-right">Credit</th>
                      <th className="py-2 pr-3 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-stone-200 bg-stone-50 font-medium">
                      <td className="py-2 pr-3">{stmtFrom ? bookDate(stmtFrom) : ''}</td>
                      <td className="py-2 pr-3" colSpan={5}>Opening Balance</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{drCr(statement.broughtForward)}</td>
                    </tr>
                    {statementLines.map((line) => (
                      <tr key={`${line.voucherType}-${line.id}`} className="border-b border-stone-200">
                        <td className="py-2 pr-3 whitespace-nowrap">{bookDate(line.date)}</td>
                        <td className="py-2 pr-3">{line.voucherType}</td>
                        <td className="py-2 pr-3">
                          <button type="button" className="underline decoration-stone-400 underline-offset-2" title="Open This Document" onClick={() => navigate(`${line.route}?edit=${encodeURIComponent(line.id)}`)}>
                            {line.voucherNumber || '—'}
                          </button>
                        </td>
                        <td className="py-2 pr-3">{line.particulars}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{line.debit ? bookMoney(line.debit) : ''}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{line.credit ? bookMoney(line.credit) : ''}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{drCr(line.balance)}</td>
                      </tr>
                    ))}
                    {!statementLines.length ? (
                      <tr className="border-b border-stone-200"><td className="py-3 pr-3 text-stone-600" colSpan={7}>{stmtSearch.trim() ? 'No Entry Matches This Search.' : 'No Entries in This Period.'}</td></tr>
                    ) : null}
                  </tbody>
                  <tfoot>
                    <tr className="border-b border-stone-300 font-medium">
                      <td className="py-2 pr-3" colSpan={4}>Total</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{bookMoney(statement.totalDebit)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{bookMoney(statement.totalCredit)}</td>
                      <td className="py-2 pr-3" />
                    </tr>
                    <tr className="bg-stone-50 font-semibold">
                      <td className="py-2 pr-3" colSpan={6}>Closing Balance</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{drCr(statement.closing)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="text-xs text-stone-600">Balance is the running balance after each entry. Draft and cancelled documents are not counted. Totals and Closing Balance are for the whole period, not only the searched rows.</p>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={selectedLedger != null} onOpenChange={(open) => { if (!open) setSelectedLedger(null) }}>
        <DialogContent className="max-h-[85dvh] max-w-4xl overflow-y-auto rounded-none">
          <DialogHeader><DialogTitle>{selectedLedger?.party_name || 'Ledger'} entries</DialogTitle></DialogHeader>
          {entriesLoading ? <BookListSkeleton /> : null}
          {!entriesLoading && !entries.length ? <p className="text-sm text-stone-600">No Transaction Entries for This Ledger.</p> : null}
          {entries.length ? <div className="overflow-x-auto"><table className="auto-cards list-cards w-full min-w-[680px] text-sm"><thead><tr className="border-b border-stone-300 text-left"><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Voucher</th><th className="py-2 pr-3">Party / Detail</th><th className="py-2 pr-3 text-right">Amount</th><th className="py-2 pr-3 text-right">TDS</th><th className="py-2 pr-3">Action</th></tr></thead><tbody>{entries.map((entry) => <tr key={entry.id} className="border-b border-stone-200"><td className="py-2 pr-3">{bookDate(entry.txn_date)}</td><td className="py-2 pr-3">{entry.receipt_number || '—'}</td><td className="py-2 pr-3">{entry.client_name || entry.description || entry.mode_of_payment || '—'}</td><td className="py-2 pr-3 text-right tabular-nums">{bookMoney(entry.amount)} {entry.payment_flow === 'out' ? 'Cr' : 'Dr'}</td><td className="py-2 pr-3 text-right tabular-nums">{bookMoney(entry.tds_amount)}</td><td className="py-2 pr-3"><Button type="button" variant="outline" size="sm" onClick={() => {
            const route = entry.payment_flow !== 'out' ? '/finance/sale/payment-receipt' : entry.book === 'refund' ? '/finance/sale/refund' : '/finance/purchase/payment'
            navigate(`${route}?edit=${encodeURIComponent(entry.id)}`)
          }}>Edit</Button></td></tr>)}</tbody></table></div> : null}
          {!entriesLoading && latestEntriesNote(entries.length, LEDGER_ENTRY_LIMIT) ? <p className="text-xs text-stone-600">{latestEntriesNote(entries.length, LEDGER_ENTRY_LIMIT)}</p> : null}
          <p className="text-xs text-stone-600">Edit opens the receipt/payment form, where module permissions apply. Changes are recorded in the finance audit log.</p>
        </DialogContent>
      </Dialog>
    </BookChrome>
  )
}
