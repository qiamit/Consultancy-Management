import { useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { bookMoney } from '../books/bookFormat'
import { formatSaleApiError } from '../sale/shared/saleDocumentsApi'
import { buildGstr1, buildGstr3b, buildGstr9, downloadGstReturn, type GstReturnFile, type GstReturnKind } from './gstReturns'

const TITLE: Record<GstReturnKind, string> = { gstr1: 'GSTR-1', gstr3b: 'GSTR-3B', gstr9: 'GSTR-9' }

/** The month before this one: the return that is normally being prepared. */
function lastMonth(): string {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** Start year of the financial year that today falls in (April to March). */
function currentFyStart(): number {
  const d = new Date()
  return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1
}

/** GSTR-1 and GSTR-3B for a month, GSTR-9 for a financial year: prepared from the books and downloaded as JSON. */
export function GstReturnsPanel({ kind }: { kind: GstReturnKind }) {
  const annual = kind === 'gstr9'
  const [month, setMonth] = useState(lastMonth)
  const [fyStart, setFyStart] = useState(currentFyStart)
  const period = annual ? String(fyStart) : month
  const [file, setFile] = useState<{ key: string; file: GstReturnFile } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const key = `${kind}|${period}`
  const ready = file?.key === key ? file.file : null
  const fyChoices = Array.from({ length: 6 }, (_, i) => currentFyStart() - i)

  const prepare = async () => {
    if (!annual && !/^\d{4}-\d{2}$/.test(month)) {
      setError('Choose a month.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const built = kind === 'gstr1' ? await buildGstr1(month) : kind === 'gstr3b' ? await buildGstr3b(month) : await buildGstr9(fyStart)
      setFile({ key, file: built })
    } catch (err) {
      setError(`${TITLE[kind]} could not be prepared: ${formatSaleApiError(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {annual ? (
          <div className="space-y-2">
            <Label htmlFor="gst-return-fy">Financial Year</Label>
            <select
              id="gst-return-fy"
              className="min-h-10 rounded-none border border-stone-400 bg-transparent px-3 text-sm"
              value={fyStart}
              onChange={(e) => setFyStart(Number(e.target.value))}
            >
              {fyChoices.map((y) => (
                <option key={y} value={y}>{y}-{String(y + 1).slice(2)}</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="gst-return-month">Month</Label>
            <Input id="gst-return-month" className="min-h-10" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </div>
        )}
        <Button type="button" className="min-h-10" disabled={busy} onClick={() => void prepare()}>
          {busy ? 'Preparing…' : `Prepare ${TITLE[kind]}`}
        </Button>
        <Button type="button" variant="outline" className="min-h-10" disabled={!ready} onClick={() => ready && downloadGstReturn(ready)}>
          <Download size={15} /> Download JSON
        </Button>
      </div>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {ready ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-7">
            {ready.summary.map((cell) => (
              <div key={cell.label} className="border border-stone-300 p-2">
                <p className="text-xs text-stone-600">{cell.label}</p>
                <p className="text-sm font-semibold tabular-nums">{cell.money ? bookMoney(cell.value) : cell.value}</p>
              </div>
            ))}
          </div>
          <div>
            <p className="text-sm font-medium">Check Before Filing</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-stone-700">
              {ready.checks.map((note) => <li key={note}>{note}</li>)}
            </ul>
          </div>
          <p className="text-xs text-stone-600">File: {ready.filename}. Draft and cancelled documents are not counted.</p>
        </>
      ) : (
        <p className="text-sm text-stone-600">
          {annual
            ? 'Choose the financial year and press Prepare. The file has the year\'s outward supplies, input tax credit and HSN summary.'
            : 'Choose the month and press Prepare. The figures come from the booked invoices, credit notes, debit notes and purchase bills of that month.'}
        </p>
      )}
      <p className="text-xs text-stone-600">Prepared from the books as a working file. Have your tax professional confirm it before it is filed on the GST portal.</p>
    </div>
  )
}
