import { expect, test, type Page } from '@playwright/test'
import { signIn } from './signIn'

/** Each page is its own download. A release replaces those files while the app is still open in people's browsers. */

const CLIENTS_FILE = /\/assets\/ClientsPage-[^/]+\.js$/
const DAILY_WORK = '/bis/daily-work'
const dailyWorkTitle = (page: Page) => page.getByRole('heading', { name: 'Daily Work' }).first()

/** Counts how often the document itself is loaded. */
function countLoads(page: Page): () => number {
  let loads = 0
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loads += 1
  })
  return () => loads
}

async function openClients(page: Page) {
  // In-app navigation, as a menu click does it: no new document.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/masters/clients')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
}

test.describe('Files of an older release', () => {
  test.use({ serviceWorkers: 'block' })

  test('a page whose file was replaced loads the new release by itself', async ({ page }) => {
    await signIn(page, ['/bis/license-renewals', '/masters/clients'], () => [])
    let released = true
    await page.route(CLIENTS_FILE, (route) => (released ? route.fulfill({ status: 404, body: '' }) : route.continue()))
    await page.goto(DAILY_WORK)
    await expect(dailyWorkTitle(page)).toBeVisible()
    const loads = countLoads(page)
    page.on('request', (r) => {
      if (r.isNavigationRequest()) released = false
    })
    await openClients(page)
    await expect(page.getByRole('heading', { name: /client/i }).first()).toBeVisible()
    expect(new URL(page.url()).pathname).toBe('/masters/clients')
    expect(loads()).toBe(1)
  })

  test('a file that is really missing is reported, without reloading again and again', async ({ page }) => {
    await signIn(page, ['/bis/license-renewals', '/masters/clients'], () => [])
    await page.route(CLIENTS_FILE, (route) => route.fulfill({ status: 404, body: '' }))
    await page.goto(DAILY_WORK)
    await expect(dailyWorkTitle(page)).toBeVisible()
    const loads = countLoads(page)
    await openClients(page)
    await expect(page.getByRole('heading', { name: 'This page could not be loaded' })).toBeVisible()
    await page.waitForTimeout(1500)
    expect(loads()).toBe(1)
  })
})

test('the app still opens without a connection after a first visit', async ({ page, context }) => {
  await page.goto('/home')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  // The second visit is the first one the service worker sees, so that is when it keeps the files.
  await page.reload({ waitUntil: 'networkidle' })
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#root')).toContainText('Quality Engineering')
})
