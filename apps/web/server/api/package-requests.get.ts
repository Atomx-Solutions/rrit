import { packageRequestPostOptions, packageRequestPostPrice, packageRequestVideoPrice, packageRequestCurrency } from '../utils/package-requests'
import { displayPricesForCountry, requestCountry } from '../utils/country-prices'

// The amounts the public form offers as a starting point. They are a setting,
// so the form never carries a list of its own.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  // The price is public: a visitor should know what a post costs before
  // being asked for a phone number.
  const [postOptions, postPriceCents, videoPriceCents, currency, country] = await Promise.all([
    packageRequestPostOptions(),
    packageRequestPostPrice(),
    packageRequestVideoPrice(),
    packageRequestCurrency(),
    // A visitor from a country with its own prices sees those. Buying still
    // needs the business to register in that country.
    displayPricesForCountry(requestCountry(event)),
  ])
  if (country)
    return {
      postOptions,
      postPriceCents: country.post_price_cents,
      videoPriceCents: country.video_price_cents,
      currency: country.currency,
    }
  return { postOptions, postPriceCents, videoPriceCents, currency }
})
