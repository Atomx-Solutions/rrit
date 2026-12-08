import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The migration needs a database, so its text is checked.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sql = read('../../database/migrations/20261208110000_renewal_starts_a_fresh_month.sql')
const rollback = read('../../database/rollbacks/20261208110000_renewal_starts_a_fresh_month.rollback.sql')
const previous = read('../../database/migrations/20261208100000_renewal_reads_its_new_order.sql')

function fn(text: string, name: string) {
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`)
  expect(start).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('$function$;', start))
}

describe('monthly renewal starts a fresh month', () => {
  const body = fn(sql, 'app.process_paddle_renewal')
  const paidCheck = body.indexOf("IF renewal_order.status = 'paid' THEN")
  const ending = body.indexOf("SET status = 'expired'")
  const payment = body.indexOf('PERFORM app.process_paddle_payment')

  it('changes nothing for a charge already paid', () => {
    expect(paidCheck).toBeGreaterThan(-1)
    expect(paidCheck).toBeLessThan(ending)
  })

  it('ends the month before opening the new one, so credits reset', () => {
    expect(ending).toBeGreaterThan(-1)
    expect(ending).toBeLessThan(payment)
    expect(body).toContain('id <> renewal_order.package_id')
  })

  it('no longer stretches the old package to the new period', () => {
    expect(body).not.toContain('GREATEST(ends_at, renewal_ends_at)')
  })

  it('still reads the renewal order in a statement of its own', () => {
    expect(body).not.toMatch(/WHERE\s+id\s*=\s*app\.prepare_paddle_renewal/)
  })

  it('rolls back to the version it replaced', () => {
    expect(rollback).toContain(fn(previous, 'app.process_paddle_renewal'))
  })
})
