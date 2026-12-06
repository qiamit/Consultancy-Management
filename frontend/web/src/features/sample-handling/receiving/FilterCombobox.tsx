import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

export type FilterComboboxOption = {
  id: string
  label: string
  /** Optional meta shown after the name in the dropdown (e.g. "Department | Designation"). */
  secondaryLabel?: string
}

export type FilterComboboxExtraAction = {
  key: string
  label: string
  onSelect: () => void
  className?: string
}

type DropdownPlacement = 'auto' | 'top' | 'bottom'

type DropdownPosition = {
  left: number
  width: number
  top?: number
  bottom?: number
}

/** Portaled list — Dialog must ignore pointer/focus outside for this. */
export const FILTER_COMBOBOX_DROPDOWN_ATTR = 'data-filter-combobox-dropdown'
export const FILTER_COMBOBOX_OPTION_INDEX_ATTR = 'data-filter-combobox-option-index'

/** Clicks often hit a Text node inside the option button, not the Element itself. */
export function elementFromEventTarget(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target
  if (target instanceof Node) return target.parentElement
  return null
}

export function isFilterComboboxDropdownTarget(target: EventTarget | null): boolean {
  const el = elementFromEventTarget(target)
  return Boolean(el?.closest(`[${FILTER_COMBOBOX_DROPDOWN_ATTR}]`))
}

function optionIndexFromEventTarget(target: EventTarget | null): number | null {
  const el = elementFromEventTarget(target)
  if (!el) return null
  const option = el.closest(`[${FILTER_COMBOBOX_OPTION_INDEX_ATTR}]`)
  if (!option || !option.closest(`[${FILTER_COMBOBOX_DROPDOWN_ATTR}]`)) return null
  const index = Number(option.getAttribute(FILTER_COMBOBOX_OPTION_INDEX_ATTR))
  return Number.isFinite(index) ? index : null
}

function optionIndexFromPointerEvent(event: Event): number | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  for (const node of path) {
    const index = optionIndexFromEventTarget(node)
    if (index != null) return index
  }
  return optionIndexFromEventTarget(event.target)
}

/**
 * Mouse clicks on a body-portaled list are "outside" Radix Dialog (capture on document).
 * Listen on window capture so we select before Dialog swallows the pointer event.
 */
export function useFilterComboboxPointerSelect(
  enabled: boolean,
  onSelectIndex: (index: number) => void,
) {
  const onSelectIndexRef = useRef(onSelectIndex)
  onSelectIndexRef.current = onSelectIndex

  useEffect(() => {
    if (!enabled) return

    const onPointerDown = (event: globalThis.PointerEvent) => {
      const index = optionIndexFromPointerEvent(event)
      if (index == null) return
      event.preventDefault()
      event.stopPropagation()
      onSelectIndexRef.current(index)
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [enabled])
}

export function FilterCombobox({
  value,
  onValueChange,
  options,
  onSelectOption,
  open,
  onOpenChange,
  placeholder,
  extraActions = [],
  className,
  inputClassName,
  inputId,
  listId,
  disabled,
  dropdownPlacement = 'auto',
  onInputFocus,
  multiline = false,
  rows = 2,
  showSerialNumbers = false,
  matchCount,
}: {
  value: string
  onValueChange: (value: string) => void
  options: FilterComboboxOption[]
  onSelectOption: (option: FilterComboboxOption) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  placeholder?: string
  extraActions?: FilterComboboxExtraAction[]
  className?: string
  inputClassName?: string
  /** Lets a sibling <Label htmlFor> point at the inner input. */
  inputId?: string
  listId?: string
  disabled?: boolean
  dropdownPlacement?: DropdownPlacement
  onInputFocus?: () => void
  /** Use textarea so long values can wrap. */
  multiline?: boolean
  rows?: number
  /** Show 1, 2, 3… badges beside options (default true). */
  showSerialNumbers?: boolean
  /** Full match count when `options` is a capped slice of a larger list. */
  matchCount?: number
}) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const selectingRef = useRef(false)
  const [highlightIndex, setHighlightIndex] = useState(-1)
  const [dropdownPosition, setDropdownPosition] = useState<DropdownPosition | null>(null)
  const optionListId = listId ?? 'filter-combobox-list'

  const itemCount = options.length + extraActions.length
  const showList = open
  const showOptions = itemCount > 0
  const selectIndexRef = useRef<(index: number) => void>(() => {})

  const selectIndex = (index: number) => {
    if (index < 0 || selectingRef.current) return
    selectingRef.current = true
    try {
      if (index < options.length) {
        const selected = options[index]
        onValueChange(selected.label)
        onSelectOption(selected)
        onOpenChange(false)
        setHighlightIndex(-1)
        return
      }
      const extra = extraActions[index - options.length]
      if (extra) {
        extra.onSelect()
        onOpenChange(false)
        setHighlightIndex(-1)
      }
    } finally {
      window.setTimeout(() => {
        selectingRef.current = false
      }, 0)
    }
  }
  selectIndexRef.current = selectIndex

  useFilterComboboxPointerSelect(showList, (index) => selectIndexRef.current(index))

  useEffect(() => {
    if (!open) {
      setHighlightIndex(-1)
    }
  }, [open])

  useEffect(() => {
    setHighlightIndex((current) => {
      if (itemCount === 0) return -1
      if (current < 0) return current
      return Math.min(current, itemCount - 1)
    })
  }, [itemCount])

  const updateDropdownPosition = () => {
    const input = inputRef.current
    if (!input) return

    const rect = input.getBoundingClientRect()
    // A field that is not on screen (the other layout of a responsive form) must not show a list.
    if (rect.width === 0 && rect.height === 0) {
      setDropdownPosition(null)
      return
    }
    const estimatedHeight = Math.min(32 + Math.max(itemCount, 1) * 40, 260)
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const openUp =
      dropdownPlacement === 'top' ||
      (dropdownPlacement === 'auto' && spaceBelow < estimatedHeight + 8 && spaceAbove > spaceBelow)

    setDropdownPosition(
      openUp
        ? {
            left: rect.left,
            width: rect.width,
            bottom: window.innerHeight - rect.top + 4,
          }
        : {
            left: rect.left,
            width: rect.width,
            top: rect.bottom + 4,
          },
    )
  }

  useLayoutEffect(() => {
    if (!showList) {
      setDropdownPosition(null)
      return
    }

    updateDropdownPosition()

    const handleReposition = (event: Event) => {
      const target = event.target
      if (target instanceof Node && dropdownRef.current?.contains(target)) return
      updateDropdownPosition()
    }
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)

    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
    }
  }, [showList, itemCount, dropdownPlacement, value])

  useEffect(() => {
    const node = dropdownRef.current
    if (!node) return
    // The list is portaled to document.body, outside the dialog scroll lock.
    // Stop the wheel/touch here so react-remove-scroll does not cancel it.
    const keepListScroll = (event: Event) => {
      event.stopPropagation()
    }
    node.addEventListener('wheel', keepListScroll, { passive: true })
    node.addEventListener('touchmove', keepListScroll, { passive: true })
    return () => {
      node.removeEventListener('wheel', keepListScroll)
      node.removeEventListener('touchmove', keepListScroll)
    }
  }, [showList, dropdownPosition])

  const handleOptionPointerDown = (index: number) => (e: PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    selectIndex(index)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) onOpenChange(true)
      if (itemCount === 0) return
      setHighlightIndex((current) => (current < 0 ? 0 : Math.min(current + 1, itemCount - 1)))
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open || itemCount === 0) return
      setHighlightIndex((current) => (current <= 0 ? 0 : current - 1))
      return
    }

    if (e.key === 'Enter') {
      // Multiline: allow newline unless an option is highlighted.
      if (multiline && highlightIndex < 0) return
      if (!open || itemCount === 0) return
      e.preventDefault()
      selectIndex(highlightIndex >= 0 ? highlightIndex : 0)
      return
    }

    if (e.key === 'Escape') {
      if (!open) return
      e.preventDefault()
      onOpenChange(false)
      setHighlightIndex(-1)
    }
  }

  const onFieldChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    onValueChange(e.target.value)
    if (!open) onOpenChange(true)
    setHighlightIndex(-1)
  }

  const onFieldFocus = () => {
    onInputFocus?.()
    onOpenChange(true)
  }

  const onFieldBlur = () => {
    window.setTimeout(() => {
      if (selectingRef.current) return
      const active = document.activeElement
      if (active && isFilterComboboxDropdownTarget(active)) return
      onOpenChange(false)
    }, 200)
  }

  const totalMatches = matchCount ?? options.length
  const resultLabel =
    options.length === 0
      ? 'No matches'
      : totalMatches > options.length
        ? `${options.length} of ${totalMatches}`
        : options.length === 1
          ? '1 match'
          : `${options.length} matches`

  const dropdownList = showList && dropdownPosition ? (
    <div
      ref={dropdownRef}
      {...{ [FILTER_COMBOBOX_DROPDOWN_ATTR]: '' }}
      className="pointer-events-auto fixed z-[10000] overflow-hidden rounded-none border-2 border-stone-600 bg-[#fffcf7] shadow-2xl ring-1 ring-amber-700/30"
      style={{
        left: dropdownPosition.left,
        width: Math.max(dropdownPosition.width, 260),
        top: dropdownPosition.top,
        bottom: dropdownPosition.bottom,
        pointerEvents: 'auto',
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-stone-500 bg-gradient-to-r from-stone-800 via-stone-900 to-stone-800 px-3 py-1.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-amber-200">Suggestions</p>
        <p className="truncate text-[10px] font-medium tabular-nums text-stone-300">{resultLabel}</p>
      </div>
      <div className="h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />

      <ul
        id={optionListId}
        role="listbox"
        className="max-h-56 overflow-auto overscroll-contain bg-gradient-to-b from-[#fffcf7] to-[#f7f3eb] py-1 text-sm [scrollbar-width:thin] [scrollbar-color:rgb(168_162_158)_transparent]"
      >
        {showOptions ? (
          <>
            {options.map((opt, index) => {
              const active = highlightIndex === index
              return (
                <li key={opt.id} role="presentation">
                  <button
                    id={`${optionListId}-option-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    {...{ [FILTER_COMBOBOX_OPTION_INDEX_ATTR]: String(index) }}
                    aria-selected={active}
                    title={
                      opt.secondaryLabel?.trim()
                        ? `${opt.label} | ${opt.secondaryLabel.trim()}`
                        : opt.label
                    }
                    className={cn(
                      'relative flex w-full items-start gap-2.5 border-l-2 px-3 py-2 text-left transition-colors',
                      active
                        ? 'border-l-amber-600 bg-amber-100/90 text-stone-950'
                        : 'border-l-transparent text-stone-800 hover:border-l-amber-400/80 hover:bg-[#f3e9d8]',
                    )}
                    onPointerDown={handleOptionPointerDown(index)}
                    onMouseEnter={() => setHighlightIndex(index)}
                  >
                    {showSerialNumbers ? (
                      <span
                        className={cn(
                          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border text-[9px] font-bold tabular-nums',
                          active
                            ? 'border-amber-700 bg-amber-600 text-white'
                            : 'border-stone-400 bg-white text-stone-500',
                        )}
                        aria-hidden
                      >
                        {index + 1}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold tracking-tight leading-snug">
                        {opt.label}
                      </span>
                      {opt.secondaryLabel?.trim() ? (
                        <span className="mt-0.5 block truncate text-[11px] font-medium text-stone-500">
                          {opt.secondaryLabel.trim()}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              )
            })}
            {extraActions.map((action, actionIndex) => {
              const index = options.length + actionIndex
              const active = highlightIndex === index
              return (
                <li key={action.key} role="presentation" className="border-t border-stone-300/80">
                  <button
                    id={`${optionListId}-option-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    {...{ [FILTER_COMBOBOX_OPTION_INDEX_ATTR]: String(index) }}
                    aria-selected={active}
                    className={cn(
                      'flex w-full items-center gap-2 border-l-2 px-3 py-2.5 text-left text-[12px] font-semibold transition-colors',
                      'whitespace-normal break-words',
                      active
                        ? 'border-l-amber-600 bg-amber-100 text-amber-950'
                        : 'border-l-transparent text-amber-800 hover:border-l-amber-500 hover:bg-amber-50 hover:text-amber-950',
                      action.className,
                    )}
                    onPointerDown={handleOptionPointerDown(index)}
                    onMouseEnter={() => setHighlightIndex(index)}
                  >
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center border border-amber-700/50 bg-amber-500/15 text-[11px] font-bold text-amber-800"
                      aria-hidden
                    >
                      +
                    </span>
                    <span>{action.label}</span>
                  </button>
                </li>
              )
            })}
          </>
        ) : (
          <li className="px-3 py-4 text-center">
            <p className="text-[12px] font-semibold text-stone-700">No Results Found</p>
            <p className="mt-0.5 text-[11px] text-stone-500">Try Another Spelling, or Add a New Value.</p>
          </li>
        )}
      </ul>
    </div>
  ) : null

  return (
    <div className={cn('relative', className)}>
      {multiline ? (
        <Textarea
          ref={inputRef as RefObject<HTMLTextAreaElement>}
          id={inputId}
          value={value}
          disabled={disabled}
          onChange={onFieldChange}
          onFocus={onFieldFocus}
          onBlur={onFieldBlur}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          rows={rows}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? optionListId : undefined}
          aria-activedescendant={
            showList && highlightIndex >= 0 ? `${optionListId}-option-${highlightIndex}` : undefined
          }
          className={cn(
            'min-h-0 resize-none whitespace-pre-wrap break-words',
            inputClassName,
          )}
        />
      ) : (
        <Input
          ref={inputRef as RefObject<HTMLInputElement>}
          id={inputId}
          value={value}
          disabled={disabled}
          onChange={onFieldChange}
          onFocus={onFieldFocus}
          onBlur={onFieldBlur}
          onClick={() => onOpenChange(true)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className={cn(
            'h-8 rounded-none border-0 bg-stone-50 shadow-none',
            'focus-visible:border-transparent focus-visible:bg-stone-50 focus-visible:ring-0',
            '[&:-webkit-autofill]:[box-shadow:inset_0_0_0_1000px_rgb(250_250_249)]',
            inputClassName,
          )}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? optionListId : undefined}
          aria-activedescendant={
            showList && highlightIndex >= 0 ? `${optionListId}-option-${highlightIndex}` : undefined
          }
        />
      )}
      {dropdownList ? createPortal(dropdownList, document.body) : null}
    </div>
  )
}
