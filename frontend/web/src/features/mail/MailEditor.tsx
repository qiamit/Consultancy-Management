import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { Baseline, Bold, Italic, Link, List, ListOrdered, RemoveFormatting, Strikethrough, Underline, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { cleanComposeHtml, escapeComposeHtml, linkHref } from './mailHtml'

export type EditorValue = { html: string; text: string }

type Mark = 'bold' | 'italic' | 'underline' | 'strikeThrough' | 'insertUnorderedList' | 'insertOrderedList'

const MARKS: Array<{ command: Mark; label: string; icon: LucideIcon }> = [
  { command: 'bold', label: 'Bold', icon: Bold },
  { command: 'italic', label: 'Italic', icon: Italic },
  { command: 'underline', label: 'Underline', icon: Underline },
  { command: 'strikeThrough', label: 'Strikethrough', icon: Strikethrough },
]
const LISTS: Array<{ command: Mark; label: string; icon: LucideIcon }> = [
  { command: 'insertUnorderedList', label: 'Bulleted List', icon: List },
  { command: 'insertOrderedList', label: 'Numbered List', icon: ListOrdered },
]
// Colours that read well on the white of a mail.
const COLOURS: Array<{ name: string; value: string }> = [
  { name: 'Black', value: '#1c1c1e' },
  { name: 'Gray', value: '#636366' },
  { name: 'Red', value: '#d70015' },
  { name: 'Orange', value: '#c93400' },
  { name: 'Green', value: '#248a3d' },
  { name: 'Blue', value: '#0a66d8' },
  { name: 'Purple', value: '#8944ab' },
]

const valueOf = (box: HTMLDivElement): EditorValue => ({ html: box.innerHTML, text: box.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, '') })

const selectionIn = (box: HTMLElement | null) => {
  const selection = window.getSelection()
  return Boolean(box && selection?.rangeCount && box.contains(selection.anchorNode))
}

const marksNow = () => {
  const next: Partial<Record<Mark, boolean>> = {}
  for (const { command } of [...MARKS, ...LISTS]) {
    try {
      next[command] = document.queryCommandState(command)
    } catch {
      next[command] = false
    }
  }
  return next
}

const barBtn = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-stone-600 hover:bg-stone-200 hover:text-foreground'
const barBtnOn = 'bg-stone-200 text-foreground'

/**
 * The writing box of a new message, with a format bar like Apple Mail's: bold, italic, underline, strikethrough,
 * text colour, lists, links, and "remove formatting". What is pasted is cleaned to plain formatting first; files
 * that are pasted or dropped go to the attachments.
 */
export function MailEditor({
  initialHtml,
  autoFocus,
  onReady,
  onChange,
  onFiles,
}: {
  initialHtml: string
  autoFocus?: boolean
  /** The starting content as the box holds it (before the user changed anything). */
  onReady: (value: EditorValue) => void
  onChange: (value: EditorValue) => void
  onFiles: (files: File[]) => void
}) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const rangeRef = useRef<Range | null>(null)
  const [active, setActive] = useState<Partial<Record<Mark, boolean>>>({})
  const [empty, setEmpty] = useState(false)
  const [palette, setPalette] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkText, setLinkText] = useState('')
  const [linkError, setLinkError] = useState('')
  const paletteRef = useRef<HTMLDivElement | null>(null)

  const first = useRef({ initialHtml, autoFocus, onReady })
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const start = first.current
    box.innerHTML = cleanComposeHtml(start.initialHtml)
    try {
      document.execCommand('defaultParagraphSeparator', false, 'div')
    } catch {
      // An old browser keeps its own paragraph tag; the mail reads the same.
    }
    const value = valueOf(box)
    start.onReady(value)
    if (start.autoFocus) box.focus()
    // The parent's first render does not know yet whether the box is empty.
    const timer = window.setTimeout(() => setEmpty(!value.text.trim()), 0)
    return () => window.clearTimeout(timer)
  }, [])

  const inBox = () => selectionIn(boxRef.current)

  const readMarks = () => {
    if (inBox()) setActive(marksNow())
  }

  useEffect(() => {
    const onSelection = () => {
      if (selectionIn(boxRef.current)) setActive(marksNow())
    }
    document.addEventListener('selectionchange', onSelection)
    return () => document.removeEventListener('selectionchange', onSelection)
  }, [])

  useEffect(() => {
    if (!palette) return
    const away = (event: MouseEvent) => {
      if (paletteRef.current && event.target instanceof Node && paletteRef.current.contains(event.target)) return
      setPalette(false)
    }
    document.addEventListener('mousedown', away, true)
    return () => document.removeEventListener('mousedown', away, true)
  }, [palette])

  const changed = () => {
    const box = boxRef.current
    if (!box) return
    const value = valueOf(box)
    setEmpty(!value.text.trim())
    onChange(value)
  }

  const run = (command: string, value?: string) => {
    const box = boxRef.current
    if (!box) return
    if (!inBox()) box.focus()
    document.execCommand(command, false, value)
    changed()
    readMarks()
  }

  const openLink = () => {
    const selection = window.getSelection()
    rangeRef.current = inBox() && selection ? selection.getRangeAt(0).cloneRange() : null
    const anchor = selection?.anchorNode instanceof Element ? selection.anchorNode : selection?.anchorNode?.parentElement
    setLinkText(anchor?.closest('a')?.getAttribute('href') ?? '')
    setLinkError('')
    setPalette(false)
    setLinkOpen(true)
  }

  const restoreRange = () => {
    const box = boxRef.current
    if (!box) return false
    box.focus()
    const selection = window.getSelection()
    if (!selection) return false
    if (rangeRef.current) {
      selection.removeAllRanges()
      selection.addRange(rangeRef.current)
    }
    return true
  }

  const applyLink = () => {
    const href = linkHref(linkText)
    if (!href) {
      setLinkError('Type a Web Address or an Email Address.')
      return
    }
    if (!restoreRange()) return
    if (window.getSelection()?.isCollapsed) {
      const shown = escapeComposeHtml(linkText.trim())
      document.execCommand('insertHTML', false, `<a href="${escapeComposeHtml(href)}">${shown}</a>&nbsp;`)
    } else {
      document.execCommand('createLink', false, href)
    }
    setLinkOpen(false)
    changed()
  }

  const removeLink = () => {
    if (!restoreRange()) return
    const selection = window.getSelection()
    const anchor = selection?.anchorNode instanceof Element ? selection.anchorNode : selection?.anchorNode?.parentElement
    const link = anchor?.closest('a')
    if (link && selection?.isCollapsed) {
      // The whole link, not only where the cursor stands.
      const range = document.createRange()
      range.selectNodeContents(link)
      selection.removeAllRanges()
      selection.addRange(range)
    }
    document.execCommand('unlink')
    setLinkOpen(false)
    changed()
  }

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const data = event.clipboardData
    const files = Array.from(data.files ?? [])
    const html = data.getData('text/html')
    const text = data.getData('text/plain')
    event.preventDefault()
    if (files.length && !html && !text) {
      onFiles(files)
      return
    }
    if (html) document.execCommand('insertHTML', false, cleanComposeHtml(html))
    else if (text) document.execCommand('insertText', false, text)
    changed()
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const files = Array.from(event.dataTransfer.files ?? [])
    if (!files.length) return
    event.preventDefault()
    onFiles(files)
  }

  const onLinkKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      applyLink()
    } else if (event.key === 'Escape') {
      // Only the link line closes, not the whole message window.
      event.preventDefault()
      event.stopPropagation()
      setLinkOpen(false)
      restoreRange()
    }
  }

  const markButton = ({ command, label, icon: Icon }: { command: Mark; label: string; icon: LucideIcon }) => (
    <button
      key={command}
      type="button"
      className={cn(barBtn, active[command] && barBtnOn)}
      title={label}
      aria-label={label}
      aria-pressed={Boolean(active[command])}
      // The selection in the writing box stays where it is.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => run(command)}
    >
      <Icon size={15} aria-hidden />
    </button>
  )

  return (
    <div className="flex min-h-[14rem] flex-1 flex-col">
      <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center gap-0.5 border-b border-stone-200 bg-card px-3 py-1" role="toolbar" aria-label="Formatting">
        {MARKS.map(markButton)}
        <div ref={paletteRef} className="relative">
          <button type="button" className={cn(barBtn, palette && barBtnOn)} title="Text Colour" aria-label="Text Colour" aria-expanded={palette} onMouseDown={(e) => e.preventDefault()} onClick={() => setPalette((open) => !open)}>
            <Baseline size={15} aria-hidden />
          </button>
          {palette ? (
            <div className="absolute left-0 top-full z-20 mt-1 flex gap-1 rounded-lg border border-stone-200 bg-card p-1.5 shadow-lg">
              {COLOURS.map((colour) => (
                <button
                  key={colour.value}
                  type="button"
                  className="h-6 w-6 rounded-full border border-stone-300 hover:scale-110"
                  style={{ backgroundColor: colour.value }}
                  title={colour.name}
                  aria-label={colour.name}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    run('foreColor', colour.value)
                    setPalette(false)
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>
        <span className="mx-1 h-4 w-px bg-stone-200" aria-hidden />
        {LISTS.map(markButton)}
        <span className="mx-1 h-4 w-px bg-stone-200" aria-hidden />
        <button type="button" className={cn(barBtn, linkOpen && barBtnOn)} title="Link" aria-label="Link" onMouseDown={(e) => e.preventDefault()} onClick={openLink}>
          <Link size={15} aria-hidden />
        </button>
        <button type="button" className={barBtn} title="Remove Formatting" aria-label="Remove Formatting" onMouseDown={(e) => e.preventDefault()} onClick={() => run('removeFormat')}>
          <RemoveFormatting size={15} aria-hidden />
        </button>
      </div>

      {linkOpen ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-stone-200 bg-stone-50 px-4 py-1.5 text-sm">
          <input
            autoFocus
            value={linkText}
            aria-label="Link Address"
            placeholder="Web Address, Like example.com"
            spellCheck={false}
            className="mail-plain-field h-7 min-w-[10rem] flex-1 border-0 bg-transparent p-0 text-sm text-foreground outline-none focus:ring-0"
            onChange={(e) => {
              setLinkText(e.target.value)
              setLinkError('')
            }}
            onKeyDown={onLinkKey}
          />
          {linkError ? <span className="text-xs text-red-700">{linkError}</span> : null}
          <button type="button" className="text-sm text-stone-600 hover:underline" onClick={removeLink}>
            Remove Link
          </button>
          <button type="button" className="text-sm font-semibold text-amber-700 hover:underline" onClick={applyLink}>
            Add Link
          </button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {empty ? <p className="pointer-events-none absolute left-4 top-3 text-sm text-muted-foreground">Write Your Message…</p> : null}
        <div
          ref={boxRef}
          role="textbox"
          aria-multiline="true"
          aria-label="Message"
          contentEditable
          suppressContentEditableWarning
          className="mail-editor min-h-[11rem] flex-1 px-4 py-3 text-sm leading-relaxed text-foreground outline-none"
          onInput={changed}
          onPaste={onPaste}
          onDrop={onDrop}
          onKeyUp={readMarks}
          onMouseUp={readMarks}
        />
      </div>
    </div>
  )
}
