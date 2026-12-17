import { countryCodeSchema, deleteCountryPrice } from '../../../utils/country-prices'

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const code = countryCodeSchema.safeParse(getRouterParam(event, 'code'))
  if (!code.success)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID', data: { code: 'INVALID_COUNTRY' } })
  const actor = await requireUser(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  await deleteCountryPrice({ id: actor.id, email: actor.email }, code.data)
  return { ok: true }
})
