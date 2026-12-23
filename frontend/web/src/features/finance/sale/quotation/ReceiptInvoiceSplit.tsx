import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getCurrencySymbol } from '@/lib/appCurrency'
import { listReceiptAllocations, type InvoiceBalance } from '@/features/finance/sale/shared/invoiceBalanceApi'
import { formatMoney, parseMoney, type QuotationForm } from './types'

type Allocations = QuotationForm['allocations']

const round2 = (n: number) => Math.round(n * 100) / 100

/** Puts the receipt on the invoices one after the other, each up to what is due; the rest stays on account. */
function fillInvoices(rows: Array<{ invoice: string; due: number }>, gross: number): Allocations {
  let left = round2(Math.max(0, gross))
  return rows.map(({ invoice, due }) => {
    const amount = round2(Math.min(left, Math.max(0, due)))
    left = round2(left - amount)
    return { invoice, amount: amount > 0 ? String(amount) : '' }
  })
}

/**
 * One receipt over several invoices: an amount against each open invoice of the client. `invoices` comes latest
 * first, as the database lists them; on screen the oldest is first, because it is settled first.
 */
export function ReceiptInvoiceSplit({
  invoices,
  allocations,
  gross,
  receiptId,
  onChange,
}: {
  invoices: InvoiceBalance[]
  allocations: Allocations
  gross: number
  /** The saved receipt being edited: what it already put on an invoice is due again while it is changed. */
  receiptId: string | null
  onChange: (next: Allocations) => void
}) {
  const [saved, setSaved] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!receiptId) return
    let cancelled = false
    void listReceiptAllocations(receiptId)
      .then((rows) => {
        if (!cancelled) setSaved(Object.fromEntries(rows.map((row) => [row.invoice, row.amount])))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [receiptId])

  const typed = useMemo(() => new Map(allocations.map((row) => [row.invoice, row.amount])), [allocations])
  const rows = useMemo(() => {
    const known = invoices
      .map((row) => ({ invoice: row.invoice_number, due: round2(row.outstanding + (saved[row.invoice_number] ?? 0)) }))
      .filter((row) => row.due > 0.009 || parseMoney(typed.get(row.invoice) ?? '') > 0)
      .reverse()
    const listed = new Set(known.map((row) => row.invoice))
    const others = allocations.filter((row) => !listed.has(row.invoice)).map((row) => ({ invoice: row.invoice, due: null }))
    return [...known, ...others]
  }, [allocations, invoices, saved, typed])

  const total = round2(rows.reduce((sum, row) => sum + parseMoney(typed.get(row.invoice) ?? ''), 0))
  const left = round2(gross - total)
  const money = (n: number) => `${getCurrencySymbol()} ${formatMoney(n)}`
  const setAmount = (invoice: string, amount: string) =>
    onChange(rows.map((row) => ({ invoice: row.invoice, amount: row.invoice === invoice ? amount : (typed.get(row.invoice) ?? '') })))

  return (
    <div className="max-w-xl space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full border border-stone-300 bg-white text-sm">
          <thead className="bg-stone-100 text-left text-[11px] font-bold uppercase tracking-wide text-stone-700">
            <tr>
              <th className="px-2 py-1.5">Tax Invoice</th>
              <th className="px-2 py-1.5 text-right">Due</th>
              <th className="px-2 py-1.5 text-right">Amount on This Invoice</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const amount = typed.get(row.invoice) ?? ''
              const over = row.due != null && parseMoney(amount) > row.due + 0.009
              return (
                <tr key={row.invoice} className="border-t border-stone-200">
                  <td className="whitespace-nowrap px-2 py-1.5 font-semibold">{row.invoice}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">{row.due == null ? '—' : money(row.due)}</td>
                  <td className="px-2 py-1.5 text-right">
                    <Input
                      aria-label={`Amount on ${row.invoice}`}
                      className="ml-auto h-9 w-32 rounded-none text-right tabular-nums"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={amount}
                      onChange={(event) => setAmount(row.invoice, event.target.value)}
                    />
                    {over ? <p className="mt-0.5 text-xs text-amber-800">More than is due</p> : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className={left < -0.009 ? 'font-semibold text-red-700' : 'text-stone-700'} role="status">
          {left < -0.009
            ? `${money(total)} is on invoices, which is ${money(-left)} more than the Gross Amount.`
            : `${money(total)} on invoices, ${money(left)} on account.`}
        </p>
        <Button
          type="button"
          variant="outline"
          className="h-9 rounded-none"
          disabled={gross <= 0}
          onClick={() => onChange(fillInvoices(rows.map((row) => ({ invoice: row.invoice, due: row.due ?? 0 })), gross))}
        >
          Fill Oldest First
        </Button>
      </div>
    </div>
  )
}
