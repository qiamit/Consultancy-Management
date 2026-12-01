import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { limsPageShellClass, limsPanelClass } from '@/lib/limsThemeUi'

export function BookChrome({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className={`${limsPageShellClass} space-y-3 p-3 sm:p-4`}>
      <div className={`${limsPanelClass} p-3 sm:p-4`}>
        <h1 className="text-lg font-semibold text-stone-900">{title}</h1>
        {hint ? <p className="mt-1 text-sm text-stone-600">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

/** Placeholder rows shown while a book list is being fetched. */
export function BookListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2" role="status" aria-live="polite" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-9 w-full rounded-none" />
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  )
}
