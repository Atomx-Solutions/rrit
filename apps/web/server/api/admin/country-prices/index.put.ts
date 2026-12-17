import { adminChangeBody } from '../../../utils/admin-plans'
import { countryPriceSchema, saveCountryPrice } from '../../../utils/country-prices'

export default defineEventHandler(async (event) => {
  const price = await adminChangeBody(event, countryPriceSchema)
  const actor = await requireUser(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return saveCountryPrice({ id: actor.id, email: actor.email }, price)
})
