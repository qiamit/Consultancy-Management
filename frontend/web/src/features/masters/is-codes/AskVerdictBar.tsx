import { useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { markAsk, type AskVerdict } from './askAiHistoryApi'

const btn =
  'inline-flex h-6 shrink-0 items-center gap-1 border border-transparent px-1.5 text-[11px] font-semibold text-stone-600 hover:border-stone-300 hover:bg-white disabled:opacity-40'

/** Sahi / Galat under a kept answer; Galat opens a box for the correct answer or clause. */
export function AskVerdictBar({
  id,
  verdict,
  correction,
  onChange,
}: {
  id: string
  verdict: AskVerdict | null
  correction: string | null
  onChange: (verdict: AskVerdict | null, correction: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(correction ?? '')

  const save = async (next: AskVerdict | null, text: string | null, done?: string) => {
    setBusy(true)
    try {
      await markAsk(id, next, text)
      onChange(next, text)
      if (done) toast.success(done)
    } catch (e) {
      toast.error(`The Mark Was Not Saved: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }
  // A second press takes the mark away; the correction typed earlier is kept while the answer stays Galat.
  const toggle = (next: AskVerdict) => void save(verdict === next ? null : next, verdict !== next && next === 'wrong' ? note.trim() || null : null)

  return (
    <>
      <button
        type="button"
        className={cn(btn, verdict === 'right' && 'border-emerald-300 bg-emerald-50 text-emerald-800')}
        aria-pressed={verdict === 'right'}
        title="This Answer Is Correct"
        disabled={busy}
        onClick={() => toggle('right')}
      >
        <ThumbsUp size={12} aria-hidden /> Sahi
      </button>
      <button
        type="button"
        className={cn(btn, verdict === 'wrong' && 'border-red-300 bg-red-50 text-red-800')}
        aria-pressed={verdict === 'wrong'}
        title="This Answer Is Wrong"
        disabled={busy}
        onClick={() => toggle('wrong')}
      >
        <ThumbsDown size={12} aria-hidden /> Galat
      </button>
      {verdict === 'wrong' ? (
        <div className="basis-full">
          <textarea
            className="mt-1 block w-full resize-y border border-red-200 bg-white px-2 py-1 text-xs outline-none focus:border-red-400"
            rows={2}
            maxLength={4000}
            placeholder="Sahi Answer Ya Sahi Clause Likhein (e.g. IS 2062 Part 1, Table 1, p. 5)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className={cn(btn, 'mt-1 border-stone-300 bg-white')}
            disabled={busy || note.trim() === (correction ?? '')}
            onClick={() => void save('wrong', note.trim() || null, 'Correction Saved.')}
          >
            Save Correction
          </button>
        </div>
      ) : null}
    </>
  )
}
