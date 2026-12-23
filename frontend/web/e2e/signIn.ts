import type { Page, Request } from '@playwright/test'

/**
 * Signs in a made-up user for the end-to-end tests. The session and every API answer are made up here, so nothing
 * reaches the live API and no account is needed.
 */

export const STAFF_ID = '00000000-0000-4000-8000-000000000001'
const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
  'access-control-expose-headers': '*',
}

export type Asked = { table: string; url: URL; request: Request }
/** Rows of a table, or the result of a function; `undefined` means "no rows". A thrown error is sent as a failed answer. */
export type Answer = (asked: Asked) => unknown

/** Signs in a staff user who may open `modules` (or an admin); `answer` gives the rows for the app's queries. */
export async function signIn(page: Page, modules: string[], answer: Answer, { role = 'staff' }: { role?: 'staff' | 'admin' } = {}): Promise<Asked[]> {
  const seen: Asked[] = []
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = new Date().toISOString()
  const exp = Math.floor(Date.now() / 1000) + 3600
  // An admin must have passed the second step of the login.
  const factors = role === 'admin' ? [{ id: 'f1', factor_type: 'totp', status: 'verified', created_at: now, updated_at: now }] : []
  const user = { id: STAFF_ID, aud: 'authenticated', role: 'authenticated', email: 'staff@example.invalid', factors, app_metadata: {}, user_metadata: {}, created_at: now }
  const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp, aal: role === 'admin' ? 'aal2' : 'aal1', amr: [], role: 'authenticated' })}.c2ln`
  const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }
  await page.addInitScript((s) => localStorage.setItem('sb-api-auth-token', JSON.stringify(s)), session)

  await page.route(/^https:\/\/api\.example\.invalid\//, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HEADERS })
    if (url.pathname.startsWith('/auth/')) return route.fulfill({ json: user, headers: HEADERS })
    const table = url.pathname.split('/').pop() ?? ''
    const asked = { table, url, request }
    seen.push(asked)
    let result: unknown
    if (table === 'user_profiles') result = [{ id: user.id, full_name: 'Test Staff', role, designation: 'Executive', status: 'active', must_change_password: false }]
    else if (table === 'module_access_rules') result = modules.map((m, i) => ({ id: String(i), subject_type: 'user', subject_key: user.id, subject_label: '', module_key: m, access_level: 'edit', updated_at: now }))
    else {
      try {
        result = answer(asked)
      } catch (err) {
        return route.fulfill({ status: 400, json: { message: (err as Error).message }, headers: HEADERS })
      }
    }
    if (!Array.isArray(result) && result !== undefined) return route.fulfill({ json: result, headers: HEADERS })
    const rows = (result ?? []) as unknown[]
    const single = (request.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    return route.fulfill({ json: single ? rows[0] ?? null : rows, headers: { ...HEADERS, 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` } })
  })
  return seen
}
