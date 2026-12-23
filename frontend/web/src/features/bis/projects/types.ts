import { formatIsCodeLabel } from '@/features/masters/is-codes/formatIsCodeLabel'
import { addDaysIso, diffDaysIso, timestampToLocalIsoDate, todayLocalIso } from '@/lib/localDate'

export type BisProjectsListMode =
  | 'all'
  | 'our'
  | 'expired'
  | 'due_soon'
  | 'stop_marking'
  | 'applications'
  | 'inclusion'

export const BIS_PROJECTS_LIST_TITLES: Record<BisProjectsListMode, string> = {
  all: 'All BIS Licenses',
  our: 'QE BIS Licenses',
  expired: 'Expired Licenses',
  due_soon: 'BIS License Renewals',
  stop_marking: 'License in Stop Marking',
  applications: 'BIS New Application',
  inclusion: 'BIS New Inclusion',
}

export const BIS_PROJECT_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'lead', label: 'Lead' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'completed', label: 'Completed' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'stop_marking', label: 'Stop Marking' },
]

/** Primary Type of Project choices on Add/Edit (Application converts to License later). */
export const BIS_PROJECT_KIND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Application', label: 'Application' },
  { value: 'Licence', label: 'License' },
]

/** Extra kinds used by filtered list pages (not shown on Type of Project). */
export const BIS_PROJECT_KIND_EXTRA_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Inclusion', label: 'Inclusion' },
]

export const DEFAULT_PROJECT_KIND = 'Application'

/** Every spelling of a licence row's project_kind (for `.in('project_kind', …)` queries). */
export const LICENCE_KINDS = ['Licence', 'License', 'licence', 'license']
/** Old separate Inclusion rows; they share a licence's CM/L but are never licences themselves. */
export const INCLUSION_KINDS = ['Inclusion', 'inclusion']

/** True for a granted licence row (not an Application, not an old Inclusion row). */
export function isLicenceKind(kind: string | null | undefined): boolean {
  const k = String(kind ?? '').trim().toLowerCase()
  return k === 'licence' || k === 'license'
}

export function isInclusionKind(kind: string | null | undefined): boolean {
  return String(kind ?? '').trim().toLowerCase() === 'inclusion'
}

/** Default project_kind when creating a row from a filtered list page. */
export function defaultProjectKindForListMode(mode: BisProjectsListMode): string {
  if (mode === 'applications') return 'Application'
  if (mode === 'inclusion') return 'Inclusion'
  return DEFAULT_PROJECT_KIND
}

export const BIS_BILLING_FREQUENCIES = [
  'Monthly',
  'Quarterly',
  'Half Yearly',
  'Yearly',
  'Based on Work',
] as const

export const DEFAULT_CASE_HANDLED_BY = 'Amit Kumar'
export const DEFAULT_CASE_REFERRED_BY = 'QE'
export const DEFAULT_BILLING_FREQUENCY = 'Yearly'
export const DEFAULT_APPLICATION_STAGE = 'Under Preparation'

/** Stages of a BIS New Application, in order (table bis_projects.application_stage, checked by the database). */
export const APPLICATION_STAGES = [
  'Under Preparation',
  'Test Request Submitted',
  'Test Report Uploaded',
  'Application Submitted',
  'Query Raised by BIS',
  'Closure Notice Issued',
  'Application Scrutinized',
  'Inspection Scheduled',
  'Inspection Done',
] as const
export type ApplicationStage = (typeof APPLICATION_STAGES)[number]
/**
 * Stages the app sets by itself from the application's data (database trigger bis_projects_advance_stage): Test Request
 * PDF of a sample, every Test Report, the Manak application number. A stage only moves forward by itself.
 */
export const AUTO_APPLICATION_STAGES: readonly string[] = APPLICATION_STAGES.slice(0, 4)

export type BisProjectClientJoin = {
  company_name: string | null
  email?: string | null
  manak_user_id?: string | null
  manak_password_set?: boolean | null
}

/** Firm credentials win. A licence row still has them until the client migration runs. */
export function manakLoginFromProject(row: {
  portal_user_id?: string | null
  portal_password_set?: boolean | null
  client?: BisProjectClientJoin | null
}): { userId: string; hasPassword: boolean } {
  const userId = String(row.client?.manak_user_id ?? row.portal_user_id ?? '').trim()
  const hasPassword = Boolean(row.client?.manak_password_set) || Boolean(row.portal_password_set)
  return { userId, hasPassword }
}

export type BisProjectIsCodeJoin = {
  is_number: string | null
  title: string | null
  revision_year: string | null
  part_no?: string | null
  section_no?: string | null
  standard_prefix?: string | null
  unit_of_is?: string | null
  product_manual_number?: string | null
}

export type BisProjectRow = {
  id: string
  client_id: string | null
  factory_site_id?: string | null
  certification_scheme_id?: string | null
  bis_office_id?: string | null
  licence_status_id?: string | null
  project_kind: string | null
  inclusion_in_progress?: boolean
  inclusion_scope_draft?: string | null
  title: string | null
  status: string | null
  license_number: string | null
  start_date: string | null
  target_date: string | null
  notes: string | null
  is_code_id: string | null
  cm_l_digits: string | null
  /** The date printed on the licence (up to 5 years). */
  license_validity_date: string | null
  /** The next yearly renewal; filled by the database from the validity when it is not given. */
  annual_renewal_due?: string | null
  next_action?: string | null
  next_action_date?: string | null
  case_handled_by: string | null
  case_referred_by: string | null
  billing_amount: number | string | null
  billing_frequency: string | null
  portal_user_id: string | null
  /** @deprecated S6: always null. The password lives in private.bis_portal_secrets. */
  portal_password: string | null
  portal_password_set: boolean
  application_stage: string | null
  is_qe_managed: boolean | null
  application_process: string | null
  application_number: string | null
  application_date: string | null
  inspection_date: string | null
  granted_date: string | null
  branch_name: string | null
  branch_state: string | null
  branch_head_name: string | null
  branch_head_designation: string | null
  inspection_officer_name: string | null
  inspection_officer_designation: string | null
  dealing_officer_name: string | null
  dealing_officer_designation: string | null
  type_of_inspection: string | null
  production_unit?: string | null
  installed_capacity?: string | null
  actual_capacity?: string | null
  production_rate?: string | null
  production_value?: string | null
  created_at?: string | null
  updated_at?: string | null
  client: BisProjectClientJoin | null
  is_code: BisProjectIsCodeJoin | null
  /** Certification scheme joined from `certification_schemes` (code 'fmcs' = Foreign Manufacturers Certification Scheme). */
  scheme?: { code: string | null; name?: string | null } | null
}

export const FMCS_SCHEME_CODE = 'fmcs'
export const DOMESTIC_SCHEME_CODE = 'scheme-i'

/** True when the application / licence is under FMCS (foreign manufacturer). */
export function isFmcsProject(row: { scheme?: { code: string | null } | null } | null | undefined): boolean {
  return String(row?.scheme?.code ?? '').trim().toLowerCase() === FMCS_SCHEME_CODE
}

export type BisApplicationProcess = 'simplified' | 'normal'

export type BisApplicationDetailsForm = {
  productionUnit: string
  installedCapacity: string
  actualCapacity: string
  productionRate: string
  productionValue: string
  applicationProcess: BisApplicationProcess
  applicationNumber: string
  applicationDate: string
  inspectionDate: string
  licenseNumberDigits: string
  grantedDate: string
  licenseValidityDate: string
  branchName: string
  branchState: string
  branchHeadName: string
  branchHeadDesignation: string
  inspectionOfficerName: string
  inspectionOfficerDesignation: string
  dealingOfficerName: string
  dealingOfficerDesignation: string
  typeOfInspection: string
}

export type BisProjectForm = {
  projectKind: string
  title: string
  clientId: string
  clientLabel: string
  factorySiteId: string
  certificationSchemeId: string
  bisOfficeId: string
  licenceStatusId: string
  isCodeId: string
  isCodeLabel: string
  cmLDigits: string
  licenseValidityDate: string
  annualRenewalDue: string
  /** The yearly date as loaded: it is sent only when it was changed, else the database sets it from the validity. */
  loadedAnnualRenewalDue: string
  loadedLicenseValidityDate: string
  nextAction: string
  nextActionDate: string
  grantedDate: string
  /** Read only here (Application Details owns it); used to check the date order. */
  applicationDate: string
  status: string
  applicationStage: string
  isQeManaged: boolean
  caseHandledBy: string
  caseReferredBy: string
  billingAmount: string
  billingFrequency: string
  portalUserId: string
  /** New password typed in this edit. Empty means unchanged. */
  portalPassword: string
  portalPasswordSet: boolean
  clearPortalPassword: boolean
  notes: string
}

/** Marker prefix for License Scope table JSON stored in the notes field. */
export const BIS_NOTES_TABLE_PREFIX = '@@BIS_SCOPE_TABLE@@'

/** Legacy separator from earlier multi-textarea experiment. */
const BIS_NOTES_COLUMN_SEP_LEGACY = '⟦COL⟧'

export const BIS_NOTES_COLUMN_COUNT_OPTIONS = [1, 2, 3, 4, 5, 6] as const

export type BisNotesScopePlain = { mode: 'plain'; text: string }
export type BisNotesScopeTable = { mode: 'table'; headers: string[]; rows: string[][] }
export type BisNotesScope = BisNotesScopePlain | BisNotesScopeTable

function emptyRow(columnCount: number): string[] {
  return Array.from({ length: columnCount }, () => '')
}

function defaultHeaderAt(index: number, columnCount: number): string {
  if (columnCount === 2) {
    return index === 0 ? 'Component' : 'Value'
  }
  return `Column ${index + 1}`
}

function defaultHeaders(columnCount: number): string[] {
  return Array.from({ length: columnCount }, (_, i) => defaultHeaderAt(i, columnCount))
}

function normalizeTable(headers: string[], rows: string[][]): BisNotesScopeTable {
  const colCount = Math.max(2, Math.min(6, headers.length || 2))
  const nextHeaders = Array.from(
    { length: colCount },
    (_, i) => headers[i] ?? defaultHeaderAt(i, colCount),
  )
  const nextRows =
    rows.length > 0
      ? rows.map((row) => Array.from({ length: colCount }, (_, i) => row[i] ?? ''))
      : [emptyRow(colCount)]
  return { mode: 'table', headers: nextHeaders, rows: nextRows }
}

/**
 * Notes sometimes holds imported Manak / checklist JSON (branch, officers, etc.).
 * License Scope editor should only keep the human-readable `license_scope` text.
 */
export function sanitizeBisLicenseScopeNotes(notes: string): string {
  const raw = notes ?? ''
  if (raw.startsWith(BIS_NOTES_TABLE_PREFIX)) return raw
  if (raw.includes(BIS_NOTES_COLUMN_SEP_LEGACY)) return raw
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return raw
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
    const obj = parsed as Record<string, unknown>
    const looksLikeChecklist =
      obj.type === 'application_checklist' ||
      'meta' in obj ||
      'license_scope' in obj ||
      (obj.meta != null && typeof obj.meta === 'object')
    if (!looksLikeChecklist) return raw
    return String(obj.license_scope ?? '').trim()
  } catch {
    return raw
  }
}

export function parseBisNotesScope(notes: string): BisNotesScope {
  const raw = sanitizeBisLicenseScopeNotes(notes ?? '')
  if (raw.startsWith(BIS_NOTES_TABLE_PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(BIS_NOTES_TABLE_PREFIX.length)) as {
        headers?: unknown
        rows?: unknown
      }
      const headers = Array.isArray(parsed.headers)
        ? parsed.headers.map((h) => String(h ?? ''))
        : defaultHeaders(2)
      const rows = Array.isArray(parsed.rows)
        ? parsed.rows.map((row) =>
            Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : emptyRow(headers.length),
          )
        : [emptyRow(headers.length)]
      return normalizeTable(headers, rows)
    } catch {
      return { mode: 'plain', text: raw }
    }
  }

  // Migrate legacy side-by-side column text into a table.
  if (raw.includes(BIS_NOTES_COLUMN_SEP_LEGACY)) {
    const cols = raw.split(/\n?⟦COL⟧\n?/)
    const colCount = Math.max(2, Math.min(6, cols.length))
    const headers = defaultHeaders(colCount)
    const maxLines = Math.max(1, ...cols.map((c) => c.split('\n').length))
    const rows = Array.from({ length: maxLines }, (_, r) =>
      Array.from({ length: colCount }, (_, c) => {
        const lines = (cols[c] ?? '').split('\n')
        return lines[r] ?? ''
      }),
    )
    return { mode: 'table', headers, rows }
  }

  return { mode: 'plain', text: raw }
}

export function serializeBisNotesScope(scope: BisNotesScope): string {
  if (scope.mode === 'plain') return scope.text
  const table = normalizeTable(scope.headers, scope.rows)
  return `${BIS_NOTES_TABLE_PREFIX}${JSON.stringify({
    headers: table.headers,
    rows: table.rows,
  })}`
}

/** Switch between plain text (1) and table (2–6 columns). */
export function setBisNotesScopeColumnCount(notes: string, count: number): string {
  const n = Math.max(1, Math.min(6, Math.floor(count)))
  const current = parseBisNotesScope(notes)

  if (n === 1) {
    if (current.mode === 'plain') return current.text
    const lines = current.rows.map((row) =>
      row
        .map((cell, i) => {
          const header = current.headers[i]?.trim()
          const value = cell.trim()
          if (!value) return ''
          return header ? `${header}: ${value}` : value
        })
        .filter(Boolean)
        .join(' | '),
    )
    return lines.filter(Boolean).join('\n')
  }

  if (current.mode === 'table') {
    const headers = Array.from(
      { length: n },
      (_, i) => current.headers[i] ?? defaultHeaderAt(i, n),
    )
    const rows = current.rows.map((row) => Array.from({ length: n }, (_, i) => row[i] ?? ''))
    return serializeBisNotesScope({ mode: 'table', headers, rows: rows.length ? rows : [emptyRow(n)] })
  }

  const headers = defaultHeaders(n)
  const first = current.text.trim()
  const rows = [Array.from({ length: n }, (_, i) => (i === 0 ? first : ''))]
  return serializeBisNotesScope({ mode: 'table', headers, rows })
}

export function bisNotesScopeColumnCount(notes: string): number {
  const scope = parseBisNotesScope(notes)
  return scope.mode === 'table' ? scope.headers.length : 1
}

/** Flatten notes / license-scope table for print / plain-text consumers. */
export function flattenBisNotesColumns(notes: string): string {
  const scope = parseBisNotesScope(notes)
  if (scope.mode === 'plain') return scope.text.trim()

  const headerLine = scope.headers.map((h) => h.trim()).join('\t')
  const body = scope.rows
    .map((row) => row.map((cell) => cell.trim()).join('\t'))
    .filter((line) => line.replace(/\t/g, '').trim().length > 0)
  return [headerLine, ...body].filter(Boolean).join('\n')
}

export function emptyBisProjectForm(projectKind: string = DEFAULT_PROJECT_KIND): BisProjectForm {
  return {
    projectKind: projectKind.trim() || DEFAULT_PROJECT_KIND,
    title: '',
    clientId: '',
    clientLabel: '',
    factorySiteId: '',
    certificationSchemeId: '',
    bisOfficeId: '',
    licenceStatusId: '',
    isCodeId: '',
    isCodeLabel: '',
    cmLDigits: '',
    licenseValidityDate: '',
    annualRenewalDue: '',
    loadedAnnualRenewalDue: '',
    loadedLicenseValidityDate: '',
    nextAction: '',
    nextActionDate: '',
    grantedDate: '',
    applicationDate: '',
    status: 'in_progress',
    applicationStage: DEFAULT_APPLICATION_STAGE,
    isQeManaged: true,
    caseHandledBy: DEFAULT_CASE_HANDLED_BY,
    caseReferredBy: DEFAULT_CASE_REFERRED_BY,
    billingAmount: '0.00',
    billingFrequency: DEFAULT_BILLING_FREQUENCY,
    portalUserId: '',
    portalPassword: '',
    portalPasswordSet: false,
    clearPortalPassword: false,
    notes: serializeBisNotesScope({
      mode: 'table',
      headers: defaultHeaders(2),
      rows: [emptyRow(2)],
    }),
  }
}

export function clientDisplayName(row: Pick<BisProjectRow, 'client'>): string {
  return (row.client?.company_name ?? '').trim()
}

export function isCodeDisplayLabel(row: Pick<BisProjectRow, 'is_code'>): string {
  const code = row.is_code
  if (!code) return ''
  return formatIsCodeLabel(code)
}

export function rowToBisProjectForm(row: BisProjectRow): BisProjectForm {
  const amount = Number(row.billing_amount)
  const kindRaw = row.project_kind?.trim() || DEFAULT_PROJECT_KIND
  // Normalize legacy "License" spelling to stored "Licence".
  const projectKind =
    kindRaw.toLowerCase() === 'license' ? 'Licence' : kindRaw
  return {
    projectKind,
    title: row.title ?? '',
    clientId: row.client_id ?? '',
    clientLabel: clientDisplayName(row),
    factorySiteId: row.factory_site_id ?? '',
    certificationSchemeId: row.certification_scheme_id ?? '',
    bisOfficeId: row.bis_office_id ?? '',
    licenceStatusId: row.licence_status_id ?? '',
    isCodeId: row.is_code_id ?? '',
    isCodeLabel: isCodeDisplayLabel(row),
    cmLDigits: String(row.cm_l_digits ?? '').replace(/\D/g, '').slice(0, 10),
    licenseValidityDate: row.license_validity_date ?? '',
    annualRenewalDue: row.annual_renewal_due ?? '',
    loadedAnnualRenewalDue: row.annual_renewal_due ?? '',
    loadedLicenseValidityDate: row.license_validity_date ?? '',
    nextAction: row.next_action ?? '',
    nextActionDate: row.next_action_date ?? '',
    grantedDate: row.granted_date ?? '',
    applicationDate: row.application_date ?? '',
    status: row.status?.trim() || 'in_progress',
    applicationStage: row.application_stage?.trim() || DEFAULT_APPLICATION_STAGE,
    isQeManaged: row.is_qe_managed !== false,
    caseHandledBy: row.case_handled_by ?? DEFAULT_CASE_HANDLED_BY,
    caseReferredBy: row.case_referred_by ?? DEFAULT_CASE_REFERRED_BY,
    billingAmount: Number.isFinite(amount) ? amount.toFixed(2) : '0.00',
    billingFrequency: row.billing_frequency?.trim() || DEFAULT_BILLING_FREQUENCY,
    portalUserId: row.portal_user_id ?? '',
    portalPassword: '',
    portalPasswordSet: Boolean(row.portal_password_set),
    clearPortalPassword: false,
    // Always the licence's own scope. The Inclusion form swaps in inclusion-details.newScope itself.
    notes: sanitizeBisLicenseScopeNotes(row.notes ?? ''),
  }
}

/** CM/L numbers are always 10 digits (same rule as Application Details). */
export const CM_L_DIGITS_LENGTH = 10

/** Application ≤ Granted < Validity. Returns the first problem, or null when the dates are in order. */
export function bisDateOrderIssue(dates: {
  applicationDate?: string | null
  grantedDate?: string | null
  validityDate?: string | null
}): string | null {
  const application = String(dates.applicationDate ?? '').slice(0, 10)
  const granted = String(dates.grantedDate ?? '').slice(0, 10)
  const validity = String(dates.validityDate ?? '').slice(0, 10)
  if (application && granted && granted < application) {
    return 'Granted Date Cannot Be Before the Application Date.'
  }
  if (granted && validity && validity <= granted) {
    return 'License Validity Must Be After the Granted Date.'
  }
  if (application && validity && validity <= application) {
    return 'License Validity Must Be After the Application Date.'
  }
  return null
}

/** Licence form checks shown under the form; null when the form can be saved. */
export function bisLicenseFormIssue(form: BisProjectForm): string | null {
  if (form.projectKind.trim().toLowerCase() === 'application') return null
  if (form.cmLDigits && form.cmLDigits.length !== CM_L_DIGITS_LENGTH) {
    return 'CM/L Number Must Be Exactly 10 Digits.'
  }
  if (
    form.annualRenewalDue !== form.loadedAnnualRenewalDue &&
    form.annualRenewalDue && form.licenseValidityDate && form.annualRenewalDue > form.licenseValidityDate
  ) {
    return 'Next Yearly Renewal Cannot Be After the License Validity.'
  }
  return bisDateOrderIssue({
    applicationDate: form.applicationDate,
    grantedDate: form.grantedDate,
    validityDate: form.licenseValidityDate,
  })
}

export function sanitizeCurrencyInput(raw: string): string {
  let s = raw.replace(/[^0-9.]/g, '')
  const dot = s.indexOf('.')
  if (dot !== -1) {
    const intPart = s.slice(0, dot)
    const frac = s.slice(dot + 1).replace(/\./g, '').slice(0, 2)
    s = `${intPart}.${frac}`
  }
  if (s === '.') return '0.'
  if (s.startsWith('.')) s = `0${s}`
  return s
}

export function buildBisProjectTitle(form: BisProjectForm): string {
  const parts = [form.clientLabel.trim(), form.isCodeLabel.trim()].filter(Boolean)
  if (form.cmLDigits) parts.push(`CM/L-${form.cmLDigits}`)
  return parts.join(' — ') || 'BIS License'
}

/** Today's local (IST) calendar date as YYYY-MM-DD. */
export function todayIsoDate(): string {
  return todayLocalIso()
}

/** dd/mm/yyyy for a date column; a timestamp is shown as its local (IST) day, not its UTC day. */
export function formatDisplayDate(value: string | null | undefined): string {
  if (!value) return '—'
  const iso = value.length > 10 ? timestampToLocalIsoDate(value) || value.slice(0, 10) : value
  const [y, m, d] = iso.slice(0, 10).split('-')
  if (!y || !m || !d) return value
  return `${d}/${m}/${y}`
}

export function formatCmL(digits: string | null | undefined): string {
  const d = String(digits ?? '').replace(/\D/g, '')
  return d ? `CM/L-${d}` : '—'
}

export function formatCmA(digits: string | null | undefined): string {
  const d = String(digits ?? '').replace(/\D/g, '')
  return d ? `CM/A-${d}` : '—'
}

export function emptyBisApplicationDetailsForm(): BisApplicationDetailsForm {
  return {
    productionUnit: '',
    installedCapacity: '',
    actualCapacity: '',
    productionRate: '',
    productionValue: '',
    applicationProcess: 'simplified',
    applicationNumber: '',
    applicationDate: '',
    inspectionDate: '',
    licenseNumberDigits: '',
    grantedDate: '',
    licenseValidityDate: '',
    branchName: '',
    branchState: '',
    branchHeadName: '',
    branchHeadDesignation: '',
    inspectionOfficerName: '',
    inspectionOfficerDesignation: '',
    dealingOfficerName: '',
    dealingOfficerDesignation: '',
    typeOfInspection: '',
  }
}

export function rowToBisApplicationDetailsForm(
  row: BisProjectRow,
): BisApplicationDetailsForm {
  const processRaw = (row.application_process ?? '').trim().toLowerCase()
  const licenseDigits = String(row.cm_l_digits ?? row.license_number ?? '')
    .replace(/\D/g, '')
    .slice(0, 10)
  const actualCapacity = String(row.actual_capacity ?? '')
  const productionRate = String(row.production_rate ?? '')
  const calculatedProductionValue = actualCapacity && productionRate
    ? (Number(actualCapacity) * Number(productionRate)).toFixed(2)
    : ''
  return {
    productionUnit: String(row.production_unit ?? row.is_code?.unit_of_is ?? ''),
    installedCapacity: String(row.installed_capacity ?? ''),
    actualCapacity,
    productionRate,
    productionValue: row.production_value ?? calculatedProductionValue,
    applicationProcess: processRaw === 'normal' ? 'normal' : 'simplified',
    applicationNumber: String(row.application_number ?? '').replace(/\D/g, ''),
    applicationDate: row.application_date ?? '',
    inspectionDate: row.inspection_date ?? '',
    licenseNumberDigits: licenseDigits,
    grantedDate: row.granted_date ?? '',
    licenseValidityDate: row.license_validity_date ?? '',
    branchName: row.branch_name ?? '',
    branchState: row.branch_state ?? '',
    branchHeadName: row.branch_head_name ?? '',
    branchHeadDesignation: row.branch_head_designation ?? '',
    inspectionOfficerName: row.inspection_officer_name ?? '',
    inspectionOfficerDesignation: row.inspection_officer_designation ?? '',
    dealingOfficerName: row.dealing_officer_name ?? '',
    dealingOfficerDesignation: row.dealing_officer_designation ?? '',
    typeOfInspection: row.type_of_inspection ?? '',
  }
}

export function formatInr(value: number | string | null | undefined): string {
  if (value == null || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return n.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export function projectStatusLabel(status: string | null | undefined): string {
  const value = (status ?? '').trim()
  if (!value) return '—'
  return (
    BIS_PROJECT_STATUS_OPTIONS.find((o) => o.value === value)?.label ??
    value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  )
}

/** The date the licence must be renewed next: the yearly renewal, inside a validity of up to 5 years. */
export function licenceRenewalDate(
  row: { annual_renewal_due?: string | null; license_validity_date?: string | null } | null | undefined,
): string | null {
  return row?.annual_renewal_due || row?.license_validity_date || null
}

/** The state of a licence comes from its yearly renewal date (licenceRenewalDate), not from the 5-year validity. */
export type LicenseValidityState = 'operative' | 'expiring' | 'deferred' | 'expired' | 'unknown'

/** BIS opens the yearly renewal this many days before its date. */
export const RENEWAL_WINDOW_DAYS = 90
/**
 * After the renewal date BIS still renews (Deferred) with a late fee of Rs 5,000 for this many days;
 * after that the licence is expired and can no longer be renewed.
 */
export const RENEWAL_DEFERRED_DAYS = 90

/** Inclusive end date (YYYY-MM-DD) for the due-soon renewal window. */
export function dueSoonEndIsoDate(today: string = todayIsoDate(), days = RENEWAL_WINDOW_DAYS): string {
  return addDaysIso(today.slice(0, 10), days)
}

export function licenseValidityState(
  renewalDate: string | null | undefined,
  today: string = todayIsoDate(),
): { state: LicenseValidityState; daysLeft: number | null } {
  if (!renewalDate) return { state: 'unknown', daysLeft: null }
  // Whole calendar days, independent of time zone and time of day.
  const daysLeft = diffDaysIso(today.slice(0, 10), renewalDate.slice(0, 10))
  if (daysLeft == null) return { state: 'unknown', daysLeft: null }
  if (daysLeft < -RENEWAL_DEFERRED_DAYS) return { state: 'expired', daysLeft }
  if (daysLeft < 0) return { state: 'deferred', daysLeft }
  if (daysLeft <= RENEWAL_WINDOW_DAYS) return { state: 'expiring', daysLeft }
  return { state: 'operative', daysLeft }
}
