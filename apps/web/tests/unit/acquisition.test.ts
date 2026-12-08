import { describe, expect, it } from 'vitest'
import { parseAcquisition } from '../../shared/utils/acquisition'

describe('acquisition cookie', () => {
  it('keeps the ad source and campaign of the first visit', () => {
    expect(parseAcquisition(JSON.stringify({ source: 'facebook', medium: 'cpc', campaign: 'launch', landingPath: '/' })))
      .toEqual({ source: 'facebook', medium: 'cpc', campaign: 'launch', landingPath: '/' })
  })

  it('ignores a cookie without a source or campaign, or one that is not JSON', () => {
    expect(parseAcquisition(JSON.stringify({ medium: 'cpc' }))).toBeNull()
    expect(parseAcquisition('{broken')).toBeNull()
    expect(parseAcquisition(undefined)).toBeNull()
  })

  it('bounds every field to what the database accepts', () => {
    const parsed = parseAcquisition({ source: 'x'.repeat(500), campaign: 'c'.repeat(500) })
    expect(parsed?.source).toHaveLength(100)
    expect(parsed?.campaign).toHaveLength(150)
  })
})
