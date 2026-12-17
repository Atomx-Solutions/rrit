import { requestCountry } from '../utils/country-prices'

// The visitor's country, only as a first guess for forms: prices never read it.
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { country: requestCountry(event) }
})
