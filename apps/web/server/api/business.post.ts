import type { PoolClient } from 'pg'
import { APP_LOCALES, DEFAULT_TIMEZONE } from '../../shared/schemas/workspace'
import { z } from 'zod'
import { emptyWorkspace } from '../../shared/utils/empty-workspace'
import { ianaTimezoneSchema } from '../../shared/schemas/brand'
import { recordAuditEvent, transitionMetadata } from '../utils/audit'
import { setTenantContext, setUserContext } from '../utils/database'
import { getBrandForBusiness } from '../utils/brands'
import { recordAcquisition } from '../utils/acquisition'
import { isCountryCode } from '../../shared/utils/countries'
const schema = z.object({
  name: z.string().trim().min(2).max(120),
  countryCode: z.string().refine(isCountryCode),
  city: z.string().trim().min(2).max(120),
  industry: z.string().max(200),
  description: z.string().trim().min(10).max(2000),
  voice: z.string().max(1000),
  audience: z.string().max(1000).default(''),
  goals: z.array(z.string().trim().min(2).max(120)).max(10).default([]),
  facts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        text: z.string().max(1000),
        source: z.string().max(500),
        verified: z.boolean(),
      }),
    )
    .max(100)
    .default([]),
  timezone: ianaTimezoneSchema.default(DEFAULT_TIMEZONE),
  locale: z.enum(APP_LOCALES).default('de-CH'),
})
/**
 * Organization slugs are unique across the platform, while business names are
 * not: two cafés may both be called "Altin". Other organizations are hidden by
 * row-level security, so a clash is detected on insert and the slug is made
 * unique with the start of the organization's own id.
 */
async function insertOrganization(
  client: PoolClient,
  input: { id: string; slug: string; name: string; userId: string; countryCode: string },
) {
  const insert = (slug: string) =>
    client.query('INSERT INTO organizations (id, slug, name, created_by, country_code) VALUES ($1, $2, $3, $4, $5)', [
      input.id,
      slug,
      input.name,
      input.userId,
      input.countryCode,
    ])
  await client.query('SAVEPOINT organization_slug')
  try {
    await insert(input.slug)
  } catch (error) {
    const clash = (error as { code?: string; constraint?: string }).code === '23505'
      && (error as { constraint?: string }).constraint === 'organizations_slug_key'
    if (!clash) throw error
    await client.query('ROLLBACK TO SAVEPOINT organization_slug')
    await insert(`${input.slug.slice(0, 70)}-${input.id.replace(/-/g, '').slice(0, 8)}`)
  }
}

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const parsed = schema.safeParse(await boundedBody(event, 16384))
  if (!parsed.success)
    throw createError({
      statusCode: 422,
      message: 'server.BUSINESS_FIELDS_REQUIRED',
    })
  const state = emptyWorkspace(user.name, user.email)
  Object.assign(state.brand, {
    name: parsed.data.name,
    city: parsed.data.city,
    industry: parsed.data.industry,
    description: parsed.data.description,
    voice: parsed.data.voice,
    audience: parsed.data.audience,
    goals: parsed.data.goals,
    facts: parsed.data.facts,
  })
  Object.assign(state.preferences, {
    timezone: parsed.data.timezone,
    locale: parsed.data.locale,
  })
  state.onboarding = 1
  const { posts: _posts, assets: _assets, ...profile } = state
  const slug = parsed.data.name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70)
    .padEnd(2, '0')
  const device = deviceIdentity(event)
  const client = await database().connect().catch((error: unknown) => {
    throw databaseFailure(error, 'server.BUSINESS_NOT_SAVED')
  })
  try {
    await client.query('BEGIN')
    await setUserContext(client, user.id)
    // A country Admin gave a time zone starts the business there, whatever
    // zone the browser reported.
    const defaults = (await client.query<{ timezone: string | null; currency: string }>(
      'SELECT * FROM public.country_defaults($1)', [parsed.data.countryCode],
    )).rows[0]
    const timezone = defaults?.timezone && ianaTimezoneSchema.safeParse(defaults.timezone).success
      ? defaults.timezone
      : parsed.data.timezone
    state.preferences.timezone = timezone
    // The currency starts as the country's; the business may change it later.
    if (defaults?.currency === 'EUR' || defaults?.currency === 'CHF') state.preferences.currency = defaults.currency
    // An invited client already owns a business row, created on acceptance so
    // the organization keeps the id its package is attached to. Onboarding is
    // what fills that row, so the conflict updates it — but only while
    // onboarding has never completed, so a later submission can never
    // overwrite a workspace in use.
    const result = await client.query(
      `INSERT INTO businesses (owner_id, slug, state) VALUES ($1, $2, $3)
       ON CONFLICT (owner_id) DO UPDATE
         SET slug = EXCLUDED.slug, state = EXCLUDED.state, updated_at = now()
         WHERE COALESCE((businesses.state->>'onboarding')::integer, 0) = 0
       RETURNING id`,
      [user.id, slug, JSON.stringify(profile)],
    )
    const id =
      result.rows[0]?.id ||
      (await client.query('SELECT id FROM businesses WHERE owner_id = $1', [user.id])).rows[0].id
    // INSERT ... ON CONFLICT also applies the organizations SELECT policy, which
    // requires a membership the new owner does not have yet, so RLS rejects it.
    // An existing organization is visible to its owner (repeated onboarding);
    // otherwise a plain INSERT passes the policy's created_by check.
    const existingOrganization = await client.query('SELECT 1 FROM organizations WHERE id=$1', [id])
    if (!existingOrganization.rowCount)
      await insertOrganization(client, { id, slug, name: parsed.data.name, userId: user.id, countryCode: parsed.data.countryCode })
    // The country sets the prices, so the business chooses it once: an
    // invited organization gets it here, and only the superadmin changes it.
    else
      await client.query('UPDATE organizations SET country_code=$2 WHERE id=$1 AND country_code IS NULL', [id, parsed.data.countryCode])
    await setTenantContext(client, { userId: user.id, organizationId: id })
    await client.query(
      `INSERT INTO organization_memberships (organization_id, user_id, role, brand_scope)
       VALUES ($1, $2, 'owner', 'ALL_BRANDS')
       ON CONFLICT (organization_id, user_id) DO NOTHING`,
      [id, user.id],
    )
    await recordAcquisition(client, event, id)
    const initialBrand = await client.query<{ id: string }>(
      `INSERT INTO brands (organization_id, slug, name, profile, timezone, locale, category)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (organization_id, slug) DO NOTHING
       RETURNING id`,
      [
        id,
        slug,
        parsed.data.name,
        JSON.stringify(state.brand),
        timezone,
        parsed.data.locale,
        parsed.data.industry.trim() || 'general',
      ],
    )
    if (result.rows.length) {
      // The sign-up facts and tone are already in the workspace brand above,
      // the one place My business shows them and the planner reads them.
      await recordAuditEvent(client, {
        actorId: user.id,
        organizationId: id,
        resourceType: 'organization',
        resourceId: id,
        action: 'organization.created',
        metadata: transitionMetadata({
          status: ['absent', 'active'],
          name: [null, parsed.data.name],
          slug: [null, slug],
        }),
      })
      await recordAuditEvent(client, {
        actorId: user.id,
        organizationId: id,
        resourceType: 'membership',
        resourceId: `${id}:${user.id}`,
        action: 'membership.owner_granted',
        metadata: transitionMetadata({
          membership_status: ['absent', 'active'],
          role: [null, 'owner'],
          brand_scope: [null, 'ALL_BRANDS'],
        }),
      })
      if (initialBrand.rows[0])
        await recordAuditEvent(client, {
          actorId: user.id,
          organizationId: id,
          resourceType: 'brand',
          resourceId: initialBrand.rows[0].id,
          action: 'brand.created',
          metadata: transitionMetadata({
            status: [null, 'active'],
            name: [null, parsed.data.name],
            slug: [null, slug],
            city: [null, parsed.data.city],
            industry: [null, parsed.data.industry],
          }),
        })
      await grantTrial(client, id, user.email, device)
    }
    const business = await loadWorkspace(client, id, user.id)
    const brand = await getBrandForBusiness(client, id, business.slug)
    if (brand) {
      business.workspace.brandRevision = brand.revision
      business.workspace.brand.status = brand.status
    }
    await client.query('COMMIT')
    setResponseStatus(event, 201)
    return business
  } catch (error) {
    // A dropped connection cannot roll back; the failure is reported anyway.
    await client.query('ROLLBACK').catch(() => undefined)
    throw databaseFailure(error, 'server.BUSINESS_NOT_SAVED')
  } finally {
    client.release()
  }
})
