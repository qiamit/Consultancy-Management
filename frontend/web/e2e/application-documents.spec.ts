import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { signIn } from './signIn'

/** Step 8 of the Application Submission: the ticked documents, printed or downloaded together. */

const APPLICATION = {
  id: '00000000-0000-4000-8000-0000000000a1', client_id: 'c1', is_code_id: 'i1', project_kind: 'Application', status: 'in_progress', application_stage: 'Application Submitted',
  client: { company_name: 'Test Steels' }, is_code: { is_number: 'IS 1786', revision_year: '2008', part_no: null, section_no: null, standard_prefix: 'IS' },
}
const person = (personName: string, designation: string) => ({ personName, designation, email: '', mobile: '' })
/** Step 2: the second person is ticked as Authorized Signatory; the first signs for the firm. */
const TOP_MANAGEMENT = {
  authorizedSignatoryMode: 'table', includeAuthorizedSignatory: true,
  signatoryName: 'First Director', signatoryDesignation: 'Director', authorizedSignatoryName: 'Second Manager', authorizedSignatoryDesignation: 'Manager',
  rows: [person('First Director', 'Director'), { ...person('Second Manager', 'Manager'), isAuthorizedSignatory: true }],
}
const DOCUMENTS = ['Top Management Details', 'Authorization Letter']
const titles = (html: string) => [...html.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1]!.trim())

test('the Authorization Letter comes once in the print and in the PDF of the ticked documents', async ({ page, context }) => {
  await signIn(page, ['/bis/new-applications'], ({ table, url }) => {
    if (table === 'bis_projects') return [APPLICATION]
    if (table === 'bis_project_module_data' && url.searchParams.get('module_kind') === 'eq.top-management') return [{ payload: TOP_MANAGEMENT }]
    return []
  })
  const sentToPdf: string[] = []
  const onePage = await PDFDocument.create()
  onePage.addPage()
  const pdf = Buffer.from(await onePage.save())
  await page.route('https://pdf.example.invalid/**', async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    sentToPdf.push(String(route.request().postDataJSON().html))
    return route.fulfill({ body: pdf, contentType: 'application/pdf', headers })
  })

  await page.goto(`/bis/new-applications?view=${APPLICATION.id}`)
  await page.getByRole('button', { name: /^Step 8:/ }).click()
  for (const name of DOCUMENTS) {
    await page.getByLabel(`Select Print — ${name}`, { exact: true }).check()
    await page.getByLabel(`Select PDF — ${name}`, { exact: true }).check()
  }

  const popup = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Print Selected', exact: true }).click()
  await expect((await popup).locator('h1')).toHaveText(DOCUMENTS)

  await page.bringToFront()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Selected (PDF)', exact: true }).click()
  await download
  expect(sentToPdf.flatMap(titles)).toEqual(DOCUMENTS)
  // Step 7's letter: the ticked person is authorized, the firm's signatory authorizes.
  expect(sentToPdf[1]).toMatch(/hereby authorize\s*<strong>Second Manager<\/strong>/)
})
