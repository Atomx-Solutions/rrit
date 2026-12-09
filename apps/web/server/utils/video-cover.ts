import sharp from 'sharp'
import type { PublishingChannel } from '../../shared/schemas/channel-format'
import type { Creative, VisualRoute } from '../../shared/schemas/monthly-plan'
import type { AppLocaleValue } from '../../shared/schemas/workspace'
import { monthlyImagePrompt } from './monthly-ai'
import { requestOutpaint } from './photo-fit'
import { normalizeGeneratedCreative } from './image-processing'

/**
 * The designed opening of a video: its photograph turned into a finished,
 * one-off post by the same brief as a still post, so every video carries its
 * own design instead of the same text overlay. The motion starts from the
 * same photograph, so the cover dissolves into it. A cover that cannot be made
 * returns null and the video keeps the application's text overlay.
 */
export async function designVideoCover(input: {
  photograph: Buffer
  channel: PublishingChannel
  language?: AppLocaleValue
  brand: { name: string; industry: string; audience: string; color?: string }
  creative: Creative
  post: {
    title: string
    hook: string
    intent?: string
    purpose?: string
    assetDirection?: string
    visualLayout?: string
    visualRoute?: VisualRoute
  }
  guardrails?: string[]
  logo?: Buffer
}, dependencies: { paint?: typeof requestOutpaint } = {}) {
  const paint = dependencies.paint || requestOutpaint
  const prompt = monthlyImagePrompt({
    brand: input.brand,
    creative: input.creative,
    language: input.language,
    logoAvailable: Boolean(input.logo),
    guardrails: input.guardrails,
    slot: {
      channel: input.channel as 'Instagram' | 'Facebook' | 'TikTok',
      deliverable: 'video',
      topic: input.post.title,
      intent: input.post.intent || '',
      hook: input.post.hook,
      purpose: input.post.purpose || '',
      assetDirection: input.post.assetDirection || '',
      visualLayout: input.post.visualLayout || input.creative.layout,
      visualRoute: input.post.visualRoute,
      algorithmGoal: '',
    },
  })
  try {
    const painted = await paint(input.photograph, prompt, input.channel)
    const bytes = await normalizeGeneratedCreative(painted.bytes, input.channel, input.logo, input.creative.logoZone)
    return { bytes: await sharp(bytes).jpeg({ quality: 92 }).toBuffer(), costUsd: painted.costUsd ?? 0 }
  } catch (error) {
    console.warn('The video cover could not be designed; the text overlay is used instead', { error: error instanceof Error ? error.message : 'unknown' })
    return null
  }
}
