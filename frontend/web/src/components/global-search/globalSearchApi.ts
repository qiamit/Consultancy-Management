import { supabase } from '@/lib/supabaseClient'
import { formatIsCodeLabel } from '@/features/masters/is-codes/formatIsCodeLabel'
import { likeContains, orIlikeParts, orIlikeWordsPart } from './searchFilter'

/** Rows asked for per group. Every query is one small server-side search. */
export const GROUP_LIMIT = 6
const LOOKUP_ID_LIMIT = 50

export type SearchGroupId =
  | 'clients'
  | 'licences'
  | 'isCodes'
  | 'quotations'
  | 'proformaInvoices'
  | 'taxInvoices'
  | 'paymentReceipts'

export type SearchHit = {
  id: string
  title: string
  subtitle: string
  /** Where the result opens (path + query). */
  to: string
}

export type SearchGroup = {
  id: SearchGroupId
  heading: string
  hits: SearchHit[]
}

export type GlobalSearchResult = {
  groups: SearchGroup[]
  /** Groups that failed for a reason other than missing permission. */
  failedHeadings: string[]
}

/** May the signed-in user open this screen? (Same check as the sidebar.) */
export type CanOpenPath = (path: string) => boolean

type DbError = { code?: string; message?: string; status?: number } | null

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function joined<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

function joinParts(parts: Array<string | null | undefined>): string {
  return parts.map((p) => text(p)).filter(Boolean).join(' · ')
}

/** RLS / grants say no: the group is simply left out. */
function isPermissionError(error: DbError, status?: number): boolean {
  if (!error) return false
  if (status === 403 || text(error.code) === '42501') return true
  return /permission denied|row-level security/i.test(text(error.message))
}

class GroupSkipped extends Error {}

function check(result: { error: DbError; status?: number }): void {
  if (!result.error) return
  if (isPermissionError(result.error, result.status)) throw new GroupSkipped()
  throw new Error(text(result.error.message) || 'Search failed')
}

function firstOpenPath(paths: string[], canOpen: CanOpenPath): string | null {
  return paths.find((p) => canOpen(p)) ?? null
}

function editLink(path: string, id: string): string {
  return `${path}?edit=${encodeURIComponent(id)}`
}

async function searchClients(term: string, signal: AbortSignal): Promise<SearchHit[]> {
  const result = await supabase
    .from('clients')
    .select('id, company_name, gst_number, contact_person_name, mobile, email')
    .is('archived_at', null)
    .or(
      [
        orIlikeWordsPart('company_name', term),
        ...orIlikeParts(['gst_number', 'contact_person_name', 'mobile', 'email'], term),
      ].join(','),
    )
    .order('company_name', { ascending: true })
    .limit(GROUP_LIMIT)
    .abortSignal(signal)
  check(result)
  return (result.data ?? []).map((raw) => {
    const row = raw as Record<string, unknown>
    const id = text(row.id)
    return {
      id,
      title: text(row.company_name) || 'Unnamed Client',
      subtitle: joinParts([
        text(row.gst_number) ? `GSTIN ${text(row.gst_number)}` : '',
        text(row.contact_person_name),
        text(row.mobile),
        text(row.email),
      ]),
      to: editLink('/masters/clients', id),
    }
  })
}

/** IS number / title filters; "IS 1786" also matches a number stored as "1786". */
function isCodeFilterParts(term: string): string[] {
  const parts = orIlikeParts(['is_number', 'title'], term)
  const bare = term.replace(/^is[\s:/-]+/i, '').trim()
  if (bare.length >= 2 && bare !== term) parts.push(...orIlikeParts(['is_number'], bare))
  return parts
}

async function searchIsCodes(term: string, signal: AbortSignal): Promise<SearchHit[]> {
  const result = await supabase
    .from('is_codes')
    .select('id, is_number, title, revision_year, part_no, section_no, standard_prefix')
    .or(isCodeFilterParts(term).join(','))
    .order('is_number', { ascending: true })
    .limit(GROUP_LIMIT)
    .abortSignal(signal)
  check(result)
  return (result.data ?? []).map((raw) => {
    const row = raw as Record<string, unknown>
    const id = text(row.id)
    return {
      id,
      title: formatIsCodeLabel(row as Parameters<typeof formatIsCodeLabel>[0]) || text(row.is_number) || 'IS Code',
      subtitle: text(row.title),
      to: editLink('/masters/is-codes', id),
    }
  })
}

/** Ids of related rows whose name matches; an error here only means "no match by that route". */
async function lookupIds(
  table: 'clients' | 'is_codes',
  parts: string[],
  signal: AbortSignal,
): Promise<string[]> {
  const { data, error } = await supabase
    .from(table)
    .select('id')
    .or(parts.join(','))
    .limit(LOOKUP_ID_LIMIT)
    .abortSignal(signal)
  if (error) return []
  return (data ?? []).map((r) => text((r as { id?: unknown }).id)).filter((id) => /^[0-9a-f-]{36}$/i.test(id))
}

function isApplicationKind(kind: unknown): boolean {
  return text(kind).toLowerCase() === 'application'
}

async function searchLicences(term: string, signal: AbortSignal, canOpen: CanOpenPath): Promise<SearchHit[]> {
  const licencePath = firstOpenPath(['/bis/projects', '/bis/license-renewals'], canOpen)
  const applicationPath = firstOpenPath(['/bis/new-applications', '/bis/projects'], canOpen)
  if (!licencePath && !applicationPath) throw new GroupSkipped()

  const [clientIds, isCodeIds] = await Promise.all([
    lookupIds('clients', [orIlikeWordsPart('company_name', term)], signal),
    lookupIds('is_codes', isCodeFilterParts(term), signal),
  ])
  const parts = orIlikeParts(['license_number', 'cm_l_digits', 'application_number', 'title'], term)
  // "CM/L-12345 67" is stored as digits only.
  const digits = term.replace(/\D/g, '')
  if (digits.length >= 3 && digits !== term) parts.push(...orIlikeParts(['cm_l_digits', 'application_number'], digits))
  if (clientIds.length > 0) parts.push(`client_id.in.(${clientIds.join(',')})`)
  if (isCodeIds.length > 0) parts.push(`is_code_id.in.(${isCodeIds.join(',')})`)

  let query = supabase
    .from('bis_projects')
    .select(
      'id, title, project_kind, license_number, cm_l_digits, application_number, client:clients(company_name), is_code:is_codes(is_number, revision_year, part_no, section_no, standard_prefix)',
    )
    // An Inclusion row is a workflow on its source licence, never a licence of its own.
    .not('project_kind', 'in', '("Inclusion","inclusion")')
    .or(parts.join(','))
  // Only rows the user has a screen for.
  if (!applicationPath) query = query.not('project_kind', 'in', '("Application","application")')
  if (!licencePath) query = query.in('project_kind', ['Application', 'application'])

  const result = await query.order('updated_at', { ascending: false }).limit(GROUP_LIMIT).abortSignal(signal)
  check(result)
  return (result.data ?? []).map((raw) => {
    const row = raw as Record<string, unknown>
    const id = text(row.id)
    const isApplication = isApplicationKind(row.project_kind)
    const client = joined(row.client as { company_name?: string | null } | null)
    const isCode = joined(row.is_code as Parameters<typeof formatIsCodeLabel>[0] | null)
    const cmL = text(row.cm_l_digits) || text(row.license_number)
    const number = isApplication
      ? text(row.application_number)
        ? `Application ${text(row.application_number)}`
        : 'Application'
      : cmL
        ? `CM/L ${cmL}`
        : 'Licence'
    return {
      id,
      title: text(client?.company_name) || text(row.title) || number,
      subtitle: joinParts([number, isCode ? formatIsCodeLabel(isCode) : '']),
      to: editLink((isApplication ? applicationPath : licencePath) ?? '/bis/projects', id),
    }
  })
}

type DocumentSource = {
  id: SearchGroupId
  heading: string
  path: string
  table: string
  numberColumn: string
  dateColumn: string
  /** Party name: a column on the row, or the joined client. */
  party: 'client_name' | 'client'
  paymentFlow?: 'in'
}

const DOCUMENT_SOURCES: DocumentSource[] = [
  {
    id: 'quotations',
    heading: 'Quotations',
    path: '/finance/sale/quotation',
    table: 'quotations',
    numberColumn: 'quotation_number',
    dateColumn: 'quotation_date',
    party: 'client_name',
  },
  {
    id: 'proformaInvoices',
    heading: 'Proforma Invoices',
    path: '/finance/sale/proforma-invoice',
    table: 'finance_proforma_invoices',
    numberColumn: 'proforma_invoice_number',
    dateColumn: 'proforma_date',
    party: 'client',
  },
  {
    id: 'taxInvoices',
    heading: 'Tax Invoices',
    path: '/finance/sale/invoice',
    table: 'finance_tax_invoices',
    numberColumn: 'tax_invoice_number',
    dateColumn: 'tax_date',
    party: 'client',
  },
  {
    id: 'paymentReceipts',
    heading: 'Payment Receipts',
    path: '/finance/sale/payment-receipt',
    table: 'transactions',
    numberColumn: 'receipt_number',
    dateColumn: 'txn_date',
    party: 'client',
    paymentFlow: 'in',
  },
]

async function searchDocuments(
  source: DocumentSource,
  term: string,
  signal: AbortSignal,
  formatDate: (value: string) => string,
): Promise<SearchHit[]> {
  const partySelect = source.party === 'client' ? 'client:clients(company_name)' : 'client_name'
  let query = supabase
    .from(source.table)
    .select(`id, ${source.numberColumn}, ${source.dateColumn}, ${partySelect}`)
    .ilike(source.numberColumn, likeContains(term))
  if (source.paymentFlow) query = query.eq('payment_flow', source.paymentFlow)
  const result = await query.order(source.dateColumn, { ascending: false }).limit(GROUP_LIMIT).abortSignal(signal)
  check(result)
  return ((result.data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
    const id = text(row.id)
    const party =
      source.party === 'client'
        ? text(joined(row.client as { company_name?: string | null } | null)?.company_name)
        : text(row.client_name)
    const date = text(row[source.dateColumn]).slice(0, 10)
    return {
      id,
      title: text(row[source.numberColumn]) || source.heading,
      subtitle: joinParts([party, date ? formatDate(date) : '']),
      to: editLink(source.path, id),
    }
  })
}

/**
 * Runs every group the user has a screen for, in parallel. Never rejects: a group the database refuses
 * is left out, any other failure is reported in `failedHeadings`.
 */
export async function runGlobalSearch(
  term: string,
  canOpen: CanOpenPath,
  signal: AbortSignal,
  formatDate: (value: string) => string,
): Promise<GlobalSearchResult> {
  const jobs: Array<{ id: SearchGroupId; heading: string; run: () => Promise<SearchHit[]> }> = []
  if (canOpen('/masters/clients')) {
    jobs.push({ id: 'clients', heading: 'Clients', run: () => searchClients(term, signal) })
  }
  jobs.push({
    id: 'licences',
    heading: 'Licences & Applications',
    run: () => searchLicences(term, signal, canOpen),
  })
  if (canOpen('/masters/is-codes')) {
    jobs.push({ id: 'isCodes', heading: 'IS Codes', run: () => searchIsCodes(term, signal) })
  }
  for (const source of DOCUMENT_SOURCES) {
    if (!canOpen(source.path)) continue
    jobs.push({ id: source.id, heading: source.heading, run: () => searchDocuments(source, term, signal, formatDate) })
  }

  const settled = await Promise.allSettled(jobs.map((job) => job.run()))
  const groups: SearchGroup[] = []
  const failedHeadings: string[] = []
  settled.forEach((outcome, index) => {
    const job = jobs[index]!
    if (outcome.status === 'fulfilled') {
      const hits = outcome.value.filter((hit) => hit.id)
      if (hits.length > 0) groups.push({ id: job.id, heading: job.heading, hits })
    } else if (!(outcome.reason instanceof GroupSkipped) && !signal.aborted) {
      failedHeadings.push(job.heading)
    }
  })
  return { groups, failedHeadings }
}
