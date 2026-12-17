import { authScopeForPath } from '../../shared/utils/auth-scope'
import { languageForCountry, requestCountry } from '../utils/country-prices'

// The locale each language opens in; the app's own locale list.
const LOCALE_FOR_LANGUAGE: Record<string, string> = {
  sq: 'sq-XK', en: 'en-US', de: 'de-CH', it: 'it-CH', fr: 'fr-CH', tr: 'tr-TR',
}
const LOCALE_COOKIE = 'rrit-locale'

/**
 * A first visit opens in the language Admin set for the visitor's country.
 * Only a page request without a saved language is touched: a language the
 * person chose always wins, and the admin console keeps its own.
 */
export default defineEventHandler(async (event) => {
  if (event.method !== 'GET') return
  const path = getRequestURL(event).pathname
  if (path.startsWith('/api/') || path.startsWith('/_') || /\.[a-z0-9]+$/i.test(path)) return
  if (authScopeForPath(path) === 'admin') return
  if (getCookie(event, LOCALE_COOKIE)) return

  const country = requestCountry(event)
  if (!country) return
  const locale = LOCALE_FOR_LANGUAGE[(await languageForCountry(country)) ?? '']
  if (!locale) return
  setCookie(event, LOCALE_COOKIE, locale, { path: '/', sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 })
  // The page renders in this same request, so it must already read the new value.
  const cookies = getRequestHeader(event, 'cookie')
  event.node.req.headers.cookie = [cookies, `${LOCALE_COOKIE}=${locale}`].filter(Boolean).join('; ')
})
