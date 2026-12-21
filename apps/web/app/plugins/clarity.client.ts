import { isAnalyticsPath, isStrictMaskPath } from '~~/shared/utils/analytics-consent'
import { startClarity, stopClarity, trackClarityEvent } from '~/utils/clarity'

// Microsoft Clarity records public and auth pages only, only in production,
// and only after the visitor granted analytics consent. Signed-in pages are
// never recorded: the router stops Clarity before such a page renders.
export default defineNuxtPlugin(() => {
  const { clarityProjectId } = useRuntimeConfig().public
  const { available, consent } = useAnalyticsConsent()
  if (!available) return
  const router = useRouter()

  // Auth screens are masked as a whole, on top of Clarity's own input masking.
  const applyMask = (path: string) => {
    if (isStrictMaskPath(path)) document.documentElement.setAttribute('data-clarity-mask', 'true')
    else document.documentElement.removeAttribute('data-clarity-mask')
  }
  const sync = (path: string) => {
    applyMask(path)
    if (consent.value === 'granted' && isAnalyticsPath(path)) startClarity(clarityProjectId)
    else stopClarity()
  }

  let pricingObserver: IntersectionObserver | null = null
  const watchLandingPricing = () => {
    pricingObserver?.disconnect()
    pricingObserver = null
    const section = document.getElementById('pricing')
    if (!section) return
    pricingObserver = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return
      trackClarityEvent('pricing_viewed')
      pricingObserver?.disconnect()
    }, { threshold: 0.3 })
    pricingObserver.observe(section)
  }
  const afterNavigation = (path: string) => {
    sync(path)
    pricingObserver?.disconnect()
    if (path === '/pricing') trackClarityEvent('pricing_viewed')
    else if (path === '/') void nextTick(watchLandingPricing)
  }

  router.beforeEach((to) => {
    applyMask(to.path)
    if (!isAnalyticsPath(to.path)) stopClarity()
  })
  router.afterEach(to => afterNavigation(to.path))
  void router.isReady().then(() => afterNavigation(router.currentRoute.value.path))

  watch(consent, (value) => {
    if (value === 'denied') stopClarity({ withdraw: true })
    else afterNavigation(router.currentRoute.value.path)
  })

  // Any link to the sign-up page, wherever it sits on a public page.
  document.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest?.('a[href]')
    if (!link) return
    const url = new URL(link.getAttribute('href') || '', window.location.href)
    if (url.origin === window.location.origin && url.pathname === '/signup') trackClarityEvent('signup_clicked')
  }, { capture: true })
})
