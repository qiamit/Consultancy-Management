import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabaseClient'
import { markRunsSeen, type AssistantTaskRun } from './assistantStore'

/**
 * What the QE Assistant tells the admin about: anything where the AI needs them. New mail is not here any more
 * (owner, 4 Dec 2026): mail has its own Email Assistant with its own unread badge.
 */
export type NoticeKind = 'confirm' | 'question' | 'reply' | 'failed' | 'task'

export type AssistantNotice = {
  id: string
  kind: NoticeKind
  title: string
  detail: string
  /** Shorter text for the popup, when the detail is long. */
  brief?: string
  at: string
  /** Scheduled task notices: the result. */
  runId?: string
}

const POLL_MS = 60 * 1000
const MAX_TOASTS_PER_CHECK = 3
const TOAST_MS = 8000
const TOAST_TEXT_CHARS = 140
async function fetchRunNotices(): Promise<AssistantNotice[]> {
  const { data, error } = await supabase
    .from('assistant_task_runs')
    .select('id, task_id, started_at, status, agent')
    .eq('seen', false)
    .neq('status', 'running')
    .order('started_at', { ascending: false })
    .limit(30)
  if (error || !data?.length) return []
  const runs = data as Array<Pick<AssistantTaskRun, 'id' | 'task_id' | 'started_at' | 'status' | 'agent'>>
  const { data: tasks } = await supabase.from('assistant_tasks').select('id, title').in('id', [...new Set(runs.map((r) => r.task_id))])
  const titles = new Map((tasks ?? []).map((t) => [String(t.id), String(t.title)]))
  return runs.map((r) => {
    const title = titles.get(r.task_id) ?? 'Scheduled Task'
    const waiting = (r.agent?.proposals ?? []).filter((p) => !r.agent?.applied?.[p.key]).length
    const base = { id: `run:${r.id}`, at: r.started_at, runId: r.id }
    if (r.status === 'error') return { ...base, kind: 'failed' as const, title: `Task Failed: ${title}`, detail: 'Open Tasks to See What Went Wrong.' }
    if (waiting) return { ...base, kind: 'confirm' as const, title: `Needs Your Confirmation: ${title}`, detail: `${waiting} Change${waiting === 1 ? '' : 's'} Waiting in Tasks.` }
    return { ...base, kind: 'task' as const, title: `Result Ready: ${title}`, detail: 'Open Tasks to Read It.' }
  })
}

/**
 * The admin's notices: scheduled-task results, checked every minute, plus what the chat reports while the panel is
 * not in view. Each new one also shows as a toast; `onOpen` opens the list from it.
 */
export function useAssistantNotices(enabled: boolean, onOpen: () => void) {
  const [saved, setSaved] = useState<AssistantNotice[]>([])
  const [chat, setChat] = useState<AssistantNotice[]>([])
  const shown = useRef<Set<string> | null>(null)
  const onOpenRef = useRef(onOpen)
  useEffect(() => {
    onOpenRef.current = onOpen
  }, [onOpen])

  const announce = useCallback((fresh: AssistantNotice[]) => {
    const action = {
      label: 'Open',
      onClick: () => {
        // The list shows them all now.
        for (const n of fresh) toast.dismiss(n.id)
        onOpenRef.current()
      },
    }
    if (fresh.length > MAX_TOASTS_PER_CHECK) {
      toast(`${fresh.length} New Notifications`, { description: 'QE Assistant', action, duration: TOAST_MS })
      return
    }
    for (const n of fresh) {
      toast(n.title, { id: n.id, description: (n.brief ?? n.detail).slice(0, TOAST_TEXT_CHARS), action, duration: TOAST_MS })
    }
  }, [])

  const refresh = useCallback(async () => {
    const next = await fetchRunNotices()
    setSaved(next)
    // The first check of a visit only sets the starting point: what was already there shows in the list, without toasts.
    if (shown.current) announce(next.filter((n) => !shown.current?.has(n.id)))
    shown.current = new Set([...(shown.current ?? []), ...next.map((n) => n.id)])
  }, [announce])

  useEffect(() => {
    if (!enabled) return
    const check = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => undefined)
    }
    check()
    const timer = window.setInterval(check, POLL_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [enabled, refresh])

  /** From the chat, when the admin is not looking at it. */
  const addChatNotice = useCallback(
    (notice: Pick<AssistantNotice, 'kind' | 'title' | 'detail'>) => {
      const full: AssistantNotice = { ...notice, id: `chat:${Date.now()}`, at: new Date().toISOString() }
      setChat((prev) => [full, ...prev])
      announce([full])
    },
    [announce],
  )

  const clearChatNotices = useCallback(() => setChat([]), [])

  const dismiss = useCallback((notice: AssistantNotice) => {
    if (notice.id.startsWith('chat:')) {
      setChat((prev) => prev.filter((n) => n.id !== notice.id))
      return
    }
    setSaved((prev) => prev.filter((n) => n.id !== notice.id))
    if (notice.runId) void markRunsSeen([notice.runId])
  }, [])

  const clearAll = useCallback(() => {
    setSaved((prev) => {
      void markRunsSeen(prev.flatMap((n) => (n.runId ? [n.runId] : [])))
      return []
    })
    setChat([])
  }, [])

  return { notices: [...chat, ...saved], refresh, addChatNotice, clearChatNotices, dismiss, clearAll }
}
