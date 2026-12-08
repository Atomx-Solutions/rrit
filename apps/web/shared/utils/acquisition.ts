/** The cookie that keeps where a visitor first came from until they sign up. */
export const ACQUISITION_COOKIE = 'rrit-utm'
/** How long the first visit's ad source is kept, in days. */
export const ACQUISITION_COOKIE_DAYS = 30

export type Acquisition = { source: string; medium: string; campaign: string; landingPath: string }

const limits: Record<keyof Acquisition, number> = { source: 100, medium: 100, campaign: 150, landingPath: 300 }

/** Reads the cookie's value into clean, bounded fields, or null when it holds nothing usable. */
export function parseAcquisition(raw: unknown): Acquisition | null {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const field = (key: keyof Acquisition) =>
    typeof record[key] === 'string' ? (record[key] as string).trim().slice(0, limits[key]) : ''
  const acquisition = { source: field('source'), medium: field('medium'), campaign: field('campaign'), landingPath: field('landingPath') }
  return acquisition.source || acquisition.campaign ? acquisition : null
}
