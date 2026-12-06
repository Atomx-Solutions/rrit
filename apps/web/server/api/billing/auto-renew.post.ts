import { z } from 'zod'
import { paddleEnabled, setPaddleSubscriptionRenewal } from '../../utils/paddle'

// The customer turns the monthly renewal of their running package off, or
// back on before the period they paid for ends.
const bodySchema = z.object({ enabled: z.boolean() }).strict()

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })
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
      await setPaddleSubscriptionRenewal(subscriptionId, body.data.enabled)
    } catch (error) {
      console.error('Paddle auto-renew change failed', error)
      throw createError({ statusCode: 502, message: 'server.AUTO_RENEW_CHANGE_FAILED', data: { code: 'AUTO_RENEW_CHANGE_FAILED' } })
    }
    await client.query('SELECT app.set_paddle_auto_renew($1,$2)', [subscriptionId, body.data.enabled])
    return { autoRenew: body.data.enabled }
  })
})
