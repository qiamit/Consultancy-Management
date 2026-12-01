import { supabase } from '@/lib/supabaseClient'

export type AuditHistoryEntry = {
  id: number
  action: string
  changed_at: string
  changed_by: string | null
  changed_by_name: string | null
  changed_via: string | null
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

export async function getAuditHistory(
  table: string,
  rowId: string,
  limit = 50,
): Promise<AuditHistoryEntry[]> {
  const { data, error } = await supabase.rpc('get_audit_history', {
    p_table: table,
    p_row_id: rowId,
    p_limit: limit,
  })
  if (error) throw error
  return (Array.isArray(data) ? data : []).map((raw) => {
    const row = raw as Record<string, unknown>
    return {
      id: Number(row.id ?? 0),
      action: String(row.action ?? ''),
      changed_at: String(row.changed_at ?? ''),
      changed_by: row.changed_by == null ? null : String(row.changed_by),
      changed_by_name: row.changed_by_name == null ? null : String(row.changed_by_name),
      changed_via: row.changed_via == null ? null : String(row.changed_via),
      old_data: asRecord(row.old_data),
      new_data: asRecord(row.new_data),
    }
  })
}

/** A child table whose rows belong to the record (e.g. the module data and files of a licence). */
export type AuditRelatedTable = {
  table: string
  /** Column on the child table that holds the parent record's id. */
  foreignKey: string
  /** What the child row is called in the history ("Module Data", "File" …). */
  label: string
  /** Column whose value names the child row (module_kind, file_name …). */
  nameColumn?: string
  /**
   * Look up the live child ids so their updates are found (an update row stores only the changed
   * columns, not the parent id). Leave off for tables with many rows per record: their created /
   * deleted rows are still found through the parent id stored in the audit row.
   */
  matchLiveIds?: boolean
}

export type AuditScope = {
  table: string
  rowId: string
  related?: AuditRelatedTable[]
}

export type AuditTimelineEntry = AuditHistoryEntry & {
  table_name: string
  row_id: string | null
  /** Set for rows of a related table: "Module Data — Factory Layout", "File — licence.pdf". */
  context: string | null
}

export type AuditTimelinePage = {
  entries: AuditTimelineEntry[]
  /** Pass as `beforeId` to load the next (older) page; null when there is no more. */
  nextBeforeId: number | null
  /** id → display text for the records that changed fields point to (client, IS code, user …). */
  references: Record<string, string>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Columns that point to another record, and where that record's display name lives. */
const REFERENCE_COLUMNS: Record<string, { table: string; nameColumn: string }> = {
  client_id: { table: 'clients', nameColumn: 'company_name' },
  is_code_id: { table: 'is_codes', nameColumn: 'is_number' },
  certification_scheme_id: { table: 'certification_schemes', nameColumn: 'name' },
  created_by: { table: 'user_profiles', nameColumn: 'full_name' },
  archived_by: { table: 'user_profiles', nameColumn: 'full_name' },
}

function humanizeName(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

async function fetchNames(table: string, nameColumn: string, ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {}
  if (ids.length === 0) return names
  const { data, error } = await supabase.from(table).select(`id, ${nameColumn}`).in('id', ids.slice(0, 200))
  // A lookup the user may not read (or a missing table) only costs the friendly name.
  if (error) return names
  for (const raw of (data ?? []) as unknown as Record<string, unknown>[]) {
    const id = String(raw.id ?? '')
    const name = String(raw[nameColumn] ?? '').trim()
    if (id && name) names[id] = name
  }
  return names
}

/** True when the signed-in user may not read change history (admins with a verified session only). */
export function isAuditForbiddenError(err: unknown): boolean {
  const anyErr = err as { code?: string; message?: string }
  const code = String(anyErr?.code ?? '')
  const message = String(anyErr?.message ?? err ?? '')
  return code === '42501' || message.includes('42501') || /only laboratory director\/admin/i.test(message)
}

/**
 * One page of the change history of a record and of its related child rows, newest first.
 * Reads `audit_log` directly (admin-only by RLS); the first page also calls `get_audit_history`,
 * which raises 42501 for everyone else, so "no access" is not mistaken for "no changes".
 */
export async function fetchAuditTimelinePage(
  scope: AuditScope,
  options: { limit?: number; beforeId?: number | null } = {},
): Promise<AuditTimelinePage> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
  const beforeId = options.beforeId ?? null
  // The ids go into a PostgREST filter string: refuse anything that could change its meaning.
  if (!/^[A-Za-z0-9_.:-]+$/.test(scope.rowId) || !/^[a-z0-9_]+$/.test(scope.table)) {
    throw new Error('Change history needs a saved record.')
  }

  if (beforeId == null) {
    const probe = await supabase.rpc('get_audit_history', { p_table: scope.table, p_row_id: scope.rowId, p_limit: 1 })
    if (probe.error) throw probe.error
  }

  const related = scope.related ?? []
  const childNames: Record<string, string> = {}
  const filters = [`and(table_name.eq.${scope.table},row_id.eq.${scope.rowId})`]
  await Promise.all(
    related.map(async (child) => {
      // Created / deleted child rows carry the parent id in the stored row.
      filters.push(`and(table_name.eq.${child.table},new_data->>${child.foreignKey}.eq.${scope.rowId})`)
      filters.push(`and(table_name.eq.${child.table},old_data->>${child.foreignKey}.eq.${scope.rowId})`)
      if (!child.matchLiveIds) return
      const columns = child.nameColumn ? `id, ${child.nameColumn}` : 'id'
      const { data, error } = await supabase.from(child.table).select(columns).eq(child.foreignKey, scope.rowId).limit(150)
      if (error) return
      const ids: string[] = []
      for (const raw of (data ?? []) as unknown as Record<string, unknown>[]) {
        const id = String(raw.id ?? '')
        if (!UUID_RE.test(id)) continue
        ids.push(id)
        const name = child.nameColumn ? String(raw[child.nameColumn] ?? '').trim() : ''
        if (name) childNames[id] = name
      }
      if (ids.length > 0) filters.push(`and(table_name.eq.${child.table},row_id.in.(${ids.join(',')}))`)
    }),
  )

  let query = supabase
    .from('audit_log')
    .select('id, table_name, row_id, action, changed_at, changed_by, changed_via, old_data, new_data')
    .or(filters.join(','))
    .order('id', { ascending: false })
    .limit(limit + 1)
  if (beforeId != null) query = query.lt('id', beforeId)
  const { data, error } = await query
  if (error) throw error

  const rawRows = (Array.isArray(data) ? data : []) as unknown as Record<string, unknown>[]
  const pageRows = rawRows.slice(0, limit)

  // Names for "who" and for the records that changed columns point to.
  const wanted = new Map<string, { table: string; nameColumn: string; ids: Set<string> }>()
  const want = (table: string, nameColumn: string, id: unknown) => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) return
    const key = `${table}:${nameColumn}`
    const entry = wanted.get(key) ?? { table, nameColumn, ids: new Set<string>() }
    entry.ids.add(id)
    wanted.set(key, entry)
  }
  for (const row of pageRows) {
    want('user_profiles', 'full_name', row.changed_by)
    for (const side of [asRecord(row.old_data), asRecord(row.new_data)]) {
      if (!side) continue
      for (const [column, target] of Object.entries(REFERENCE_COLUMNS)) want(target.table, target.nameColumn, side[column])
    }
  }
  const references: Record<string, string> = {}
  await Promise.all(
    [...wanted.values()].map(async (entry) => {
      Object.assign(references, await fetchNames(entry.table, entry.nameColumn, [...entry.ids]))
    }),
  )

  const entries = pageRows.map((row): AuditTimelineEntry => {
    const tableName = String(row.table_name ?? '')
    const rowId = row.row_id == null ? null : String(row.row_id)
    const oldData = asRecord(row.old_data)
    const newData = asRecord(row.new_data)
    const changedBy = row.changed_by == null ? null : String(row.changed_by)
    const child = tableName === scope.table ? undefined : related.find((item) => item.table === tableName)
    let context: string | null = null
    if (child) {
      const stored = child.nameColumn ? (newData?.[child.nameColumn] ?? oldData?.[child.nameColumn]) : null
      const name = String(stored ?? (rowId ? childNames[rowId] : '') ?? '').trim()
      // Kinds are stored as slugs ("factory-layout"); file names and the like are shown as saved.
      const shown = /^[a-z0-9]+([_-][a-z0-9]+)*$/.test(name) ? humanizeName(name) : name
      context = shown ? `${child.label} — ${shown}` : child.label
    }
    return {
      id: Number(row.id ?? 0),
      table_name: tableName,
      row_id: rowId,
      action: String(row.action ?? ''),
      changed_at: String(row.changed_at ?? ''),
      changed_by: changedBy,
      changed_by_name: changedBy ? (references[changedBy] ?? 'Unknown User') : 'System',
      changed_via: row.changed_via == null ? null : String(row.changed_via),
      old_data: oldData,
      new_data: newData,
      context,
    }
  })

  const last = entries[entries.length - 1]
  return {
    entries,
    nextBeforeId: rawRows.length > limit && last ? last.id : null,
    references,
  }
}
