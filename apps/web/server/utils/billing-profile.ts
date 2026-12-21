import type { PoolClient } from 'pg'
import type { BillingProfile } from '../../shared/utils/billing-profile'
import { paddleApiBaseUrl, paddleApiKey } from './paddle'

type ProfileRow = {
  is_business: boolean
  legal_name: string | null
  address_line: string | null
  postal_code: string | null
  city: string | null
  country_code: string | null
  tax_id: string | null
  paddle_customer_id: string | null
  paddle_address_id: string | null
  paddle_business_id: string | null
}

export type PaddleBuyer = { customerId: string; addressId: string; businessId: string }

function asProfile(row: ProfileRow): BillingProfile {
  return row.is_business
    ? {
        isBusiness: true,
        legalName: row.legal_name!,
        addressLine: row.address_line!,
        postalCode: row.postal_code!,
        city: row.city!,
        countryCode: row.country_code!,
        taxId: row.tax_id!,
      }
    : { isBusiness: false }
}

async function readRow(client: PoolClient, organizationId: string) {
  const result = await client.query<ProfileRow>(
    `SELECT is_business, legal_name, address_line, postal_code, city, country_code, tax_id,
            paddle_customer_id, paddle_address_id, paddle_business_id
       FROM organization_billing_profiles WHERE organization_id = $1`,
    [organizationId],
  )
  return result.rows[0] ?? null
}

/** The saved answer, or null when the organization has not been asked yet. */
export async function readBillingProfile(client: PoolClient, organizationId: string) {
  const row = await readRow(client, organizationId)
  return row ? asProfile(row) : null
}

/**
 * Saves the answer. A private buyer keeps no business details; the Paddle
 * customer is kept either way, so a business that comes back reuses it.
 */
export async function saveBillingProfile(client: PoolClient, organizationId: string, profile: BillingProfile) {
  const business = profile.isBusiness ? profile : null
  await client.query(
    `INSERT INTO organization_billing_profiles
       (organization_id, is_business, legal_name, address_line, postal_code, city, country_code, tax_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (organization_id) DO UPDATE SET
       is_business = EXCLUDED.is_business, legal_name = EXCLUDED.legal_name,
       address_line = EXCLUDED.address_line, postal_code = EXCLUDED.postal_code,
       city = EXCLUDED.city, country_code = EXCLUDED.country_code, tax_id = EXCLUDED.tax_id,
       updated_at = now()`,
    [organizationId, profile.isBusiness, business?.legalName ?? null, business?.addressLine ?? null,
      business?.postalCode ?? null, business?.city ?? null, business?.countryCode ?? null, business?.taxId ?? null],
  )
}

// ---------------------------------------------------------------------------
// Paddle: the business becomes the transaction's customer, address and
// business, so checkout and invoice name it and Paddle applies its VAT rules.
// ---------------------------------------------------------------------------

type Fetcher = typeof fetch

async function paddleRequest<T>(fetcher: Fetcher, method: string, path: string, body?: unknown) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  const response = await fetcher(`${paddleApiBaseUrl()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await response.json().catch(() => null) as {
    data?: T
    error?: { code?: string; detail?: string; errors?: { field?: string; message?: string }[] }
  } | null
  return { ok: response.ok, status: response.status, data: payload?.data, error: payload?.error }
}

function failure(step: string, result: { status: number; error?: { code?: string; detail?: string; errors?: { field?: string; message?: string }[] } }) {
  const fields = result.error?.errors?.map((item) => [item.field, item.message].filter(Boolean).join(': ')).join('; ')
  return new Error(`Paddle ${step} failed (${result.status}): ${fields || result.error?.detail || result.error?.code || 'unknown'}`)
}

/** The Paddle customer for this email: created, or the one that already has it. */
async function paddleCustomer(fetcher: Fetcher, email: string, name: string) {
  const created = await paddleRequest<{ id: string }>(fetcher, 'POST', '/customers', { email, name })
  if (created.ok && created.data?.id) return created.data.id
  // Paddle keeps one customer per email and names it in the conflict.
  if (created.status === 409) {
    const named = created.error?.detail?.match(/ctm_[a-z\d]+/)?.[0]
    if (named) return named
    const found = await paddleRequest<{ id: string }[]>(fetcher, 'GET', `/customers?email=${encodeURIComponent(email)}`)
    const id = found.data?.[0]?.id
    if (id) return id
  }
  throw failure('customer', created)
}

/**
 * The Paddle customer, address and business for a business buyer, created on
 * the first payment and brought up to date on every later one. The ids are
 * kept on the profile. Null for a private buyer, who enters their details in
 * Paddle's own checkout as before.
 */
export async function paddleBuyerForPayment(
  client: PoolClient,
  organizationId: string,
  email: string,
  fetcher: Fetcher = fetch,
): Promise<PaddleBuyer | null> {
  const row = await readRow(client, organizationId)
  if (!row?.is_business) return null
  const profile = asProfile(row) as Extract<BillingProfile, { isBusiness: true }>

  const customerId = row.paddle_customer_id || await paddleCustomer(fetcher, email, profile.legalName)
  const address = {
    country_code: profile.countryCode,
    first_line: profile.addressLine,
    postal_code: profile.postalCode,
    city: profile.city,
  }
  const business = { name: profile.legalName, tax_identifier: profile.taxId }

  const addressResult = row.paddle_address_id
    ? await paddleRequest<{ id: string }>(fetcher, 'PATCH', `/customers/${customerId}/addresses/${row.paddle_address_id}`, address)
    : await paddleRequest<{ id: string }>(fetcher, 'POST', `/customers/${customerId}/addresses`, address)
  if (!addressResult.ok || !addressResult.data?.id) throw failure('address', addressResult)

  const businessResult = row.paddle_business_id
    ? await paddleRequest<{ id: string }>(fetcher, 'PATCH', `/customers/${customerId}/businesses/${row.paddle_business_id}`, business)
    : await paddleRequest<{ id: string }>(fetcher, 'POST', `/customers/${customerId}/businesses`, business)
  if (!businessResult.ok || !businessResult.data?.id) throw failure('business', businessResult)

  const buyer = { customerId, addressId: addressResult.data.id, businessId: businessResult.data.id }
  await client.query(
    `UPDATE organization_billing_profiles
        SET paddle_customer_id = $2, paddle_address_id = $3, paddle_business_id = $4, updated_at = now()
      WHERE organization_id = $1`,
    [organizationId, buyer.customerId, buyer.addressId, buyer.businessId],
  )
  return buyer
}
