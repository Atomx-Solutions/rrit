import { beforeEach, describe, expect, it, vi } from 'vitest'
import { billingProfileSchema } from '../../shared/utils/billing-profile'
import { paddleBuyerForPayment } from '../../server/utils/billing-profile'

const business = {
  isBusiness: true,
  legalName: 'Tigri Bar GmbH',
  addressLine: 'Bahnhofstrasse 1',
  postalCode: '8001',
  city: 'Zürich',
  countryCode: 'ch',
  taxId: 'CHE-123.456.789',
}

describe('billing profile', () => {
  it('accepts a private buyer with nothing else', () => {
    expect(billingProfileSchema.safeParse({ isBusiness: false }).success).toBe(true)
    expect(billingProfileSchema.safeParse({ isBusiness: false, legalName: 'x' }).success).toBe(false)
  })

  it('requires every business detail and normalizes the country', () => {
    expect(billingProfileSchema.parse(business)).toMatchObject({ countryCode: 'CH' })
    for (const key of ['legalName', 'addressLine', 'postalCode', 'city', 'countryCode', 'taxId'] as const)
      expect(billingProfileSchema.safeParse({ ...business, [key]: '' }).success, key).toBe(false)
    expect(billingProfileSchema.safeParse({ ...business, countryCode: 'ZZ' }).success).toBe(false)
  })
})

describe('Paddle buyer', () => {
  beforeEach(() => {
    process.env.PADDLE_API_KEY = 'test-key'
    process.env.PADDLE_ENV = 'sandbox'
  })

  const row = (overrides: Record<string, unknown> = {}) => ({
    is_business: true, legal_name: business.legalName, address_line: business.addressLine,
    postal_code: business.postalCode, city: business.city, country_code: 'CH', tax_id: business.taxId,
    paddle_customer_id: null, paddle_address_id: null, paddle_business_id: null, ...overrides,
  })
  const database = (profile: Record<string, unknown> | null) => ({
    query: vi.fn(async (sql: string) => (sql.trim().startsWith('SELECT') ? { rows: profile ? [profile] : [] } : { rows: [] })),
  })
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

  it('asks Paddle for nothing when a private person buys', async () => {
    const fetcher = vi.fn()
    await expect(paddleBuyerForPayment(database(row({ is_business: false })) as never, 'org', 'a@b.ch', fetcher as never)).resolves.toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('creates the customer, address and business the first time and keeps their ids', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/customers')) return json(201, { data: { id: 'ctm_1' } })
      if (url.endsWith('/addresses')) return json(201, { data: { id: 'add_1' } })
      if (url.endsWith('/businesses')) {
        expect(JSON.parse(String(init.body))).toEqual({ name: business.legalName, tax_identifier: business.taxId })
        return json(201, { data: { id: 'biz_1' } })
      }
      throw new Error(url)
    })
    const db = database(row())
    await expect(paddleBuyerForPayment(db as never, 'org', 'a@b.ch', fetcher as never))
      .resolves.toEqual({ customerId: 'ctm_1', addressId: 'add_1', businessId: 'biz_1' })
    expect(db.query.mock.calls.at(-1)?.[1]).toEqual(['org', 'ctm_1', 'add_1', 'biz_1'])
  })

  it('reuses the Paddle customer that already has the email', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/customers'))
        return json(409, { error: { code: 'customer_already_exists', detail: 'customer email conflicts with customer of id ctm_existing' } })
      return json(201, { data: { id: url.endsWith('/addresses') ? 'add_1' : 'biz_1' } })
    })
    await expect(paddleBuyerForPayment(database(row()) as never, 'org', 'a@b.ch', fetcher as never))
      .resolves.toMatchObject({ customerId: 'ctm_existing' })
  })

  it('updates the saved address and business on later payments', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.method).toBe('PATCH')
      return json(200, { data: { id: url.includes('/addresses/') ? 'add_1' : 'biz_1' } })
    })
    await paddleBuyerForPayment(
      database(row({ paddle_customer_id: 'ctm_1', paddle_address_id: 'add_1', paddle_business_id: 'biz_1' })) as never,
      'org', 'a@b.ch', fetcher as never,
    )
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('fails when Paddle refuses the tax number, so nothing is paid without it', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/businesses'))
        return json(400, { error: { errors: [{ field: 'tax_identifier', message: 'invalid' }] } })
      return json(201, { data: { id: url.endsWith('/customers') ? 'ctm_1' : 'add_1' } })
    })
    await expect(paddleBuyerForPayment(database(row()) as never, 'org', 'a@b.ch', fetcher as never))
      .rejects.toThrow('tax_identifier: invalid')
  })
})
