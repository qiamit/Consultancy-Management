import { supabase } from '@/lib/supabaseClient'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { addDaysIso, diffDaysIso } from '@/lib/localDate'
import { formatIsCodeLabel } from '@/features/masters/is-codes/formatIsCodeLabel'
import { FMCS_FOLLOW_UP_KIND, GUARANTEE_NOTICE_DAYS, guaranteeReminderDate, parseFollowUp } from '../fmcs/fmcsFollowUp'
import { LICENCE_KINDS, RENEWAL_DEFERRED_DAYS, RENEWAL_WINDOW_DAYS, formatCmL, licenceRenewalDate, projectStatusLabel } from '../projects/types'
import { noticeTypeLabel, stopMarkingStatusLabel } from '../stop-marking/types'

/**
 * Daily Work: the BIS work that has a date running out, has stopped moving or lacks a detail. Every query goes
 * through the normal client, so Module Access (RLS) decides what comes back.
 */

export type DailyWorkList = 'today' | 'actions' | 'late' | 'due' | 'window' | 'expired' | 'notices' | 'idle' | 'missing'

/** Licences whose yearly renewal falls within this many days are on the list "Due"; before that they are on "Window Open". */
export const DUE_DAYS = 30
/** Next actions due within this many days (or already late) are on the list. */
export const ACTION_DAYS = 7
/** FMCS: a bank guarantee that ends within this many days is work for today (it is listed GUARANTEE_NOTICE_DAYS before). */
export const GUARANTEE_TODAY_DAYS = 30
/** An open application counts as idle after this many days without any change. */
export const IDLE_DAYS = 30

export type DailyWorkAccess = { licences: boolean; notices: boolean; applications: boolean; clients: boolean }

export type MissingDetail = 'email' | 'gstin' | 'applicationDate'

export type DailyWorkRow = {
  /** The row's id in its own table. */
  id: string
  table: 'bis_projects' | 'bis_stop_marking_cases' | 'clients'
  /** Where the row belongs; "Today" gathers rows of the others, and bank guarantees come with the next actions. */
  list: Exclude<DailyWorkList, 'today'> | 'guarantee'
  isApplication: boolean
  client: string
  handledBy: string
  nextAction: string
  nextActionDate: string | null
  /** Licences only: the date printed on the licence. */
  validity: string | null
  missing: MissingDetail[]
  /** False when the client has no email, so a reminder can never reach them. */
  hasEmail: boolean
  isCode: string
  cmL: string
  /** The date the list is about: yearly renewal, reply due, next action, or last update. */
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
export type DailyWorkData = { date: string } & Partial<Record<DailyWorkList, DailyWorkSection>>

type ClientJoin = { company_name: string | null; email: string | null } | null
type IsCodeJoin = Parameters<typeof formatIsCodeLabel>[0] | null

type WorkColumns = { case_handled_by?: string | null; next_action?: string | null; next_action_date?: string | null }

export type LicenceSource = WorkColumns & {
  id: string
  cm_l_digits: string | null
  license_validity_date: string | null
  annual_renewal_due?: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}
export type NoticeSource = WorkColumns & {
  id: string
  case_type: string | null
  status: string | null
  bis_deadline: string | null
  cm_l_digits: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}
export type ApplicationSource = WorkColumns & {
  id: string
  status: string | null
  application_stage: string | null
  updated_at: string | null
  cm_l_digits: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}

/** A licence or application with a next action on it. */
export type ActionSource = WorkColumns & {
  id: string
  project_kind: string | null
  status: string | null
  application_stage: string | null
  cm_l_digits: string | null
  license_validity_date: string | null
  client: ClientJoin
  is_code: IsCodeJoin
}

const WORK_COLUMNS = 'case_handled_by, next_action, next_action_date'
const CLIENT_JOIN = 'client:clients(company_name, email)'
const IS_CODE_JOIN = 'is_code:is_codes(is_number, revision_year, part_no, section_no, standard_prefix)'
const CLOSED_APPLICATION_STATUSES = new Set(['completed', 'cancelled'])
const CLOSED_RENEWAL_STATUSES = new Set(['Renewal Granted', 'Rejected'])

function common(row: WorkColumns & { id: string; cm_l_digits: string | null; client: ClientJoin; is_code: IsCodeJoin }) {
  return {
    id: row.id,
    table: 'bis_projects' as DailyWorkRow['table'],
    isApplication: false,
    handledBy: row.case_handled_by?.trim() || '',
    nextAction: row.next_action?.trim() || '',
    nextActionDate: row.next_action_date?.slice(0, 10) || null,
    validity: null as string | null,
    missing: [] as MissingDetail[],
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

/** The lists of yearly renewals. */
export const RENEWAL_LISTS = ['late', 'due', 'window', 'expired'] as const
type RenewalList = (typeof RENEWAL_LISTS)[number]

/** Same limits as the licence lists: BIS opens the renewal 90 days before its date; up to 90 days past the renewal date BIS still renews, after that it does not. */
export function licenceRows(
  rows: LicenceSource[],
  renewalStatus: Map<string, string>,
  today: string,
): Record<RenewalList, DailyWorkRow[]> {
  const out: Record<RenewalList, DailyWorkRow[]> = { late: [], due: [], window: [], expired: [] }
  for (const row of rows) {
    const due = licenceRenewalDate(row)?.slice(0, 10)
    const left = due ? diffDaysIso(today, due) : null
    if (!due || left == null || left > RENEWAL_WINDOW_DAYS) continue
    const list = left < -RENEWAL_DEFERRED_DAYS ? 'expired' : left < 0 ? 'late' : left <= DUE_DAYS ? 'due' : 'window'
    out[list].push({
      ...common(row),
      list,
      validity: row.license_validity_date?.slice(0, 10) ?? null,
      date: due,
      days: list === 'late' ? left + RENEWAL_DEFERRED_DAYS : left,
      lastDate: list === 'late' ? addDaysIso(due, RENEWAL_DEFERRED_DAYS) : null,
      status: renewalStatus.get(row.id) ?? 'Not Started',
      detail: '',
    })
  }
  // Expired: the most recent first, as those are the likeliest to have been renewed already.
  return { late: sortRows(out.late), due: sortRows(out.due), window: sortRows(out.window), expired: sortRows(out.expired).reverse() }
}

export function noticeRows(rows: NoticeSource[], today: string): DailyWorkRow[] {
  return sortRows(
    rows.map((row) => {
      const deadline = row.bis_deadline?.slice(0, 10) || null
      return {
        ...common(row),
        table: 'bis_stop_marking_cases' as const,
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
      isApplication: true,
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

/** Licences, applications and open notices whose next action is late or comes within ACTION_DAYS. */
export function actionRows(projects: ActionSource[], notices: NoticeSource[], today: string): DailyWorkRow[] {
  const out: DailyWorkRow[] = []
  const add = (row: ActionSource | NoticeSource, extra: Pick<DailyWorkRow, 'status' | 'detail'> & Partial<DailyWorkRow>) => {
    const date = row.next_action_date?.slice(0, 10)
    const left = date ? diffDaysIso(today, date) : null
    if (!date || left == null || left > ACTION_DAYS) return
    out.push({ ...common(row), list: 'actions', date, days: left, lastDate: null, ...extra })
  }
  for (const row of projects) {
    const status = (row.status ?? '').trim().toLowerCase()
    if (status === 'cancelled') continue
    const isApplication = (row.project_kind ?? '').trim().toLowerCase() === 'application'
    add(row, {
      isApplication,
      validity: row.license_validity_date?.slice(0, 10) ?? null,
      status: isApplication ? row.application_stage?.trim() || 'Not Set' : 'Licence',
      detail: '',
    })
  }
  for (const row of notices) {
    add(row, { table: 'bis_stop_marking_cases', status: stopMarkingStatusLabel(row.status), detail: noticeTypeLabel(row.case_type) })
  }
  return sortRows(out)
}

export type GuaranteeSource = { payload: Record<string, unknown> | null; project: ActionSource | null }

/** FMCS bank guarantees that end within GUARANTEE_NOTICE_DAYS or have ended: BIS needs a new one in time. */
export function guaranteeRows(sources: GuaranteeSource[], today: string): DailyWorkRow[] {
  const out: DailyWorkRow[] = []
  for (const { payload, project } of sources) {
    const { guaranteeValidUntil: until } = parseFollowUp(payload)
    if (!project || !guaranteeReminderDate(until) || (project.status ?? '').trim().toLowerCase() === 'cancelled') continue
    const left = diffDaysIso(today, until)
    if (left == null || left > GUARANTEE_NOTICE_DAYS) continue
    out.push({
      ...common(project),
      isApplication: (project.project_kind ?? '').trim().toLowerCase() === 'application',
      list: 'guarantee',
      date: until,
      days: left,
      lastDate: null,
      status: 'Renew the Bank Guarantee',
      detail: 'FMCS',
    })
  }
  return sortRows(out)
}

/**
 * What has to be done today: a next action that is due, a notice whose reply is due within 3 days or has no date, a
 * yearly renewal due within 3 days or within 7 days of its last date, a bank guarantee that ends within 30 days or has
 * ended. The database counts the same for the number in the menu (bis_work_for_today).
 */
export function isForToday(row: DailyWorkRow): boolean {
  if (row.list === 'actions') return row.days != null && row.days <= 0
  if (row.list === 'notices') return row.days == null || row.days <= 3
  if (row.list === 'due') return row.days != null && row.days <= 3
  if (row.list === 'late') return row.days != null && row.days <= 7
  if (row.list === 'guarantee') return row.days != null && row.days <= GUARANTEE_TODAY_DAYS
  return false
}

/** One line per licence, application or notice, even when it is on more than one list. */
export function todayRows(lists: DailyWorkRow[][]): DailyWorkRow[] {
  const seen = new Map<string, DailyWorkRow>()
  for (const row of lists.flat()) {
    const key = `${row.table}/${row.id}`
    if (isForToday(row) && !seen.has(key)) seen.set(key, row)
  }
  return sortRows([...seen.values()])
}

export type ClientSource = { id: string; company_name: string | null; email: string | null; gst_number: string | null; country: string | null }

/** Clients with QE licences or open applications that lack an email or (in India) a GSTIN. */
export function missingClientRows(clients: ClientSource[], handledBy: Map<string, string>): DailyWorkRow[] {
  const out: DailyWorkRow[] = []
  for (const c of clients) {
    const missing: MissingDetail[] = []
    if (!c.email?.trim()) missing.push('email')
    if (!c.gst_number?.trim() && (c.country ?? 'India').trim().toLowerCase() === 'india') missing.push('gstin')
    if (!missing.length || !handledBy.has(c.id)) continue
    out.push({
      ...common({ id: c.id, cm_l_digits: null, client: c, is_code: null, case_handled_by: handledBy.get(c.id) }),
      table: 'clients', list: 'missing', missing, date: null, days: null, lastDate: null, status: 'Client', detail: '',
    })
  }
  return out.sort((a, b) => a.client.localeCompare(b.client))
}

async function loadLicences(today: string) {
  const sources = await fetchAllRows<LicenceSource>((from, to) =>
    supabase
      .from('bis_projects')
      .select(`id, cm_l_digits, license_validity_date, annual_renewal_due, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
      .in('project_kind', LICENCE_KINDS)
      .eq('is_qe_managed', true)
      .lte('annual_renewal_due', addDaysIso(today, RENEWAL_WINDOW_DAYS))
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

const NOTICE_COLUMNS = `id, case_type, status, bis_deadline, cm_l_digits, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`

async function loadNotices(today: string): Promise<DailyWorkRow[]> {
  const rows = await fetchAllRows<NoticeSource>((from, to) =>
    supabase
      .from('bis_stop_marking_cases')
      .select(NOTICE_COLUMNS)
      .not('status', 'in', '(replied,closed)')
      .order('id', { ascending: true })
      .range(from, to)
      .returns<NoticeSource[]>(),
  )
  return noticeRows(rows, today)
}

async function loadActions(today: string, access: DailyWorkAccess): Promise<DailyWorkRow[]> {
  const until = addDaysIso(today, ACTION_DAYS)
  const [projects, notices, guarantees] = await Promise.all([
    access.licences || access.applications
      ? fetchAllRows<ActionSource>((from, to) =>
          supabase
            .from('bis_projects')
            .select(`id, project_kind, status, application_stage, cm_l_digits, license_validity_date, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
            .lte('next_action_date', until)
            .not('project_kind', 'in', '("Inclusion","inclusion")')
            .order('id', { ascending: true })
            .range(from, to)
            .returns<ActionSource[]>(),
        )
      : [],
    access.notices
      ? fetchAllRows<NoticeSource>((from, to) =>
          supabase
            .from('bis_stop_marking_cases')
            .select(NOTICE_COLUMNS)
            .neq('status', 'closed')
            .lte('next_action_date', until)
            .order('id', { ascending: true })
            .range(from, to)
            .returns<NoticeSource[]>(),
        )
      : [],
    access.licences || access.applications
      ? fetchAllRows<GuaranteeSource>((from, to) =>
          supabase
            .from('bis_project_module_data')
            .select(`payload, project:bis_projects!inner(id, project_kind, status, application_stage, cm_l_digits, license_validity_date, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN})`)
            .eq('module_kind', FMCS_FOLLOW_UP_KIND)
            .order('id', { ascending: true })
            .range(from, to)
            .returns<GuaranteeSource[]>(),
        )
      : [],
  ])
  return sortRows([...actionRows(projects, notices, today), ...guaranteeRows(guarantees, today)])
}

type WorkClient = { client_id: string | null; project_kind: string | null; status: string | null; case_handled_by: string | null }

async function loadMissing(access: DailyWorkAccess): Promise<DailyWorkRow[]> {
  const [applications, clients] = await Promise.all([
    access.applications
      ? fetchAllRows<ApplicationSource>((from, to) =>
          supabase
            .from('bis_projects')
            .select(`id, status, application_stage, updated_at, cm_l_digits, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
            .in('project_kind', ['Application', 'application'])
            .is('application_date', null)
            // Before it is submitted an application has no date yet.
            .not('application_stage', 'in', '("Under Preparation","Test Request Submitted","Test Report Uploaded")')
            .order('id', { ascending: true })
            .range(from, to)
            .returns<ApplicationSource[]>(),
        )
      : [],
    access.clients ? loadMissingClients() : [],
  ])
  const open = applications.filter((r) => !CLOSED_APPLICATION_STATUSES.has((r.status ?? '').trim().toLowerCase()))
  return [
    ...open.map((row): DailyWorkRow => ({
      ...common(row), isApplication: true, list: 'missing', missing: ['applicationDate'], date: null, days: null, lastDate: null,
      status: row.application_stage?.trim() || 'Not Set', detail: '',
    })),
    ...clients,
  ]
}

async function loadMissingClients(): Promise<DailyWorkRow[]> {
  const [work, clients] = await Promise.all([
    fetchAllRows<WorkClient>((from, to) =>
      supabase
        .from('bis_projects')
        .select('client_id, project_kind, status, case_handled_by')
        .eq('is_qe_managed', true)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<ClientSource>((from, to) =>
      supabase
        .from('clients')
        .select('id, company_name, email, gst_number, country')
        .is('archived_at', null)
        .or('email.is.null,email.eq.,gst_number.is.null,gst_number.eq.')
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ])
  const handledBy = new Map<string, string>()
  for (const row of work) {
    if (row.client_id && (row.status ?? '') !== 'cancelled') handledBy.set(row.client_id, row.case_handled_by?.trim() || '')
  }
  return missingClientRows(clients, handledBy)
}

async function loadIdle(): Promise<DailyWorkRow[]> {
  const rows = await fetchAllRows<ApplicationSource>((from, to) =>
    supabase
      .from('bis_projects')
      .select(`id, status, application_stage, updated_at, cm_l_digits, ${WORK_COLUMNS}, ${CLIENT_JOIN}, ${IS_CODE_JOIN}`)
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
  const data: DailyWorkData = { date: today }
  await Promise.all([
    access.licences
      ? loadLicences(today).then(
          (r) => {
            for (const list of RENEWAL_LISTS) data[list] = { rows: r[list], error: null }
          },
          (err) => {
            for (const list of RENEWAL_LISTS) data[list] = { rows: [], error: errorText(err) }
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
    loadActions(today, access).then(
      (rows) => { data.actions = { rows, error: null } },
      (err) => { data.actions = { rows: [], error: errorText(err) } },
    ),
    access.applications || access.clients
      ? loadMissing(access).then(
          (rows) => { data.missing = { rows, error: null } },
          (err) => { data.missing = { rows: [], error: errorText(err) } },
        )
      : null,
  ])
  const parts = [data.actions, data.notices, data.late, data.due]
  data.today = { rows: todayRows(parts.map((p) => p?.rows ?? [])), error: parts.find((p) => p?.error)?.error ?? null }
  return data
}

export type WorkDetails = {
  handledBy?: string
  nextAction?: string
  nextActionDate?: string
  replyDue?: string
  applicationDate?: string
  email?: string
  gstin?: string
}

/** Saves only the given details on the row's own record. */
export async function saveWorkDetails(row: Pick<DailyWorkRow, 'id' | 'table'>, details: WorkDetails): Promise<void> {
  const columns: Record<keyof WorkDetails, [string, (v: string) => string | null]> = {
    handledBy: ['case_handled_by', (v) => v.trim()],
    nextAction: ['next_action', (v) => v.trim()],
    nextActionDate: ['next_action_date', (v) => v || null],
    replyDue: ['bis_deadline', (v) => v || null],
    applicationDate: ['application_date', (v) => v || null],
    email: ['email', (v) => v.trim() || null],
    gstin: ['gst_number', (v) => v.trim().toUpperCase() || null],
  }
  const patch: Record<string, string | null> = {}
  for (const key of Object.keys(details) as Array<keyof WorkDetails>) {
    const value = details[key]
    if (value === undefined) continue
    const [column, clean] = columns[key]
    patch[column] = clean(value)
  }
  if (!Object.keys(patch).length) return
  const { data, error } = await supabase.from(row.table).update(patch).eq('id', row.id).select('id')
  if (error) throw error
  // Row security leaves out what the user may not change, without an error.
  if (!data?.length) throw new Error('You Do Not Have Access to Change This Record.')
}
