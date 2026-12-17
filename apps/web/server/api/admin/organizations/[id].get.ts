import { adminOrganizationDetails, isOrganizationId } from '../../../utils/admin-organization-details'
import { adminServiceClient } from '../../../utils/admin-supabase'

export default defineEventHandler(async (event) => {
  const organizationId = getRouterParam(event, 'id')
  if (!isOrganizationId(organizationId))
    throw createError({ statusCode: 404, message: 'server.ORGANIZATION_NOT_FOUND' })

  const details = await adminOrganizationDetails(organizationId)
  if (!details)
    throw createError({ statusCode: 404, message: 'server.ORGANIZATION_NOT_FOUND' })

  // The country the business pays in; only the superadmin changes it.
  const { data: country, error } = await adminServiceClient()
    .from('organizations').select('country_code,billing_country_mismatch').eq('id', organizationId).maybeSingle()
  if (error) console.error('Organization country read failed.', { message: error.message })

  setHeader(event, 'Cache-Control', 'private, no-store')
  return {
    ...details,
    country_code: (country?.country_code as string | null) ?? null,
    billing_country_mismatch: (country?.billing_country_mismatch as { registered: string; billing: string; noted_at: string } | null) ?? null,
  }
})
