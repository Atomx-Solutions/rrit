import { describe, expect, it } from 'vitest'
import { workspaceHomeDestination } from '../../app/utils/workspace-home'

describe('workspace home destination', () => {
  it('opens Overview after completed onboarding', () => {
    expect(workspaceHomeDestination({
      base: '/app/org/brand',
      hasContext: true,
      onboarding: 3,
      onboardingSkipped: false,
    })).toBe('/app/org/brand/overview')
  })

  it('keeps skipped onboarding users out of onboarding', () => {
    expect(workspaceHomeDestination({
      base: '/app/org/brand',
      hasContext: true,
      onboarding: 1,
      onboardingSkipped: true,
    })).toBe('/app/org/brand/overview')
  })

  it('sends a customer with a package waiting to billing once onboarding is done', () => {
    const state = { base: '/app/org/brand', hasContext: true, onboardingSkipped: false, pendingPurchase: true }
    expect(workspaceHomeDestination({ ...state, onboarding: 3 })).toBe('/app/org/brand/billing')
    expect(workspaceHomeDestination({ ...state, onboarding: 1, onboardingSkipped: true })).toBe('/app/org/brand/billing')
    expect(workspaceHomeDestination({ ...state, onboarding: 1 })).toBe('/onboarding')
  })
})
