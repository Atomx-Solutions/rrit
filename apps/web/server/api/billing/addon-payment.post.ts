import { z } from 'zod'
import { paddleEnabled } from '../../utils/paddle'
import { startPackagePayment } from '../../utils/package-payment'

// Posts, videos or credits the customer buys on top of the running package,
// without waiting for an offer. The amount is priced in the database at the
// platform rates; the browser only says how many.
const bodySchema = z.object({
  posts: z.number().int().min(0).max(1000).default(0),
  videos: z.number().int().min(0).max(1000).default(0),
  credits: z.number().int().min(0).max(1_000_000).default(0),
}).strict().refine(value => value.posts + value.videos + value.credits > 0)

const failures: Record<string, { statusCode: number; message: string }> = {
  ACTIVE_PACKAGE_REQUIRED: { statusCode: 409, message: 'server.ACTIVE_PACKAGE_REQUIRED' },
  ADDON_INVALID: { statusCode: 400, message: 'server.VALUES_INVALID' },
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
        'SELECT app.create_self_serve_addon($1,$2,$3,$4) AS id',
        [business.id, body.data.posts, body.data.videos, body.data.credits],
      )
      packageId = created.rows[0]!.id
    } catch (error) {
      const failure = failures[(error as { message?: string }).message || '']
      if (failure) throw createError({ ...failure, data: { code: (error as { message: string }).message } })
      throw error
    }
    return startPackagePayment(client, business.id, packageId, false, user.email)
  })
})
