import { expect, test, type Page } from '@playwright/test'
import * as XLSX from 'xlsx'
import { signIn as signInAs } from './signIn'

/** Daily Work for a signed-in staff user. */

const DAY = 86_400_000
/** Today + n days, as the app reads it (local calendar day). */
function iso(n: number): string {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()

const isCode = { is_number: 'IS 1786', revision_year: '2008', part_no: null, section_no: null, standard_prefix: 'IS' }
const client = (name: string, email: string | null = 'a@example.invalid') => ({ company_name: name, email })
const plan = { case_handled_by: 'First Person', next_action: '', next_action_date: null as string | null }
/** `due` is the yearly renewal; the licence itself is valid until `validity`. */
const licence = (id: string, name: string, due: string, email?: string | null, validity = due) => ({
  ...plan, id, project_kind: 'Licence', status: 'completed', application_stage: '', cm_l_digits: '1234567890',
  license_validity_date: validity, annual_renewal_due: due, client: client(name, email), is_code: isCode,
})
const LICENCES = [
  licence('l-90', 'Last Day Steels', iso(-90)),
  licence('l-1', 'Just Late Steels', iso(-1), null),
  licence('l-91', 'Expired Steels', iso(-91)),
  licence('l0', 'Ends Today Steels', iso(0)),
  licence('l30', 'Thirty Days Steels', iso(30), undefined, iso(30 + 365 * 4)),
]
const RENEWALS = [
  { id: 'r1', project_id: 'l-1', renewal_status: 'Initiated', created_at: ago(5) },
  { id: 'r2', project_id: 'l0', renewal_status: 'Renewal Granted', created_at: ago(400) },
]
const notice = (id: string, name: string, deadline: string | null) => ({
  ...plan, case_handled_by: 'Second Person', id, case_type: 'sample_failure', status: 'open', bis_deadline: deadline, cm_l_digits: '1234567890', client: client(name), is_code: isCode,
})
const NOTICES = [notice('n1', 'Later Pipes', iso(10)), notice('n2', 'Overdue Pipes', iso(-4)), notice('n3', 'No Date Pipes', null)]
const application = (id: string, name: string, status: string, updated: string) => ({
  ...plan, id, project_kind: 'Application', status, application_stage: 'Inspection Done', updated_at: updated, cm_l_digits: null, client: client(name), is_code: isCode,
})
const APPLICATIONS = [
  application('a1', 'Idle Cables', 'in_progress', ago(45)),
  application('a2', 'Held Cables', 'on_hold', ago(100)),
  application('a3', 'Fresh Cables', 'in_progress', ago(2)),
  application('a4', 'Finished Cables', 'completed', ago(200)),
]
const ACTIONS = [
  { ...licence('l-1', 'Just Late Steels', iso(-1), null), next_action: 'Call the client', next_action_date: iso(0) },
  { ...APPLICATIONS[2]!, next_action: 'Send the form', next_action_date: iso(5) },
]
const CLIENTS = [
  { id: 'c1', company_name: 'No Email Works', email: null, gst_number: '22AAACQ1234A1Z', country: 'India' },
  { id: 'c2', company_name: 'Nepal Works', email: 'a@example.invalid', gst_number: null, country: 'Nepal' },
  { id: 'c3', company_name: 'Without QE Works', email: null, gst_number: null, country: 'India' },
]

/** The app's queries: the lists above, and a made-up failure for the tables in `failing`. */
const signIn = (page: Page, modules: string[], failing: string[] = []) =>
  signInAs(page, modules, ({ table, url }) => {
    if (failing.includes(table)) throw new Error('made-up failure')
    if (table === 'bis_renewal_applications') return RENEWALS
    if (table === 'bis_stop_marking_cases') return NOTICES
    if (table === 'clients') return CLIENTS
    if (table === 'bis_projects') {
      const q = url.searchParams
      if (q.has('next_action_date')) return ACTIONS
      if (q.has('application_date')) return [APPLICATIONS[0], APPLICATIONS[3]]
      if (q.get('select')?.startsWith('client_id')) return [{ client_id: 'c1', status: 'completed', case_handled_by: 'First Person' }, { client_id: 'c2', status: 'completed', case_handled_by: '' }]
      return /application/i.test(q.get('project_kind') ?? '') ? APPLICATIONS : LICENCES
    }
    return []
  })

const ALL = ['/bis/license-renewals', '/bis/projects', '/bis/stop-marking', '/bis/new-applications']
const tile = (page: Page, name: string) => page.getByRole('group', { name: 'Lists' }).getByRole('button', { name: new RegExp(`${name}$`) })
const firms = (page: Page) => page.locator('tbody td.lc-title p.font-medium')

test('each licence, notice and application is in the right list, most urgent first', async ({ page }) => {
  await signIn(page, ALL)
  await page.goto('/bis/daily-work')

  // Opens on the work of today: one line per licence or notice, the ones without a date first.
  await expect(firms(page)).toHaveText(['No Date Pipes', 'Overdue Pipes', 'Ends Today Steels', 'Just Late Steels', 'Last Day Steels'])

  await expect(tile(page, 'Late Renewals')).toHaveText('2Late Renewals')
  await tile(page, 'Late Renewals').click()
  await expect(firms(page)).toHaveText(['Last Day Steels', 'Just Late Steels'])
  await expect(page.locator('tbody tr').nth(0)).toContainText('Last Day Today')
  await expect(page.locator('tbody tr').nth(0)).toContainText('Not Started')
  await expect(page.locator('tbody tr').nth(1)).toContainText('89 Days to Last Date')
  await expect(page.locator('tbody tr').nth(1)).toContainText('Initiated')
  await expect(page.locator('tbody tr').nth(1)).toContainText('No Client Email')

  await tile(page, 'Due in 30 Days').click()
  await expect(firms(page)).toHaveText(['Ends Today Steels', 'Thirty Days Steels'])
  // A renewal granted for the last period does not count as this one.
  await expect(page.locator('tbody tr').nth(0)).toContainText('Not Started')
  // Valid for years, and still due every year.
  await expect(page.locator('tbody tr').nth(1)).toContainText('Valid Till')
  await expect(page.locator('tbody tr').nth(0)).not.toContainText('Valid Till')

  await tile(page, 'Next Actions').click()
  await expect(firms(page)).toHaveText(['Just Late Steels', 'Fresh Cables'])
  await expect(page.locator('tbody tr').nth(0)).toContainText('Call the client')

  await tile(page, 'Expired').click()
  await expect(firms(page)).toHaveText(['Expired Steels'])

  await tile(page, 'BIS Notices').click()
  await expect(firms(page)).toHaveText(['No Date Pipes', 'Overdue Pipes', 'Later Pipes'])
  await expect(page.locator('tbody tr').nth(0)).toContainText('Reply Date Not Entered')
  await expect(page.locator('tbody tr').nth(1)).toContainText('4 Days Overdue')

  await tile(page, 'Idle Applications').click()
  await expect(firms(page)).toHaveText(['Held Cables', 'Idle Cables'])
  await expect(page.locator('tbody tr').nth(0)).toContainText('On Hold')
})

test('a user sees only the lists of their own modules', async ({ page }) => {
  const seen = await signIn(page, ['/bis/stop-marking'])
  await page.goto('/bis/daily-work')
  await expect(page.getByRole('group', { name: 'Lists' }).getByRole('button')).toHaveCount(3)
  await tile(page, 'BIS Notices').click()
  await expect(firms(page)).toHaveCount(3)
  expect(seen.some((asked) => asked.table === 'bis_projects')).toBe(false)
})

test('a user without any BIS module cannot open the page', async ({ page }) => {
  await signIn(page, ['/masters/clients'])
  await page.goto('/bis/daily-work')
  await expect(page.getByRole('link', { name: 'Go to Dashboard' }).or(page.getByRole('button', { name: 'Go to Dashboard' }))).toBeVisible()
  await expect(page.getByRole('group', { name: 'Lists' })).toHaveCount(0)
})

test('one list that fails says so and leaves the others working', async ({ page }) => {
  await signIn(page, ALL, ['bis_stop_marking_cases'])
  await page.goto('/bis/daily-work?list=notices')
  await expect(page.getByRole('alert')).toContainText('made-up failure')
  await tile(page, 'Late Renewals').click()
  await expect(firms(page)).toHaveCount(2)
})

test('Edit opens the record on its own page', async ({ page }) => {
  await signIn(page, ALL)
  await page.goto('/bis/daily-work?list=late')
  await page.getByRole('button', { name: /^Edit Last Day Steels/ }).click()
  await expect(page).toHaveURL(/\/bis\/projects\?.*edit=l-90/)
  await page.goBack()
  await expect(firms(page)).toHaveCount(2)
})

test('the person filter keeps only that person, on every list', async ({ page }) => {
  await signIn(page, ALL)
  await page.goto('/bis/daily-work?list=late')
  await page.getByRole('combobox', { name: 'Handled By' }).click()
  await page.getByRole('option', { name: 'Second Person' }).click()
  await expect(page).toHaveURL(/list=late.*by=Second/)
  await expect(tile(page, 'Late Renewals')).toHaveText('0Late Renewals')
  await expect(tile(page, 'BIS Notices')).toHaveText('3BIS Notices')
})

test('missing details: only clients QE works for, and a GSTIN only in India', async ({ page }) => {
  await signIn(page, [...ALL, '/masters/clients'])
  await page.goto('/bis/daily-work?list=missing')
  await expect(firms(page)).toHaveText(['Idle Cables', 'No Email Works'])
  await page.getByRole('button', { name: /^Fill No Email Works/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('GSTIN')).toHaveCount(0)
  await dialog.getByLabel('Email').fill('not an email')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
})

test('Renewal Done asks for the new validity only when the validity ends with it', async ({ page }) => {
  await signIn(page, ALL)
  await page.goto('/bis/daily-work?list=due')
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: /^Renewal Done for Ends Today Steels/ }).click()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByRole('button', { name: /^5 Years/ }).click()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: /^Renewal Done for Thirty Days Steels/ }).click()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
})

test('an FMCS bank guarantee that ends is on the list until its new date is entered', async ({ page }) => {
  const guarantee = (id: string, name: string, days: number) => ({
    id: `m-${id}`, updated_at: ago(1), payload: { guaranteeValidUntil: iso(days), guaranteeStatus: 'Submitted to BIS', guaranteeNumber: 'BG-1' },
    project: application(id, name, 'in_progress', ago(2)),
  })
  const rows = [guarantee('g1', 'Ending Cables', 20), guarantee('g2', 'Next Month Cables', 50), guarantee('g3', 'Far Cables', 61)]
  const saved: Array<Record<string, unknown>> = []
  await signInAs(page, ALL, ({ table, url, request }) => {
    if (table !== 'bis_project_module_data') return []
    if (request.method() !== 'GET') {
      const { payload } = request.postDataJSON() as { payload: Record<string, unknown> }
      saved.push(payload)
      Object.assign(rows[0]!, { payload, updated_at: new Date().toISOString() })
      return [rows[0]]
    }
    const id = url.searchParams.get('bis_project_id')
    return id ? rows.filter((r) => id === `eq.${r.project.id}`) : rows
  })

  await page.goto('/bis/daily-work?list=actions')
  await expect(firms(page)).toHaveText(['Ending Cables', 'Next Month Cables'])
  await tile(page, 'Today').click()
  await expect(firms(page)).toHaveText(['Ending Cables'])
  await expect(page.locator('tbody tr')).toContainText('Renew the Bank Guarantee')

  await page.getByRole('button', { name: 'FMCS Follow-Up for Ending Cables' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Guarantee Number')).toHaveValue('BG-1')
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByLabel('Issued On', { exact: true }).fill(iso(400))
  await dialog.getByLabel('Valid Until', { exact: true }).fill(iso(365))
  await expect(dialog.getByText('The Bank Guarantee Cannot End Before It Is Issued.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByLabel('Issued On', { exact: true }).fill(iso(0))
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(firms(page)).toHaveCount(0)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ guaranteeValidUntil: iso(365), guaranteeOn: iso(0), guaranteeNumber: 'BG-1' })
})

test('the validity list reads the dates of an Excel file day before month', async ({ page }) => {
  const sheet = XLSX.utils.aoa_to_sheet([['Firm', 'CM/L No.', 'Validity'], ['First Steels', 'CM/L-8400112233', new Date(2031, 11, 3)], ['Second Steels', 'CM/L-8400112244', '04/11/2030']])
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'List')
  let asked: unknown
  await signInAs(page, ALL, ({ table, request }) => {
    if (table === 'bis_import_licence_validity') asked = (request.postDataJSON() as { p_rows: unknown }).p_rows
    return []
  })
  await page.goto('/bis/daily-work')
  await page.getByRole('button', { name: 'Validity List' }).click()
  await page.getByLabel('Validity List File').setInputFiles({ name: 'list.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer })
  await expect.poll(() => asked).toEqual([{ cm_l: '8400112233', validity: '2031-12-03' }, { cm_l: '8400112244', validity: '2030-11-04' }])
})
