import type { AnalyticsEvent } from '~~/shared/utils/analytics-consent'
import { clarityRecording, sendConversionBeforeLeaving, sendMaskedConversion, trackClarityEvent } from '~/utils/clarity'

/** Marks a Google sign-in that started on a recorded page. Holds no personal data. */
const GOOGLE_PENDING_KEY = 'framic-google-conversion'

/** Conversion events, sent only with analytics consent and never with what was typed. */
export function useConversion() {
  const { available, consent } = useAnalyticsConsent()
  const { clarityProjectId } = useRuntimeConfig().public
  const allowed = () => available && consent.value === 'granted'
  const storage = () => (import.meta.client ? window.sessionStorage : null)
  return {
    track: (name: AnalyticsEvent) => trackClarityEvent(name),
    /** For a conversion that is followed by a navigation. */
    beforeLeaving: (name: AnalyticsEvent) => sendConversionBeforeLeaving(name),
    /** Before the browser leaves for Google: remember that the result should be counted. */
    rememberGoogle(mode: 'signup' | 'login') {
      if (allowed() && clarityRecording()) storage()?.setItem(GOOGLE_PENDING_KEY, mode)
    },
    /** The screen a pending Google sign-in started on, or null. */
    googlePending: () => {
      const mode = storage()?.getItem(GOOGLE_PENDING_KEY)
      return mode === 'signup' || mode === 'login' ? mode : null
    },
    /** On the callback: sends the Google result once, if it started on a recorded page with consent. */
    async finishGoogle(name: AnalyticsEvent) {
      const pending = Boolean(storage()?.getItem(GOOGLE_PENDING_KEY))
      storage()?.removeItem(GOOGLE_PENDING_KEY)
      if (pending && allowed()) await sendMaskedConversion(clarityProjectId, name)
    },
    forgetGoogle: () => storage()?.removeItem(GOOGLE_PENDING_KEY),
  }
}
