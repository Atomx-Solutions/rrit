<script setup lang="ts">
import { APP_LOCALES, TIMEZONE_OPTIONS } from '~~/shared/schemas/workspace'
import { z } from 'zod'
definePageMeta({ layout: 'dashboard', middleware: 'workspace' })
const { data, base, syncing, commit, notify, exportData } = useWorkspace()
const { setLocale, t } = useI18n()
useSeoMeta({ title: () => `${t('settings.title')} · Framic` })
const route = useRoute()
const tabNames = ['profile', 'preferences', 'security', 'organization']
const tab = computed({
  get: () =>
    typeof route.query.tab === 'string' && tabNames.includes(route.query.tab)
      ? route.query.tab
      : 'profile',
  set: (value: string) => {
    void navigateTo(
      { path: route.path, query: { ...route.query, tab: value === 'profile' ? undefined : value } },
      { replace: true },
    )
  },
})
const initialPreferences: {
  name: string
  email: string
  timezone: string
  locale: AppLocale
  currency: 'EUR' | 'CHF'
} = {
  // The workspace schema already reads the former 'de-DE' locale as 'de-CH',
  // so the stored language and time zone are shown exactly as saved.
  ...data.value.preferences,
}
const { form, clear, recovered, localError } = useDraft(`${base.value}:preferences`, initialPreferences)
watch(
  () => form.locale,
  (value) => {
    if (value) setLocale(value, { chosen: true })
  },
)
const baseline = ref(JSON.stringify(form))
const dirty = computed(() => JSON.stringify(form) !== baseline.value)
const saved = ref(false)
const formError = ref('')
const { onFormError, watchError } = useFormFeedback()
watchError(formError)
watchError(localError, 'warning')
const leaveOpen = ref(false)
let resolveLeave: ((allow: boolean) => void) | undefined
const schema = z.object({
  name: z.string().trim().min(2, t('settings.nameRequired')).max(100),
  email: z.email(t('settings.emailInvalid')),
  timezone: z.string().refine((value) => {
    try {
      new Intl.DateTimeFormat('sq', { timeZone: value })
      return true
    } catch {
      return false
    }
  }, t('settings.timezoneInvalid')),
  locale: z.enum(APP_LOCALES),
  currency: z.enum(['CHF', 'EUR']),
})
async function save() {
  formError.value = ''
  const snapshot = { ...form }
  if (await commit((d) => (d.preferences = snapshot))) {
    notify(t('common.saved'))
    baseline.value = JSON.stringify(snapshot)
    saved.value = true
    formError.value = ''
    clear()
  } else {
    formError.value = t('settings.saveError')
  }
}
onBeforeRouteLeave(() => {
  if (!dirty.value || syncing.value) return true
  leaveOpen.value = true
  return new Promise<boolean>((resolve) => {
    resolveLeave = resolve
  })
})
function finishLeave(allow: boolean) {
  const resolve = resolveLeave
  resolveLeave = undefined
  leaveOpen.value = false
  resolve?.(allow)
}
function handleLeaveOpen(open: boolean) {
  if (!open && resolveLeave) finishLeave(false)
  else leaveOpen.value = open
}
function discardAndLeave() {
  finishLeave(true)
}
async function saveAndLeave() {
  await save()
  if (!dirty.value) finishLeave(true)
}
// Two letters read as a person; a lone first letter looked like a typo.
const initials = computed(() =>
  form.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join(''),
)
</script>
<template>
  <DashboardPage
    :title="t('settings.title')"
    :description="t('settings.description')"
    :toolbar-border="false"
  >
    <template #toolbar>
      <UTabs
        v-model="tab"
        :items="[
          { id: 'profile', label: t('settings.profile'), icon: 'i-lucide-user-round' },
          { id: 'preferences', label: t('settings.preferences'), icon: 'i-lucide-sliders-horizontal' },
          { id: 'security', label: t('settings.security'), icon: 'i-lucide-lock' },
          { id: 'organization', label: t('settings.organization'), icon: 'i-lucide-building-2' },
        ]"
        value-key="id"
        :content="false"
        variant="link"
        class="w-full"
        :ui="{
          // Short names stay visible on a phone too, as on the business page.
          list: 'flex-nowrap gap-0 border-b-0 sm:gap-1 sm:justify-center',
          trigger: 'min-w-0 flex-1 flex-col gap-0.5 justify-center min-h-10 px-1 sm:flex-row sm:gap-1.5 sm:flex-none sm:grow-0 sm:px-3',
          label: 'text-[11px] leading-tight sm:text-sm',
        }"
      />
    </template>
    <UAlert
      v-if="recovered"
      color="neutral"
      variant="outline"
      icon="i-lucide-history"
      :title="t('settings.recoveredTitle')"
      :description="t('settings.recoveredDescription')"
      class="mx-auto w-full max-w-3xl"
    />
    <UCard class="mx-auto w-full max-w-3xl" :ui="{ body: 'p-5 sm:p-7' }"
      ><LazyAccountSecurity v-if="tab === 'security'" /><UForm
        v-else
        :state="form"
        :schema="schema"
        class="space-y-6"
        @submit="save"
        @error="onFormError"
      >
        <template v-if="tab === 'profile'"
          ><div class="actions">
            <UAvatar :text="initials" size="xl" />
            <h2>{{ t('settings.yourProfile') }}</h2>
          </div>
          <UFormField :label="t('settings.fullName')" name="name" class="field" required
            ><UInput
              v-model="form.name"
              class="w-full"
              required
              minlength="2"
              maxlength="100" /></UFormField
          ><UFormField :label="t('settings.email')" name="email" class="field" required
            ><UInput v-model="form.email" class="w-full" type="email" required /><small
              >{{ t('settings.emailDescription') }}</small
            ></UFormField
          ></template
        ><template v-if="tab === 'preferences'"
          ><h2>{{ t('settings.languageRegion') }}</h2>
           <UFormField :label="t('settings.language')" name="locale" class="field" required
            ><USelect
              v-model="form.locale"
              class="w-72 max-w-full"
              :items="[
                { label: t('settings.albanianKosovo'), value: 'sq-XK' },
                { label: t('settings.englishUnitedStates'), value: 'en-US' },
                { label: t('settings.germanSwitzerland'), value: 'de-CH' },
                { label: t('settings.italianSwitzerland'), value: 'it-CH' },
                { label: t('settings.frenchSwitzerland'), value: 'fr-CH' },
                { label: t('settings.turkishTurkey'), value: 'tr-TR' },
              ]"
            /></UFormField
          ><UFormField :label="t('settings.timezone')" name="timezone" class="field"
            ><USelect
              v-model="form.timezone"
              class="w-72 max-w-full"
              :items="TIMEZONE_OPTIONS.map(zone => ({ label: t(zone.labelKey), value: zone.value }))" /></UFormField
          ><UFormField :label="t('settings.currency')" name="currency" class="field" required
            ><USelect
              v-model="form.currency"
              class="w-72 max-w-full"
              :items="[
                { label: t('settings.currencyChf'), value: 'CHF' },
                { label: t('settings.currencyEuro'), value: 'EUR' },
              ]"
            /></UFormField
          ></template
        ><template v-if="tab === 'organization'"
          ><h2>{{ t('settings.workspaceManagement') }}</h2>
          <div class="divide-y divide-default overflow-hidden rounded-lg border border-default">
            <UButton
              v-for="link in [
                { to: `${base}/brand`, icon: 'i-lucide-store', label: t('settings.businessIdentity') },
                { to: `${base}/billing`, icon: 'i-lucide-credit-card', label: t('settings.planBilling') },
              ]"
              :key="link.to"
              :to="link.to"
              color="neutral"
              variant="ghost"
              size="lg"
              :icon="link.icon"
              trailing-icon="i-lucide-chevron-right"
              class="w-full rounded-none px-4 py-3 hover:bg-elevated/60 hover:text-primary"
              :ui="{ trailingIcon: 'ms-auto text-muted transition-transform group-hover:translate-x-0.5' }"
              >{{ link.label }}</UButton
            >
          </div>
          <USeparator class="divider" />
          <h3>{{ t('settings.workCopy') }}</h3>
          <p class="text-sm text-muted">
            {{ t('settings.workCopyDescription') }}
          </p>
          <UButton icon="i-lucide-download" variant="outline" @click="exportData"
            >{{ t('settings.exportData') }}</UButton
          >
        </template>
        <div
          v-if="['profile', 'preferences'].includes(tab)"
          class="flex flex-wrap items-center gap-4 border-t border-default pt-5"
        >
          <UButton
            variant="outline"
            type="submit"
            :loading="syncing"
            icon="i-lucide-save"
            style="align-self: flex-start"
            >{{ t('settings.saveChanges') }}</UButton
          ><span role="status" class="text-xs text-muted">{{
            dirty
              ? t('settings.unsavedChanges')
              : saved
                ? t('common.saved')
                : ''

          }}</span>
        </div>
      </UForm></UCard
    >
    <UnsavedChangesModal
      v-if="leaveOpen"
      :open="leaveOpen"
      :saving="syncing"
      @update:open="handleLeaveOpen"
      @save="saveAndLeave"
      @discard="discardAndLeave"
    />
  </DashboardPage>
</template>

