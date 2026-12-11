import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  limsDialogCenterClass,
  limsDialogSidebarOverlayClass,
  limsDialogSidebarPortalClass,
} from '@/lib/limsThemeUi'
import { preventFormDialogFocusOutside } from '@/lib/formDialogOpenChange'
import {
  elementFromEventTarget,
  isFilterComboboxDropdownTarget,
} from '@/features/sample-handling/receiving/FilterCombobox'

function isRadixSelectPortalTarget(target: EventTarget | null): boolean {
  const el = elementFromEventTarget(target)
  if (!el) return false
  return Boolean(
    el.closest('[data-radix-select-content]') ||
      el.closest('[data-radix-dropdown-menu-content]') ||
      el.closest('[data-radix-popper-content-wrapper]'),
  )
}

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogClose = DialogPrimitive.Close

export type DialogLayer = 'default' | 'nested' | 'stacked' | 'top' | 'overlay' | 'above'

const dialogLayerZClass = (layer: DialogLayer) => {
  if (layer === 'nested') return 'z-[60]'
  if (layer === 'stacked') return 'z-[70]'
  if (layer === 'top') return 'z-[80]'
  if (layer === 'overlay') return 'z-[90]'
  if (layer === 'above') return 'z-[100]'
  return 'z-50'
}

const DialogPortal = ({
  children,
  layer = 'default',
  className,
  ...props
}: DialogPrimitive.DialogPortalProps & { layer?: DialogLayer; className?: string }) => (
  <DialogPrimitive.Portal {...props}>
    <div
      className={cn(
        'fixed inset-0 flex items-start justify-center sm:items-center',
        dialogLayerZClass(layer),
        className,
      )}
    >
      {children}
    </div>
  </DialogPrimitive.Portal>
)
DialogPortal.displayName = DialogPrimitive.Portal.displayName

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { layer?: DialogLayer }
>(({ className, layer = 'default', ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'ui-dialog-overlay fixed inset-0 bg-background/80 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      dialogLayerZClass(layer),
      className,
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

function preventOutsideIfComboboxDropdown(
  e: {
    preventDefault: () => void
    target: EventTarget | null
    detail?: { originalEvent?: Event }
  },
) {
  const original = e.detail?.originalEvent
  const path =
    original && typeof original.composedPath === 'function' ? original.composedPath() : []
  const targets: EventTarget[] = [
    ...path,
    original?.target,
    e.target,
  ].filter((node): node is EventTarget => node != null)

  if (targets.some((t) => isFilterComboboxDropdownTarget(t) || isRadixSelectPortalTarget(t))) {
    e.preventDefault()
  }
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /** Keep form dialogs open when focus leaves due to tab switch */
    persistOnFocusLoss?: boolean
    /** Render the top-right close control (default true) */
    showCloseButton?: boolean
    /** Raise nested dialogs above an already-open parent; stacked=3rd, top=4th, overlay=5th, above=6th */
    layer?: DialogLayer
    /** Optional classes for the dimmed backdrop (e.g. leave app sidebar uncovered) */
    overlayClassName?: string
    /** Optional classes for the full-screen portal flex wrapper (centering region). */
    portalClassName?: string
  }
>(
  (
    {
      className,
      children,
      persistOnFocusLoss,
      showCloseButton = true,
      layer = 'default',
      /** Pass empty string to cover full viewport including sidebar. */
      overlayClassName = limsDialogSidebarOverlayClass,
      portalClassName = limsDialogSidebarPortalClass,
      onFocusOutside,
      onPointerDownOutside,
      onInteractOutside,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref,
  ) => (
    <DialogPortal layer={layer} className={portalClassName || undefined}>
      <DialogOverlay layer={layer} className={overlayClassName || undefined} />
      <DialogPrimitive.Content
        ref={ref}
        aria-describedby={ariaDescribedBy ?? undefined}
        onFocusOutside={(e) => {
          if (persistOnFocusLoss) preventFormDialogFocusOutside(e)
          preventOutsideIfComboboxDropdown(e)
          onFocusOutside?.(e)
        }}
        onPointerDownOutside={(e) => {
          preventOutsideIfComboboxDropdown(e)
          onPointerDownOutside?.(e)
        }}
        onInteractOutside={(e) => {
          preventOutsideIfComboboxDropdown(e)
          onInteractOutside?.(e)
        }}
        className={cn(
          // Center in main content area (--app-dialog-center-x). Full-bleed sheets override left/top/translate.
          'ui-dialog fixed grid w-[min(32rem,calc(100vw-1.5rem))] max-w-lg max-h-[92dvh] gap-4 overflow-y-auto rounded-none border-2 border-stone-600 bg-background p-6 shadow-lg ring-1 ring-amber-700/20 duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-bottom-5 data-[state=open]:slide-in-from-bottom-5 sm:rounded-none',
          limsDialogCenterClass,
          dialogLayerZClass(layer),
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close
            className="ui-dialog-close absolute right-2 top-2 z-10 flex h-9 w-9 items-center sm:h-7 sm:w-7 justify-center rounded-none border !border-red-600 !bg-red-600 !text-white shadow-sm ring-offset-background transition-colors hover:!border-red-700 hover:!bg-red-700 hover:!text-white focus:outline-none focus:ring-2 focus:!ring-red-500 focus:ring-offset-2 disabled:pointer-events-none"
            aria-label="Close"
          >
            <X className="h-3.5 w-3.5 !text-white" strokeWidth={2.75} aria-hidden />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  ),
)
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col space-y-1.5 text-center sm:text-left', className)} {...props} />
)
DialogHeader.displayName = 'DialogHeader'

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)} {...props} />
)
DialogFooter.displayName = 'DialogFooter'

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title ref={ref} className={cn('text-lg font-semibold leading-none tracking-tight', className)} {...props} />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description ref={ref} className={cn('text-sm text-muted-foreground', className)} {...props} />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
