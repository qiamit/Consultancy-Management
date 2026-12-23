import { useEffect, type MutableRefObject } from 'react'
import { peekDocumentNumber, type NumberPreview } from './documentSeriesApi'

/**
 * The financial year is part of a document number, so the preview on a New form follows the document's date.
 * `replace` must swap the number only while the form still shows the old preview.
 */
export function useSeriesNumberForDate(input: {
  kind: string
  date: string
  enabled: boolean
  shownRef: MutableRefObject<NumberPreview | null>
  replace: (from: string, to: string) => void
}) {
  const { kind, date, enabled, shownRef, replace } = input
  useEffect(() => {
    const shown = shownRef.current
    if (!enabled || !date || !shown?.preview) return
    let cancelled = false
    void peekDocumentNumber(kind, date)
      .then((next) => {
        if (cancelled || shownRef.current !== shown || next === shown.number) return
        shownRef.current = { number: next, preview: true }
        replace(shown.number, next)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [kind, date, enabled, shownRef, replace])
}
