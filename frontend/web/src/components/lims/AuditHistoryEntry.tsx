import { useState } from 'react'
import { formatDateByPreference } from '@/lib/appDateFormat'
import type { AuditTimelineEntry } from '@/lib/auditApi'
import { cn, formatDateTime } from '@/lib/utils'

const TRUNCATE_AT = 80
/** Changed fields listed per entry before "+N More" (a module save can touch a whole table). */
const MAX_FIELDS_SHOWN = 40
const MAX_DEPTH = 4

/** Bookkeeping columns: they change on every save and say nothing to the reader. */
const NOISE_FIELDS = new Set([
  'id',
  'created_at',
  'created_by',
  'updated_at',
  'updated_by',
  'archived_by',
  'last_sync_at',
  'oauth_expires_at',
  'search_vector',
  'storage_path',
  'portal_password',
])
/** Never shown, whatever the table (the database strips these too; this is the second lock). */
const SECRET_FIELD_RE = /(password|passwd|pwd|secret(?!ary)|token|api_?key|private_?key|key_hex)/i
/** "…_password_set" style flags are not secrets: they only say whether one is saved. */
const SECRET_FLAG_RE = /_set$/i

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/

type ActionLabel = 'Created' | 'Updated' | 'Deleted' | 'Archived' | 'Restored'
type FieldChangeRow = { name: string; from: string; to: string }
export type ValueContext = { references: Record<string, string>; fieldLabels: Record<string, string> }

function isHiddenField(name: string): boolean {
  if (NOISE_FIELDS.has(name)) return true
  return SECRET_FIELD_RE.test(name) && !SECRET_FLAG_RE.test(name)
}

function humanize(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function isEmptyValue(value: unknown): boolean {
  return value == null || (typeof value === 'string' && value.trim() === '')
}

/** Removes secret-looking keys at every depth before a value is printed as text. */
function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets)
  if (!isPlainObject(value)) return value
  const safe: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (!isHiddenField(key)) safe[key] = withoutSecrets(inner)
  }
  return safe
}

function formatValue(value: unknown, ctx: ValueContext): string {
  if (isEmptyValue(value)) return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') {
    const text = value.trim()
    if (UUID_RE.test(text)) return ctx.references[text] ?? text
    if (ISO_DATE_RE.test(text)) return formatDateByPreference(text) ?? text
    if (ISO_TIMESTAMP_RE.test(text)) return formatDateTime(text)
    return text
  }
  if (Array.isArray(value) && value.length === 0) return '—'
  try {
    return JSON.stringify(withoutSecrets(value))
  } catch {
    return String(value)
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return a === b
  }
}

/** Walks old and new side by side and lists every leaf that differs as "Path: old → new". */
function collectChanges(
  path: string[],
  oldValue: unknown,
  newValue: unknown,
  ctx: ValueContext,
  out: FieldChangeRow[],
) {
  if (sameValue(oldValue, newValue)) return
  const depth = path.length
  if (depth < MAX_DEPTH && isPlainObject(oldValue) && isPlainObject(newValue)) {
    const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)])
    for (const key of keys) {
      if (isHiddenField(key)) continue
      collectChanges([...path, depth === 0 ? (ctx.fieldLabels[key] ?? humanize(key)) : humanize(key)], oldValue[key], newValue[key], ctx, out)
    }
    return
  }
  if (depth < MAX_DEPTH && Array.isArray(oldValue) && Array.isArray(newValue)) {
    if (oldValue.length === newValue.length) {
      oldValue.forEach((item, index) => collectChanges([...path, `Row ${index + 1}`], item, newValue[index], ctx, out))
      return
    }
    if (oldValue.some(isPlainObject) || newValue.some(isPlainObject)) {
      out.push({ name: path.join(' › '), from: `${oldValue.length} Row(s)`, to: `${newValue.length} Row(s)` })
      return
    }
  }
  out.push({ name: path.join(' › '), from: formatValue(oldValue, ctx), to: formatValue(newValue, ctx) })
}

function actionLabel(entry: AuditTimelineEntry): ActionLabel {
  const action = entry.action.trim().toUpperCase()
  if (action === 'I' || action === 'INSERT') return 'Created'
  if (action === 'D' || action === 'DELETE') return 'Deleted'
  const hadArchive = !isEmptyValue(entry.old_data?.archived_at)
  const hasArchive = !isEmptyValue(entry.new_data?.archived_at)
  if (!hadArchive && hasArchive) return 'Archived'
  if (hadArchive && !hasArchive) return 'Restored'
  return 'Updated'
}

function badgeClass(label: ActionLabel): string {
  if (label === 'Created') return 'border-emerald-600/40 bg-emerald-600/15 text-emerald-800 dark:text-emerald-300'
  if (label === 'Deleted') return 'border-red-600/40 bg-red-600/15 text-red-800 dark:text-red-300'
  if (label === 'Restored') return 'border-sky-600/40 bg-sky-600/15 text-sky-800 dark:text-sky-300'
  if (label === 'Archived') return 'border-border bg-muted text-muted-foreground'
  return 'border-amber-600/40 bg-amber-600/15 text-amber-900 dark:text-amber-300'
}

function changedFields(entry: AuditTimelineEntry, label: ActionLabel, ctx: ValueContext): FieldChangeRow[] {
  if (label === 'Created' || label === 'Deleted') return []
  const oldData = { ...(entry.old_data ?? {}) }
  const newData = { ...(entry.new_data ?? {}) }
  if (label === 'Archived' || label === 'Restored') {
    delete oldData.archived_at
    delete newData.archived_at
  }
  const out: FieldChangeRow[] = []
  collectChanges([], oldData, newData, ctx, out)
  // A module saves one JSON column: "Payload › Factory Name" reads better as "Factory Name".
  return out.map((row) => ({ ...row, name: row.name.replace(/^Payload › /, '') || 'Value' }))
}

function FieldChange({ name, from, to }: FieldChangeRow) {
  const [open, setOpen] = useState(false)
  const long = from.length > TRUNCATE_AT || to.length > TRUNCATE_AT
  const showFrom = !long || open ? from : `${from.slice(0, TRUNCATE_AT)}…`
  const showTo = !long || open ? to : `${to.slice(0, TRUNCATE_AT)}…`
  return (
    <p className="break-words text-xs text-foreground [overflow-wrap:anywhere]">
      <span className="font-semibold">{name}</span>
      {': '}
      <span className="text-muted-foreground line-through decoration-muted-foreground/50">{showFrom}</span>
      {' → '}
      <span>{showTo}</span>
      {long ? (
        <button
          type="button"
          className="ml-2 inline-flex min-h-8 items-center text-xs font-semibold text-primary underline"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Show Less' : 'Show More'}
        </button>
      ) : null}
    </p>
  )
}

/** One change: who, when, on which record, and the fields that changed. */
export function AuditHistoryEntry({ entry, ctx }: { entry: AuditTimelineEntry; ctx: ValueContext }) {
  const [showAll, setShowAll] = useState(false)
  const label = actionLabel(entry)
  const who = entry.changed_by_name?.trim() || 'System'
  const fields = changedFields(entry, label, ctx)
  const shown = showAll ? fields : fields.slice(0, MAX_FIELDS_SHOWN)
  return (
    <li className="border border-border bg-card p-3 text-card-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn('inline-flex min-h-6 items-center border px-2 text-[11px] font-bold uppercase tracking-wide', badgeClass(label))}>
          {label}
        </span>
        <span className="min-w-0 break-words text-sm font-semibold text-foreground">{who}</span>
        <time className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" dateTime={entry.changed_at}>
          {formatDateTime(entry.changed_at)}
        </time>
      </div>
      {entry.context ? (
        <p className="mt-1 break-words text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">{entry.context}</p>
      ) : null}
      {shown.length > 0 ? (
        <div className="mt-2 space-y-1 border-t border-border pt-2">
          {shown.map((field, index) => (
            <FieldChange key={`${field.name}:${index}`} {...field} />
          ))}
          {fields.length > MAX_FIELDS_SHOWN ? (
            <button
              type="button"
              className="inline-flex min-h-8 items-center text-xs font-semibold text-primary underline"
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? 'Show Fewer Fields' : `+${fields.length - MAX_FIELDS_SHOWN} More Changed Field(s)`}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}
