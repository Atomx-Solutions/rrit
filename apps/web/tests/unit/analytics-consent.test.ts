import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANALYTICS_EVENTS, isAnalyticsPath, isStrictMaskPath, parseConsent } from '../../shared/utils/analytics-consent'

describe('analytics consent', () => {
  it('reads only an explicit choice', () => {
    expect(parseConsent('granted')).toBe('granted')
    expect(parseConsent('denied')).toBe('denied')
    expect(parseConsent(undefined)).toBeNull()
    expect(parseConsent('yes')).toBeNull()
  })

  it('records public and auth pages only', () => {
    for (const path of ['/', '/pricing', '/pricing/', '/help?x=1', '/privacy#cookies', '/login', '/signup', '/forgot-password', '/verify-email'])
      expect(isAnalyticsPath(path), path).toBe(true)
    for (const path of ['/app', '/app/org/brand/overview', '/admin', '/admin/users', '/onboarding', '/checkout', '/auth/callback', '/reset-password', '/join', '/unknown'])
      expect(isAnalyticsPath(path), path).toBe(false)
  })

  it('masks the auth screens strictly', () => {
    expect(isStrictMaskPath('/login')).toBe(true)
    expect(isStrictMaskPath('/signup?ref=a')).toBe(true)
    expect(isStrictMaskPath('/')).toBe(false)
    expect(isStrictMaskPath('/pricing')).toBe(false)
  })

  it('names the six conversion events', () => {
    expect(ANALYTICS_EVENTS).toEqual(['signup_clicked', 'pricing_viewed', 'signup_started', 'signup_completed', 'signup_failed', 'login_completed'])
  })
})

describe('clarity loader', () => {
  let appended: { id: string; src: string; async: boolean }[]
  let cookies: string[]
  beforeEach(() => {
    vi.resetModules()
    appended = []
    cookies = []
    const doc = {
      getElementById: (id: string) => appended.find(script => script.id === id) ?? null,
      createElement: () => ({ id: '', src: '', async: false }),
      head: { appendChild: (script: { id: string; src: string; async: boolean }) => appended.push(script) },
      set cookie(value: string) { cookies.push(value) },
    }
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', { location: { hostname: 'www.framic.ch' } })
  })
  afterEach(() => vi.unstubAllGlobals())

  const calls = () => (window.clarity?.q ?? []).map(args => args[0])

  it('loads the tag once with analytics granted and ad storage denied', async () => {
    const { startClarity } = await import('../../app/utils/clarity')
    startClarity('zwfpchbfcg')
    startClarity('zwfpchbfcg')
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({ async: true, src: 'https://www.clarity.ms/tag/zwfpchbfcg' })
    expect(window.clarity?.q?.[0]).toEqual(['consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' }])
  })

  it('sends no event before consent or after withdrawal', async () => {
    const { startClarity, stopClarity, trackClarityEvent } = await import('../../app/utils/clarity')
    trackClarityEvent('pricing_viewed')
    expect(window.clarity).toBeUndefined()
    startClarity('zwfpchbfcg')
    trackClarityEvent('pricing_viewed')
    stopClarity({ withdraw: true })
    trackClarityEvent('signup_clicked')
    expect(calls()).toEqual(['consentv2', 'event', 'consentv2', 'stop'])
    expect(window.clarity?.q?.[2]).toEqual(['consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' }])
    expect(cookies.some(cookie => cookie.startsWith('_clck=; Max-Age=0') && cookie.includes('domain=.framic.ch'))).toBe(true)
  })

  it('restarts after a stop without loading the tag again', async () => {
    const { startClarity, stopClarity } = await import('../../app/utils/clarity')
    startClarity('zwfpchbfcg')
    stopClarity()
    startClarity('zwfpchbfcg')
    expect(appended).toHaveLength(1)
    expect(calls()).toEqual(['consentv2', 'stop', 'consentv2', 'start'])
  })
})
