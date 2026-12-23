import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { formatBisApiError } from '../projects/bisProjectsApi'
import { formatCmL, formatDisplayDate } from '../projects/types'
import { BisFormDialog } from '../shared/BisFormDialog'
import {
  cellsOfFile,
  cellsOfText,
  checkValidityList,
  readValidityList,
  rowsOfTheApp,
  type ValidityListResult,
  type ValidityListRow,
  type ValidityListStatus,
} from './yearlyRenewalApi'

const STATUS: Record<ValidityListStatus, { label: string; className: string }> = {
  change: { label: 'New Date', className: 'text-emerald-700' },
  earlier: { label: 'Earlier Than in the App', className: 'text-red-700' },
  same: { label: 'Already the Same', className: 'text-stone-500' },
  not_found: { label: 'CM/L Not in the App', className: 'text-red-700' },
  no_date: { label: 'No Date', className: 'text-red-700' },
  repeated: { label: 'Twice With Different Dates', className: 'text-red-700' },
  missing: { label: 'Not in the List', className: 'text-red-700' },
}
const ORDER: ValidityListStatus[] = ['earlier', 'repeated', 'missing', 'not_found', 'no_date', 'change', 'same']

/** New validity dates for many licences from a list, also Manak's list of all licences: paste or file, check, then save. */
export function ValidityListDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  return open ? <ListForm onOpenChange={onOpenChange} onSaved={onSaved} /> : null
}

function ListForm({ onOpenChange, onSaved }: { onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const [text, setText] = useState('')
  const [rows, setRows] = useState<ValidityListRow[]>([])
  const [unread, setUnread] = useState<string[]>([])
  const [results, setResults] = useState<ValidityListResult[] | null>(null)
  const [withEarlier, setWithEarlier] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const check = async (load: () => Promise<string[][]> | string[][]) => {
    setBusy(true)
    setError(null)
    try {
      const read = readValidityList(await load())
      setUnread(read.unread)
      if (!read.rows.length) {
        setError('No CM/L Number With a Validity Date Was Found in This List.')
        return
      }
      const own = await rowsOfTheApp(read.rows)
      setRows(own.rows)
      setResults([...(own.rows.length ? await checkValidityList(own.rows) : []), ...own.missing])
    } catch (err) {
      setError(formatBisApiError(err))
    } finally {
      setBusy(false)
    }
  }

  const count = (status: ValidityListStatus) => results?.filter((r) => r.status === status).length ?? 0
  const toSave = count('change') + (withEarlier ? count('earlier') : 0)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await checkValidityList(rows, { apply: true, earlier: withEarlier })
      toast.success(`Validity Saved for ${toSave} ${toSave === 1 ? 'Licence' : 'Licences'}.`)
      onSaved()
      onOpenChange(false)
    } catch (err) {
      setError(formatBisApiError(err))
    } finally {
      setBusy(false)
    }
  }

  // Operative is the rule; any other status on Manak is worth a look.
  const manak = new Map(rows.filter((r) => r.manak && !/^operative$/i.test(r.manak)).map((r) => [r.cm_l, r.manak]))
  const sorted = [...(results ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))

  return (
    <BisFormDialog
      open
      onOpenChange={(open) => !busy && onOpenChange(open)}
      title="Validity List"
      saveLabel={results ? `Save ${toSave}` : 'Check List'}
      canSave={results ? toSave > 0 : Boolean(text.trim())}
      saving={busy}
      errorMessage={error}
      onSave={() => void (results ? save() : check(() => cellsOfText(text)))}
      footerExtra={results ? (
        <Button type="button" variant="outline" className="rounded-none border-stone-500" disabled={busy} onClick={() => { setResults(null); setWithEarlier(false) }}>
          Another List
        </Button>
      ) : undefined}
    >
      {!results ? (
        <>
          <div className="col-span-12 space-y-2">
            <Label htmlFor="validity-list">CM/L Number and Validity Date, One Licence per Line</Label>
            <Textarea
              id="validity-list"
              className="min-h-56 font-mono"
              placeholder={'8400112233\t14/03/2031\n8400112244\t30/06/2030'}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="col-span-12">
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.txt"
              className="hidden"
              aria-label="Validity List File"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void check(() => cellsOfFile(file))
              }}
            />
            <Button type="button" variant="outline" className="h-10 rounded-none border-stone-500" disabled={busy} onClick={() => fileRef.current?.click()}>
              <FileUp className="mr-2 h-4 w-4" aria-hidden="true" /> Open Excel or CSV File
            </Button>
            <p className="mt-1.5 text-xs text-muted-foreground" role="status">
              {busy ? 'Reading the List. The Full Manak List Takes Up to a Minute.' : 'The Full Manak List of All Licences Works Too.'}
            </p>
          </div>
        </>
      ) : (
        <>
          <p className="col-span-12 text-sm text-foreground" role="status">
            {ORDER.filter((s) => count(s)).map((s) => `${STATUS[s].label}: ${count(s)}`).join(' · ')}
            {unread.length ? ` · Lines Not Read: ${unread.length}` : ''}
          </p>
          {unread.length ? (
            <p className="col-span-12 break-words text-xs text-red-700">Not Read: {unread.slice(0, 5).join(' / ')}{unread.length > 5 ? ' …' : ''}</p>
          ) : null}
          {count('earlier') ? (
            <label className="col-span-12 inline-flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-amber-700" checked={withEarlier} disabled={busy} onChange={(e) => setWithEarlier(e.target.checked)} />
              Also Save the {count('earlier')} Earlier {count('earlier') === 1 ? 'Date' : 'Dates'}
            </label>
          ) : null}
          <div className="col-span-12 overflow-x-auto">
            {/* auto-cards: one card per licence on phones (index.css). */}
            <table className="auto-cards w-full border-collapse text-sm [&_td]:border [&_td]:border-stone-300 [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-stone-300 [&_th]:bg-stone-800 [&_th]:px-2 [&_th]:py-2 [&_th]:text-xs [&_th]:text-amber-200">
              <thead>
                <tr>
                  <th className="text-left">Firm Name</th>
                  <th>CM/L Number</th>
                  <th>Validity in the App</th>
                  <th>New Validity</th>
                  <th>Next Yearly Renewal</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.cm_l} className="odd:bg-white even:bg-[#faf7f1]">
                    <td className="font-medium">{r.client || '—'}</td>
                    <td className="text-center font-mono text-xs tabular-nums">{formatCmL(r.cm_l)}</td>
                    <td className="text-center tabular-nums">{formatDisplayDate(r.old_validity)}</td>
                    <td className="text-center tabular-nums">{r.status === 'repeated' ? '—' : formatDisplayDate(r.new_validity)}</td>
                    <td className="text-center tabular-nums">{r.project_id ? formatDisplayDate(r.new_due) : '—'}</td>
                    <td className={cn('text-center font-medium', STATUS[r.status].className)}>
                      {STATUS[r.status].label}
                      {manak.has(r.cm_l) ? <span className="block text-xs font-normal text-red-700">Manak: {manak.get(r.cm_l)}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </BisFormDialog>
  )
}
