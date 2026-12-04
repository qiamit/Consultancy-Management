import { expect, test, type Page } from '@playwright/test'

/** True when the page does not scroll sideways (nothing wider than the viewport). */
async function fitsViewport(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.documentElement
    return el.scrollWidth <= el.clientWidth + 1
  })
}

test.describe('Public website', () => {
  test('home page renders and fits the screen', async ({ page }) => {
    await page.goto('/home')
    await expect(page).toHaveTitle(/Quality Engineering/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: /Send an Enquiry/i }).first()).toBeVisible()
    expect(await fitsViewport(page)).toBe(true)
  })

  test('contact page shows the office details', async ({ page }) => {
    await page.goto('/enquiry')
    await expect(page).toHaveTitle(/Contact/)
    await expect(page.getByText('info@qengineering.in').first()).toBeVisible()
    await expect(page.getByText(/Raipur/).first()).toBeVisible()
    expect(await fitsViewport(page)).toBe(true)
  })

  test('menu works on a phone, inline on desktop', async ({ page }, testInfo) => {
    await page.goto('/home')
    const menuButton = page.getByRole('button', { name: /Open Menu/i })
    if (testInfo.project.name === 'phone') {
      await expect(menuButton).toBeVisible()
      await menuButton.click()
      await expect(page.getByRole('link', { name: /Login|Sign In/i }).first()).toBeVisible()
    } else {
      await expect(page.getByRole('navigation').first()).toBeVisible()
    }
  })
})

test.describe('Sign-in', () => {
  test('sign-in form is complete', async ({ page }) => {
    await page.goto('/auth')
    await expect(page.getByRole('heading', { name: /Sign In/i })).toBeVisible()
    await expect(page.getByLabel(/Email Address/i)).toBeVisible()
    await expect(page.getByLabel(/^Password/i)).toBeVisible()
    await expect(page.getByRole('button', { name: /^Sign In$/i })).toBeVisible()
    await expect(page.getByRole('button', { name: /Forgot Password/i })).toBeVisible()
    expect(await fitsViewport(page)).toBe(true)
  })

  test('a signed-out visitor cannot open an app screen', async ({ page }) => {
    await page.goto('/masters/clients')
    await expect(page).toHaveURL(/\/auth$/)
    await page.goto('/')
    await expect(page).toHaveURL(/\/home$/)
  })

  test('no script errors on the public pages', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    for (const path of ['/home', '/enquiry', '/auth']) {
      await page.goto(path, { waitUntil: 'load' })
      // Not 'networkidle': with the placeholder API the app keeps retrying its session calls, so the network
      // never goes quiet. A short settle is enough for a script error to surface.
      await page.waitForTimeout(1500)
    }
    expect(errors).toEqual([])
  })
})
