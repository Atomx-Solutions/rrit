import { z } from 'zod'
import { adminChangeBody } from '../../../../utils/admin-plans'
import { countryCodeSchema, setOrganizationCountry } from '../../../../utils/country-prices'

const schema = z.object({ country_code: countryCodeSchema.nullable() }).strict()

export default defineEventHandler(async (event) => {
  const id = z.string().uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })
  const body = await adminChangeBody(event, schema)
  const actor = await requireUser(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  await setOrganizationCountry({ id: actor.id, email: actor.email }, id.data, body.country_code)
  return { country_code: body.country_code }
})
