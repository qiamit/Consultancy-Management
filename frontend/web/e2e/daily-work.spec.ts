import { expect, test, type Page } from '@playwright/test'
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
const licence = (id: string, name: string, validity: string, email?: string | null) => ({
  id, cm_l_digits: '1234567890', license_validity_date: validity, client: client(name, email), is_code: isCode,
})
const LICENCES = [
  licence('l-90', 'Last Day Steels', iso(-90)),
  licence('l-1', 'Just Late Steels', iso(-1), null),
  licence('l-91', 'Expired Steels', iso(-91)),
  licence('l0', 'Ends Today Steels', iso(0)),
  licence('l30', 'Thirty Days Steels', iso(30)),
]
const RENEWALS = [
  { id: 'r1', project_id: 'l-1', renewal_status: 'Initiated', created_at: ago(5) },
  { id: 'r2', project_id: 'l0', renewal_status: 'Renewal Granted', created_at: ago(400) },
]
const notice = (id: string, name: string, deadline: string | null) => ({
  id, case_type: 'sample_failure', status: 'open', bis_deadline: deadline, cm_l_digits: '1234567890', client: client(name), is_code: isCode,
})
const NOTICES = [notice('n1', 'Later Pipes', iso(10)), notice('n2', 'Overdue Pipes', iso(-4)), notice('n3', 'No Date Pipes', null)]
const application = (id: string, name: string, status: string, updated: string) => ({
  id, status, application_stage: 'Inspection Done', updated_at: updated, cm_l_digits: null, client: client(name), is_code: isCode,
})
const APPLICATIONS = [
  application('a1', 'Idle Cables', 'in_progress', ago(45)),
  application('a2', 'Held Cables', 'on_hold', ago(100)),
  application('a3', 'Fresh Cables', 'in_progress', ago(2)),
  application('a4', 'Finished Cables', 'completed', ago(200)),
]

/** The app's queries: the lists above, and a made-up failure for the tables in `failing`. */
const signIn = (page: Page, modules: string[], failing: string[] = []) =>
  signInAs(page, modules, ({ table, url }) => {
    if (failing.includes(table)) throw new Error('made-up failure')
    if (table === 'bis_renewal_applications') return RENEWALS
    if (table === 'bis_stop_marking_cases') return NOTICES
    if (table === 'bis_projects') return /application/i.test(url.searchParams.get('project_kind') ?? '') ? APPLICATIONS : LICENCES
    return []
  })

const ALL = ['/bis/license-renewals', '/bis/projects', '/bis/stop-marking', '/bis/new-applications']
const tile = (page: Page, name: string) => page.getByRole('group', { name: 'Lists' }).getByRole('button', { name: new RegExp(`${name}$`) })
const firms = (page: Page) => page.locator('tbody td.lc-title p.font-medium')

test('each licence, notice and application is in the right list, most urgent first', async ({ page }) => {
  await signIn(page, ALL)
  await page.goto('/bis/daily-work')

  await expect(tile(page, 'Late Renewals')).toHaveText('2Late Renewals')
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
  await expect(page.getByRole('group', { name: 'Lists' }).getByRole('button')).toHaveCount(1)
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
