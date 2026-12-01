import { useCallback, useEffect, useRef } from 'react'

/** Form state as text, without the random row keys that differ every time a form is built. */
function formFingerprint(value: unknown): string {
  return JSON.stringify(value, (key, v) => (key === 'key' ? undefined : v))
}

/**
 * Tells whether the user changed an open form.
 *
 * Screens fill some fields on their own after a form opens (terms, notes, signature), so the form at
 * open time is not a fair "before". Instead the "before" is taken at the user's first touch inside the
 * form (pointer down or key down, which come before the change), and the form counts as changed only
 * when it then differs from that. Call `reset()` whenever a form is opened, saved or closed.
 * While a changed form is open, reloading or leaving the page asks the browser's own "Leave site?".
 */
export function useUnsavedChangesGuard<T>(value: T, open: boolean) {
  const latestRef = useRef(value)
  const beforeRef = useRef<string | null>(null)

  useEffect(() => {
    latestRef.current = value
  }, [value])

  const reset = useCallback(() => {
    beforeRef.current = null
  }, [])

  const markTouched = useCallback(() => {
    if (beforeRef.current == null) beforeRef.current = formFingerprint(latestRef.current)
  }, [])

  const isDirty = useCallback(
    () => beforeRef.current != null && formFingerprint(latestRef.current) !== beforeRef.current,
    [],
  )

  useEffect(() => {
    if (!open) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [open, isDirty])

  return { reset, markTouched, isDirty }
}

export const UNSAVED_CLOSE_MESSAGE =
  'You Have Changes That Are Not Saved. Close This Form and Lose Them?'
