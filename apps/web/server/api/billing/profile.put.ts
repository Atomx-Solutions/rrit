import { billingProfileSchema } from '../../../shared/utils/billing-profile'
import { saveBillingProfile } from '../../utils/billing-profile'

// Saves whether the organization buys as a private person or as a business,
// with the details a business invoice must carry. Asked before every payment.
export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const parsed = billingProfileSchema.safeParse(await boundedBody(event, 8192))
  if (!parsed.success)
    throw createError({ statusCode: 422, message: 'server.BILLING_PROFILE_INVALID' })
  setHeader(event, 'Cache-Control', 'private, no-store')
  await withBusinessTransaction(user.id, (client, business) => saveBillingProfile(client, business.id, parsed.data))
  return { profile: parsed.data }
})
