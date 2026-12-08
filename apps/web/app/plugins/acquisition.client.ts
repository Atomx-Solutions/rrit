import { ACQUISITION_COOKIE, ACQUISITION_COOKIE_DAYS } from '../../shared/utils/acquisition'

// The first visit that carries an ad's utm_* values is kept until signup, so
// the business it becomes is credited to that ad. A later visit does not
// overwrite it.
export default defineNuxtPlugin(() => {
  const cookie = useCookie<Record<string, string> | null>(ACQUISITION_COOKIE, {
    maxAge: ACQUISITION_COOKIE_DAYS * 24 * 60 * 60,
    sameSite: 'lax',
    path: '/',
  })
  if (cookie.value) return
  const params = new URLSearchParams(window.location.search)
  const source = params.get('utm_source') || ''
  const campaign = params.get('utm_campaign') || ''
  if (!source && !campaign) return
  cookie.value = {
    source,
    medium: params.get('utm_medium') || '',
    campaign,
    landingPath: window.location.pathname,
  }
})
