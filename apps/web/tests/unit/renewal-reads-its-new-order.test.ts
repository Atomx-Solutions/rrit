import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The migration needs a database, so its text is checked.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sql = read('../../database/migrations/20261208100000_renewal_reads_its_new_order.sql')
const rollback = read('../../database/rollbacks/20261208100000_renewal_reads_its_new_order.rollback.sql')
const previous = read('../../database/migrations/20261206100000_self_serve_addons_and_auto_renew.sql')

function fn(text: string, name: string) {
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`)
  expect(start).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('$function$;', start))
}

describe('monthly renewal order', () => {
  const body = fn(sql, 'app.process_paddle_renewal')

  it('creates the renewal order before reading it, in separate statements', () => {
    // A lookup whose WHERE calls the function that inserts the row runs on a
    // snapshot from before the insert, and never finds a new renewal.
    expect(body).not.toMatch(/WHERE\s+id\s*=\s*app\.prepare_paddle_renewal/)
    const prepared = body.indexOf('renewal_order_id := app.prepare_paddle_renewal(')
    const read = body.indexOf('WHERE id = renewal_order_id')
    expect(prepared).toBeGreaterThan(-1)
    expect(read).toBeGreaterThan(prepared)
  })

  it('refuses to pay a renewal without its order', () => {
    expect(body.indexOf('IF NOT FOUND THEN')).toBeLessThan(body.indexOf('PERFORM app.process_paddle_payment'))
  })

  it('still extends the running package to the end of the paid period', () => {
    expect(body).toContain('ends_at = GREATEST(ends_at, renewal_ends_at)')
  })

  it('rolls back to the version it replaced', () => {
    expect(rollback).toContain(fn(previous, 'app.process_paddle_renewal'))
  })
})
