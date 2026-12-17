// The country the business registered in, or null while it has none.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return withBusinessTransaction(user.id, async (client, business) => {
    const result = await client.query<{ country_code: string | null }>(
      'SELECT country_code FROM organizations WHERE id=$1',
      [business.id],
    )
    return { countryCode: result.rows[0]?.country_code ?? null }
  })
})
