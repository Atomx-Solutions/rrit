<script setup lang="ts">
import { z } from 'zod'
import { authClient } from '~/utils/auth-client'
import { hasPasswordSymbol, PASSWORD_MIN_LENGTH } from '~/utils/password-policy'
const { t, locale } = useI18n()
// Day-first dates in the viewer's language, as elsewhere in the workspace.
const signedInFormat = computed(
  () =>
    new Intl.DateTimeFormat(
      locale.value === 'sq-XK' ? 'sq-AL' : locale.value === 'en-US' ? 'en-GB' : locale.value,
      { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    ),
)
const toast = useToast()
const busy = ref(false)
const error = ref('')
const { onFormError, watchError } = useFormFeedback()
watchError(error)
const form = reactive({ currentPassword: '', newPassword: '', confirm: '' })
const passwordVisible = reactive({ current: false, next: false, confirm: false })
const schema = z
  .object({
    currentPassword: z.string().min(1, t('security.currentPasswordRequired')),
    newPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, t('security.passwordTooShort'))
      .max(128)
      .refine(hasPasswordSymbol, t('security.passwordSymbolRequired')),
    confirm: z.string(),
  })
  .refine((value) => value.newPassword === value.confirm, {
    message: t('security.passwordMismatch'),
    path: ['confirm'],
  })
const {
  data: sessions,
  refresh,
  status,
} = await useAsyncData('account-sessions', async () => {
  const result = await authClient.listSessions()
  if (result.error) throw new Error(t('security.sessionReadError'))
  return result.data || []
}, { server: false })
const items = computed(() => sessions.value || [])
const { page, pageSize, total, paginated } = usePagination(items, 5)
async function changePassword() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await authClient.changePassword({
      currentPassword: form.currentPassword,
      newPassword: form.newPassword,
      revokeOtherSessions: true,
    })
    if (result.error) error.value = t('security.passwordChangeError')
    else {
      Object.assign(form, { currentPassword: '', newPassword: '', confirm: '' })
      toast.add({ title: t('security.passwordChanged'), color: 'success' })
      await refresh()
    }
  } catch {
    error.value = t('auth.networkError')
  } finally {
    busy.value = false
  }
}
async function revokeOthers() {
  busy.value = true
  try {
    const result = await authClient.revokeOtherSessions()
    if (result.error) error.value = t('security.sessionsRevokeError')
    else {
      await refresh()
      toast.add({ title: t('security.sessionsRevoked'), color: 'success' })
    }
  } catch {
    error.value = t('auth.networkError')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="space-y-6">
    <div>
      <h2 class="text-base font-semibold">{{ t('legacy.accountSecurity') }}</h2>
      <p class="text-sm text-muted mt-2">
        {{ t('legacy.passwordDescription') }}
      </p>
    </div>
    <UForm
      :state="form"
      :schema="schema"
      class="space-y-5"
      @submit="changePassword"
      @error="onFormError"
    >
      <UFormField name="currentPassword" :label="t('security.currentPassword')" required
        ><UInput
          v-model="form.currentPassword"
          :type="passwordVisible.current ? 'text' : 'password'"
          autocomplete="current-password"
          class="w-full"
          :disabled="busy"
          ><template #trailing
            ><UButton
              color="neutral"
              variant="ghost"
              size="xs"
              :icon="passwordVisible.current ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :aria-label="
                passwordVisible.current ? t('auth.hidePassword') : t('auth.showPassword')
              "
              :disabled="busy"
              @click="passwordVisible.current = !passwordVisible.current" /></template></UInput
      ></UFormField>
      <UFormField name="newPassword" :label="t('security.newPassword')" :description="t('auth.passwordHint')" required
        ><UInput
          v-model="form.newPassword"
          :type="passwordVisible.next ? 'text' : 'password'"
          autocomplete="new-password"
          class="w-full"
          :disabled="busy"
          maxlength="128"
          ><template #trailing
            ><UButton
              color="neutral"
              variant="ghost"
              size="xs"
              :icon="passwordVisible.next ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :aria-label="passwordVisible.next ? t('auth.hidePassword') : t('auth.showPassword')"
              :disabled="busy"
              @click="passwordVisible.next = !passwordVisible.next" /></template></UInput
      ></UFormField>
      <UFormField name="confirm" :label="t('security.confirmPassword')" required
        ><UInput
          v-model="form.confirm"
          :type="passwordVisible.confirm ? 'text' : 'password'"
          autocomplete="new-password"
          class="w-full"
          :disabled="busy"
          ><template #trailing
            ><UButton
              color="neutral"
              variant="ghost"
              size="xs"
              :icon="passwordVisible.confirm ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :aria-label="
                passwordVisible.confirm ? t('auth.hidePassword') : t('auth.showPassword')
              "
              :disabled="busy"
              @click="passwordVisible.confirm = !passwordVisible.confirm" /></template></UInput
      ></UFormField>
      <UButton type="submit" variant="outline" :loading="busy" icon="i-lucide-key-round">{{
        t('legacy.changePassword')
      }}</UButton>
    </UForm>
    <USeparator />
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-sm font-semibold">{{ t('security.signedInDevices') }}</h2>
      <UButton variant="outline" color="neutral" :loading="busy" @click="revokeOthers">{{
        t('legacy.signOutOtherSessions')
      }}</UButton>
    </div>
    <USkeleton v-if="status === 'idle' || status === 'pending'" class="h-48 w-full" />
    <UAlert
      v-else-if="status === 'error'"
      color="warning"
      variant="outline"
      :title="t('security.sessionsLoadError')"
      :actions="[{ label: t('common.retry'), onClick: () => refresh() }]"
    />
    <UCard v-else class="min-h-48" :ui="{ body: 'p-0 sm:p-0' }"
      ><ul class="divide-y divide-default">
        <li v-for="session in paginated" :key="session.id" class="p-4 flex gap-3">
          <UIcon name="i-lucide-monitor-smartphone" class="size-5 shrink-0 text-muted mt-0.5" />
          <div class="min-w-0">
            <p class="text-sm break-words line-clamp-2">
              {{ session.userAgent || t('workspace.currentDevice') }}
            </p>
            <p class="text-xs text-muted mt-2">
              {{ t('security.signedInAt') }}:
              {{ signedInFormat.format(new Date(session.createdAt)) }}
            </p>
          </div>
        </li>
      </ul>
      <ListPagination v-if="total > pageSize" v-model:page="page" v-model:page-size="pageSize" :total="total"
    /></UCard>
  </div>
</template>
