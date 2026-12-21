import type { AnalyticsEvent } from '~~/shared/utils/analytics-consent'

type ClarityFn = ((...args: unknown[]) => void) & { q?: unknown[][] }
declare global {
  interface Window {
    clarity?: ClarityFn
  }
}

const SCRIPT_ID = 'ms-clarity'
/** First-party cookies Clarity sets on the site's own domain. */
const CLARITY_COOKIES = ['_clck', '_clsk']

/** Analytics only, never ad storage (Consent API V2). */
const granted = { ad_Storage: 'denied', analytics_Storage: 'granted' } as const
const denied = { ad_Storage: 'denied', analytics_Storage: 'denied' } as const

let recording = false

/**
 * Loads Microsoft Clarity's official async tag once, with consent already
 * granted in its queue, or restarts it after it was stopped.
 */
export function startClarity(projectId: string) {
  if (!projectId || recording) return
  if (!window.clarity || !document.getElementById(SCRIPT_ID)) {
    // The official snippet: a queue that the tag replays once it has loaded.
    const queue: ClarityFn = (...args: unknown[]) => {
      ;(queue.q = queue.q || []).push(args)
    }
    window.clarity = window.clarity || queue
    window.clarity('consentv2', granted)
    const script = document.createElement('script')
    script.id = SCRIPT_ID
    script.async = true
    script.src = `https://www.clarity.ms/tag/${encodeURIComponent(projectId)}`
    document.head.appendChild(script)
  } else {
    window.clarity('consentv2', granted)
    window.clarity('start')
  }
  recording = true
}

/** Stops recording; with withdraw, also denies consent and removes Clarity's cookies. */
export function stopClarity(options: { withdraw?: boolean } = {}) {
  if (window.clarity && (recording || options.withdraw)) {
    if (options.withdraw) window.clarity('consentv2', denied)
    window.clarity('stop')
  }
  recording = false
  if (options.withdraw) clearClarityCookies()
}

export function clarityRecording() {
  return recording
}

/** How long a conversion may hold up the next page while Clarity uploads it. */
const UPLOAD_WAIT_MS = 2500

/** Resolves on Clarity's next upload, or after the wait, whichever comes first. */
function nextUpload(timeoutMs: number) {
  return new Promise<void>((resolve) => {
    if (typeof PerformanceObserver === 'undefined') {
      setTimeout(resolve, timeoutMs)
      return
    }
    const observer = new PerformanceObserver((list) => {
      if (list.getEntries().some(entry => entry.name.includes('clarity.ms/collect'))) done()
    })
    const timer = setTimeout(done, timeoutMs)
    function done() {
      observer.disconnect()
      clearTimeout(timer)
      resolve()
    }
    observer.observe({ type: 'resource' })
  })
}

/**
 * Sends a conversion right before the page changes, and waits until Clarity
 * has uploaded it, so a navigation to an untracked page cannot drop it.
 */
export async function sendConversionBeforeLeaving(name: AnalyticsEvent) {
  if (!recording || !window.clarity) return
  const uploaded = nextUpload(UPLOAD_WAIT_MS)
  window.clarity('event', name)
  await uploaded
}

/**
 * Sends one conversion from a page that is otherwise never recorded (the
 * Google sign-in callback): the whole page is masked, the address loses its
 * query and hash (which can carry auth codes) before Clarity reads it, and
 * recording stops as soon as the event is uploaded.
 */
export async function sendMaskedConversion(projectId: string, name: AnalyticsEvent) {
  if (!projectId) return
  document.documentElement.setAttribute('data-clarity-mask', 'true')
  history.replaceState(history.state, '', window.location.pathname)
  const uploaded = nextUpload(UPLOAD_WAIT_MS)
  startClarity(projectId)
  window.clarity?.('event', name)
  await uploaded
  stopClarity()
}

/** Sends one conversion event; does nothing unless Clarity is recording. */
export function trackClarityEvent(name: AnalyticsEvent) {
  if (recording && window.clarity) window.clarity('event', name)
}

function clearClarityCookies() {
  const parts = window.location.hostname.split('.')
  // The cookie may sit on the host or on any parent domain.
  const domains = parts.map((_, index) => parts.slice(index).join('.')).filter(domain => domain.includes('.'))
  for (const name of CLARITY_COOKIES) {
    document.cookie = `${name}=; Max-Age=0; path=/`
    for (const domain of domains) document.cookie = `${name}=; Max-Age=0; path=/; domain=.${domain}`
  }
}
