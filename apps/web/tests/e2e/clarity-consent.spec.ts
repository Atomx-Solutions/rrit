import { expect, test, type Page, type Route } from '@playwright/test'
import { gunzipSync } from 'node:zlib'

// Runs against a production build with Clarity enabled and nothing real behind
// it: Supabase is a fake host answered here, the server has no database, and
// every Clarity upload is captured here instead of reaching Microsoft.
// Build and start (see the report): CLARITY_PROJECT_ID set, no .env, and
// NUXT_PUBLIC_SUPABASE_URL=http://supabase.test.
test.skip(!process.env.CLARITY_E2E, 'needs the isolated Clarity build (CLARITY_E2E=1)')

const SUPABASE = 'http://supabase.test'
const person = { name: 'Testa Person', email: 'person-e2e@example.test', password: 'Secret-pass-123!' }
const userId = '00000000-0000-4000-8000-000000000001'

function cors(origin: string) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
  }
}

function user(termsAccepted: boolean) {
  return {
    id: userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: person.email,
    app_metadata: { provider: 'google' },
    user_metadata: termsAccepted ? { terms_accepted_at: '2026-01-01T00:00:00Z' } : {},
    identities: [{ id: 'identity', provider: 'google' }],
    created_at: '2026-01-01T00:00:00Z',
  }
}

function session(termsAccepted: boolean) {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: userId, exp, role: 'authenticated' })}.sig`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    refresh_token: 'refresh',
    user: user(termsAccepted),
  }
}

type Fake = { signup: 'created' | 'refused'; googleTermsAccepted: boolean }

async function fakeSupabase(page: Page, origin: string, fake: Fake) {
  await page.route(`${SUPABASE}/**`, async (route: Route) => {
    const request = route.request()
    const url = new URL(request.url())
    const headers = cors(origin)
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.pathname === '/auth/v1/authorize') {
      const back = new URL(url.searchParams.get('redirect_to')!)
      back.searchParams.set('code', 'fake-code')
      return route.fulfill({ status: 302, headers: { location: back.toString() } })
    }
    if (url.pathname === '/auth/v1/signup')
      return fake.signup === 'created'
        ? route.fulfill({ headers, json: { ...user(true), app_metadata: { provider: 'email' } } })
        : route.fulfill({ status: 422, headers, json: { code: 'user_already_exists', msg: 'User already registered' } })
    if (url.pathname === '/auth/v1/token')
      return route.fulfill({ headers, json: session(url.searchParams.get('grant_type') === 'password' || fake.googleTermsAccepted) })
    if (url.pathname === '/auth/v1/user') return route.fulfill({ headers, json: user(true) })
    return route.fulfill({ status: 204, headers })
  })
}

// The server has no database, so it reports sign-in as unavailable. The page
// payload is changed to say it is available; nothing else is touched.
async function authAvailable(page: Page, origin: string) {
  await page.route(url => url.origin === origin, async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback()
    const response = await route.fetch()
    const html = (await response.text()).replace(
      /(<script[^>]*id="__NUXT_DATA__"[^>]*>)([\s\S]*?)(<\/script>)/,
      (_, open: string, data: string, close: string) => {
        const values = JSON.parse(data) as unknown[]
        const yes = values.push(true) - 1
        for (const value of values) {
          if (value && typeof value === 'object' && !Array.isArray(value) && 'registration' in value) {
            const record = value as Record<string, number>
            for (const key of ['authentication', 'registration', 'passwordRecovery', 'emailDelivery']) record[key] = yes
          }
        }
        return open + JSON.stringify(values) + close
      },
    )
    return route.fulfill({ response, body: html })
  })
}

/** Every Clarity upload, decoded, kept here and never sent. */
async function captureClarity(page: Page, origin: string) {
  const uploads: string[] = []
  const requests: string[] = []
  await page.route(/clarity\.ms/, async (route) => {
    const request = route.request()
    requests.push(request.url())
    if (!request.url().includes('/collect')) return route.continue()
    const body = request.postDataBuffer() ?? Buffer.alloc(0)
    let text = body.toString('utf8')
    try {
      text = gunzipSync(body).toString('utf8')
    } catch { /* sent uncompressed */ }
    uploads.push(text)
    return route.fulfill({ status: 204, headers: cors(origin) })
  })
  return { uploads, requests, all: () => uploads.join('\n') }
}

async function setUp(page: Page, baseURL: string, fake: Fake) {
  const origin = new URL(baseURL).origin
  await fakeSupabase(page, origin, fake)
  await authAvailable(page, origin)
  return captureClarity(page, origin)
}

async function accept(page: Page) {
  // Wait until the page is interactive, or a click or a typed value is lost.
  await page.waitForFunction(() => '__vue_app__' in document.querySelector('#__nuxt')!)
  await page.waitForLoadState('networkidle')
  await page.getByRole('region', { name: /cookie/i }).getByRole('button').nth(1).click()
}

function expectNoPersonalData(text: string) {
  for (const secret of [person.email, person.password, person.name, 'fake-code', 'access_token'])
    expect(text, `upload must not contain ${secret}`).not.toContain(secret)
}

test('nothing is loaded before consent, and nothing after a refusal', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: true })
  await page.goto('/')
  await expect(page.getByRole('region', { name: /cookie/i })).toBeVisible()
  await page.waitForTimeout(1500)
  expect(clarity.requests).toEqual([])
  await page.getByRole('region', { name: /cookie/i }).getByRole('button').first().click()
  await page.goto('/pricing')
  await page.waitForTimeout(1500)
  expect(clarity.requests).toEqual([])
})

test('email sign-up sends started and completed, without personal data', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: true })
  await page.goto('/signup')
  await accept(page)
  await page.locator('input[autocomplete="name"]').fill(person.name)
  await page.locator('input[autocomplete="email"]').fill(person.email)
  await page.locator('input[autocomplete="new-password"]').fill(person.password)
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/verify-email$/)
  await expect.poll(clarity.all).toContain('signup_completed')
  expect(clarity.all()).toContain('signup_started')
  expect(clarity.all()).not.toContain('signup_failed')
  expectNoPersonalData(clarity.all())
})

test('a refused email sign-up sends signup_failed', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'refused', googleTermsAccepted: true })
  await page.goto('/signup')
  await accept(page)
  await page.locator('input[autocomplete="name"]').fill(person.name)
  await page.locator('input[autocomplete="email"]').fill(person.email)
  await page.locator('input[autocomplete="new-password"]').fill(person.password)
  await page.locator('form button[type="submit"]').click()
  await expect(page.locator('[role="alert"]').first()).toBeVisible()
  await expect.poll(clarity.all, { timeout: 15000 }).toContain('signup_failed')
  expect(clarity.all()).not.toContain('signup_completed')
  expectNoPersonalData(clarity.all())
})

test('email sign-in sends login_completed before leaving for the workspace', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: true })
  await page.goto('/login')
  await accept(page)
  await page.locator('input[type="email"]').fill(person.email)
  await page.locator('input[type="password"]').fill(person.password)
  await expect(page.locator('input[type="password"]')).toHaveValue(person.password)
  await page.locator('form button[type="submit"]').click()
  // Uploaded while the sign-in page was still the page.
  await expect.poll(clarity.all).toContain('login_completed')
  expectNoPersonalData(clarity.all())
})

test('a new Google account sends signup_completed from a masked callback', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: false })
  await page.goto('/signup')
  await accept(page)
  await page.getByRole('button', { name: /google/i }).click()
  await expect(page).toHaveURL(/\/auth\/callback/)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Akzeptieren und weiter' }).click()
  await expect.poll(clarity.all).toContain('signup_completed')
  expect(clarity.all()).not.toContain('login_completed')
  expectNoPersonalData(clarity.all())
})

test('an existing Google account sends login_completed', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: true })
  await page.goto('/login')
  await accept(page)
  await page.getByRole('button', { name: /google/i }).click()
  await expect.poll(clarity.all, { timeout: 15000 }).toContain('login_completed')
  expect(clarity.all()).not.toContain('signup_completed')
  expectNoPersonalData(clarity.all())
})

test('a Google sign-in started without consent sends nothing', async ({ page, baseURL }) => {
  const clarity = await setUp(page, baseURL!, { signup: 'created', googleTermsAccepted: true })
  await page.goto('/login')
  await page.getByRole('region', { name: /cookie/i }).getByRole('button').first().click()
  await page.getByRole('button', { name: /google/i }).click()
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15000 })
  await page.waitForTimeout(2000)
  expect(clarity.requests).toEqual([])
})
