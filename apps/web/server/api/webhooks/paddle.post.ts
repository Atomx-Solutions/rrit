import { paddleEnabled, paddleTransactionBuyer, paddleWebhookSecrets, verifyPaddleSignature, type PaddleWebhookEnvelope } from '../../utils/paddle'
import { database } from '../../utils/database'

export default defineEventHandler(async (event) => {
  if (!paddleEnabled())
    throw createError({ statusCode: 404, message: 'server.NOT_FOUND' })

  const rawBodyValue = await readRawBody(event, false)
  const rawBody = rawBodyValue == null
    ? null
    : typeof rawBodyValue === 'string'
      ? rawBodyValue
      : rawBodyValue.toString('utf8')
  const signature = getHeader(event, 'paddle-signature')
  const secrets = paddleWebhookSecrets()
  if (!rawBody || !signature || !secrets.some(secret => verifyPaddleSignature(rawBody, signature, secret)))
    throw createError({ statusCode: 401, message: 'server.UNAUTHORIZED' })

  let payload: PaddleWebhookEnvelope
  try {
    payload = JSON.parse(rawBody) as PaddleWebhookEnvelope
  } catch {
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })
  }
  if (!payload.event_id || !payload.event_type || !payload.data)
    throw createError({ statusCode: 400, message: 'server.VALUES_INVALID' })

  const data = payload.data as {
    id?: string
    status?: string
    custom_data?: { orderId?: string } | null
    items?: Array<{ quantity?: number }>
    origin?: string
    subscription_id?: string | null
    billing_period?: { starts_at?: string; ends_at?: string } | null
    scheduled_change?: { action?: string } | null
  }
  // A charge Paddle made on its own for a subscription the customer agreed to.
  const renewal = data.origin === 'subscription_recurring' && !!data.subscription_id

  // Read before the database transaction opens, so no lock waits on Paddle.
  const paid = payload.event_type === 'transaction.paid' || payload.event_type === 'transaction.completed'
  const buyer = paid && data.id ? await paddleTransactionBuyer(data.id) : null

  const client = await database().connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE app_runtime')
    const inserted = await client.query(
      `INSERT INTO paddle_webhook_events(event_id,event_type,occurred_at,payload)
       VALUES($1,$2,$3,$4) ON CONFLICT(event_id) DO NOTHING RETURNING event_id`,
      [payload.event_id, payload.event_type, payload.occurred_at, payload],
    )
    if (paid && renewal) {
      if (!data.id)
        throw createError({ statusCode: 400, message: 'server.PADDLE_PAYMENT_REFERENCE_INVALID' })
      await client.query(
        `SELECT app.process_paddle_renewal($1,$2,$3,$4,$5)`,
        [data.subscription_id, data.id, payload.event_id,
          data.billing_period?.starts_at ?? null, data.billing_period?.ends_at ?? null],
      )
    } else if (paid) {
      if (!data.id || !data.custom_data?.orderId)
        throw createError({ statusCode: 400, message: 'server.PADDLE_PAYMENT_REFERENCE_INVALID' })
      await client.query(
        `SELECT app.sync_paddle_adjusted_quantity($1,$2)`,
        [data.custom_data.orderId, data.items?.[0]?.quantity || 1],
      )
      await client.query(
        `SELECT app.process_paddle_payment($1,$2,$3)`,
        [data.custom_data.orderId, data.id, payload.event_id],
      )
      // The first charge of a subscription the customer chose at checkout.
      if (data.subscription_id)
        await client.query(
          `SELECT app.link_paddle_subscription($1,$2,$3)`,
          [data.custom_data.orderId, data.subscription_id, data.billing_period?.ends_at ?? null],
        )
    }
    if (paid) {
      // The invoice is our internal record; failing to issue it must not undo
      // the credits the customer paid for. Rerunning
      // app.issue_paddle_invoice with the transaction id issues it later.
      await client.query('SAVEPOINT paddle_invoice')
      try {
        await client.query(`SELECT app.issue_paddle_invoice($1,$2)`, [data.id, buyer])
        await client.query('RELEASE SAVEPOINT paddle_invoice')
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT paddle_invoice')
        console.error(`Paddle transaction ${data.id}: invoice not issued`, error)
      }
    }
    // A card or address from another country than the one the business
    // registered in is marked for the superadmin; the payment goes through.
    if (paid && data.id && buyer?.country) {
      await client.query('SAVEPOINT billing_country')
      try {
        await client.query('SELECT app.note_billing_country($1,$2)', [data.id, buyer.country.toUpperCase()])
        await client.query('RELEASE SAVEPOINT billing_country')
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT billing_country')
        console.error(`Paddle transaction ${data.id}: billing country not checked`, error)
      }
    }
    // Paddle tells whether the subscription will charge again: a cancellation
    // made in Paddle, by the customer here, or after payments kept failing.
    if (data.id && (payload.event_type === 'subscription.updated' || payload.event_type === 'subscription.canceled'))
      await client.query(
        `SELECT app.set_paddle_auto_renew($1,$2)`,
        [data.id, payload.event_type === 'subscription.updated'
          && ['active', 'trialing', 'past_due'].includes(data.status || '')
          && data.scheduled_change?.action !== 'cancel'],
      )
    // A charge Paddle could not take: the customer is told until it is paid.
    if (data.id && (payload.event_type === 'subscription.updated' || payload.event_type === 'subscription.canceled'))
      await client.query(
        `SELECT app.set_paddle_payment_past_due($1,$2)`,
        [data.id, payload.event_type === 'subscription.updated' && data.status === 'past_due'],
      )
    await client.query(
      `UPDATE paddle_webhook_events SET processed_at=now() WHERE event_id=$1`,
      [payload.event_id],
    )
    await client.query('COMMIT')
    return { received: true, duplicate: inserted.rowCount === 0 }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
})

