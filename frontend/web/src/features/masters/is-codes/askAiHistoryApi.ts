/** Ask AI's kept questions and answers (table ask_ai_chats, staff only). */
import { supabase } from '@/lib/supabaseClient'
import type { AskSource } from './isLibraryAsk'

export type AskVerdict = 'right' | 'wrong'

export type AskRecord = {
  id: string
  is_code_id: string | null
  is_label: string
  asked_by_name: string
  asked_at: string
  question: string
  answer: string
  sources: AskSource[]
  model: string | null
  verdict: AskVerdict | null
  correction: string | null
  verdict_at: string | null
}

const COLUMNS = 'id, is_code_id, is_label, asked_by_name, asked_at, question, answer, sources, model, verdict, correction, verdict_at'

/** Which chat a screen shows: one IS Code's, Ask over the whole library, or every chat (the history list). */
export type AskScope = { kind: 'code'; isCodeId: string; isLabel: string } | { kind: 'library' } | { kind: 'all' }

export async function saveAsk(
  scope: AskScope,
  chat: { question: string; answer: string; sources: AskSource[]; model: string | null; withFiles: boolean },
): Promise<string> {
  const { data, error } = await supabase
    .from('ask_ai_chats')
    .insert({
      is_code_id: scope.kind === 'code' ? scope.isCodeId : null,
      is_label: scope.kind === 'code' ? scope.isLabel : '',
      question: chat.question,
      answer: chat.answer,
      sources: chat.sources,
      model: chat.model,
      with_files: chat.withFiles,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  return (data as { id: string }).id
}

/** Newest first. `search` looks in the question, the answer, the correction and the IS label. */
export async function listAsks(input: {
  scope: AskScope
  search?: string
  verdict?: AskVerdict | 'unmarked' | ''
  offset?: number
  limit: number
}): Promise<AskRecord[]> {
  let query = supabase.from('ask_ai_chats').select(COLUMNS).order('asked_at', { ascending: false })
  if (input.scope.kind === 'code') query = query.eq('is_code_id', input.scope.isCodeId)
  // An IS Code that was deleted keeps its label, so its chats do not turn into library chats.
  if (input.scope.kind === 'library') query = query.is('is_code_id', null).eq('is_label', '')
  if (input.verdict === 'unmarked') query = query.is('verdict', null)
  else if (input.verdict) query = query.eq('verdict', input.verdict)
  // Characters that would break PostgREST's or() filter are searched as "any character".
  const words = (input.search ?? '').trim().replace(/[,()"\\%*]+/g, '_')
  if (words) query = query.or(['question', 'answer', 'correction', 'is_label'].map((c) => `${c}.ilike.%${words}%`).join(','))
  const from = input.offset ?? 0
  const { data, error } = await query.range(from, from + input.limit - 1)
  if (error) throw new Error(error.message)
  return (data ?? []) as AskRecord[]
}

export async function markAsk(id: string, verdict: AskVerdict | null, correction: string | null): Promise<void> {
  const { error } = await supabase.from('ask_ai_chats').update({ verdict, correction }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** The marked chats (newest first) that can teach the next answer: one IS Code's, or every one for the whole library. */
export async function listMarked(scope: AskScope): Promise<AskRecord[]> {
  let query = supabase.from('ask_ai_chats').select(COLUMNS).not('verdict', 'is', null).order('asked_at', { ascending: false })
  if (scope.kind === 'code') query = query.eq('is_code_id', scope.isCodeId)
  const { data, error } = await query.limit(400)
  if (error) throw new Error(error.message)
  return (data ?? []) as AskRecord[]
}

/** Every chat that matches (for the export), read page by page. */
export async function listAllAsks(input: { search?: string; verdict?: AskVerdict | 'unmarked' | '' }): Promise<AskRecord[]> {
  const all: AskRecord[] = []
  const step = 500
  for (let offset = 0; offset < 20_000; offset += step) {
    const rows = await listAsks({ scope: { kind: 'all' }, search: input.search, verdict: input.verdict, offset, limit: step })
    all.push(...rows)
    if (rows.length < step) break
  }
  return all
}
