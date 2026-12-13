import { useEffect, useState } from 'react'
import { Download, FolderOpen, Plus, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, type DialogLayer } from '@/components/ui/dialog'
import { limsDarkBarGlowStyle, limsDialogClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { askStandards } from './isLibraryAsk'
import { LIBRARY_COLUMNS, LibraryEmpty, LibraryFileRow, LibrarySectionRow, LibraryTable, type LibraryAmendments } from './LibraryFileList'
import { StandardsAskPanel } from './StandardsAskPanel'
import {
  addReferenceLink,
  EMPTY_LIBRARY_FILES,
  loadIsLibraryFiles,
  openLibraryFile,
  searchLibraryStandards,
  type IsLibraryFiles,
  type LibraryFile,
  type LibraryStandardHit,
} from './isLibraryFiles'

type Selection = { has: (relpath: string) => boolean; toggle: (relpath: string) => void }

/** A library file row of this dialog, ticked for Download Selected / Ask AI. */
function FileRow({ file, type, tag, sel, amendments }: { file: LibraryFile; type: string; tag?: string; sel: Selection; amendments?: LibraryFile[] }) {
  const amd: LibraryAmendments | undefined = amendments
    ? { files: amendments, checked: (a) => sel.has(a.relpath), onToggle: (a) => sel.toggle(a.relpath) }
    : undefined
  return <LibraryFileRow file={file} type={type} tag={tag} checked={sel.has(file.relpath)} onToggle={() => sel.toggle(file.relpath)} amendments={amd} />
}

/** Add Reference: type an IS number, pick the standard from the library, and it stays linked to this IS Code. */
function AddReferenceDialog({
  open,
  onOpenChange,
  isCodeId,
  have,
  onAdded,
  layer,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isCodeId: string
  have: Set<string>
  onAdded: () => void
  layer: DialogLayer
}) {
  const [text, setText] = useState('')
  const [hits, setHits] = useState<LibraryStandardHit[]>([])
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setText('')
      setHits([])
      return
    }
    const q = text.trim()
    if (!/\d{2,}/.test(q)) {
      setHits([])
      return
    }
    let cancelled = false
    setBusy(true)
    const t = window.setTimeout(() => {
      searchLibraryStandards(q)
        .then((h) => {
          if (!cancelled) setHits(h)
        })
        .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          if (!cancelled) setBusy(false)
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(t)
    }
  }, [open, text])

  const add = async (h: LibraryStandardHit) => {
    setSaving(h.key)
    try {
      await addReferenceLink(isCodeId, h.base, h.part)
      toast.success(`${h.key} Added to Reference Standards.`)
      onAdded()
      onOpenChange(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent layer={layer} aria-describedby={undefined} className={cn(limsDialogClass, 'w-[min(36rem,calc(100vw-1.5rem))] gap-3 bg-white p-4')}>
        <DialogHeader className="text-left">
          <DialogTitle className="text-base font-semibold">Add Reference Standard</DialogTitle>
        </DialogHeader>
        <input
          autoFocus
          className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 text-sm outline-none focus:border-amber-600"
          placeholder="Type the IS Number, e.g. 1608 or IS 1608 Part 1"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="max-h-[50dvh] overflow-y-auto rounded-xl border border-stone-200">
          {busy ? <p className="px-3 py-2 text-xs text-muted-foreground">Searching the Library…</p> : null}
          {!busy && text.trim() && !hits.length ? <p className="px-3 py-2 text-xs text-muted-foreground">No Standard With This Number in the Library.</p> : null}
          {hits.map((h) => {
            const linked = have.has(h.key)
            return (
              <button
                key={h.key}
                type="button"
                disabled={linked || saving != null}
                className="flex w-full items-start gap-2 border-b border-stone-200 px-3 py-2 text-left last:border-b-0 hover:bg-amber-50 disabled:cursor-default disabled:opacity-60"
                onClick={() => void add(h)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-stone-900">{h.key}</span>
                  <span className="block truncate text-xs text-stone-500">{h.title || h.file.name}</span>
                </span>
                <span className="shrink-0 text-xs text-stone-500">{linked ? 'Already Linked' : saving === h.key ? 'Adding…' : h.file.year}</span>
              </button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function IsAskPanel({ isCodeId, isLabel, files, selectedCount }: { isCodeId: string; isLabel: string; files: IsLibraryFiles; selectedCount: number }) {
  return (
    <StandardsAskPanel
      scope={{ kind: 'code', isCodeId, isLabel }}
      intro={`Ask Anything About ${isLabel || 'This Standard'}: Requirements, Tests, Tables, Marking, Sampling … The Answer Covers the Standard, Its Amendments, Product Manual and Reference Standards in the Standards Library, With Clause and Page.`}
      placeholder="Ask About This Standard…"
      note={selectedCount ? `Reading Only the ${selectedCount} Selected Files.` : undefined}
      // Always every Standard and Reference Standard (owner, 1 Dec 2026), or only the ticked files.
      ask={(question, history, _flag, attached, checked) => askStandards({ isLabel, files, question, history, useReferences: true, attached, checked })}
    />
  )
}

/** IS Files: the Standards Library files of one IS Code — open in a tab or download. */
export function IsLibraryFilesDialog({
  open,
  onOpenChange,
  isCodeId,
  title,
  layer = 'stacked',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  isCodeId: string | null
  title: string
  /** Above the window it is opened from: module windows sit on the "top" layer (Factory Test Report), so their IS Files uses "above". */
  layer?: DialogLayer
}) {
  const [files, setFiles] = useState<{ id: string; data: IsLibraryFiles; key: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<'files' | 'ask'>('files')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [addOpen, setAddOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [olderOpen, setOlderOpen] = useState(false)

  useEffect(() => {
    if (!open) setMode('files')
    setSelected(new Set())
  }, [open, isCodeId])

  const sel: Selection = {
    has: (relpath) => selected.has(relpath),
    toggle: (relpath) =>
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(relpath)) next.delete(relpath)
        else next.add(relpath)
        return next
      }),
  }

  useEffect(() => {
    if (!open || !isCodeId) return
    let cancelled = false
    setError(null)
    loadIsLibraryFiles(isCodeId)
      .then((data) => {
        if (!cancelled) setFiles({ id: isCodeId, data, key: reloadKey })
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [open, isCodeId, reloadKey])

  const loading = open && !!isCodeId && files?.id !== isCodeId && !error
  const f = files?.id === isCodeId ? files.data : EMPTY_LIBRARY_FILES
  const nothing = !loading && !error && !f.standards.length && !f.manuals.length && !f.amendments.length && !f.older.length
  // Ask AI reads the ticked files when some are ticked, else the Standard, its Amendments and Product Manual.
  const askFiles: IsLibraryFiles = selected.size
    ? {
        standards: [...f.standards, ...f.older].filter((x) => selected.has(x.relpath)),
        amendments: f.amendments.filter((x) => selected.has(x.relpath)),
        manuals: f.manuals.filter((x) => selected.has(x.relpath)),
        references: f.references.filter((r) => r.file && selected.has(r.file.relpath)),
        older: [],
      }
    : f
  const downloadSelected = async () => {
    for (const relpath of selected) {
      await openLibraryFile(relpath, true).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
      await new Promise((r) => window.setTimeout(r, 700))
    }
  }
  const linkedRefs = new Set(f.references.map((r) => r.key))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        persistOnFocusLoss
        layer={layer}
        aria-describedby={undefined}
        className={cn(
          limsDialogClass,
          'flex !flex-col gap-0 overflow-hidden p-0',
          'max-h-[min(92dvh,860px)] w-[min(52rem,calc(100vw-1.5rem))] max-w-4xl bg-white',
        )}
      >
        <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
          <DialogHeader className="relative flex !flex-row items-center gap-3 space-y-0 pr-10 text-left">
            <DialogTitle className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight text-white">
              IS Files{title ? <span className="font-normal text-stone-300"> · {title}</span> : null}
            </DialogTitle>
            {isCodeId && mode === 'files' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1.5 rounded-lg border-amber-500/50 bg-stone-800/80 px-3 text-xs text-amber-100 hover:bg-amber-500/20 hover:text-amber-50"
                onClick={() => setAddOpen(true)}
                disabled={loading || !!error}
              >
                <Plus className="h-4 w-4" aria-hidden />
                <span className="max-sm:hidden">Add Reference</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 shrink-0 gap-1.5 rounded-lg border-amber-500/50 bg-stone-800/80 px-3 text-xs text-amber-100 hover:bg-amber-500/20 hover:text-amber-50"
              onClick={() => setMode((m) => (m === 'ask' ? 'files' : 'ask'))}
              disabled={loading || !!error || nothing}
            >
              {mode === 'ask' ? <FolderOpen className="h-4 w-4" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
              {mode === 'ask' ? 'Files' : 'Ask AI'}
            </Button>
          </DialogHeader>
        </div>

        <div className="flex min-h-0 flex-1 flex-col space-y-3 overflow-y-auto bg-gradient-to-b from-stone-100/80 to-white px-4 py-4">
          {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {nothing ? (
            <p className="text-sm text-muted-foreground">
              No File of This IS Code in the Standards Library. Add It to the Oracle Database Folder and Sync.
            </p>
          ) : null}
          {mode === 'ask' && !loading && !error && !nothing ? (
            <IsAskPanel key={isCodeId ?? ''} isCodeId={isCodeId ?? ''} isLabel={title} files={askFiles} selectedCount={selected.size} />
          ) : null}
          {mode === 'files' && !loading && !error && !nothing ? (
            <>
              {/* Shown only once files are ticked (the standing hint line was removed, owner 1 Dec 2026). */}
              {selected.size ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
                <span className="mr-auto min-w-0">{`${selected.size} Selected — Ask AI Reads Only These`}</span>
                {selected.size ? (
                  <>
                    <Button type="button" variant="outline" size="sm" className="h-7 rounded-lg px-2.5 text-xs" onClick={() => setSelected(new Set())}>
                      Clear
                    </Button>
                    <Button type="button" size="sm" className="h-7 gap-1 rounded-lg bg-amber-700 px-2.5 text-xs text-white hover:bg-amber-800" onClick={() => void downloadSelected()}>
                      <Download className="h-3.5 w-3.5" aria-hidden />
                      Download Selected
                    </Button>
                  </>
                ) : null}
              </div>
              ) : null}
              <LibraryTable>
                {/* Amendments open under their Standard's row (Amendments column → View), owner 1 Dec 2026. */}
                {f.standards.length ? (
                  f.standards.map((s, i) => (
                    <FileRow
                      key={s.relpath}
                      file={s}
                      type="Main Standard"
                      sel={sel}
                      amendments={i === 0 ? f.amendments : []}
                    />
                  ))
                ) : (
                  <>
                    <LibraryEmpty type="Main Standard" text="Not in the Library." />
                    {f.amendments.map((s) => (
                      <FileRow key={s.relpath} file={s} type="Amendment" sel={sel} />
                    ))}
                  </>
                )}
                {f.manuals.length ? (
                  f.manuals.map((s) => <FileRow key={s.relpath} file={s} type="Product Manual" sel={sel} />)
                ) : (
                  <LibraryEmpty type="Product Manual" text="Not in the Library." />
                )}
                {/* References are plain rows (their Type says Reference Standard); Add Reference sits by Ask AI (owner, 1 Dec 2026). */}
                {f.references.length ? (
                  f.references.map((r) =>
                    r.file ? (
                      <FileRow key={r.key} file={r.file} type="Reference Standard" sel={sel} />
                    ) : (
                      <tr key={r.key} className="border-b border-stone-200 last:border-b-0">
                        <td className="w-10 py-2.5 pl-4 pr-1" />
                        <td colSpan={LIBRARY_COLUMNS - 1} className="px-2 py-2.5 text-sm text-stone-400">
                          {r.key} — Not in the Library
                        </td>
                      </tr>
                    ),
                  )
                ) : (
                  <LibraryEmpty type="Reference Standard" text="None Found in the Standard's Text. Use Add Reference to Link One." />
                )}
                {f.older.length ? (
                  <>
                    <LibrarySectionRow title="Older Editions (Superseded)" count={f.older.length} open={olderOpen} onToggle={() => setOlderOpen((o) => !o)} />
                    {olderOpen ? f.older.map((s) => <FileRow key={s.relpath} file={s} type="Main Standard" sel={sel} />) : null}
                  </>
                ) : null}
              </LibraryTable>
            </>
          ) : null}
        </div>
        {isCodeId ? (
          <AddReferenceDialog
            layer={layer}
            open={addOpen}
            onOpenChange={setAddOpen}
            isCodeId={isCodeId}
            have={linkedRefs}
            onAdded={() => setReloadKey((k) => k + 1)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
