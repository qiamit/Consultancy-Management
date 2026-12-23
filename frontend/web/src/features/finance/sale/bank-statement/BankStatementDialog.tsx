import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { sheetCells } from '@/lib/sheetCells'
import { BisFormDialog } from '@/features/bis/shared/BisFormDialog'
import { bookDate, bookMoney } from '../../books/bookFormat'
import { formatSaleApiError } from '../shared/saleDocumentsApi'
import { compareStatement, readBankStatement, type AppReceipt, type BankStatement, type ComparedCredit } from './bankStatement'
import { fetchOpenInvoices, fetchReceiptsAround } from './bankStatementApi'

const TABLE = 'auto-cards w-full border-collapse text-sm [&_td]:border [&_td]:border-stone-300 [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-stone-300 [&_th]:bg-stone-800 [&_th]:px-2 [&_th]:py-2 [&_th]:text-xs [&_th]:text-amber-200'
const sum = (rows: Array<{ amount: number }>) => bookMoney(rows.reduce((total, r) => total + r.amount, 0))

/**
 * Bank statement against the payment receipts: which payments the app does not have. The page keeps the statement
 * while a receipt is being entered, so the list comes back with that payment found.
 */
export function BankStatementDialog({
  statement,
  onStatement,
  onOpenChange,
  onAdd,
}: {
  statement: BankStatement | null
  onStatement: (statement: BankStatement) => void
  onOpenChange: (open: boolean) => void
  onAdd: (credit: ComparedCredit) => void
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [all, setAll] = useState(false)

  const query = useQuery({
    queryKey: ['bank-statement', statement?.from, statement?.to],
    queryFn: async () => {
      const [receipts, invoices] = await Promise.all([fetchReceiptsAround(statement!.from, statement!.to), fetchOpenInvoices()])
      return { receipts, invoices }
    },
    enabled: Boolean(statement?.from),
    staleTime: 0,
    gcTime: 0,
  })
  const compared = useMemo(
    () => (statement && query.data ? compareStatement(statement, query.data.receipts, query.data.invoices) : null),
    [statement, query.data],
  )
  const missing = compared?.credits.filter((c) => !c.receipts.length) ?? []
  const shown = all ? (compared?.credits ?? []) : missing

  const read = async (file: File) => {
    setError(null)
    setReading(true)
    try {
      const next = readBankStatement(await sheetCells(file))
      if (!next) setError('No Heading Row With a Date and a Credit Column Was Found in This File.')
      else if (!next.credits.length) setError('No Money Received Was Found in This File.')
      else onStatement(next)
    } catch (err) {
      setError(formatSaleApiError(err))
    } finally {
      setReading(false)
    }
  }

  return (
    <BisFormDialog
      open
      onOpenChange={onOpenChange}
      title="Bank Statement"
      saveLabel={statement ? 'Open Another File' : 'Open File'}
      canSave
      saving={reading}
      errorMessage={error ?? (query.error ? formatSaleApiError(query.error) : null)}
      onSave={() => fileRef.current?.click()}
    >
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,.xls,.csv,.txt"
        className="hidden"
        aria-label="Bank Statement File"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void read(file)
        }}
      />
      {!statement ? (
        <p className="col-span-12 text-sm text-foreground">
          Download the Statement From the Bank as Excel or CSV and Open It Here. The App Shows Which Payments Have No Receipt. The File Is Not Stored.
        </p>
      ) : !compared ? (
        <p className="col-span-12 text-sm text-muted-foreground" role="status">{query.error ? 'The Receipts Could Not Be Loaded.' : 'Comparing…'}</p>
      ) : (
        <>
          <div className="col-span-12 flex flex-wrap items-center justify-between gap-2 text-sm">
            <p role="status">
              {bookDate(statement.from)} to {bookDate(statement.to)} · <span className="font-semibold">Without Receipt: {missing.length} ({sum(missing)})</span> · Received: {compared.credits.length} ({sum(compared.credits)}) · Paid Out, Not Compared: {statement.debits}
            </p>
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-4 accent-amber-700" checked={all} onChange={(e) => setAll(e.target.checked)} />
              Show All Payments
            </label>
          </div>
          {statement.unread.length ? (
            <p className="col-span-12 break-words text-xs text-red-700">Lines Not Read: {statement.unread.length}. {statement.unread.slice(0, 3).join(' / ')}</p>
          ) : null}
          <div className="col-span-12 overflow-x-auto">
            {shown.length ? (
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="text-left">Bank Details</th>
                    <th>Amount</th>
                    <th className="text-left">In the App</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => (
                    <tr key={c.key} className="odd:bg-white even:bg-[#faf7f1]">
                      <td className="whitespace-nowrap text-center tabular-nums">{bookDate(c.date)}</td>
                      <td className="break-words">{c.details || '—'}</td>
                      <td className="whitespace-nowrap text-right font-medium tabular-nums">{bookMoney(c.amount)}</td>
                      <td><Found credit={c} /></td>
                      <td className="text-center">
                        {c.receipts.length ? '—' : (
                          <Button type="button" size="sm" variant="ghost" className="h-10 gap-1.5 text-amber-800" aria-label={`Add Receipt of ${bookMoney(c.amount)}, ${bookDate(c.date)}`} onClick={() => onAdd(c)}>
                            <Plus className="h-4 w-4" aria-hidden="true" /> Receipt
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="border border-stone-300 bg-white p-4 text-sm">Every Payment of This Statement Has a Receipt.</p>
            )}
          </div>
          {compared.notInBank.length ? <NotInBank receipts={compared.notInBank} /> : null}
        </>
      )}
    </BisFormDialog>
  )
}

const receiptName = (r: AppReceipt) => [r.number, r.client, bookDate(r.date)].filter(Boolean).join(', ')

function Found({ credit }: { credit: ComparedCredit }) {
  if (credit.receipts.length) return <>{credit.receipts.map(receiptName).join(' + ')}</>
  const s = credit.suggestion
  return (
    <>
      {s ? (
        <span className="block">
          Perhaps {s.client}{s.invoice ? `, ${s.invoice}` : ''}{s.tdsPercent ? `, ${bookMoney(s.gross)} With ${s.tdsPercent}% TDS` : ''}
        </span>
      ) : null}
      {credit.similar ? <span className="block text-red-700">Same Amount in the App: {receiptName(credit.similar)}</span> : null}
      {!s && !credit.similar ? <span className="text-muted-foreground">Not Found</span> : null}
    </>
  )
}

function NotInBank({ receipts }: { receipts: AppReceipt[] }) {
  return (
    <section className="col-span-12 space-y-2">
      <h3 className="text-sm font-semibold text-foreground">Receipts in the App That Are Not in This Statement: {receipts.length}</h3>
      <div className="overflow-x-auto">
        <table className={TABLE}>
          <thead>
            <tr>
              <th>Date</th>
              <th>Receipt No.</th>
              <th className="text-left">Client</th>
              <th>Expected in the Bank</th>
            </tr>
          </thead>
          <tbody>
            {receipts.map((r) => (
              <tr key={r.id} className="odd:bg-white even:bg-[#faf7f1]">
                <td className="whitespace-nowrap text-center tabular-nums">{bookDate(r.date)}</td>
                <td className="text-center">{r.number || '—'}</td>
                <td>{r.client || '—'}</td>
                <td className="whitespace-nowrap text-right tabular-nums">{bookMoney(r.amount - r.tds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
