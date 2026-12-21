import type { PoolClient } from 'pg'
import { createPaddleTransaction } from './paddle'
import { paddleBuyerForPayment, readBillingProfile } from './billing-profile'
import { belowPaddleMinimum } from '../../shared/utils/paddle-minimum'

/**
 * Opens a Paddle transaction for a draft package of the organization: an offer
 * from the team or an add-on the customer put together. With autoRenew the
 * package becomes a monthly Paddle subscription; otherwise it is paid once.
 */
export async function startPackagePayment(
  client: PoolClient,
  businessId: string,
  packageId: string,
  autoRenew = false,
  buyerEmail = '',
) {
  // Every payment first knows who buys: a private person or a business whose
  // details the invoice must carry.
  if (!(await readBillingProfile(client, businessId)))
    throw createError({ statusCode: 409, message: 'server.BILLING_PROFILE_REQUIRED', data: { code: 'BILLING_PROFILE_REQUIRED' } })
  const result = await client.query<{
    id: string; organization_id: string; posts_included: number; videos_included: number
    credits_included: number; price_cents: number; currency: string; post_price_cents: number; video_price_cents: number
  }>(
    `SELECT id,organization_id,posts_included,videos_included,credits_included,price_cents,currency,
            post_price_cents,video_price_cents
       FROM custom_packages WHERE id=$1 AND organization_id=$2 AND status='draft'`,
    [packageId, businessId],
  )
  const packageRow = result.rows[0]
  if (!packageRow) throw createError({ statusCode: 404, message: 'server.PACKAGE_NOT_FOUND' })
  if (packageRow.price_cents <= 0) throw createError({ statusCode: 422, message: 'server.PACKAGE_PRICE_INVALID' })
  if (belowPaddleMinimum(packageRow.price_cents, packageRow.currency))
    throw createError({ statusCode: 422, message: 'server.PAYMENT_BELOW_MINIMUM', data: { code: 'PAYMENT_BELOW_MINIMUM' } })

  const activePackage = await client.query<{ id: string }>(
    `SELECT id FROM custom_packages WHERE organization_id=$1 AND status='active' LIMIT 1`,
    [businessId],
  )
  const isAddOn = activePackage.rowCount !== 0
  // Only a package of its own renews; an add-on joins the running package.
  const renews = autoRenew && !isAddOn
  // Videos and credits are only sold on top of a running package; without one
  // the offer has to be a package with posts.
  if (!isAddOn && packageRow.posts_included === 0)
    throw createError({ statusCode: 409, message: 'server.ACTIVE_PACKAGE_REQUIRED' })
  const invoiceQuantity = packageRow.posts_included === 0 && packageRow.videos_included > 0 && packageRow.credits_included === 0
    ? packageRow.videos_included
    : packageRow.videos_included === 0 && packageRow.posts_included > 0 && packageRow.credits_included === 0
      ? packageRow.posts_included
      : packageRow.posts_included === 0 && packageRow.videos_included === 0 && packageRow.credits_included > 0
        ? packageRow.credits_included
        : 1
  const invoiceLineQuantity = invoiceQuantity > 1 && packageRow.price_cents % invoiceQuantity === 0
    ? invoiceQuantity
    : 1
  const adjustableCredits = packageRow.posts_included === 0
    && packageRow.videos_included === 0
    && packageRow.credits_included > 0
  const adjustableVideos = packageRow.posts_included === 0
    && packageRow.videos_included > 0
    && packageRow.credits_included === 0
  const adjustablePosts = packageRow.posts_included > 0
    && packageRow.videos_included === 0
    && packageRow.credits_included === 0
  const invoiceUnitAmount = packageRow.price_cents / invoiceLineQuantity
  // Each line names one unit: the invoice already shows how many in its Qty
  // column, so a count in the name reads as a second, conflicting quantity.
  const lineItems = [
    packageRow.posts_included > 0 ? {
      quantity: packageRow.posts_included,
      unitAmountCents: packageRow.post_price_cents,
      name: 'Framic — Post',
      description: 'Framic posts',
    } : null,
    packageRow.videos_included > 0 ? {
      quantity: packageRow.videos_included,
      unitAmountCents: packageRow.video_price_cents,
      name: 'Framic — Video',
      description: 'Framic videos',
    } : null,
  ].filter((item): item is { quantity: number; unitAmountCents: number; name: string; description: string } => !!item)

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM paddle_payment_orders WHERE package_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1`,
    [packageRow.id],
  )
  const order = existing.rows[0] || (await client.query<{ id: string }>(
    `INSERT INTO paddle_payment_orders
      (organization_id,package_id,purpose,posts_included,videos_included,credits_included,amount_cents,currency,auto_renew)
     VALUES($1,$2,$8,$3,$4,$5,$6,$7,$9) RETURNING id`,
    [businessId, packageRow.id, packageRow.posts_included, packageRow.videos_included,
      packageRow.credits_included, packageRow.price_cents, packageRow.currency,
      isAddOn ? 'add_on' : 'parent_package', renews],
  )).rows[0]

  let buyer: Awaited<ReturnType<typeof paddleBuyerForPayment>>
  try {
    buyer = await paddleBuyerForPayment(client, businessId, buyerEmail)
  } catch (error) {
    // Paddle refuses an address or tax number it cannot accept; the customer
    // corrects the details instead of paying without them.
    console.warn('Paddle buyer could not be prepared', { error: (error as Error).message })
    throw createError({ statusCode: 422, message: 'server.BILLING_PROFILE_REJECTED', data: { code: 'BILLING_PROFILE_REJECTED' } })
  }
  const transactionId = await createPaddleTransaction({
    buyer,
    amountCents: packageRow.price_cents,
    currency: packageRow.currency,
    description: `Framic purchase: ${packageRow.posts_included} posts, ${packageRow.videos_included} videos, ${packageRow.credits_included} credits`,
    name: `Framic — ${[
      packageRow.posts_included && (adjustablePosts ? 'posts' : `${packageRow.posts_included} ${packageRow.posts_included === 1 ? 'post' : 'posts'}`),
      packageRow.videos_included && (adjustableVideos ? 'videos' : `${packageRow.videos_included} ${packageRow.videos_included === 1 ? 'video' : 'videos'}`),
      packageRow.credits_included && (packageRow.posts_included || packageRow.videos_included)
        ? `${packageRow.credits_included} credits`
        : packageRow.credits_included ? 'credits' : '',
    ].filter(Boolean).join(' + ')}`,
    // A purchase is paid once unless the customer agreed to renew it monthly.
    recurring: renews,
    quantity: invoiceLineQuantity,
    adjustableQuantity: adjustableCredits || adjustableVideos || adjustablePosts,
    unitAmountCents: invoiceUnitAmount,
    lineItems: lineItems.length > 0 ? lineItems : undefined,
    customData: { orderId: order!.id, packageId: packageRow.id, organizationId: businessId },
  })
  await client.query(
    `UPDATE paddle_payment_orders SET paddle_transaction_id=$2,auto_renew=$3,updated_at=now() WHERE id=$1`,
    [order!.id, transactionId, renews],
  )
  return { orderId: order!.id, status: 'pending', paddleCheckoutReady: true, transactionId }
}
