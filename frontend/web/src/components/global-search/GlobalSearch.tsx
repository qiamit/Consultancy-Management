import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BookOpen,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  PanelsTopLeft,
  Search,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { NAV_SECTIONS, type NavItem } from '@/lib/appNav'
import { formatDateByPreference } from '@/lib/appDateFormat'
import { formatNavLabel, useNavCanAccess } from '@/components/layout/navAccess'
import {
  runGlobalSearch,
  type GlobalSearchResult,
  type SearchGroupId,
} from './globalSearchApi'
import { MIN_SEARCH_CHARS, normalizeSearchTerm } from './searchFilter'

const DEBOUNCE_MS = 250
const SCREEN_LIMIT = 6

type ScreenEntry = { label: string; section: string; to: string; requiredDesignations?: string[] }

/** Every screen in the navigation config (sidebar + profile menu), plus the Dashboard. */
const SCREENS: ScreenEntry[] = (() => {
  const out: ScreenEntry[] = [{ label: 'Dashboard', section: 'Home', to: '/' }]
  const walk = (items: NavItem[], section: string) => {
    for (const item of items) {
      if (item.to) {
        out.push({ label: item.label, section, to: item.to, requiredDesignations: item.requiredDesignations })
      }
      if (item.children?.length) walk(item.children, `${section} › ${item.label}`)
    }
  }
  for (const section of NAV_SECTIONS) walk(section.items, section.title)
  return out
})()

const GROUP_ICONS: Record<SearchGroupId | 'screens', LucideIcon> = {
  screens: PanelsTopLeft,
  clients: Users,
  licences: FolderKanban,
  isCodes: BookOpen,
  quotations: Wallet,
  proformaInvoices: Wallet,
  taxInvoices: Wallet,
  paymentReceipts: Wallet,
}

type ViewItem = { key: string; title: string; subtitle: string; to: string; fresh: boolean }
type ViewGroup = { id: SearchGroupId | 'screens'; heading: string; items: ViewItem[]; offset: number }

function formatHitDate(value: string): string {
  return formatDateByPreference(value) ?? value
}

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
}

/**
 * Staff-wide search in the top bar: clients, licences / applications, IS codes, sale documents and app screens.
 * Opens with the button or Ctrl/⌘ K. Results only ever link to screens the user may open.
 */
export function GlobalSearch({ compact = false }: { compact?: boolean }) {
  const navigate = useNavigate()
  const canAccess = useNavCanAccess()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [outcome, setOutcome] = useState<({ term: string } & GlobalSearchResult) | null>(null)

  const canOpen = useCallback(
    (path: string) => {
      const screen = SCREENS.find((s) => s.to === path)
      return canAccess(screen?.requiredDesignations, path)
    },
    [canAccess],
  )

  const liveTerm = normalizeSearchTerm(query)
  const term = normalizeSearchTerm(debounced)
  const wantsSearch = liveTerm.length >= MIN_SEARCH_CHARS
  const loading = open && wantsSearch && outcome?.term !== liveTerm

  const changeOpen = useCallback((next: boolean) => {
    setOpen(next)
    if (!next) {
      setQuery('')
      setDebounced('')
      setActiveIndex(0)
      setOutcome(null)
    }
  }, [])

  // Ctrl/⌘ K anywhere in the app. Never opens over another open dialog (an unsaved form stays put).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      const isOpen = document.getElementById(listId) != null
      if (!isOpen && document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return
      event.preventDefault()
      changeOpen(!isOpen)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [listId, changeOpen])

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query), DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [query])

  // One search per settled term; an older request is aborted and its answer ignored.
  useEffect(() => {
    if (!open || term.length < MIN_SEARCH_CHARS) return
    const controller = new AbortController()
    let cancelled = false
    void runGlobalSearch(term, canOpen, controller.signal, formatHitDate).then((result) => {
      if (!cancelled) setOutcome({ term, ...result })
    })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [open, term, canOpen])

  const groups = useMemo<ViewGroup[]>(() => {
    if (!wantsSearch) return []
    const needle = liveTerm.toLowerCase()
    const out: ViewGroup[] = []
    let offset = 0
    const push = (id: ViewGroup['id'], heading: string, items: ViewItem[]) => {
      out.push({ id, heading, items, offset })
      offset += items.length
    }
    const screens = SCREENS.filter(
      (s) =>
        canOpen(s.to) &&
        (s.label.toLowerCase().includes(needle) || formatNavLabel(s.label).toLowerCase().includes(needle)),
    ).slice(0, SCREEN_LIMIT)
    if (screens.length > 0) {
      push(
        'screens',
        'Screens',
        screens.map((s) => ({
          key: `screen:${s.to}`,
          title: formatNavLabel(s.label),
          subtitle: s.section,
          to: s.to,
          fresh: true,
        })),
      )
    }
    if (outcome) {
      const fresh = outcome.term === liveTerm
      for (const group of outcome.groups) {
        push(
          group.id,
          group.heading,
          group.hits.map((hit) => ({
            key: `${group.id}:${hit.id}`,
            title: hit.title,
            subtitle: hit.subtitle,
            to: hit.to,
            fresh,
          })),
        )
      }
    }
    return out
  }, [wantsSearch, liveTerm, canOpen, outcome])

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const active = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1)
  const activeOptionId = active >= 0 ? `${listId}-option-${active}` : undefined

  useEffect(() => {
    if (!activeOptionId) return
    document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' })
  }, [activeOptionId])

  const openItem = (item: ViewItem | undefined) => {
    // A row left over from the previous term is not what was asked for: wait for the new answer.
    if (!item || !item.fresh) return
    changeOpen(false)
    navigate(item.to)
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (flat.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((Math.max(active, 0) + step + flat.length) % flat.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      openItem(flat[active])
    }
  }

  const failed = outcome && outcome.term === liveTerm ? outcome.failedHeadings : []
  const settled = wantsSearch && !loading
  const shortcut = isMac() ? '⌘ K' : 'Ctrl K'

  return (
    <>
      {compact ? (
        <button
          type="button"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-none border border-stone-500 bg-stone-800/80 text-white shadow-sm transition-colors hover:border-amber-500/50 hover:bg-stone-700"
          onClick={() => changeOpen(true)}
          aria-label="Search"
          title="Search"
        >
          <Search size={18} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          className="inline-flex h-8 shrink-0 items-center gap-2 rounded-none border border-stone-500 bg-stone-800/80 px-2.5 text-xs text-stone-300 shadow-sm transition-colors hover:border-amber-500/50 hover:bg-stone-700 hover:text-white md:w-48 lg:w-[17rem] min-[1120px]:w-[22rem] xl:w-[24rem] 2xl:w-[28rem]"
          onClick={() => changeOpen(true)}
          aria-label="Search (Ctrl/⌘ K)"
          title="Search (Ctrl/⌘ K)"
          aria-keyshortcuts="Control+K Meta+K"
        >
          <Search size={15} className="shrink-0" aria-hidden />
          <span className="hidden truncate md:inline">Search (Ctrl/⌘ K)</span>
        </button>
      )}

      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          showCloseButton={false}
          className="top-[max(0.5rem,env(safe-area-inset-top))] flex max-h-[min(calc(100dvh-1rem),36rem)] w-[calc(100vw-1rem)] max-w-[40rem] translate-y-0 flex-col gap-0 overflow-hidden border border-border bg-card p-0 text-foreground sm:top-[10vh]"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            inputRef.current?.focus()
          }}
        >
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">
            Search clients, licences and applications, IS codes, sale documents and app screens. Use the up and down
            arrow keys to move, Enter to open and Escape to close.
          </DialogDescription>

          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
            {loading ? (
              <Loader2 size={18} className="shrink-0 animate-spin text-muted-foreground" aria-hidden />
            ) : (
              <Search size={18} className="shrink-0 text-muted-foreground" aria-hidden />
            )}
            <Input
              ref={inputRef}
              type="search"
              role="combobox"
              aria-expanded={flat.length > 0}
              aria-controls={listId}
              aria-activedescendant={activeOptionId}
              aria-autocomplete="list"
              aria-label="Search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              placeholder="Search clients, licences, IS codes, documents, screens…"
              // 16px text: iOS zooms the page on focus for anything smaller.
              className="h-12 flex-1 border-0 bg-transparent px-1 text-base text-foreground focus-visible:border-0 focus-visible:bg-transparent focus-visible:ring-0 [&::-webkit-search-cancel-button]:hidden"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActiveIndex(0)
              }}
              onKeyDown={onInputKeyDown}
            />
            <DialogClose
              className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center rounded-none border border-border px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/40"
              aria-label="Close Search"
            >
              Esc
            </DialogClose>
          </div>

          <div
            id={listId}
            role="listbox"
            aria-label="Search Results"
            aria-busy={loading}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]"
          >
            {!wantsSearch ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">
                Type at least {MIN_SEARCH_CHARS} characters: a company name, GSTIN, mobile, CM/L or application number,
                IS number, document number, or a screen name such as “renewals”.
              </p>
            ) : null}

            {groups.map((group) => {
              const Icon = GROUP_ICONS[group.id] ?? LayoutDashboard
              const headingId = `${listId}-group-${group.id}`
              return (
                <div key={group.id} role="group" aria-labelledby={headingId} className="py-1">
                  <div
                    id={headingId}
                    className="flex items-center gap-2 px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    <Icon size={13} aria-hidden />
                    {group.heading}
                  </div>
                  {group.items.map((item, position) => {
                    const index = group.offset + position
                    const selected = index === active
                    return (
                      <div
                        key={item.key}
                        id={`${listId}-option-${index}`}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={!item.fresh}
                        className={cn(
                          'flex min-h-11 cursor-pointer flex-col justify-center gap-0.5 border-l-2 border-transparent px-4 py-1.5',
                          selected && 'border-amber-500 bg-accent',
                          !item.fresh && 'opacity-60',
                        )}
                        // Keep the caret in the search box when a row is clicked or tapped.
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => {
                          if (index !== active) setActiveIndex(index)
                        }}
                        onClick={() => openItem(item)}
                      >
                        <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
                        {item.subtitle ? (
                          <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )
            })}

            {loading && !outcome ? (
              <div className="space-y-2 px-4 py-3" role="status" aria-label="Searching">
                <Skeleton className="h-9 w-full rounded-none" />
                <Skeleton className="h-9 w-full rounded-none" />
                <Skeleton className="h-9 w-2/3 rounded-none" />
              </div>
            ) : null}

            {failed.length > 0 ? (
              <p className="px-4 py-3 text-sm text-destructive" role="alert">
                {flat.length === 0 ? 'Search could not be completed. ' : 'Some results could not be loaded. '}
                Not searched: {failed.join(', ')}. Check the connection and type again.
              </p>
            ) : null}

            {settled && flat.length === 0 && failed.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted-foreground" role="status">
                No results for “{liveTerm}”.
              </p>
            ) : null}
          </div>

          <div className="hidden shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-2 text-[11px] text-muted-foreground sm:flex">
            <span>↑ ↓ Move · Enter Open · Esc Close</span>
            <span>{shortcut}</span>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
