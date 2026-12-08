import { adminServiceClient } from '../../utils/admin-supabase'
import { adminAiCostsQuerySchema, adminAiCostsRange } from '../../utils/admin-ai-costs'

// Businesses created in the period and how far each ad source took them:
// signup, checkout opened, first payment, export or publish, second payment.
export default defineEventHandler(async (event) => {
  const query = adminAiCostsQuerySchema.safeParse(getQuery(event))
  const range = query.success ? adminAiCostsRange(query.data) : null
  if (!range)
    throw createError({ statusCode: 422, message: 'server.PERIOD_INVALID_RANGE', data: { code: 'INVALID_RANGE' } })
  const { data, error } = await adminServiceClient().rpc('admin_funnel', {
    p_from: range.from.toISOString(),
    p_to: range.toExclusive.toISOString(),
  })
  if (error) {
    console.error('Admin funnel query failed.', { code: error.code, message: error.message })
    throw createError({ statusCode: 502, message: 'server.FUNNEL_LOAD_FAILED' })
  }
  setHeader(event, 'Cache-Control', 'private, no-store')
  return data as Record<string, unknown>
})
