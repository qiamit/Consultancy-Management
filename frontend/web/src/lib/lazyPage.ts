import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/** Staff and customer logins only ever see their own pages. */
type PageArea = 'staff' | 'portal'

const RELOADED_AT_KEY = 'app.pageLoadReloadedAt'
/** One automatic reload per minute at most, so a file that is really missing cannot loop. */
const RELOAD_GAP_MS = 60_000

const pageLoaders: Record<PageArea, Array<() => Promise<unknown>>> = { staff: [], portal: [] }

/** Browsers word a failed `import()` differently (Chrome, Firefox, Safari). */
export function isPageLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /dynamically imported module|importing a module script failed|module script|unable to preload/i.test(message)
}

/**
 * After a release the open tab still asks for the previous release's files. Load the new release once;
 * the address has already changed to the page that was opened, so the reload lands there.
 */
function reloadForNewRelease(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_AT_KEY) ?? 0)
    if (Date.now() - last < RELOAD_GAP_MS) return false
    window.sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()))
  } catch {
    // No session storage: without the guard a reload could loop, so show the error instead.
    return false
  }
  window.location.reload()
  return true
}

/** A page that is downloaded when it is first opened, instead of with the whole app. */
export function lazyPage<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
  area: PageArea = 'staff',
): LazyExoticComponent<ComponentType<Props>> {
  pageLoaders[area].push(load)
  return lazy(() =>
    load().catch((error: unknown) => {
      // Never settles while the browser reloads, so no error flashes on the screen.
      if (isPageLoadError(error) && reloadForNewRelease()) return new Promise<never>(() => {})
      throw error
    }),
  )
}

type NetworkInformation = { saveData?: boolean; effectiveType?: string }

function onSlowOrMeteredLink(): boolean {
  const link = (navigator as Navigator & { connection?: NetworkInformation }).connection
  return Boolean(link?.saveData) || /2g/.test(link?.effectiveType ?? '')
}

function whenIdle(run: () => void) {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 4000 })
  else window.setTimeout(run, 400)
}

const warmedUp = new Set<PageArea>()

/**
 * Once the first screen is up, download the other pages one by one while the browser is idle, so the next click
 * opens at once and an open tab keeps working through a release. A failed download is retried when the page is opened.
 */
export function warmUpPages(area: PageArea) {
  if (warmedUp.has(area) || onSlowOrMeteredLink()) return
  warmedUp.add(area)
  const queue = [...pageLoaders[area]]
  const next = () => {
    const load = queue.shift()
    if (!load) return
    whenIdle(() => {
      load().then(next, () => undefined)
    })
  }
  next()
}
