<script setup lang="ts">
import { z } from 'zod'
import { authClient } from '~/utils/auth-client'
import { safeRedirect } from '~~/shared/utils/format'
import { hasPasswordSymbol, PASSWORD_MIN_LENGTH } from '~/utils/password-policy'
import { workspaceHomeDestination } from '~/utils/workspace-home'
import { readPendingPurchase } from '~/utils/pending-purchase'
import { isPersonName, keepPersonNameCharacters } from '~~/shared/schemas/person-name'

const props = defineProps<{
  mode: 'login' | 'signup' | 'forgot' | 'reset' | 'verify' | 'callback'
}>()
const route = useRoute()
const { t } = useI18n()
const { data: capabilities } = await useFetch('/api/capabilities')
const pendingEmail = useState('pending-verification-email', () => '')
const state = reactive({ name: '', email: pendingEmail.value, password: '', confirm: '' })
// Digits and symbols are taken out of the field itself, as they are typed, and
// the field says why they did not appear (the same rule as the package form).
const nameRefused = ref(false)
function keepNameLetters(event: Event) {
  const input = event.target as HTMLInputElement
  const letters = keepPersonNameCharacters(input.value)
  nameRefused.value = letters !== input.value
  if (!nameRefused.value) return
  input.value = letters
  state.name = letters
}
const schema = z
  .object({
    name:
      props.mode === 'signup'
        ? z.string().trim().min(2, t('auth.validationName')).max(100)
          .refine(isPersonName, t('request.nameInvalid'))
        : z.string(),
    email: props.mode === 'reset' ? z.string() : z.email(t('auth.validationEmail')),
    password: ['login', 'signup', 'reset'].includes(props.mode)
      ? z
          .string()
          .min(props.mode === 'login' ? 1 : PASSWORD_MIN_LENGTH, t('auth.validationPassword'))
          .max(128)
          .refine(
            (value) => props.mode === 'login' || hasPasswordSymbol(value),
            t('auth.validationPasswordSymbol'),
          )
      : z.string(),
    confirm: z.string(),
  })
  .refine((s) => props.mode !== 'reset' || s.password === s.confirm, {
    message: t('auth.validationPasswordMatch'),
    path: ['confirm'],
  })
// Conversion events: names only, never what was typed.
const conversion = useConversion()
let signupStarted = false
function markSignupStarted() {
  if (props.mode !== 'signup' || signupStarted) return
  signupStarted = true
  conversion.track('signup_started')
}
const busy = ref(false)
const googleBusy = ref(false)
const error = ref('')
const success = ref('')
const showPassword = ref(false)
const hydrated = ref(false)
const { onFormError, showError, showSuccess, watchError } = useFormFeedback()
watchError(error)
// Sent here because the organization was closed while signed in: end the
// session and say why.
if (import.meta.client && props.mode === 'login' && useRoute().query.closed === '1') {
  onMounted(() => {
    void authClient.signOut().catch(() => {})
    showError(t('server.ORGANIZATION_CLOSED'), 'warning', t('auth.organizationClosedTitle'))
  })
}
watch(
  () => route.query.error,
  (value) => {
    if (value) showError(t('auth.connectionUnavailableDescription'), 'warning')
  },
  { immediate: true },
)
const available = computed(() => {
  if (props.mode === 'signup') return capabilities.value?.registration
  if (props.mode === 'forgot' || props.mode === 'verify')
    return capabilities.value?.passwordRecovery
  if (props.mode === 'callback') return true
  return capabilities.value?.authentication
})
// The recovery link signs the person in for this one step: Supabase sends a
// one-time code that must become a session before the password can change.
const recoverySession = ref(false)
async function openRecoverySession() {
  const result = await authClient.handleCallback()
  recoverySession.value = !!result.data.session
  if (result.error) error.value = errorText(result.error)
  else if (!recoverySession.value) error.value = t('auth.confirmPasswordLinkError')
  return recoverySession.value
}
onMounted(async () => {
  hydrated.value = true
  if (props.mode === 'reset') {
    await openRecoverySession()
    return
  }
  if (props.mode !== 'callback') return
  // An email link waits for a click: mail scanners open links on their own
  // and would spend the one-time token before the person gets there.
  if (route.query.token_hash) {
    needsEmailConfirm.value = true
    return
  }
  await finishCallback()
})
const needsEmailConfirm = ref(false)
async function confirmEmail() {
  if (busy.value) return
  needsEmailConfirm.value = false
  await finishCallback()
}
async function finishCallback() {
  busy.value = true
  try {
    const result = await authClient.handleCallback()
    if (result.error) error.value = errorText(result.error)
    else if (!result.data.session)
      error.value = t('auth.callbackIncompleteError')
    // Google creates the account without the sign-up form, so the terms are
    // accepted here before the person goes any further.
    else if (!result.data.session.user.user_metadata?.terms_accepted_at) needsConsent.value = true
    else {
      // An account that already accepted the terms existed before: a sign-in.
      await conversion.finishGoogle('login_completed')
      await navigateTo(safeRedirect(route.query.next, '/onboarding'), { replace: true })
    }
    if (error.value) await finishFailedGoogle()
  } catch (caught) {
    await finishFailedGoogle()
    error.value = errorText({ message: caught instanceof Error ? caught.message : '' })
  } finally {
    busy.value = false
  }
}
const needsConsent = ref(false)
const consentGiven = ref(false)
async function acceptConsent() {
  if (!consentGiven.value || busy.value) return
  busy.value = true
  try {
    const result = await authClient.acceptTerms()
    if (result.error) error.value = errorText(result.error)
    else {
      // A Google identity seen for the first time: the account was just created.
      await conversion.finishGoogle('signup_completed')
      await navigateTo(safeRedirect(route.query.next, '/onboarding'), { replace: true })
    }
  } finally {
    busy.value = false
  }
}
// A Google sign-up that did not end in an account counts as failed.
async function finishFailedGoogle() {
  if (conversion.googlePending() === 'signup') await conversion.finishGoogle('signup_failed')
  else conversion.forgetGoogle()
}
async function declineConsent() {
  conversion.forgetGoogle()
  await authClient.signOut()
  await navigateTo('/login', { replace: true })
}
// Whether an address has an account here. Unknown (null) when the lookup is
// refused or fails, in which case the form keeps its usual behaviour.
async function emailRegistered(email: string) {
  try {
    const result = await $fetch<{ registered: boolean }>('/api/auth/email-status', {
      method: 'POST',
      body: { email },
    })
    return result.registered
  } catch {
    return null
  }
}
function isInvalidCredentials(problem: { code?: string; message?: string }) {
  const code = problem.code?.toLowerCase() || ''
  const message = problem.message?.toLowerCase() || ''
  return code === 'invalid_credentials' || code === 'invalid_login_credentials'
    || message.includes('invalid login credentials') || message.includes('invalid credentials')
}
function errorText(problem: {
  code?: string | undefined
  status?: number | undefined
  message?: string | undefined
}) {
  const normalizedCode = problem.code?.toLowerCase() || ''
  const normalizedMessage = problem.message?.toLowerCase() || ''
  if (normalizedMessage === 'supabase_not_configured') return t('auth.supabaseNotConfigured')
  if (
    problem.status === 429 ||
    normalizedCode.includes('rate_limit') ||
    normalizedCode.includes('too_many_requests') ||
    normalizedCode.includes('over_email_send_rate_limit')
  ) {
    return t('auth.rateLimitError')
  }
  if (
    normalizedCode.includes('email_not_confirmed') ||
    normalizedCode.includes('email_not_verified') ||
    normalizedCode.includes('user_not_confirmed') ||
    normalizedMessage.includes('email not confirmed') ||
    normalizedMessage.includes('email is not confirmed') ||
    normalizedMessage.includes('confirm your email') ||
    normalizedMessage.includes('verify your email')
  ) {
    return t('auth.emailNotConfirmedError')
  }
  if (
    normalizedCode === 'invalid_credentials' ||
    normalizedCode === 'invalid_login_credentials' ||
    normalizedMessage.includes('invalid login credentials') ||
    normalizedMessage.includes('invalid credentials')
  ) {
    return t('auth.invalidCredentialsError')
  }
  const messages: Record<string, string> = {
    invalid_email: t('auth.invalidEmailError'),
    email_address_invalid: t('auth.invalidEmailError'),
    invalid_email_or_password: t('auth.invalidCredentialsError'),
    email_not_verified: t('auth.emailNotVerifiedError'),
    invalid_token: t('auth.invalidTokenError'),
    token_expired: t('auth.tokenExpiredError'),
    otp_expired: t('auth.otpExpiredError'),
    pkce_code_verifier_not_found: t('auth.pkceError'),
    user_already_exists: t('auth.accountExistsError'),
    user_already_exists_use_another_email: t('auth.accountExistsOtherEmailError'),
    password_too_short: t('auth.passwordTooShortError'),
    weak_password: t('auth.weakPasswordError'),
    // Supabase refuses a reset to the password the account already has.
    same_password: t('auth.samePasswordError'),
    user_banned: t('auth.userBannedError'),
  }
  if (
    normalizedMessage.includes('invalid email') ||
    normalizedMessage.includes('email address is invalid')
  )
    return messages.invalid_email ?? t('auth.invalidEmailError')
  if (normalizedMessage.includes('already registered'))
    return messages.user_already_exists ?? t('auth.accountExistsError')
  if (normalizedMessage.includes('different from the old password'))
    return messages.same_password ?? t('auth.samePasswordError')
  if (normalizedMessage.includes('password') && normalizedMessage.includes('weak'))
    return messages.weak_password ?? t('auth.weakPasswordError')
  if (normalizedMessage.includes('fetch') || normalizedMessage.includes('network'))
    return t('auth.networkError')
  return messages[normalizedCode] || t('auth.genericError')
}
async function submit() {
  if (busy.value) return
  error.value = ''
  success.value = ''
  if (!available.value) {
    error.value =
      props.mode === 'signup'
        ? t('auth.signupUnavailableError')
        : props.mode === 'forgot' || props.mode === 'verify'
          ? t('auth.emailUnavailableError')
          : t('auth.loginUnavailableError')
    return
  }
  busy.value = true
  try {
    if (props.mode === 'signup') {
      const result = await authClient.signUp.email({
        name: state.name.trim(),
        email: state.email.trim(),
        password: state.password,
        callbackURL: '/auth/callback?next=/onboarding',
      })
      if (result.error) {
        conversion.track('signup_failed')
        error.value = errorText(result.error)
      } else {
        const sent = conversion.beforeLeaving('signup_completed')
        const verificationRequired =
          capabilities.value?.emailVerificationRequired === true || !result.data.session
        pendingEmail.value = verificationRequired ? state.email.trim() : ''
        state.password = ''
        clearNuxtData('account-sessions')
        await sent
        await navigateTo(verificationRequired ? '/verify-email' : '/onboarding')
      }
    } else if (props.mode === 'login') {
      const result = await authClient.signIn.email({
        email: state.email.trim(),
        password: state.password,
      })
      // A wrong password and an unknown address look the same to Supabase;
      // tell the person which one it is so they know whether to sign up.
      if (result.error)
        error.value = isInvalidCredentials(result.error)
          && (await emailRegistered(state.email.trim())) === false
          ? t('auth.noAccountError')
          : errorText(result.error)
      else {
        const sent = conversion.beforeLeaving('login_completed')
        state.password = ''
        const workspace = useWorkspace()
        await workspace.initLive()
        const destination = workspaceHomeDestination({
          base: workspace.base.value,
          hasContext: Boolean(workspace.context.value),
          onboarding: workspace.data.value.onboarding,
          onboardingSkipped: workspace.data.value.onboardingSkipped,
          pendingPurchase: readPendingPurchase() !== null,
        })
        if (workspace.context.value && destination === `${workspace.base.value}/overview`)
          useState<string | null>('workspace-home-redirect', () => null).value = destination
        await sent
        await navigateTo(destination)
      }
    } else if (props.mode === 'forgot') {
      // No account means no email would ever arrive; say so instead.
      if ((await emailRegistered(state.email.trim())) === false) {
        error.value = t('auth.noAccountError')
        return
      }
      const result = await authClient.requestPasswordReset({
        email: state.email.trim(),
        redirectTo: '/reset-password',
      })
      if (result.error) error.value = errorText(result.error)
      else {
        success.value = t('auth.recoveryRequested')
        showSuccess(success.value)
      }
    } else if (props.mode === 'verify') {
      const result = await authClient.sendVerificationEmail({
        email: state.email.trim(),
        callbackURL: '/auth/callback?next=/onboarding',
      })
      if (result.error) error.value = errorText(result.error)
      else {
        success.value = t('auth.verificationRequested')
        showSuccess(success.value)
      }
    } else if (props.mode === 'reset') {
      if (!recoverySession.value && !(await openRecoverySession())) return
      const result = await authClient.resetPassword({ newPassword: state.password })
      if (result.error) error.value = errorText(result.error)
      else {
        state.password = ''
        state.confirm = ''
        success.value = t('auth.passwordChanged')
        showSuccess(success.value)
      }
    }
  } catch (caught) {
    // The password was right but the organization was closed: say that, and
    // leave no half-open session behind.
    if (props.mode === 'signup') conversion.track('signup_failed')
    const body = (caught as { data?: { message?: string; data?: { code?: string } } }).data
    if (body?.data?.code === 'ORGANIZATION_CLOSED' || body?.message === 'server.ORGANIZATION_CLOSED') {
      await authClient.signOut().catch(() => {})
      showError(t('server.ORGANIZATION_CLOSED'), 'warning', t('auth.organizationClosedTitle'))
    } else error.value = errorText({ message: caught instanceof Error ? caught.message : '' })
  } finally {
    busy.value = false
  }
}

async function continueWithGoogle() {
  if (busy.value || googleBusy.value || !available.value) return
  error.value = ''
  markSignupStarted()
  googleBusy.value = true
  // Counted on the callback, where the result is known.
  conversion.rememberGoogle(props.mode === 'signup' ? 'signup' : 'login')
  try {
    const result = await authClient.signIn.google({
      // Supabase creates a new account for a first-time Google identity. Existing
      // identities sign in, so the same provider flow serves both screens.
      callbackURL: `/auth/callback?next=${props.mode === 'signup' ? '/onboarding' : '/app'}`,
    })
    if (result.error) {
      conversion.forgetGoogle()
      if (props.mode === 'signup') conversion.track('signup_failed')
      error.value = errorText(result.error)
    }
  } catch (caught) {
    conversion.forgetGoogle()
    if (props.mode === 'signup') conversion.track('signup_failed')
    error.value = errorText({ message: caught instanceof Error ? caught.message : '' })
  } finally {
    googleBusy.value = false
  }
}
</script>
<template>
  <h1>{{ t(`auth.title.${mode}`) }}</h1>
  <!-- Sign-in and sign-up speak for themselves; the other screens explain a step. -->
  <p v-if="mode !== 'login' && mode !== 'signup'">{{ t(`auth.description.${mode}`) }}</p>
  <UForm
    v-if="mode !== 'callback' && !(mode === 'reset' && success)"
    :schema="schema"
    :state="state"
    class="space-y-5"
    @submit="submit"
    @error="onFormError"
    @focusin="markSignupStarted"
  >
    <UFormField
      v-if="mode === 'signup'"
      :label="t('settings.fullName')"
      name="name"
      :error="nameRefused ? t('request.nameInvalid') : undefined"
      required
      ><UInput
        v-model="state.name"
        :disabled="!hydrated || busy"
        autocomplete="name"
        class="w-full"
        :placeholder="t('auth.namePlaceholder')"
        maxlength="100"
        @input="keepNameLetters"
    /></UFormField>
    <UFormField v-if="mode !== 'reset'" :label="t('common.email')" name="email" required
      ><UInput
        v-model="state.email"
        :disabled="!hydrated || busy"
        type="email"
        autocomplete="email"
        class="w-full"
        :placeholder="t('auth.emailPlaceholder')"
    /></UFormField>
    <UFormField
      v-if="['login', 'signup', 'reset'].includes(mode)"
      :label="t('legacy.password')"
      name="password"
      :description="
        mode === 'signup' || mode === 'reset'
          ? t('auth.passwordHint')
          : undefined
      "
      required
    >
      <UInput
        v-model="state.password"
        :disabled="!hydrated || busy"
        :type="showPassword ? 'text' : 'password'"
        :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
        class="w-full"
        :ui="{ trailing: 'pe-1' }"
        maxlength="128"
      >
        <template #trailing
          ><UButton
            color="neutral"
            variant="ghost"
            size="sm"
            :icon="showPassword ? 'i-lucide-eye-off' : 'i-lucide-eye'"
            :aria-label="showPassword ? t('auth.hidePassword') : t('auth.showPassword')"
            @click="showPassword = !showPassword"
        /></template>
      </UInput>
    </UFormField>
    <UFormField v-if="mode === 'reset'" :label="t('auth.confirmPassword')" name="confirm" required
      ><UInput
        v-model="state.confirm"
        :disabled="busy"
        type="password"
        autocomplete="new-password"
        class="w-full"
    /></UFormField>
    <div v-if="mode === 'login'" class="flex justify-end">
      <ULink to="/forgot-password" class="text-primary text-sm">{{ t('auth.forgotPasswordLink') }}</ULink>
    </div>
    <p v-if="mode === 'signup'" class="text-xs text-muted leading-relaxed">
      {{ t('auth.beforeSignup') }}
      <ULink to="/terms" target="_blank" class="text-primary underline underline-offset-2"
        >{{ t('auth.terms') }}</ULink
      >
      {{ t('auth.and') }}
      <ULink to="/privacy" target="_blank" class="text-primary underline underline-offset-2"
        >{{ t('auth.privacy') }}</ULink
      >.
    </p>
    <UButton
      :disabled="!hydrated"
      type="submit"
      block
      :loading="busy"
      size="lg"
      variant="outline"
      >{{
        mode === 'login'
          ? t('auth.loginButton')
          : mode === 'signup'
            ? t('auth.signupButton')
            : mode === 'forgot'
              ? t('auth.forgotButton')
              : mode === 'verify'
                ? t('auth.resendButton')
                : t('auth.savePasswordButton')
      }}</UButton
    >
    <div v-if="['login', 'signup'].includes(mode)" class="flex items-center gap-3">
      <div class="h-px flex-1 bg-default" />
      <span class="text-xs text-muted">{{ t('auth.or') }}</span>
      <div class="h-px flex-1 bg-default" />
    </div>
    <UButton
      v-if="['login', 'signup'].includes(mode)"
      type="button"
      :disabled="!hydrated || !available || busy"
      :loading="googleBusy"
      block
      size="lg"
      color="neutral"
      variant="outline"
      @click="continueWithGoogle"
    >
      <svg
        class="size-5 shrink-0"
        viewBox="0 0 48 48"
        aria-hidden="true"
        focusable="false"
      >
        <path
          fill="#EA4335"
          d="M24 9.5c3.54 0 6.72 1.22 9.22 3.62l6.86-6.86C35.92 2.36 30.43 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.99 6.2C12.43 13.72 17.75 9.5 24 9.5z"
        />
        <path
          fill="#4285F4"
          d="M46.98 24.55c0-1.57-.14-3.09-.4-4.55H24v8.6h12.91c-.56 2.96-2.22 5.47-4.74 7.15l7.68 5.96C44.33 37.58 46.98 31.57 46.98 24.55z"
        />
        <path
          fill="#FBBC05"
          d="M10.55 28.58A14.5 14.5 0 0 1 9.75 24c0-1.59.27-3.13.8-4.58l-7.99-6.2A24 24 0 0 0 0 24c0 3.87.93 7.53 2.56 10.78l7.99-6.2z"
        />
        <path
          fill="#34A853"
          d="M24 48c6.48 0 11.92-2.13 15.89-5.8l-7.68-5.96c-2.13 1.43-4.86 2.27-8.21 2.27-6.25 0-11.57-4.22-13.45-9.93l-7.99 6.2C6.51 42.62 14.62 48 24 48z"
        />
      </svg>
      {{ t('auth.continueWithGoogle') }}
    </UButton>
  </UForm>
  <div v-if="mode === 'callback' && needsEmailConfirm && !error" class="flex flex-col gap-4">
    <h2 class="text-lg font-semibold">{{ t('auth.confirmEmailTitle') }}</h2>
    <p class="text-sm text-muted">{{ t('auth.confirmEmailDescription') }}</p>
    <UButton block :loading="busy" :label="t('auth.confirmEmailAction')" @click="confirmEmail" />
  </div>
  <div v-if="mode === 'callback' && needsConsent && !error" class="flex flex-col gap-4">
    <h2 class="text-lg font-semibold">{{ t('auth.consentTitle') }}</h2>
    <p class="text-sm text-muted">{{ t('auth.consentDescription') }}</p>
    <UCheckbox v-model="consentGiven" :disabled="busy">
      <template #label>
        {{ t('auth.consentAccept') }}
        <ULink to="/terms" target="_blank" class="text-primary underline underline-offset-2">{{ t('auth.terms') }}</ULink>
        {{ t('auth.and') }}
        <ULink to="/privacy" target="_blank" class="text-primary underline underline-offset-2">{{ t('auth.privacy') }}</ULink>.
      </template>
    </UCheckbox>
    <UButton block :loading="busy" :disabled="!consentGiven" :label="t('auth.consentContinue')" @click="acceptConsent" />
    <UButton block variant="ghost" color="neutral" :disabled="busy" :label="t('auth.consentDecline')" @click="declineConsent" />
  </div>
  <UButton
    v-if="(mode === 'reset' && success) || (mode === 'callback' && error)"
    to="/login"
    block
    variant="outline"
    >{{ t('auth.continueLogin') }}</UButton
  >
  <p v-if="mode === 'signup' && capabilities?.trialHours" class="text-center text-sm text-muted mt-5">
    {{ t('auth.trialDescription') }}
  </p>
  <p class="text-center text-sm text-muted mt-6">
    <template v-if="mode === 'login'"
      >{{ t('auth.newHere') }}<ULink to="/signup" class="text-primary">{{ t('auth.startBusiness') }}</ULink></template
    ><template v-else
      >{{ t('auth.haveAccount') }}<ULink to="/login" class="text-primary">{{ t('auth.backToLogin') }}</ULink></template
    >
  </p>
</template>
