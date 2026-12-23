import { supabase } from '@/lib/supabaseClient'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { addDaysIso, diffDaysIso } from '@/lib/localDate'
import { formatIsCodeLabel } from '@/features/masters/is-codes/formatIsCodeLabel'
import { LICENCE_KINDS, RENEWAL_DEFERRED_DAYS, formatCmL, projectStatusLabel } from '../projects/types'
import { noticeTypeLabel, stopMarkingStatusLabel } from '../stop-marking/types'

/**
 * Daily Work: the BIS work that has a date running out or has stopped moving. It only reads; every query goes
 * through the normal client, so Module Access (RLS) decides what comes back.
 */

export type DailyWorkList = 'late' | 'due' | 'expired' | 'notices' | 'idle'

/** Licences whose validity ends within this many days are on the list. */
export const DUE_DAYS = 30
/** An open application counts as idle after this many days without any change. */
export const IDLE_DAYS = 30

export type DailyWorkAccess = { licences: boolean; notices: boolean; applications: boolean }

export type DailyWorkRow = {
  id: string
  list: DailyWorkList
  client: string
  /** False when the client has no email, so a reminder can never reach them. */
  hasEmail: boolean
  isCode: string
  cmL: string
  /** The date the list is about: validity, reply due, or last update. */
  date: string | null
  /** Whole days from today to the date that matters (negative = passed); null when no date is entered. */
  days: number | null
  /** Late renewals: the last day BIS still renews the licence. */
  lastDate: string | null
  /** Renewal status, notice status or application stage. */
  status: string
  /** Notice type, or the application's status. */
  detail: string
}

export type DailyWorkSection = { rows: DailyWorkRow[]; error: string | null }
export type DailyWorkData = { today: string } & Partial<Record<DailyWorkList, DailyWorkSection>>

type ClientJoin = { company_name: string | null; email: string | null } | null
type IsCodeJoin = Parameters<typeof formatIsCodeLabel>[0] | null

export type LicenceSource = {
  id: string
  cm_l_digits: string | null
  license_validity_date: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}
export type NoticeSource = {
  id: string
  case_type: string | null
  status: string | null
  bis_deadline: string | null
  cm_l_digits: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}
export type ApplicationSource = {
  id: string
  status: string | null
  application_stage: string | null
  updated_at: string | null
  cm_l_digits: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}

const CLIENT_JOIN = 'client:clients(company_name, email)'
const IS_CODE_JOIN = 'is_code:is_codes(is_number, revision_year, part_no, section_no, standard_prefix)'
const CLOSED_APPLICATION_STATUSES = new Set(['completed', 'cancelled'])
const CLOSED_RENEWAL_STATUSES = new Set(['Renewal Granted', 'Rejected'])

function common(row: { id: string; cm_l_digits: string | null; client: ClientJoin; is_code: IsCodeJoin }) {
  return {
    id: row.id,
    client: row.client?.company_name?.trim() || '—',
    hasEmail: Boolean(row.client?.email?.trim()),
    isCode: (row.is_code && formatIsCodeLabel(row.is_code)) || '—',
    cmL: row.cm_l_digits ? formatCmL(row.cm_l_digits) : '—',
  }
}

/** Most urgent first; rows with no date come first, since nobody can plan them. */
function byDays(a: DailyWorkRow, b: DailyWorkRow): number {
  return (a.days ?? -Infinity) - (b.days ?? -Infinity) || a.client.localeCompare(b.client) || a.id.localeCompare(b.id)
}

function sortRows(rows: DailyWorkRow[]): DailyWorkRow[] {
  return [...rows].sort(byDays)
}

/** Same limits as the licence lists: up to 90 days past validity BIS still renews, after that it does not. */
export function licenceRows(
  rows: LicenceSource[],
  renewalStatus: Map<string, string>,
  today: string,
): Record<'late' | 'due' | 'expired', DailyWorkRow[]> {
  const out: Record<'late' | 'due' | 'expired', DailyWorkRow[]> = { late: [], due: [], expired: [] }
  for (const row of rows) {
    const validity = row.license_validity_date?.slice(0, 10)
    const left = validity ? diffDaysIso(today, validity) : null
    if (!validity || left == null || left > DUE_DAYS) continue
    const list = left < -RENEWAL_DEFERRED_DAYS ? 'expired' : left < 0 ? 'late' : 'due'
    out[list].push({
      ...common(row),
      list,
      date: validity,
      days: list === 'late' ? left + RENEWAL_DEFERRED_DAYS : left,
      lastDate: list === 'late' ? addDaysIso(validity, RENEWAL_DEFERRED_DAYS) : null,
      status: renewalStatus.get(row.id) ?? 'Not Started',
      detail: '',
    })
  }
  // Expired: the most recent first, as those are the likeliest to have been renewed already.
  return { late: sortRows(out.late), due: sortRows(out.due), expired: sortRows(out.expired).reverse() }
}

export function noticeRows(rows: NoticeSource[], today: string): DailyWorkRow[] {
  return sortRows(
    rows.map((row) => {
      const deadline = row.bis_deadline?.slice(0, 10) || null
      return {
        ...common(row),
        list: 'notices' as const,
        date: deadline,
        days: deadline ? diffDaysIso(today, deadline) : null,
        lastDate: null,
        status: stopMarkingStatusLabel(row.status),
        detail: noticeTypeLabel(row.case_type),
      }
    }),
  )
}

export function idleRows(rows: ApplicationSource[], now: number): DailyWorkRow[] {
  const out: DailyWorkRow[] = []
  for (const row of rows) {
    const status = (row.status ?? '').trim().toLowerCase()
    if (CLOSED_APPLICATION_STATUSES.has(status)) continue
    const idle = row.updated_at ? Math.floor((now - new Date(row.updated_at).getTime()) / 86_400_000) : null
    if (idle != null && idle <= IDLE_DAYS) continue
    out.push({
      ...common(row),
      list: 'idle',
      date: row.updated_at,
      days: idle == null ? null : -idle,
      lastDate: null,
      status: row.application_stage?.trim() || 'Not Set',
      detail: status ? projectStatusLabel(status) : '',
    })
  }
  return sortRows(out)
}

async function loadLicences(today: string) {
  const sources = await fetchAllRows<LicenceSource>((from, to) =>
    supabase
      .from('bis_projects')
      .select(`id, cm_l_digits, license_validity_date, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
      .in('project_kind', LICENCE_KINDS)
      .eq('is_qe_managed', true)
      .lte('license_validity_date', addDaysIso(today, DUE_DAYS))
      .order('id', { ascending: true })
      .range(from, to)
      .returns<LicenceSource[]>(),
  )
  const renewals = await fetchAllRows<{ id: string; project_id: string | null; renewal_status: string | null; created_at: string | null }>(
    (from, to) =>
      supabase
        .from('bis_renewal_applications')
        .select('id, project_id, renewal_status, created_at')
        .order('id', { ascending: true })
        .range(from, to),
  )
  const status = new Map<string, string>()
  // The latest renewal that is still running, as the renewal form opens it.
  for (const r of [...renewals].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))) {
    const value = r.renewal_status?.trim() || 'Initiated'
    if (!r.project_id) continue
    if (CLOSED_RENEWAL_STATUSES.has(value)) status.delete(r.project_id)
    else status.set(r.project_id, value)
  }
  return licenceRows(sources, status, today)
}

async function loadNotices(today: string): Promise<DailyWorkRow[]> {
  const rows = await fetchAllRows<NoticeSource>((from, to) =>
    supabase
      .from('bis_stop_marking_cases')
      .select(`id, case_type, status, bis_deadline, cm_l_digits, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
      .not('status', 'in', '(replied,closed)')
      .order('id', { ascending: true })
      .range(from, to)
      .returns<NoticeSource[]>(),
  )
  return noticeRows(rows, today)
}

async function loadIdle(): Promise<DailyWorkRow[]> {
  const rows = await fetchAllRows<ApplicationSource>((from, to) =>
    supabase
      .from('bis_projects')
      .select(`id, status, application_stage, updated_at, cm_l_digits, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
      .in('project_kind', ['Application', 'application'])
      .order('id', { ascending: true })
      .range(from, to)
      .returns<ApplicationSource[]>(),
  )
  return idleRows(rows, Date.now())
}

function errorText(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message)
  return String(err ?? 'Unknown error')
}

/** Each part loads on its own, so one that fails never hides the others. */
export async function loadDailyWork(access: DailyWorkAccess, today: string): Promise<DailyWorkData> {
  await supabase.auth.getSession()
  const data: DailyWorkData = { today }
  await Promise.all([
    access.licences
      ? loadLicences(today).then(
          (r) => {
            data.late = { rows: r.late, error: null }
            data.due = { rows: r.due, error: null }
            data.expired = { rows: r.expired, error: null }
          },
          (err) => {
            const failed = { rows: [], error: errorText(err) }
            data.late = failed
            data.due = failed
            data.expired = failed
          },
        )
      : null,
    access.notices
      ? loadNotices(today).then(
          (rows) => { data.notices = { rows, error: null } },
          (err) => { data.notices = { rows: [], error: errorText(err) } },
        )
      : null,
    access.applications
      ? loadIdle().then(
          (rows) => { data.idle = { rows, error: null } },
          (err) => { data.idle = { rows: [], error: errorText(err) } },
        )
      : null,
  ])
  return data
}
