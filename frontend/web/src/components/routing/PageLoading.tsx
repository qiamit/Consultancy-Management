import { Suspense, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'

export function PageLoading() {
  return (
    <div role="status" className="flex min-h-[40vh] items-center justify-center gap-2 text-sm text-stone-600">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      Loading…
    </div>
  )
}

/**
 * Shows "Loading…" while a page's files are downloaded. Keyed by path, so a click on another page answers at once
 * instead of leaving the old page on the screen until the download ends.
 */
export function PageSuspense({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return (
    <Suspense key={pathname} fallback={<PageLoading />}>
      {children}
    </Suspense>
  )
}
