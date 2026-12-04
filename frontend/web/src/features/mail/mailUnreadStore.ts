import { useSyncExternalStore } from 'react'

/**
 * The INBOX unread count, shared by the header's Email Assistant button (which checks the mailbox every couple of
 * minutes) and the mail screen (which knows at once when a mail is read, moved or deleted).
 */
let unread: number | null = null
const listeners = new Set<() => void>()

export function setMailUnread(next: number | null) {
  const value = next === null ? null : Math.max(0, Math.floor(next))
  if (value === unread) return
  unread = value
  for (const listener of listeners) listener()
}

export const getMailUnread = () => unread

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** null until the mailbox has answered once (or when no mailbox is connected). */
export function useMailUnread(): number | null {
  return useSyncExternalStore(subscribe, getMailUnread)
}
