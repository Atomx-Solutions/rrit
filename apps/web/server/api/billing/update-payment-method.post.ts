import { paddleEnabled, paddleSubscriptionPaymentUpdateUrl } from '../../utils/paddle'

// A customer whose monthly charge failed gets Paddle's own page to change
// the card; Paddle then retries the charge.
export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  if (!paddleEnabled())
    throw createError({ statusCode: 503, message: 'server.PAYMENTS_NOT_CONFIGURED', data: { code: 'PADDLE_NOT_CONFIGURED' } })

  setHeader(event, 'Cache-Control', 'private, no-store')
  return withBusinessTransaction(user.id, async (client, business) => {
    const result = await client.query<{ paddle_subscription_id: string }>(
      `SELECT paddle_subscription_id FROM custom_packages
        WHERE organization_id=$1 AND status='active' AND paddle_subscription_id IS NOT NULL
        LIMIT 1`,
      [business.id],
    )
    const subscriptionId = result.rows[0]?.paddle_subscription_id
    if (!subscriptionId)
      throw createError({ statusCode: 404, message: 'server.PACKAGE_NOT_FOUND' })
    try {
      return { url: await paddleSubscriptionPaymentUpdateUrl(subscriptionId) }
    } catch (error) {
      console.error('Paddle payment update link failed', error)
      throw createError({ statusCode: 502, message: 'server.PAYMENT_UPDATE_UNAVAILABLE', data: { code: 'PAYMENT_UPDATE_UNAVAILABLE' } })
    }
  })
})
