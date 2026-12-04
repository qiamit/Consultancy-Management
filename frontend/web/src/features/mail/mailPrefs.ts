import { useSyncExternalStore } from 'react'

/**
 * Pictures a mail brings from the internet (owner, 4 Dec 2026: they should simply show, as in Apple Mail).
 * Shown by default; someone who would rather be asked mail by mail can switch that off in the list's options.
 * Kept in this browser only.
 */
const KEY = 'qe-mail-load-pictures'
const listeners = new Set<() => void>()

const read = (): boolean => {
  try {
    return window.localStorage.getItem(KEY) !== 'ask'
  } catch {
    return true
  }
}

export function setLoadPictures(auto: boolean) {
  try {
    window.localStorage.setItem(KEY, auto ? 'auto' : 'ask')
  } catch {
    // Storage can be blocked; the choice then lasts for this page only (nothing to remember it with).
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useLoadPictures(): boolean {
  return useSyncExternalStore(subscribe, read)
}
