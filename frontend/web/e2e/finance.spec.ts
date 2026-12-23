import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { signIn, type Answer, type Asked } from './signIn'

/** Invoices, receipts and the GSTR-1 file for a signed-in staff user. */

const COMPANY = { id: '00000000-0000-0000-0000-000000000001', gst_number: '22AAACQ1234A1ZE', state: 'Chhattisgarh' }
const CLIENTS = [
  { id: 'c-raipur', name: 'Raipur Steel', company_name: 'Raipur Steel', gst_number: '22AAACR1111A1ZL', state: 'Chhattisgarh', country: 'India', address: 'Raipur' },
  { id: 'c-nepal', name: 'Kathmandu Traders', company_name: 'Kathmandu Traders', gst_number: '', state: 'Bagmati', country: 'Nepal', address: 'Kathmandu' },
  { id: 'c-odisha', name: 'Odisha Buyer', company_name: 'Odisha Buyer', gst_number: '', state: 'Odisha', country: 'India', address: 'Cuttack' },
]
const NUMBER = { invoice: 'QE/26-27/SL-333', receipt: 'QE/26-27/PR-328' }

function answers(extra: Answer = () => undefined): Answer {
  return (asked) => {
    const own = extra(asked)
    if (own !== undefined) return own
    const { table, request, url } = asked
    const id = url.searchParams.get('id')?.replace(/^eq\./, '')
    if (table === 'clients') return CLIENTS.filter((client) => !id || id === client.id || id.startsWith('in.'))
    if (table === 'lab_settings') return [COMPANY]
    if (table === 'peek_document_number' || table === 'next_document_number') {
      return /RECEIPT/.test(request.postData() ?? '') ? NUMBER.receipt : NUMBER.invoice
    }
    return undefined
  }
}

const sent = (seen: Asked[], table: string) => seen.filter((asked) => asked.table === table && asked.request.method() === 'POST')

async function chooseClient(page: Page, name: string) {
  await page.locator('#quotation-client').click()
  await page.locator('#quotation-client').fill(name)
  await page.getByRole('option', { name }).first().click()
}

async function fillLine(page: Page, item: string, rate: string) {
  await page.getByPlaceholder('Type to Search Item').locator('visible=true').first().fill(item)
  await page.keyboard.press('Tab')
  await page.getByLabel(/^Rate in/).locator('visible=true').first().fill(rate)
}

test('an invoice is saved in one call, with its number taken in that call', async ({ page }) => {
  const seen = await signIn(page, ['/finance/sale/invoice'], answers(({ table }) => (table === 'save_finance_document' ? { id: 'i-1', number: NUMBER.invoice } : undefined)))
  await page.goto('/finance/sale/invoice?edit=new')
  // Typed before the number, the terms and the list have come back: nothing of it may be lost.
  await page.locator('#quotation-date').fill('2026-12-10')
  await chooseClient(page, 'Raipur Steel')
  await fillLine(page, 'Consultancy', '1000')
  await expect(page.locator('#quotation-number')).toHaveValue(NUMBER.invoice)
  await expect(page.locator('#quotation-date')).toHaveValue('2026-12-10')
  await page.getByRole('button', { name: 'Save & Close' }).click()
  await expect.poll(() => sent(seen, 'save_finance_document').length).toBe(1)

  const body = sent(seen, 'save_finance_document')[0].request.postDataJSON()
  expect(body).toMatchObject({ p_doc_type: 'TAX_INVOICE', p_id: null, p_take_number: true })
  expect(body.p_header).toMatchObject({ tax_date: '2026-12-10', client_id: 'c-raipur', subtotal: 1000, tax_total: 180, grand_total: 1180 })
  expect(body.p_header.extra).toMatchObject({ place_of_supply: '22', gst_supply_mode: 'intra' })
  expect(body.p_lines).toHaveLength(1)
  expect(sent(seen, 'next_document_number')).toHaveLength(0)
  expect(sent(seen, 'finance_tax_invoices')).toHaveLength(0)
})

test('a client in another country gets the place of supply of an export', async ({ page }) => {
  await signIn(page, ['/finance/sale/invoice'], answers())
  await page.goto('/finance/sale/invoice?edit=new')
  await chooseClient(page, 'Kathmandu Traders')
  await expect(page.locator('#place-of-supply')).toHaveText('96 - Other Country')
  await expect(page.getByText('outside India, an export')).toBeVisible()
})

test('a refused save keeps the form open and shows the reason on screen', async ({ page }) => {
  await signIn(page, ['/finance/sale/invoice'], answers(({ table }) => {
    if (table === 'save_finance_document') throw new Error('Books are locked up to 30 Nov 2026.')
    return undefined
  }))
  await page.goto('/finance/sale/invoice?edit=new')
  await chooseClient(page, 'Raipur Steel')
  await fillLine(page, 'Consultancy', '1000')
  await expect(page.locator('#quotation-number')).toHaveValue(NUMBER.invoice)
  await page.getByRole('button', { name: 'Save & Close' }).click()
  const alert = page.getByRole('alert').filter({ hasText: 'Books are locked up to 30 Nov 2026.' })
  await expect(alert).toBeInViewport()
  await expect(page.locator('#quotation-client')).toHaveValue('Raipur Steel')
})

test('one receipt is split over several invoices, oldest first', async ({ page }) => {
  const balance = (id: string, number: string, date: string, total: number) => ({
    id, invoice_id: id, invoice_number: number, invoice_date: date, tax_date: date, client_id: 'c-raipur', grand_total: total, total, settled: 0, outstanding: total,
  })
  const seen = await signIn(page, ['/finance/sale/payment-receipt'], answers(({ table, request }) => {
    if (table === 'client_invoice_balances') return [balance('i-2', 'SL-002', '2026-11-20', 2360), balance('i-1', 'SL-001', '2026-11-05', 1180)]
    if (table === 'transactions' && request.method() === 'POST') return [{ id: 't-1' }]
    return undefined
  }))
  await page.goto('/finance/sale/payment-receipt?edit=new')
  await chooseClient(page, 'Raipur Steel')
  await page.locator('#payment-amount').fill('3000')
  await page.getByRole('button', { name: 'Split over Several Invoices' }).click()
  await page.getByRole('button', { name: 'Fill Oldest First' }).click()
  await expect(page.getByLabel('Amount on SL-001')).toHaveValue('1180')
  await expect(page.getByLabel('Amount on SL-002')).toHaveValue('1820')
  await page.getByLabel('Amount on SL-002').fill('2000')
  await expect(page.getByText(/more than the Gross Amount/)).toBeVisible()
  await page.getByLabel('Amount on SL-002').fill('1500')
  await expect(page.getByText(/320\.00 on account/)).toBeVisible()
  await page.getByRole('button', { name: 'Save & Close' }).click()
  await expect.poll(() => sent(seen, 'transactions').length).toBe(1)
  const body = [sent(seen, 'transactions')[0].request.postDataJSON()].flat()[0]
  expect(body.extra.allocations).toEqual([{ invoice: 'SL-001', amount: 1180 }, { invoice: 'SL-002', amount: 1500 }])
})

test('GSTR-1 puts each invoice in its own table', async ({ page }) => {
  const doc = (n: number, client: string, gstin: string, pos: string | null, mode: string, taxable: number, tax: number, status = 'pending', label = 'Invoice') => ({
    id: `i-${n}`, tax_date: `2026-11-0${n}`, tax_invoice_number: `SL-00${n}`, tax_status: status, status_label: label, client_id: client,
    grand_total: taxable + tax, tax_total: tax, supply_mode: mode, place_of_supply: pos, doc_gstin: gstin,
  })
  const INVOICES = [
    doc(1, 'c-raipur', '22AAACR1111A1ZL', '22', 'intra', 1000, 180),
    doc(2, 'c-raipur', '22AAACR1111A1ZL', '22', 'intra', 500, 0),
    // Saved before the client's country was corrected: no place of supply on the invoice itself.
    doc(3, 'c-nepal', '', null, 'intra', 50000, 0),
    doc(5, 'c-odisha', '', '21', 'inter', 2000, 360),
    doc(6, 'c-odisha', '', '21', 'inter', 2000, 360, 'cancelled', 'Cancelled'),
    doc(7, 'c-raipur', '22AAACR1111A1ZL', '22', 'intra', 9000, 1620, 'draft', 'Draft'),
  ]
  await signIn(page, ['/finance/reports'], answers(({ table, url }) => {
    if (table === 'finance_tax_invoices') return url.searchParams.has('tax_invoice_number') ? [] : INVOICES
    if (table === 'finance_tax_invoice_lines') {
      return INVOICES.map((i) => ({ tax_invoice_id: i.id, item_description: 'Consultancy', unit_of_item: 'Nos', qty: 1, gst_rate: i.tax_total ? '18' : '0', line_total: i.grand_total, line_tax: i.tax_total, hsn: '998393' }))
    }
    return undefined
  }))
  await page.goto('/finance/reports')
  await page.getByRole('button', { name: 'GSTR-1', exact: true }).click()
  await page.locator('#gst-return-month').fill('2026-11')
  await page.getByRole('button', { name: 'Prepare GSTR-1' }).click()
  await expect(page.getByText('SL-007 is still a draft')).toBeVisible()
  await expect(page.getByText(/No document in the app has this number: SL-004/)).toBeVisible()

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download JSON' }).click()
  const json = JSON.parse(readFileSync(await (await download).path(), 'utf8'))
  const numbers = (inv: Array<{ inum: string }>) => inv.map((row) => row.inum)
  expect(json.b2b.map((row: { ctin: string; inv: Array<{ inum: string }> }) => [row.ctin, numbers(row.inv)])).toEqual([['22AAACR1111A1ZL', ['SL-001']]])
  expect(json.exp).toHaveLength(1)
  expect(json.exp[0].exp_typ).toBe('WOPAY')
  expect(numbers(json.exp[0].inv)).toEqual(['SL-003'])
  expect(json.nil.inv).toEqual([{ sply_ty: 'INTRAB2B', nil_amt: 500, expt_amt: 0, ngsup_amt: 0 }])
  expect(json.b2cs).toHaveLength(1)
  expect(json.b2cs[0]).toMatchObject({ sply_ty: 'INTER', pos: '21', rt: 18, txval: 2000, iamt: 360 })
  expect(json.doc_issue.doc_det[0].docs).toEqual([{ num: 1, from: 'SL-001', to: 'SL-006', totnum: 5, cancel: 1, net_issue: 4 }])
})
