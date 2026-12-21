import { createHmac, timingSafeEqual } from 'node:crypto'

export type PaddleWebhookEnvelope = {
  event_id: string
  event_type: string
  occurred_at: string
  data: Record<string, unknown>
}

export function paddleEnabled() {
  return process.env.PADDLE_ENABLED === 'true'
}

export function paddleWebhookSecret() {
  return process.env.PADDLE_WEBHOOK_SECRET?.trim() || null
}

/**
 * Accept the replacement webhook secret briefly during a safe destination
 * migration. Remove PADDLE_WEBHOOK_PREVIOUS_SECRET after the old Paddle
 * destination has been deactivated.
 */
export function paddleWebhookSecrets() {
  return [paddleWebhookSecret(), process.env.PADDLE_WEBHOOK_PREVIOUS_SECRET?.trim() || null]
    .filter((secret): secret is string => Boolean(secret))
}

export function paddleApiKey() {
  return process.env.PADDLE_API_KEY?.trim() || null
}

export function paddleApiBaseUrl() {
  return (process.env.PADDLE_ENV || 'sandbox') === 'production'
    ? 'https://api.paddle.com'
    : 'https://sandbox-api.paddle.com'
}

export function paddleProductId() {
  return process.env.PADDLE_PRODUCT_ID?.trim() || null
}

export function paddlePackagePriceId() {
  return process.env.PADDLE_PACKAGE_PRICE_ID?.trim() || null
}

/**
 * The buyer as Paddle collected it at checkout, shaped like an invoice buyer.
 * Null when Paddle cannot be reached, so the invoice falls back to the
 * organization rather than holding up the payment.
 */
export async function paddleTransactionBuyer(transactionId: string) {
  const apiKey = paddleApiKey()
  if (!apiKey) return null
  try {
    const response = await fetch(
      `${paddleApiBaseUrl()}/transactions/${encodeURIComponent(transactionId)}?include=customer,address,business`,
      { headers: { Authorization: `Bearer ${apiKey}` } },
    )
    if (!response.ok) return null
    const payload = await response.json() as {
      data?: {
        customer?: { name?: string | null; email?: string | null } | null
        address?: {
          first_line?: string | null; second_line?: string | null; postal_code?: string | null
          city?: string | null; region?: string | null; country_code?: string | null
        } | null
        business?: { name?: string | null; tax_identifier?: string | null } | null
      }
    }
    const { customer, address, business } = payload.data || {}
    const name = business?.name || customer?.name || customer?.email
    if (!name) return null
    return {
      name,
      address: [address?.first_line, address?.second_line].filter(Boolean).join(', '),
      city: [address?.postal_code, address?.city, address?.region].filter(Boolean).join(' '),
      country: address?.country_code || '',
      fiscalNumber: business?.tax_identifier || '',
    }
  } catch {
    return null
  }
}

let paddleTaxCategoryCache: { productId: string; taxCategory: string } | null = null

export async function createPaddleTransaction(input: {
  amountCents: number
  currency: string
  description: string
  name: string
  recurring: boolean
  quantity?: number
  adjustableQuantity?: boolean
  unitAmountCents?: number
  lineItems?: Array<{
    quantity: number
    unitAmountCents: number
    name: string
    description: string
  }>
  customData: Record<string, string>
  // A business buyer saved before paying; a private buyer fills in Paddle.
  buyer?: { customerId: string; addressId: string; businessId: string } | null
}) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  let productId = paddleProductId()
  // A price ID is commonly configured while setting up Paddle. Inline prices
  // require the parent product ID, so resolve it instead of sending `pri_...`
  // as `product_id` (which Paddle rejects).
  const configuredPriceId = paddlePackagePriceId()
  if (!productId || productId.startsWith('pri_')) {
    const priceId = productId?.startsWith('pri_') ? productId : configuredPriceId
    if (priceId) {
      const priceResponse = await fetch(`${paddleApiBaseUrl()}/prices/${encodeURIComponent(priceId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      })
      const pricePayload = await priceResponse.json().catch(() => null) as {
        data?: { product_id?: string }
      } | null
      productId = pricePayload?.data?.product_id || null
    }
  }
  if (!productId || !/^pro_[a-z\d]{26}$/.test(productId))
    throw new Error('PADDLE_PRODUCT_ID must be a Paddle product ID (pro_...) or a valid PADDLE_PACKAGE_PRICE_ID must be configured')
  // An inline price with product_id still displays the catalog product name.
  // Carry its tax category into a transaction-specific product instead.
  let taxCategory = paddleTaxCategoryCache?.productId === productId
    ? paddleTaxCategoryCache.taxCategory
    : null
  if (!taxCategory) {
    const productResponse = await fetch(`${paddleApiBaseUrl()}/products/${encodeURIComponent(productId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    const productPayload = await productResponse.json().catch(() => null) as {
      data?: { tax_category?: string }
    } | null
    taxCategory = productPayload?.data?.tax_category || null
    if (!productResponse.ok || !taxCategory)
      throw new Error(`Could not resolve Paddle product tax category (${productResponse.status})`)
    paddleTaxCategoryCache = { productId, taxCategory }
  }
  const response = await fetch(`${paddleApiBaseUrl()}/transactions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      collection_mode: 'automatic',
      currency_code: input.currency,
      items: (input.lineItems?.length ? input.lineItems : [{
        quantity: input.quantity ?? 1,
        unitAmountCents: input.unitAmountCents ?? input.amountCents,
        name: input.name,
        description: input.description,
      }]).map((line) => ({
        quantity: line.quantity,
        price: {
          description: line.description,
          name: input.recurring ? 'Monthly' : 'One-time',
          product: { name: line.name, description: line.description, tax_category: taxCategory },
          quantity: {
            minimum: input.adjustableQuantity ? 1 : line.quantity,
            maximum: input.adjustableQuantity ? 100000 : line.quantity,
          },
          billing_cycle: input.recurring ? { interval: 'month', frequency: 1 } : null,
          tax_mode: 'account_setting',
          unit_price: {
            amount: String(line.unitAmountCents),
            currency_code: input.currency,
          },
        },
      })),
      custom_data: input.customData,
      ...(input.buyer
        ? { customer_id: input.buyer.customerId, address_id: input.buyer.addressId, business_id: input.buyer.businessId }
        : {}),
    }),
  })
  const payload = await response.json().catch(() => null) as {
    data?: { id?: string }
    error?: { detail?: string; errors?: Array<{ field?: string; message?: string }> }
  } | null
  if (!response.ok || !payload?.data?.id) {
    const fields = payload?.error?.errors
      ?.map(item => [item.field, item.message].filter(Boolean).join(': '))
      .filter(Boolean)
      .join('; ')
    throw new Error(fields || payload?.error?.detail || `Paddle transaction failed (${response.status})`)
  }
  return payload.data.id
}

/**
 * Stops a subscription at the end of the period already paid, or takes that
 * scheduled stop back. Paddle charges nothing more after the stop.
 */
export async function setPaddleSubscriptionRenewal(subscriptionId: string, enabled: boolean) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  const path = `${paddleApiBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`
  const response = enabled
    ? await fetch(path, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduled_change: null }),
      })
    : await fetch(`${path}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ effective_from: 'next_billing_period' }),
      })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { detail?: string } } | null
    throw new Error(payload?.error?.detail || `Paddle subscription change failed (${response.status})`)
  }
}

/** Paddle's current status of a subscription, e.g. active or canceled. */
export async function paddleSubscriptionStatus(subscriptionId: string) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  const response = await fetch(`${paddleApiBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  })
  const payload = await response.json().catch(() => null) as { data?: { status?: string }; error?: { detail?: string } } | null
  if (!response.ok) throw new Error(payload?.error?.detail || `Paddle subscription read failed (${response.status})`)
  return payload?.data?.status ?? ''
}

/** Paddle's own page where the customer changes the card of a subscription. */
export async function paddleSubscriptionPaymentUpdateUrl(subscriptionId: string) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  const response = await fetch(`${paddleApiBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  })
  const payload = await response.json().catch(() => null) as {
    data?: { management_urls?: { update_payment_method?: string | null } }
    error?: { detail?: string }
  } | null
  if (!response.ok) throw new Error(payload?.error?.detail || `Paddle subscription read failed (${response.status})`)
  const url = payload?.data?.management_urls?.update_payment_method
  if (!url) throw new Error('Paddle returned no payment update link')
  return url
}

/**
 * Paddle's own customer portal for the customer who paid a transaction:
 * cards, invoices and the subscription, without a billing screen of ours.
 * The customer is read from the transaction, since that is what every paid
 * package keeps, whether it renews or was paid once.
 */
export async function paddleCustomerPortalUrl(source: { transactionId?: string; subscriptionId?: string }) {
  const apiKey = paddleApiKey()
  if (!apiKey) throw new Error('PADDLE_API_KEY is not configured')
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
  const path = source.subscriptionId
    ? `subscriptions/${encodeURIComponent(source.subscriptionId)}`
    : `transactions/${encodeURIComponent(source.transactionId ?? '')}`
  const lookup = await fetch(`${paddleApiBaseUrl()}/${path}`, { headers })
  const read = await lookup.json().catch(() => null) as {
    data?: { id?: string; customer_id?: string | null; subscription_id?: string | null }
    error?: { detail?: string }
  } | null
  if (!lookup.ok) throw new Error(read?.error?.detail || `Paddle customer lookup failed (${lookup.status})`)
  const customerId = read?.data?.customer_id
  if (!customerId) throw new Error('Paddle has no customer for this package')
  const subscriptionId = source.subscriptionId ?? read?.data?.subscription_id
  const session = await fetch(`${paddleApiBaseUrl()}/customers/${encodeURIComponent(customerId)}/portal-sessions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(subscriptionId ? { subscription_ids: [subscriptionId] } : {}),
  })
  const created = await session.json().catch(() => null) as {
    data?: { urls?: { general?: { overview?: string } } }
    error?: { detail?: string }
  } | null
  if (!session.ok) throw new Error(created?.error?.detail || `Paddle portal session failed (${session.status})`)
  const url = created?.data?.urls?.general?.overview
  if (!url) throw new Error('Paddle returned no portal link')
  return url
}

/** Verifies Paddle's ts:h1 signature against the raw request body. */
export function verifyPaddleSignature(rawBody: string, signature: string, secret: string) {
  const parts = Object.fromEntries(signature.split(';').map((part) => {
    const index = part.indexOf('=')
    return index === -1 ? [part, ''] : [part.slice(0, index), part.slice(index + 1)]
  }))
  const timestamp = parts.ts
  const received = parts.h1
  if (!timestamp || !received || !/^\d+$/.test(timestamp)) return false

  const tolerance = Number(process.env.PADDLE_WEBHOOK_TOLERANCE_SECONDS || 300)
  if (!Number.isFinite(tolerance) || Math.abs(Date.now() / 1000 - Number(timestamp)) > tolerance)
    return false

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}:${rawBody}`)
    .digest('hex')
  const actual = Buffer.from(received, 'utf8')
  const calculated = Buffer.from(expected, 'utf8')
  return actual.length === calculated.length && timingSafeEqual(actual, calculated)
}

