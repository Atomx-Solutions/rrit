import { z } from 'zod'
import { isCountryCode } from '../../../shared/utils/countries'

const schema = z.object({ countryCode: z.string().refine(isCountryCode) }).strict()

// A business that already exists before onboarding (an invited client) picks
// its country here. It is set once: a country already there stays, and only
// the superadmin changes it.
export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const body = schema.safeParse(await boundedBody(event, 1024))
  if (!body.success)
    throw createError({ statusCode: 422, message: 'server.VALUES_INVALID' })
  setHeader(event, 'Cache-Control', 'private, no-store')
  return withBusinessTransaction(user.id, async (client, business) => {
    const result = await client.query<{ country_code: string | null }>(
      `UPDATE organizations SET country_code = COALESCE(country_code, $2)
        WHERE id=$1 RETURNING country_code`,
      [business.id, body.data.countryCode],
    )
    const countryCode = result.rows[0]?.country_code ?? null
    // The time zone and currency onboarding saves next, when Admin set this country.
    const defaults = countryCode
      ? (await client.query<{ timezone: string | null; currency: string }>('SELECT * FROM public.country_defaults($1)', [countryCode])).rows[0]
      : undefined
    return { countryCode, timezone: defaults?.timezone ?? null, currency: defaults?.currency ?? null }
  })
})
