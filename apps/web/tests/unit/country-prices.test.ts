import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { COUNTRY_CODES, countryOptions, isCountryCode } from '../../shared/utils/countries'
import { countryPriceSchema } from '../../server/utils/country-prices'

const migration = readFileSync(
  new URL('../../database/migrations/20261217100000_country_prices.sql', import.meta.url),
  'utf8',
)

describe('countries', () => {
  it('knows Kosovo and Albania and rejects anything else', () => {
    expect(isCountryCode('XK')).toBe(true)
    expect(isCountryCode('AL')).toBe(true)
    expect(isCountryCode('xk')).toBe(false)
    expect(isCountryCode('ZZ')).toBe(false)
    expect(isCountryCode(null)).toBe(false)
  })

  it('lists each code once, as options named in the reader\'s language', () => {
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length)
    const options = countryOptions('en')
    expect(options).toHaveLength(COUNTRY_CODES.length)
    expect(options.find(option => option.value === 'CH')?.label).toBe('Switzerland')
  })
})

describe('country price input', () => {
  const valid = {
    country_code: 'xk', language: 'sq', currency: 'EUR',
    post_price_cents: 250, video_price_cents: 700, credit_price_cents: 2, active: true,
  }

  it('accepts a row and normalizes the country code', () => {
    expect(countryPriceSchema.parse(valid).country_code).toBe('XK')
  })

  it('rejects a zero price, an unknown currency and extra fields', () => {
    expect(countryPriceSchema.safeParse({ ...valid, post_price_cents: 0 }).success).toBe(false)
    expect(countryPriceSchema.safeParse({ ...valid, currency: 'USD' }).success).toBe(false)
    expect(countryPriceSchema.safeParse({ ...valid, price_cents: 1 }).success).toBe(false)
  })
})

describe('country prices migration', () => {
  it('prices self-serve packages at the business\'s own rates', () => {
    const uses = migration.match(/organization_package_rates\(p_organization_id\)/g) ?? []
    expect(uses.length).toBe(2)
  })

  it('keeps an add-on in its package\'s currency', () => {
    expect(migration).toContain('rates.currency <> parent.currency')
  })

  it('lets only the superadmin change a country once it is set', () => {
    expect(migration).toContain('BEFORE UPDATE OF country_code ON public.organizations')
    expect(migration).toContain("current_user = 'app_runtime'")
  })

  it('marks a payment from another country without blocking it', () => {
    expect(migration).toContain('FUNCTION app.note_billing_country')
    expect(migration).not.toMatch(/note_billing_country[\s\S]*RAISE EXCEPTION/)
  })
})
