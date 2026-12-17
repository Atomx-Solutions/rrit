import { z } from 'zod'
import { adminServiceClient } from './admin-supabase'
import { adminPlansFailure } from './admin-plans'
import { TIMEZONE_OPTIONS } from '../../shared/schemas/workspace'

export const countryCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)

const cents = (max: number) => z.number().int().min(1).max(max)
export const countryPriceSchema = z.object({
  country_code: countryCodeSchema,
  language: z.enum(['sq', 'en', 'de', 'fr', 'it', 'tr']),
  currency: z.enum(['CHF', 'EUR']),
  timezone: z.string().refine(value => TIMEZONE_OPTIONS.some(zone => zone.value === value)).nullable().default(null),
  post_price_cents: cents(1_000_000),
  video_price_cents: cents(1_000_000),
  credit_price_cents: cents(100_000),
  discount_percent: z.number().int().min(1).max(99).nullable().default(null),
  active: z.boolean().default(true),
}).strict()
export type CountryPrice = z.infer<typeof countryPriceSchema>

function failure(error: { message: string }, fallback: string): never {
  const known = adminPlansFailure(error.message)
  if (known) throw createError({ statusCode: known.statusCode, message: known.message, data: { code: known.code } })
  console.error('Country price call failed.', { message: error.message })
  throw createError({ statusCode: 502, message: fallback })
}

export async function listCountryPrices(): Promise<CountryPrice[]> {
  const { data, error } = await adminServiceClient()
    .from('country_prices')
    .select('country_code,language,currency,timezone,post_price_cents,video_price_cents,credit_price_cents,discount_percent,active')
    .order('country_code')
  if (error) failure(error, 'server.ADMIN_STATS_LOAD_FAILED')
  return (data ?? []) as CountryPrice[]
}

export async function saveCountryPrice(actor: { id: string; email: string }, price: CountryPrice) {
  const { data, error } = await adminServiceClient().rpc('admin_save_country_price', {
    p_actor_id: actor.id, p_actor_email: actor.email, p_price: price,
  })
  if (error) failure(error, 'server.SETTINGS_NOT_SAVED')
  languageCache = null
  return data as CountryPrice
}

export async function deleteCountryPrice(actor: { id: string; email: string }, countryCode: string) {
  const { error } = await adminServiceClient().rpc('admin_delete_country_price', {
    p_actor_id: actor.id, p_actor_email: actor.email, p_country_code: countryCode,
  })
  if (error) failure(error, 'server.SETTINGS_NOT_SAVED')
  languageCache = null
}

export async function setOrganizationCountry(
  actor: { id: string; email: string }, organizationId: string, countryCode: string | null,
) {
  const { error } = await adminServiceClient().rpc('admin_set_organization_country', {
    p_actor_id: actor.id, p_actor_email: actor.email,
    p_organization_id: organizationId, p_country_code: countryCode,
  })
  if (error) failure(error, 'server.SETTINGS_NOT_SAVED')
}

// The active country rows, read for visitors (language, prices shown on the
// public site). A short cache keeps the database out of every page load.
// One minute: a change in Admin reaches every server quickly, since only the
// server that saved it drops its copy at once.
const COUNTRY_CACHE_MS = 60 * 1000
let languageCache: { at: number; byCountry: Map<string, CountryPrice> } | null = null

async function activeCountry(countryCode: string): Promise<CountryPrice | null> {
  if (!languageCache || Date.now() - languageCache.at > COUNTRY_CACHE_MS) {
    const { data, error } = await adminServiceClient()
      .from('country_prices')
      .select('country_code,language,currency,timezone,post_price_cents,video_price_cents,credit_price_cents,discount_percent,active')
      .eq('active', true)
    if (error) {
      console.error('Country prices read failed.', { message: error.message })
      return null
    }
    languageCache = { at: Date.now(), byCountry: new Map((data as CountryPrice[] ?? []).map(row => [row.country_code, row])) }
  }
  return languageCache.byCountry.get(countryCode) ?? null
}

export async function languageForCountry(countryCode: string): Promise<string | null> {
  return (await activeCountry(countryCode))?.language ?? null
}

/**
 * The prices a visitor from this country is shown on the public site. Only
 * shown: what a business pays is set by the country it registers in.
 */
export async function displayPricesForCountry(countryCode: string | null) {
  return countryCode ? activeCountry(countryCode) : null
}

/** The visitor's country as the hosting edge reports it, e.g. XK. */
export function requestCountry(event: Parameters<typeof getRequestHeader>[0]) {
  const header = getRequestHeader(event, 'x-vercel-ip-country')?.trim().toUpperCase()
  return header && /^[A-Z]{2}$/.test(header) ? header : null
}
