/**
 * Export helpers for server-paged lists: an export covers every row matching the list's search and
 * filters (all pages), or only the ticked rows when some are ticked.
 */

export type ExportPage<T> = { rows: T[]; total: number }
export type ExportPageFetcher<T> = (page: number, pageSize: number) => Promise<ExportPage<T>>
export type ExportProgress = (loaded: number, total: number) => void

/** Rows fetched per request while exporting (well under the API row cap). */
export const EXPORT_PAGE_SIZE = 200
/** Stops a runaway loop if the server keeps reporting more rows than it returns. */
const MAX_EXPORT_PAGES = 500

/** Loops the list's own paged fetch (same filters and sort) until every matching row is loaded. */
export async function fetchAllPages<T>(
  fetchPage: ExportPageFetcher<T>,
  options: { pageSize?: number; getId?: (row: T) => string; onProgress?: ExportProgress } = {},
): Promise<T[]> {
  const pageSize = options.pageSize ?? EXPORT_PAGE_SIZE
  const all: T[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= MAX_EXPORT_PAGES; page += 1) {
    const { rows, total } = await fetchPage(page, pageSize)
    for (const row of rows) {
      // A row saved while the export runs can move to the next page; keep it once.
      const id = options.getId?.(row)
      if (id) {
        if (seen.has(id)) continue
        seen.add(id)
      }
      all.push(row)
    }
    options.onProgress?.(all.length, Math.max(total, all.length))
    if (rows.length < pageSize || page * pageSize >= total) break
  }
  return all
}

/**
 * Rows for an export: the ticked rows when any are ticked (also those ticked on other pages),
 * otherwise every row matching the current search and filters.
 */
export async function collectExportRows<T>(params: {
  selectedIds: ReadonlySet<string>
  /** Rows of the page on screen: used as-is when every ticked row is among them. */
  pageRows: T[]
  getId: (row: T) => string
  fetchPage: ExportPageFetcher<T>
  onProgress?: ExportProgress
}): Promise<T[]> {
  const { selectedIds, pageRows, getId, fetchPage, onProgress } = params
  if (selectedIds.size > 0) {
    const onPage = pageRows.filter((row) => selectedIds.has(getId(row)))
    if (onPage.length === selectedIds.size) return onPage
  }
  const all = await fetchAllPages(fetchPage, { getId, onProgress })
  return selectedIds.size > 0 ? all.filter((row) => selectedIds.has(getId(row))) : all
}

/** Splits ids into chunks small enough for one `.in('id', …)` request. */
export function chunkIds(ids: string[], size = 100): string[][] {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size))
  return chunks
}

/** Footer / toast text after an export: "Exported N of N" for a whole list, the ticked count otherwise. */
export function exportDoneNote(count: number, tickedOnly: boolean): string {
  return tickedOnly ? `Exported ${count} Ticked Row(s).` : `Exported ${count} of ${count}.`
}

/** Footer text while pages are being fetched. */
export function exportProgressNote(loaded: number, total: number): string {
  return `Preparing Export… ${loaded} of ${total}`
}
