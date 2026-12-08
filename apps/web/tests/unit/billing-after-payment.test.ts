import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('billing after a package is paid', () => {
  const page = read('app/pages/app/[org]/[brand]/billing.vue')

  it('takes the customer to the planner once the webhook has activated the package', () => {
    expect(page).toContain("checkoutKind = 'package'")
    expect(page).toContain("if (checkoutKind === 'package') void openPlannerOnceActive()")
    // Activation is read from the server, never assumed from the browser's checkout event.
    expect(page).toMatch(/await refreshLiveProposal\(\)\s+const current = packageIdentity\(\)/)
    expect(page).toContain('monthlyPlannerPath(workspaceBase.value)')
  })

  it("opens Paddle's customer portal for cards and invoices", () => {
    expect(page).toContain("'/api/billing/customer-portal'")
    const route = read('server/api/billing/customer-portal.post.ts')
    expect(route).toContain("status='paid'")
    expect(route).toContain('requireSameOrigin(event)')
    const paddle = read('server/utils/paddle.ts')
    expect(paddle).toContain('/portal-sessions')
  })
})
