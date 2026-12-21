import { z } from 'zod'
import { appLocaleSchema } from '../../../shared/schemas/workspace'
import {
  normalizeWebsiteUrl,
  readWebsite,
  returnWebsiteImport,
  takeWebsiteImport,
  understandWebsite,
  WebsiteImportError,
  withWebsiteImportSlot,
} from '../../utils/website-import'

const input = z.object({ url: z.string().trim().min(3).max(2048), locale: appLocaleSchema })

// Fills the sign-up brief from the business's own website. Nothing is saved:
// the fields come back for the person to check and correct. It runs before
// the business and its credits exist, so it is free and limited per person.
export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const user = await requireUser(event)
  const parsed = input.safeParse(await boundedBody(event, 4096))
  const url = parsed.success ? normalizeWebsiteUrl(parsed.data.url) : null
  if (!parsed.success || !url)
    throw createError({ statusCode: 422, message: 'server.WEBSITE_URL_INVALID' })
  const remaining = await withUserTransaction(user.id, (client) => takeWebsiteImport(client, user.id))
  if (remaining === null)
    throw createError({ statusCode: 429, message: 'server.WEBSITE_IMPORTS_USED' })
  try {
    const { output } = await withWebsiteImportSlot(async () =>
      understandWebsite(await readWebsite(url), parsed.data.locale),
    )
    return { ...output, remaining }
  } catch (error) {
    // A site that could not be read or understood does not use the reading up.
    await withUserTransaction(user.id, (client) => returnWebsiteImport(client, user.id)).catch(() => {})
    if (error instanceof WebsiteImportError)
      throw createError({
        statusCode: error.code === 'WEBSITE_IMPORT_BUSY' ? 503 : 422,
        message: `server.${error.code}`,
      })
    if (error instanceof Error) console.warn('A website import failed', { error: error.message })
    throw createError({ statusCode: 502, message: 'server.AI_RESPONSE_INCOMPLETE' })
  }
})
