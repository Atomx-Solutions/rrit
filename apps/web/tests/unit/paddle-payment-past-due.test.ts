import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The migration needs a database and the handlers a server, so their text is checked.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sql = read('../../database/migrations/20261208120000_paddle_payment_past_due.sql')
const rollback = read('../../database/rollbacks/20261208120000_paddle_payment_past_due.rollback.sql')
const webhook = read('../../server/api/webhooks/paddle.post.ts')
const subscription = read('../../server/api/billing/subscription.get.ts')

describe('a monthly charge Paddle could not take', () => {
  it('is recorded only from what Paddle says about the subscription', () => {
    expect(webhook).toContain("data.status === 'past_due'")
    expect(webhook).toContain('app.set_paddle_payment_past_due')
  })

  it('grants no credits by itself', () => {
    expect(sql).not.toMatch(/credit_ledger|credit_balances/)
  })

  it('is shown only on a package paid as a subscription', () => {
    expect(subscription).toContain('customPackage.renewable && customPackage.payment_past_due')
  })

  it('rolls back what it added', () => {
    expect(rollback).toContain('DROP COLUMN IF EXISTS payment_past_due')
    expect(rollback).toContain('DROP FUNCTION IF EXISTS app.set_paddle_payment_past_due')
  })
})
