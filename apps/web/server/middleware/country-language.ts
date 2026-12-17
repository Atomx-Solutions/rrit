import { authScopeForPath } from '../../shared/utils/auth-scope'
import { LOCALE_AUTO_COOKIE } from '../../shared/utils/locale-cookies'
import { languageForCountry, requestCountry } from '../utils/country-prices'

// The locale each language opens in; the app's own locale list.
const LOCALE_FOR_LANGUAGE: Record<string, string> = {
  sq: 'sq-XK', en: 'en-US', de: 'de-CH', it: 'it-CH', fr: 'fr-CH', tr: 'tr-TR',
}
const LOCALE_COOKIE = 'rrit-locale'
const YEAR = 60 * 60 * 24 * 365

/**
 * A visitor opens in the language Admin set for their country. The language
 * set this way is marked, so it follows Admin on every visit; once the person
 * picks a language themselves the mark is gone and their choice always wins.
 * The admin console keeps its own language.
 */
export default defineEventHandler(async (event) => {
  if (event.method !== 'GET') return
  const path = getRequestURL(event).pathname
  if (path.startsWith('/api/') || path.startsWith('/_') || /\.[a-z0-9]+$/i.test(path)) return
  if (authScopeForPath(path) === 'admin') return
  const current = getCookie(event, LOCALE_COOKIE)
  if (current && !getCookie(event, LOCALE_AUTO_COOKIE)) return

  const country = requestCountry(event)
  const locale = country ? LOCALE_FOR_LANGUAGE[(await languageForCountry(country)) ?? ''] : undefined
  if (locale === current) return
  // The page renders in this same request, so it must already read the new value.
  const others = (getRequestHeader(event, 'cookie') ?? '')
    .split(/;\s*/)
    .filter(entry => entry && !entry.startsWith(`${LOCALE_COOKIE}=`) && !entry.startsWith(`${LOCALE_AUTO_COOKIE}=`))
  if (!locale) {
    // The country has no language in Admin (any more): back to the site's
    // default language, as for any visitor without one.
    if (!current) return
    deleteCookie(event, LOCALE_COOKIE, { path: '/' })
    deleteCookie(event, LOCALE_AUTO_COOKIE, { path: '/' })
    event.node.req.headers.cookie = others.join('; ')
    return
  }
  const options = { path: '/', sameSite: 'lax' as const, maxAge: YEAR }
  setCookie(event, LOCALE_COOKIE, locale, options)
  setCookie(event, LOCALE_AUTO_COOKIE, '1', options)
  event.node.req.headers.cookie = [...others, `${LOCALE_COOKIE}=${locale}`, `${LOCALE_AUTO_COOKIE}=1`].join('; ')
})
