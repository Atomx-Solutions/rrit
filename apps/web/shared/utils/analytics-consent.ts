/** The cookie that keeps the visitor's analytics choice. */
export const CONSENT_COOKIE = 'framic-consent'
/** How long a choice is kept before the banner asks again, in days. */
export const CONSENT_COOKIE_DAYS = 180

export type AnalyticsConsent = 'granted' | 'denied'

/** Reads the cookie into a choice, or null when the visitor has not chosen yet. */
export function parseConsent(raw: unknown): AnalyticsConsent | null {
  return raw === 'granted' || raw === 'denied' ? raw : null
}

/** The conversion events sent to Clarity. Nothing else is sent. */
export const ANALYTICS_EVENTS = [
  'signup_clicked',
  'pricing_viewed',
  'signup_started',
  'signup_completed',
  'signup_failed',
  'login_completed',
] as const
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number]

/** Auth screens whose content is masked completely in recordings. */
const STRICT_MASK_PATHS = ['/login', '/signup', '/forgot-password', '/verify-email'] as const

/**
 * Public pages Clarity may record. An allowlist, so a new page stays untracked
 * until it is added here. Left out on purpose: /app and /admin (signed in),
 * /onboarding (signed in), /checkout (payment), /auth/callback, /reset-password
 * and /join (tokens in the URL).
 */
const ANALYTICS_PATHS = new Set<string>(['/', '/pricing', '/help', '/privacy', '/terms', '/refund', ...STRICT_MASK_PATHS])

function normalize(path: string) {
  const bare = path.split(/[?#]/, 1)[0] || '/'
  return bare.length > 1 ? bare.replace(/\/+$/, '') : bare
}

export function isAnalyticsPath(path: string) {
  return ANALYTICS_PATHS.has(normalize(path))
}

export function isStrictMaskPath(path: string) {
  return (STRICT_MASK_PATHS as readonly string[]).includes(normalize(path))
}
