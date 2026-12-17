import { packageUsageSummary } from '../../utils/custom-packages'
import { creditPricing } from '../../utils/credits'
import { convertCurrency, getExchangeRate } from '../../utils/exchange-rates'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const { customPackage, packageProposal, creditPriceCents, postPriceCents, videoPriceCents, platformCurrency, currency } = await withBusinessTransaction(user.id, async (client, business) => {
    // Package and credit rates are platform settings. They are already stored
    // in the central admin currency, so converting them a second time here
    // turns CHF 99 into an incorrect CHF 92.20.
    const currencyResult = await client.query<{ currency: string }>(
      // This transaction runs with the organization's database role. Read the
      // public setting through the security-definer function rather than
      // granting organizations direct access to platform_settings.
      `SELECT public.package_currency() AS currency`,
    )
    const platformCurrency = currencyResult.rows[0]?.currency === 'EUR' ? 'EUR' : 'CHF'
    // The client reads prices in the currency chosen in their own settings;
    // the stored amounts stay in the platform currency and are converted once.
    const preferences = await client.query<{ currency: string | null }>(
      `SELECT state->'preferences'->>'currency' AS currency FROM businesses WHERE id=$1`,
      [business.id],
    )
    // A business in a country with prices of its own buys at those rates. Like
    // every amount here they are shown in the currency chosen in Settings,
    // converted from the country's currency they are stored in.
    const rates = (await client.query<{
      post_price_cents: number; video_price_cents: number; credit_price_cents: number
      currency: string; country_code: string | null
    }>('SELECT * FROM public.organization_package_rates($1)', [business.id])).rows[0]
    const countryPriced = !!rates?.country_code
    const currency = preferences.rows[0]?.currency === 'EUR' ? 'EUR' : 'CHF'
    // A custom package is a negotiated agreement that replaces plan purchase
    // while it runs. Row level security scopes this read to the caller's own
    // organization, so the query does not filter by id itself.
    const custom = await client.query<{
      name: string
      posts_included: number
      videos_included: number
      price_cents: number
      starts_at: Date
      ends_at: Date
      used_posts: number
      used_videos: number
      auto_renew: boolean
      renewable: boolean
      payment_past_due: boolean
    }>(
      `SELECT package.auto_renew,package.payment_past_due,package.paddle_subscription_id IS NOT NULL AS renewable,package.name,package.posts_included,package.videos_included,package.price_cents,package.starts_at,package.ends_at,
              (
                SELECT count(*)::integer
                FROM posts
                WHERE business_id=$1
                  AND created_at >= package.starts_at
                  AND created_at < package.ends_at
              ) AS used_posts,
              (
                SELECT count(*)::integer
                FROM tiktok_video_renders
                WHERE business_id=$1
                  AND created_at >= package.starts_at
                  AND created_at < package.ends_at
              ) AS used_videos
         FROM custom_packages AS package
        WHERE status='active' AND starts_at<=now() AND ends_at>now()
        ORDER BY ends_at DESC
        LIMIT 1`,
      [business.id],
    )
    const proposal = await client.query<{
      id: string
      name: string
      posts_included: number
      videos_included: number
      credits_included: number
      price_cents: number
      starts_at: Date
      ends_at: Date
    }>(
      `SELECT id,name,posts_included,videos_included,credits_included,price_cents,starts_at,ends_at
         FROM custom_packages
        WHERE organization_id=$1 AND status='draft' AND NOT self_serve
        ORDER BY created_at DESC,id DESC LIMIT 1`,
      [business.id],
    )
    return {
      customPackage: custom.rows[0] || null,
      packageProposal: proposal.rows[0] || null,
      // What a credit costs the customer, so the page can price a top-up
      // before asking for one instead of leaving the amount a mystery.
      creditPriceCents: countryPriced ? rates!.credit_price_cents : (await creditPricing(client)).creditPriceCents,
      postPriceCents: rates?.post_price_cents ?? 0,
      videoPriceCents: rates?.video_price_cents ?? 0,
      // Country amounts are stored in the country's currency already.
      platformCurrency: countryPriced ? (rates!.currency === 'EUR' ? 'EUR' : 'CHF') : platformCurrency,
      currency,
    }
  })
  const { rate: exchangeRate } = await getExchangeRate(platformCurrency, currency)
  const money = (cents: number) => convertCurrency(cents / 100, exchangeRate)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return {
    currency,
    exchangeRate,
    // Keep per-credit precision; the UI rounds only the requested total.
    creditPrice: convertCurrency(creditPriceCents / 100, exchangeRate, 4),
    // What a post and a video cost this business, in the currency shown.
    postPrice: convertCurrency(postPriceCents / 100, exchangeRate, 4),
    videoPrice: convertCurrency(videoPriceCents / 100, exchangeRate, 4),
    packageProposal: packageProposal && {
      id: packageProposal.id,
      name: packageProposal.name,
      // The page states what the offer actually carries, so each kind is sent
      // on its own rather than being inferred from the absence of another.
      postsIncluded: packageProposal.posts_included,
      videosIncluded: packageProposal.videos_included,
      creditsIncluded: packageProposal.credits_included,
      price: money(packageProposal.price_cents),
      startsAt: new Date(packageProposal.starts_at).toISOString(),
      endsAt: new Date(packageProposal.ends_at).toISOString(),
    },
    customPackage: customPackage && (() => {
      const startsAt = new Date(customPackage.starts_at).toISOString()
      const endsAt = new Date(customPackage.ends_at).toISOString()
      const usage = packageUsageSummary({
        status: 'active',
        startsAt,
        endsAt,
        postsIncluded: customPackage.posts_included,
      }, customPackage.used_posts, new Date())
      return {
        name: customPackage.name,
        // Renewal is only offered on a package paid as a monthly subscription.
        autoRenew: customPackage.renewable && customPackage.auto_renew,
        renewable: customPackage.renewable,
        paymentPastDue: customPackage.renewable && customPackage.payment_past_due,
        postsIncluded: customPackage.posts_included,
        videosIncluded: customPackage.videos_included,
        usedVideos: customPackage.used_videos,
        remainingVideos: Math.max(0, customPackage.videos_included - customPackage.used_videos),
        price: money(customPackage.price_cents),
        startsAt,
        endsAt,
        ...usage,
      }
    })(),
    subscription: null,
  }
})
