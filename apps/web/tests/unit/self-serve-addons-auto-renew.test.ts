import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The migration needs a database, so its text is checked; the handlers are
// read the same way to pin how they call it.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sql = read('../../database/migrations/20261206100000_self_serve_addons_and_auto_renew.sql')
const payment = read('../../server/utils/package-payment.ts')
const webhook = read('../../server/api/webhooks/paddle.post.ts')

function fn(name: string) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`)
  expect(start).toBeGreaterThan(-1)
  return sql.slice(start, sql.indexOf('$function$;', start))
}

describe('self-serve add-ons', () => {
  it('sells only on top of a running package', () => {
    const body = fn('app.create_self_serve_addon')
    expect(body).toContain("RAISE EXCEPTION 'ACTIVE_PACKAGE_REQUIRED'")
    expect(body.indexOf('ACTIVE_PACKAGE_REQUIRED')).toBeLessThan(body.indexOf('INSERT INTO public.custom_packages'))
  })

  it('prices the add-on from the platform rates, not from the request', () => {
    const body = fn('app.create_self_serve_addon')
    expect(body).toContain('custom_package_post_price_cents')
    expect(body).toContain('credit_price_cents')
    expect(body).toMatch(/total := p_posts \* COALESCE\(post_rate, 0\)/)
  })

  it('keeps an unpaid add-on out of the offers the team sent', () => {
    expect(read('../../server/api/billing/subscription.get.ts')).toContain("status='draft' AND NOT self_serve")
  })
})

describe('automatic renewal', () => {
  it('charges once unless the customer chose to renew a package of its own', () => {
    expect(payment).toContain('const renews = autoRenew && !isAddOn')
    expect(payment).toContain('recurring: renews,')
    expect(payment).not.toMatch(/recurring: !isAddOn/)
  })

  it('routes a subscription charge to the renewal, not to the first order', () => {
    expect(webhook).toContain("data.origin === 'subscription_recurring'")
    expect(webhook.indexOf('app.process_paddle_renewal')).toBeLessThan(webhook.indexOf('app.sync_paddle_adjusted_quantity'))
  })

  it('renews once per Paddle charge', () => {
    const body = fn('app.prepare_paddle_renewal')
    expect(body).toMatch(/WHERE paddle_transaction_id = p_transaction_id;\s+IF FOUND THEN RETURN existing;/)
  })

  it('extends the running package to the end of the paid period', () => {
    const body = fn('app.process_paddle_renewal')
    expect(body).toContain('ends_at = GREATEST(ends_at, renewal_ends_at)')
  })

  it('waits for the renewal charge before expiring a renewing package', () => {
    const body = fn('app.expire_custom_packages')
    expect(body).toContain("AND NOT (auto_renew AND paddle_subscription_id IS NOT NULL")
  })

  it('sends no "package ends" reminder for a renewing package', () => {
    expect(fn('public.package_expiry_reminders_due')).toContain('AND NOT package.auto_renew')
  })

  it('invoices a renewal against the order made for its charge', () => {
    expect(fn('app.issue_paddle_invoice')).toContain('ORDER BY (paddle_transaction_id IS NOT DISTINCT FROM p_transaction_id) DESC')
  })
})

describe('self-serve package', () => {
  it('is bought only without a running package, at the platform rates', () => {
    const body = fn('app.create_self_serve_package')
    expect(body).toContain("RAISE EXCEPTION 'PACKAGE_ACTIVE_EXISTS'")
    expect(body).toContain('custom_package_post_price_cents')
    expect(body).toContain("pg_catalog.now() + interval '1 month'")
  })
})

describe('rollback', () => {
  const rollback = read('../../database/rollbacks/20261206100000_self_serve_addons_and_auto_renew.rollback.sql')
  const previous = (file: string, name: string) => {
    const text = read(`../../database/migrations/${file}`)
    const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`)
    return text.slice(start, text.indexOf('$function$;', start))
  }

  it('restores every function the migration replaced, as it was', () => {
    expect(rollback).toContain(previous('20261015120000_expire_credits_on_package_end.sql', 'app.expire_custom_packages'))
    expect(rollback).toContain(previous('20261005090000_package_expiry_reminders_due.sql', 'public.package_expiry_reminders_due'))
    expect(rollback).toContain(previous('20261030120000_paddle_invoice_buyer.sql', 'app.issue_paddle_invoice'))
  })

  it('refuses to drop recorded subscriptions', () => {
    expect(rollback.indexOf('RAISE EXCEPTION')).toBeLessThan(rollback.indexOf('DROP COLUMN'))
  })
})
