import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('first post after sign-up', () => {
  it('lets a business start with only its name', () => {
    const route = read('server/api/business.post.ts')
    expect(route).toContain("name: z.string().trim().min(2).max(120)")
    expect(route).toContain("city: z.string().trim().max(120).default('')")
    expect(route).toContain("description: z.string().trim().max(2000).default('')")
  })

  it('reuses the existing upload, caption and photo-improvement paths', () => {
    const component = read('app/components/FirstPost.vue')
    expect(component).toContain('photoAssetFromFile')
    expect(component).toContain("'/api/ai/captions'")
    expect(component).toContain("action: 'ai-edit'")
    expect(component).toContain('draft.onboardingSkipped = true')
  })

  it('opens for a new account and leaves a pending purchase to the full onboarding', () => {
    const page = read('app/pages/onboarding.vue')
    expect(page).toContain('!context.value')
    expect(page).toContain('readPendingPurchase()')
    // Decided once on mount: creating the business must not swap the screen.
    expect(page).toContain('onMounted(')
    expect(page).not.toContain('computed(')
    // A first post that stopped part way can be tried again on the same screen.
    expect(page).toContain('unfinishedFirstPost')
    expect(read('app/components/FirstPost.vue')).toContain('if (!context.value)')
  })
})
