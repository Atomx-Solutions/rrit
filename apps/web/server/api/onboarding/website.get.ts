import { remainingWebsiteImports } from '../../utils/website-import'

// How many website readings the person has left during sign-up.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  return {
    remaining: await withUserTransaction(user.id, (client) => remainingWebsiteImports(client, user.id)),
  }
})
