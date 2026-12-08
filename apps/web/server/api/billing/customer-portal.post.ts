import { paddleCustomerPortalUrl, paddleEnabled } from '../../utils/paddle'

// Cards and invoices are managed in Paddle's customer portal, opened for the
// customer who paid this business's most recent package.
export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  if (!paddleEnabled())
    throw createError({ statusCode: 503, message: 'server.PAYMENTS_NOT_CONFIGURED', data: { code: 'PADDLE_NOT_CONFIGURED' } })

  setHeader(event, 'Cache-Control', 'private, no-store')
  return withBusinessTransaction(user.id, async (client, business) => {
    // Renewing packages are found by their subscription; one-month packages
    // by the payment that bought them.
    const result = await client.query<{ paddle_subscription_id: string | null; paddle_transaction_id: string | null }>(
      `SELECT
         (SELECT paddle_subscription_id FROM custom_packages
           WHERE organization_id=$1 AND paddle_subscription_id IS NOT NULL
           ORDER BY created_at DESC LIMIT 1) AS paddle_subscription_id,
         (SELECT paddle_transaction_id FROM paddle_payment_orders
           WHERE organization_id=$1 AND status='paid' AND paddle_transaction_id IS NOT NULL
           ORDER BY paid_at DESC NULLS LAST, created_at DESC LIMIT 1) AS paddle_transaction_id`,
      [business.id],
    )
    const subscriptionId = result.rows[0]?.paddle_subscription_id ?? undefined
    const transactionId = result.rows[0]?.paddle_transaction_id ?? undefined
    if (!subscriptionId && !transactionId)
      throw createError({ statusCode: 404, message: 'server.PACKAGE_NOT_FOUND' })
    try {
      return { url: await paddleCustomerPortalUrl({ subscriptionId, transactionId }) }
    } catch (error) {
      console.error('Paddle customer portal failed', error)
      throw createError({ statusCode: 502, message: 'server.PAYMENT_UPDATE_UNAVAILABLE', data: { code: 'CUSTOMER_PORTAL_UNAVAILABLE' } })
    }
  })
})
