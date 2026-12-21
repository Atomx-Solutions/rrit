<script setup lang="ts">
import { isAnalyticsPath } from '~~/shared/utils/analytics-consent'

const { t } = useI18n()
const route = useRoute()
const { askConsent, consent, reopened, grant, deny, reopen, closeSettings } = useAnalyticsConsent()
const bannerOpen = computed(() =>
  askConsent && isAnalyticsPath(route.path) && consent.value === null && !reopened.value)
// Analytics stays off in the settings until the visitor turns it on.
const analytics = ref(false)
watch(reopened, (open) => {
  if (open) analytics.value = consent.value === 'granted'
}, { immediate: true })
function save() {
  if (analytics.value) grant()
  else deny()
}
</script>
<template>
  <section
    v-if="bannerOpen"
    role="region"
    :aria-label="t('cookies.bannerLabel')"
    class="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-xl rounded-xl border border-default bg-default p-4 shadow-lg sm:inset-x-6 sm:bottom-6 sm:p-5"
  >
    <p class="text-sm font-semibold text-highlighted">{{ t('cookies.bannerLabel') }}</p>
    <p class="mt-1 text-sm text-muted">
      {{ t('cookies.bannerDescription') }}
      <ULink to="/privacy#cookies" class="text-primary underline-offset-2 hover:underline">{{ t('cookies.learnMore') }}</ULink>
    </p>
    <!-- Both choices are the same size and equally easy to reach. -->
    <div class="mt-3 grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
      <UButton block color="neutral" variant="solid" :label="t('cookies.reject')" @click="deny" />
      <UButton block color="primary" variant="solid" :label="t('cookies.accept')" @click="grant" />
    </div>
    <div class="mt-2 text-center">
      <UButton color="neutral" variant="link" size="sm" :label="t('cookies.settings')" @click="reopen" />
    </div>
  </section>
  <UModal
    v-if="askConsent"
    :open="reopened"
    :title="t('cookies.settings')"
    :description="t('cookies.settingsDescription')"
    :ui="{ content: 'sm:max-w-md' }"
    @update:open="(value: boolean) => { if (!value) closeSettings() }"
  >
    <template #body>
      <div class="divide-y divide-default">
        <div class="flex items-start justify-between gap-4 pb-4">
          <div>
            <p class="text-sm font-semibold text-highlighted">{{ t('cookies.necessaryTitle') }}</p>
            <p class="mt-0.5 text-sm text-muted">{{ t('cookies.necessaryDescription') }}</p>
          </div>
          <div class="flex items-center gap-1.5">
            <USwitch :model-value="true" disabled :aria-label="t('cookies.necessaryTitle')" />
            <UIcon name="i-lucide-lock" class="size-3.5 text-muted" :aria-label="t('cookies.alwaysOn')" />
          </div>
        </div>
        <div class="flex items-start justify-between gap-4 pt-4">
          <div>
            <p class="text-sm font-semibold text-highlighted">{{ t('cookies.analyticsTitle') }}</p>
            <p class="mt-0.5 text-sm text-muted">{{ t('cookies.analyticsDescription') }}</p>
          </div>
          <USwitch v-model="analytics" :aria-label="t('cookies.analyticsTitle')" />
        </div>
      </div>
    </template>
    <template #footer>
      <UButton block color="primary" :label="t('cookies.save')" @click="save" />
    </template>
  </UModal>
</template>
