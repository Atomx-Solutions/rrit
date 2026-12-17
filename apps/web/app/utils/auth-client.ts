import { createBrowserClient } from '@supabase/ssr'
import type { AuthError, EmailOtpType, Session } from '@supabase/supabase-js'
import { ADMIN_AUTH_STORAGE_KEY, type AuthScope } from '~~/shared/utils/auth-scope'

const clients = new Map<AuthScope, ReturnType<typeof createBrowserClient>>()

function supabase(scope: AuthScope) {
  const cached = clients.get(scope)
  if (cached) return cached
  const config = useRuntimeConfig()
  if (!config.public.supabaseUrl || !config.public.supabaseKey)
    throw new Error('SUPABASE_NOT_CONFIGURED')
  const client = createBrowserClient(config.public.supabaseUrl, config.public.supabaseKey, {
    // The library's own singleton is global and would hand both scopes the same
    // client; the cache above keeps one client per scope instead.
    isSingleton: false,
    // A cookie name of its own is what keeps the admin session from replacing
    // the customer one (and the reverse) in a browser signed in to both.
    ...(scope === 'admin' ? { cookieOptions: { name: ADMIN_AUTH_STORAGE_KEY } } : null),
    auth: {
      autoRefreshToken: true,
      // Only the customer app has email link and password reset callbacks; the
      // admin console must not consume a URL meant for the customer session.
      detectSessionInUrl: scope === 'customer',
      persistSession: true,
    },
  })
  clients.set(scope, client)
  return client
}

function callbackUrl(path?: string) {
  return path ? new URL(path, window.location.origin).toString() : undefined
}

function errorResult(error: AuthError | null) {
  return {
    error: error ? { message: error.message, code: error.code, status: error.status } : null,
  }
}

function createAuthClient(scope: AuthScope) {
  const auth = () => supabase(scope).auth

  return {
    signUp: {
      async email(input: { name: string; email: string; password: string; callbackURL?: string }) {
        const result = await auth().signUp({
          email: input.email,
          password: input.password,
          options: {
            // Submitting the sign-up form, which shows the terms, is the consent.
            data: { name: input.name, terms_accepted_at: new Date().toISOString() },
            emailRedirectTo: callbackUrl(input.callbackURL),
          },
        })
        return { data: result.data, ...errorResult(result.error) }
      },
    },
    signIn: {
      async email(input: { email: string; password: string }) {
        const result = await auth().signInWithPassword(input)
        return { data: result.data, ...errorResult(result.error) }
      },
      async google(input: { callbackURL: string }) {
        const result = await auth().signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: callbackUrl(input.callbackURL),
            // Google skips its account chooser and permission screen when it
            // can; asking for both lets the person pick the account and see
            // what Framic receives every time.
            queryParams: { prompt: 'select_account consent' },
          },
        })
        return { data: result.data, ...errorResult(result.error) }
      },
      // The admin console's only sign-in: the company Microsoft (Entra ID)
      // account, which brings Microsoft's own second factor.
      async microsoft(input: { callbackURL: string }) {
        const result = await auth().signInWithOAuth({
          provider: 'azure',
          options: {
            redirectTo: callbackUrl(input.callbackURL),
            scopes: 'email',
            queryParams: { prompt: 'select_account' },
          },
        })
        return { data: result.data, ...errorResult(result.error) }
      },
    },
    /**
     * Turns the one-time code an OAuth provider returned into a session. The
     * admin console does not read sessions from URLs on its own (see
     * detectSessionInUrl), so its sign-in callback calls this explicitly.
     */
    async exchangeCallbackCode() {
      const url = new URL(window.location.href)
      const callbackError = url.searchParams.get('error_description') || url.searchParams.get('error')
      if (callbackError) return { error: { message: callbackError, code: 'callback_error' } }
      const code = url.searchParams.get('code')
      if (!code) return { error: { message: 'missing code', code: 'callback_error' } }
      const result = await auth().exchangeCodeForSession(code)
      return errorResult(result.error)
    },
    async handleCallback() {
      const url = new URL(window.location.href)
      const callbackError = url.searchParams.get('error_description') || url.searchParams.get('error')
      if (callbackError)
        return {
          data: { session: null },
          error: { message: callbackError, code: 'callback_error' },
        }

      // Email links carry a token hash instead of a PKCE code, so they work in
      // any browser and a mail scanner's GET of the page does not spend them.
      const tokenHash = url.searchParams.get('token_hash')
      const type = url.searchParams.get('type') as EmailOtpType | null
      if (tokenHash && type) {
        const verified = await auth().verifyOtp({ token_hash: tokenHash, type })
        if (verified.error) return { data: { session: null }, ...errorResult(verified.error) }
        return { data: { session: verified.data.session }, error: null }
      }

      const initialized = await auth().initialize()
      if (initialized.error) return { data: { session: null }, ...errorResult(initialized.error) }

      const result = await auth().getSession()
      return { data: result.data, ...errorResult(result.error) }
    },
    /** Whether this browser holds a signed-in session. */
    async hasSession() {
      const result = await auth().getSession()
      return Boolean(result.data.session)
    },
    /** Whether the signed-in person accepted the terms; null without a session. */
    async termsAccepted() {
      const result = await auth().getSession()
      const user = result.data.session?.user
      return user ? Boolean(user.user_metadata?.terms_accepted_at) : null
    },
    /** Records that the signed-in person accepted the terms and privacy policy. */
    async acceptTerms() {
      const result = await auth().updateUser({ data: { terms_accepted_at: new Date().toISOString() } })
      return errorResult(result.error)
    },
    async refreshSession() {
      const result = await auth().refreshSession()
      return { data: result.data, ...errorResult(result.error) }
    },
    async signOut() {
      const result = await auth().signOut()
      return errorResult(result.error)
    },
    async requestPasswordReset(input: { email: string; redirectTo: string }) {
      const result = await auth().resetPasswordForEmail(input.email, {
        redirectTo: callbackUrl(input.redirectTo),
      })
      return errorResult(result.error)
    },
    async sendVerificationEmail(input: { email: string; callbackURL: string }) {
      const result = await auth().resend({
        type: 'signup',
        email: input.email,
        options: { emailRedirectTo: callbackUrl(input.callbackURL) },
      })
      return errorResult(result.error)
    },
    // Runs inside the session the recovery link opened (see handleCallback).
    async resetPassword(input: { newPassword: string }) {
      const result = await auth().updateUser({ password: input.newPassword })
      return errorResult(result.error)
    },
    async listSessions() {
      const result = await auth().getSession()
      const session: Session | null = result.data.session
      return {
        data: session
          ? [
              {
                id: 'current',
                userAgent: '',
                // When this sign-in happened; the account's creation date is only
                // a fallback for a user Supabase has no sign-in time for.
                createdAt: session.user.last_sign_in_at || session.user.created_at,
              },
            ]
          : [],
        ...errorResult(result.error),
      }
    },
    async changePassword(input: {
      currentPassword: string
      newPassword: string
      revokeOtherSessions?: boolean
    }) {
      const session = await auth().getSession()
      const email = session.data.session?.user.email
      if (!email) return { error: { message: 'Sesioni nuk është aktiv.' } }
      const reauthenticated = await auth().signInWithPassword({
        email,
        password: input.currentPassword,
      })
      if (reauthenticated.error) return errorResult(reauthenticated.error)
      const result = await auth().updateUser({ password: input.newPassword })
      if (!result.error && input.revokeOtherSessions)
        await auth().signOut({ scope: 'others' })
      return errorResult(result.error)
    },
    async revokeOtherSessions() {
      const result = await auth().signOut({ scope: 'others' })
      return errorResult(result.error)
    },
  }
}

/** The customer app's session. */
export const authClient = createAuthClient('customer')

/** The admin console's session, kept in a cookie of its own. */
export const adminAuthClient = createAuthClient('admin')

export function authClientFor(scope: AuthScope) {
  return scope === 'admin' ? adminAuthClient : authClient
}
