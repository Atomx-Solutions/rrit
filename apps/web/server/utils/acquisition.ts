import type { H3Event } from 'h3'
import type { PoolClient } from 'pg'
import { ACQUISITION_COOKIE, parseAcquisition } from '../../shared/utils/acquisition'

/**
 * Stores the ad a new business came from, kept in a cookie since its first
 * visit. Runs inside the tenant context of the new organization; a business
 * keeps the source it was created with.
 */
export async function recordAcquisition(client: PoolClient, event: H3Event, organizationId: string) {
  const acquisition = parseAcquisition(getCookie(event, ACQUISITION_COOKIE))
  if (!acquisition) return
  // A failure here must never stop the business from being created.
  await client.query('SAVEPOINT organization_acquisition')
  try {
    await client.query(
    `INSERT INTO organization_acquisition (organization_id, source, medium, campaign, landing_path)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id) DO NOTHING`,
    [organizationId, acquisition.source, acquisition.medium, acquisition.campaign, acquisition.landingPath],
    )
    await client.query('RELEASE SAVEPOINT organization_acquisition')
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT organization_acquisition')
    console.error('Acquisition source not recorded', error)
  }
}
