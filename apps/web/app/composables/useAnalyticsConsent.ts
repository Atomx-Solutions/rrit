import { CONSENT_COOKIE, CONSENT_COOKIE_DAYS, parseConsent, type AnalyticsConsent } from '~~/shared/utils/analytics-consent'

/** The visitor's analytics choice, and whether there is analytics to ask about at all. */
export function useAnalyticsConsent() {
  const cookie = useCookie<string | null>(CONSENT_COOKIE, {
    maxAge: CONSENT_COOKIE_DAYS * 24 * 60 * 60,
    sameSite: 'lax',
    path: '/',
    default: () => null,
  })
  // Shared state, so the banner, the footer link and the plugin see one choice.
  const state = useState<AnalyticsConsent | null>('analytics-consent', () => parseConsent(cookie.value))
  const consent = readonly(state)
  const { clarityProjectId } = useRuntimeConfig().public
  // Whether Clarity may run: production builds with a project ID only.
  const available = Boolean(clarityProjectId) && !import.meta.dev
  // The choice is also asked in development, so the banner and the consent
  // cookie can be checked locally while Clarity itself stays off.
  const askConsent = available || import.meta.dev
  // Opened again from the footer or the privacy page to change the choice.
  const reopened = useState('analytics-consent-reopened', () => false)
  const choose = (value: AnalyticsConsent) => {
    cookie.value = value
    state.value = value
    reopened.value = false
  }
  return {
    available,
    askConsent,
    consent,
    reopened,
    grant: () => choose('granted'),
    deny: () => choose('denied'),
    reopen: () => (reopened.value = true),
    closeSettings: () => (reopened.value = false),
  }
}
