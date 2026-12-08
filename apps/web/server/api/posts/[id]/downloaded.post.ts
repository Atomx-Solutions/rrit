import { z } from 'zod'
import { recordAuditEvent } from '../../../utils/audit'

// A post saved to the customer's device counts as exported in the admin
// funnel, like a post published from here.
const idSchema = z.string().uuid()

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const id = idSchema.safeParse(getRouterParam(event, 'id'))
  if (!id.success)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })
  setHeader(event, 'Cache-Control', 'private, no-store')
  await withBusinessTransaction(user.id, async (client, business) => {
    await recordAuditEvent(client, {
      actorId: user.id,
      organizationId: business.id,
      resourceType: 'post',
      resourceId: id.data,
      action: 'post.downloaded',
    })
  })
  return { recorded: true }
})
