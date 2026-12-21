import { z } from 'zod'
import { paddleEnabled } from '../../utils/paddle'
import { startPackagePayment } from '../../utils/package-payment'

// A customer without a running package buys one at the platform rates,
// without waiting for an offer. The database prices it; the browser only says
// how many posts and videos.
const bodySchema = z.object({
  posts: z.number().int().min(1).max(1000),
  videos: z.number().int().min(0).max(1000).default(0),
  autoRenew: z.boolean().default(false),
}).strict()

const failures: Record<string, { statusCode: number; message: string }> = {
  PACKAGE_ACTIVE_EXISTS: { statusCode: 409, message: 'server.PACKAGE_ACTIVE_EXISTS' },
  PACKAGE_INVALID: { statusCode: 400, message: 'server.VALUES_INVALID' },
  ADDON_PRICE_UNAVAILABLE: { statusCode: 422, message: 'server.PACKAGE_PRICE_INVALID' },
}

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
    let packageId: string
    try {
      const created = await client.query<{ id: string }>(
        'SELECT app.create_self_serve_package($1,$2,$3) AS id',
        [business.id, body.data.posts, body.data.videos],
      )
      packageId = created.rows[0]!.id
    } catch (error) {
      const code = (error as { message?: string }).message || ''
      const failure = failures[code]
      if (failure) throw createError({ ...failure, data: { code } })
      throw error
    }
    return startPackagePayment(client, business.id, packageId, body.data.autoRenew, user.email)
  })
})
