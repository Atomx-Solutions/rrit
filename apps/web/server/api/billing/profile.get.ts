import { readBillingProfile } from '../../utils/billing-profile'

// Who buys for this organization; null until it has been asked.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return {
    profile: await withBusinessTransaction(user.id, (client, business) => readBillingProfile(client, business.id)),
  }
})
