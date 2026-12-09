import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { designVideoCover } from '../../server/utils/video-cover'

const photo = () => sharp({ create: { width: 600, height: 900, channels: 3, background: '#c08040' } }).jpeg().toBuffer()
const input = async () => ({
  photograph: await photo(),
  channel: 'Instagram' as const,
  brand: { name: 'Ema Beauty', industry: 'Sallon bukurie', audience: 'Gra në Prishtinë' },
  creative: { headline: 'Thonj që flasin', eyebrow: '', cta: '', layout: 'Close detail of the hands.', logoZone: 'auto' as const },
  post: { title: 'Manikyr', hook: 'Thonj që flasin' },
})

describe('video cover', () => {
  it('designs the opening frame with the same brief as a still post', async () => {
    let prompt = ''
    const cover = await designVideoCover(await input(), {
      paint: async (guide, value) => {
        prompt = value
        return { bytes: guide, costUsd: 0.04 }
      },
    })
    expect(prompt).toContain('first frame of a Instagram video')
    expect(prompt).toContain('the headline "Thonj që flasin"')
    expect(prompt).toContain('art director of a top social-media agency')
    expect(cover?.costUsd).toBe(0.04)
    const meta = await sharp(cover!.bytes).metadata()
    expect([meta.width, meta.height]).toEqual([1080, 1350])
  })

  it('returns no cover when painting fails, so the video keeps its overlay', async () => {
    const cover = await designVideoCover(await input(), {
      paint: async () => { throw new Error('outpaint_rejected:500') },
    })
    expect(cover).toBeNull()
  })
})
