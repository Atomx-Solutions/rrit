import { z } from 'zod'
import { paddleEnabled } from '../../utils/paddle'
import { startPackagePayment } from '../../utils/package-payment'

const bodySchema = z.object({ packageId: z.uuid(), autoRenew: z.boolean().optional() }).strict()

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })

  if (!paddleEnabled())
    throw createError({ statusCode: 503, message: 'server.PAYMENTS_NOT_CONFIGURED', data: { code: 'PADDLE_NOT_CONFIGURED' } })

  return withBusinessTransaction(user.id, (client, business) =>
    startPackagePayment(client, business.id, body.data.packageId, body.data.autoRenew === true, user.email))
})
