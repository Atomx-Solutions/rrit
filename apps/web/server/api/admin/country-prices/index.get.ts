import { listCountryPrices } from '../../../utils/country-prices'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { prices: await listCountryPrices() }
})
