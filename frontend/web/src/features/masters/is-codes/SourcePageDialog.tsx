import { useEffect, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { limsDarkBarGlowStyle, limsDialogClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import type { AskSource } from './isLibraryAsk'
import { libraryFileUrl, openLibraryFile } from './isLibraryFiles'

const keyOf = (s: AskSource) => `${s.relpath}#${s.page}`
const labelOf = (s: AskSource) => `${s.name.replace(/\.pdf$/i, '')} p${s.page}`

/**
 * The pages an answer comes from, shown here as the PDF prints them (owner, 13 Dec 2026: the page the AI took a value
 * from must be seen beside the answer, to check the actual data). One page at a time; the others are a click away.
 */
export function SourcePageDialog({ pages, open, onOpenChange }: { pages: AskSource[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [at, setAt] = useState(0)
  // The file's short-lived link, kept per file so that another page of the same file opens at once.
  const [links, setLinks] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const page = pages[Math.min(at, pages.length - 1)]
  const relpath = page?.relpath
  const link = relpath ? links[relpath] : undefined
  const error = relpath ? errors[relpath] : undefined

  useEffect(() => {
    if (!open || !relpath || link || error) return
    let live = true
    libraryFileUrl(relpath)
      .then((url) => {
        if (live) setLinks((all) => ({ ...all, [relpath]: url }))
      })
      .catch((e: unknown) => {
        if (live) setErrors((all) => ({ ...all, [relpath]: e instanceof Error ? e.message : String(e) }))
      })
    return () => {
      live = false
    }
  }, [open, relpath, link, error])

  if (!page) return null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        persistOnFocusLoss
        layer="overlay"
        aria-describedby={undefined}
        className={cn(limsDialogClass, 'flex !flex-col gap-0 overflow-hidden p-0', 'h-[min(94dvh,980px)] w-[min(64rem,calc(100vw-1.5rem))] max-w-5xl bg-white')}
      >
        <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
          <DialogHeader className="relative pr-10 text-left">
            <DialogTitle className="text-base font-semibold tracking-tight text-white">Source Page: {labelOf(page)}</DialogTitle>
          </DialogHeader>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-stone-300 bg-stone-50 px-3 py-2">
          {pages.map((s, i) => (
            <button
              key={keyOf(s)}
              type="button"
              aria-pressed={i === at}
              className={cn(
                'border px-1.5 py-0.5 text-[11px] font-semibold',
                i === at ? 'border-amber-600 bg-amber-100 text-amber-900' : 'border-stone-300 bg-white text-stone-700 hover:bg-amber-50',
              )}
              onClick={() => setAt(i)}
            >
              {labelOf(s)}
            </button>
          ))}
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 border border-stone-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-stone-700 hover:bg-amber-50"
            title="Open This Page in a New Tab"
            onClick={() => void openLibraryFile(page.relpath, false, page.page).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))}
          >
            <ExternalLink size={12} aria-hidden /> New Tab
          </button>
        </div>
        <div className="min-h-0 flex-1 bg-stone-200">
          {error ? (
            <p className="p-4 text-sm text-red-700">The Page Could Not Be Opened: {error}</p>
          ) : link ? (
            // A new frame for each page: the browser's PDF viewer does not follow a change of "#page" alone.
            <iframe key={keyOf(page)} title={labelOf(page)} src={`${link}#page=${page.page}&navpanes=0&view=FitH`} className="h-full w-full border-0 bg-white" />
          ) : (
            <p className="flex items-center gap-2 p-4 text-sm text-stone-600">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Opening the Page…
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
