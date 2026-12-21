<script setup lang="ts">
/**
 * Does a private person or a business buy? Asked once, at the first purchase;
 * later purchases go straight to Paddle with the saved answer, which is
 * changed from the billing page. A business gives the details its invoice
 * must carry.
 */
import { billingProfileSchema, type BillingProfile } from '~~/shared/utils/billing-profile'
import { countryOptions } from '~~/shared/utils/countries'

const emit = defineEmits<{ saved: [profile: BillingProfile] }>()
const { t, locale } = useI18n()
const open = ref(false)
const saving = ref(false)
const error = ref('')
const isBusiness = ref<boolean | null>(null)
const form = reactive({ legalName: '', addressLine: '', postalCode: '', city: '', countryCode: '', taxId: '' })
const countries = computed(() => countryOptions(locale.value))
let saved: BillingProfile | null = null
let settle: ((result: { confirmed: boolean; changed: boolean }) => void) | null = null
let result = { confirmed: false, changed: false }

/**
 * Before a payment: resolves at once when the answer is already saved, and
 * otherwise opens the dialog. With edit, always opens it to change the answer.
 * Resolves once the dialog has closed, with what was decided.
 */
async function ask(options: { edit?: boolean } = {}) {
  error.value = ''
  try {
    saved = (await $fetch<{ profile: BillingProfile | null }>('/api/billing/profile')).profile
  } catch {
    saved = null
  }
  if (saved && !options.edit) return { confirmed: true, changed: false }
  isBusiness.value = saved ? saved.isBusiness : null
  if (saved?.isBusiness) Object.assign(form, saved)
  result = { confirmed: false, changed: false }
  open.value = true
  return new Promise<{ confirmed: boolean; changed: boolean }>((resolve) => { settle = resolve })
}
defineExpose({ ask })

const profile = computed<BillingProfile | null>(() =>
  isBusiness.value === null ? null : isBusiness.value ? { isBusiness: true, ...form } : { isBusiness: false })
const valid = computed(() => !!profile.value && billingProfileSchema.safeParse(profile.value).success)

async function confirm() {
  if (!valid.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const parsed = billingProfileSchema.parse(profile.value)
    const changed = JSON.stringify(parsed) !== JSON.stringify(saved)
    if (changed) {
      await $fetch('/api/billing/profile', { method: 'PUT', body: parsed, retry: 0 })
      emit('saved', parsed)
    }
    result = { confirmed: true, changed }
    open.value = false
  } catch {
    error.value = t('billing.buyer.saveFailed')
  } finally {
    saving.value = false
  }
}
// Paddle opens only after this dialog has fully left, so its focus trap never
// holds the keyboard away from Paddle's frame.
function afterLeave() {
  settle?.(result)
  settle = null
}
</script>

<template>
  <UModal v-model:open="open" :ui="{ footer: 'p-4 sm:p-5' }" @after:leave="afterLeave">
    <template #content>
      <UForm :state="form" class="flex flex-col" @submit="confirm">
        <div class="flex items-start gap-3 p-5 pb-0">
          <span class="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <UIcon name="i-lucide-receipt-text" class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <h2 class="text-base font-semibold text-highlighted">{{ t('billing.buyer.title') }}</h2>
            <p class="mt-0.5 text-sm text-muted">{{ t('billing.buyer.description') }}</p>
          </div>
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" :aria-label="t('common.cancel')" @click="open = false" />
        </div>

        <div class="space-y-5 p-5">
          <div class="grid gap-3 sm:grid-cols-2" role="radiogroup" :aria-label="t('billing.buyer.title')">
            <UButton
              v-for="option in ([false, true] as const)"
              :key="String(option)"
              type="button"
              role="radio"
              :aria-checked="isBusiness === option"
              color="neutral"
              variant="outline"
              class="relative h-full flex-col items-start gap-3 rounded-xl p-4 text-left font-normal transition"
              :class="isBusiness === option ? 'ring-2 ring-primary bg-primary/5 hover:bg-primary/10' : 'hover:ring-1 hover:ring-primary/40'"
              @click="isBusiness = option"
            >
              <span
                class="flex size-10 items-center justify-center rounded-full transition"
                :class="isBusiness === option ? 'bg-primary text-inverted' : 'bg-elevated text-primary'"
              >
                <UIcon :name="option ? 'i-lucide-building-2' : 'i-lucide-user-round'" class="size-5" />
              </span>
              <span class="space-y-1">
                <span class="block text-sm font-semibold text-highlighted">{{ t(option ? 'billing.buyer.business' : 'billing.buyer.private') }}</span>
                <span class="block text-xs leading-5 text-muted">{{ t(option ? 'billing.buyer.businessHint' : 'billing.buyer.privateHint') }}</span>
              </span>
              <UIcon
                v-if="isBusiness === option"
                name="i-lucide-circle-check"
                class="absolute right-3 top-3 size-5 text-primary"
              />
            </UButton>
          </div>

          <div v-if="isBusiness" class="space-y-3 rounded-xl border border-default p-4">
            <UFormField :label="t('billing.buyer.legalName')" required>
              <UInput v-model="form.legalName" maxlength="200" autocomplete="organization" class="w-full" />
            </UFormField>
            <UFormField :label="t('billing.buyer.address')" required>
              <UInput v-model="form.addressLine" maxlength="300" autocomplete="street-address" class="w-full" />
            </UFormField>
            <div class="grid gap-3 sm:grid-cols-[8rem_1fr]">
              <UFormField :label="t('billing.buyer.postalCode')" required>
                <UInput v-model="form.postalCode" maxlength="20" autocomplete="postal-code" class="w-full" />
              </UFormField>
              <UFormField :label="t('billing.buyer.city')" required>
                <UInput v-model="form.city" maxlength="120" autocomplete="address-level2" class="w-full" />
              </UFormField>
            </div>
            <UFormField :label="t('billing.buyer.country')" required>
              <USelectMenu v-model="form.countryCode" :items="countries" value-key="value" class="w-full" />
            </UFormField>
            <UFormField :label="t('billing.buyer.taxId')" :description="t('billing.buyer.taxIdHint')" required>
              <UInput v-model="form.taxId" maxlength="40" class="w-full" />
            </UFormField>
          </div>
          <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        </div>

        <div class="border-t border-default p-4 sm:p-5">
          <UButton
            type="submit"
            block
            size="lg"
            class="justify-center"
            trailing-icon="i-lucide-arrow-right"
            :loading="saving"
            :disabled="!valid"
          >
            {{ t('billing.buyer.continue') }}
          </UButton>
        </div>
      </UForm>
    </template>
  </UModal>
</template>
