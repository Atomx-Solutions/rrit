<script setup lang="ts">
import { DEFAULT_PACKAGE_REQUEST } from '~~/shared/utils/package-defaults'
import { countryName, countryOptions } from '~~/shared/utils/countries'
import { TIMEZONE_OPTIONS } from '~~/shared/schemas/workspace'

definePageMeta({ layout: 'admin', middleware: 'superadmin' })

type Language = 'sq' | 'en' | 'de' | 'fr' | 'it' | 'tr'
type Currency = 'CHF' | 'EUR'
type CountryPrice = {
  country_code: string
  language: Language
  currency: Currency
  timezone: string | null
  post_price_cents: number
  video_price_cents: number
  credit_price_cents: number
  discount_percent: number | null
  active: boolean
}

const { t, locale } = useI18n()
const toast = useToast()
const { onFormError, showError } = useFormFeedback()
useSeoMeta({ title: () => t('admin.countries.title'), robots: 'noindex, nofollow' })

const { data, error, status, refresh } = await useFetch<{ prices: CountryPrice[] }>('/api/admin/country-prices', {
  lazy: true, key: 'admin-country-prices',
})
watch(error, (value) => {
  if (value) showError(t('admin.countries.loadError'))
}, { immediate: true })
const rows = computed(() => [...(data.value?.prices ?? [])]
  .sort((a, b) => countryName(a.country_code, locale.value).localeCompare(countryName(b.country_code, locale.value), locale.value)))

// Language names start lower-case in Albanian ("shqip"); a menu shows them as names.
const languageItems = computed(() => (['sq', 'en', 'de', 'fr', 'it', 'tr'] as const).map((value) => {
  const name = new Intl.DisplayNames([locale.value], { type: 'language' }).of(value) || value
  return { value, label: name.charAt(0).toLocaleUpperCase(locale.value) + name.slice(1) }
}))
const timezoneItems = computed(() => TIMEZONE_OPTIONS.map(zone => ({ value: zone.value, label: t(zone.labelKey) })))
const currencyItems = [{ value: 'EUR', label: 'EUR (€)' }, { value: 'CHF', label: 'CHF' }]

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat(locale.value, { style: 'currency', currency }).format(cents / 100)
// The standard package, priced at a row's rates: the figure a business there sees.
const packageCents = (row: { post_price_cents: number; video_price_cents: number }) =>
  DEFAULT_PACKAGE_REQUEST.posts * row.post_price_cents + DEFAULT_PACKAGE_REQUEST.videos * row.video_price_cents

// The standard rates a discount is taken from. They are kept in the platform
// currency, so a discount in another currency converts them at today's rate.
const { data: platform } = await useAdminSettings()
const { data: plans } = await useFetch<{ credit_pricing: { credit_price_cents: number } }>('/api/admin/plans', {
  lazy: true, key: 'admin-billing-settings',
})
const platformCurrency = computed<Currency>(() => platform.value?.package_currency ?? 'CHF')

// The form edits amounts in the currency's main unit; the API stores cents.
const editing = ref<CountryPrice | null>(null)
const formOpen = ref(false)
const form = reactive({
  country_code: '', language: 'sq' as Language, currency: 'EUR' as Currency, timezone: 'Europe/Tirane',
  mode: 'discount' as 'fixed' | 'discount', discount: 50,
  post: 0, video: 0, credit: 0, active: true,
})
const { data: exchange } = await useFetch<{ rate: number }>('/api/currency/rate', {
  lazy: true,
  key: 'admin-country-prices-rate',
  query: computed(() => ({ from: platformCurrency.value, to: form.currency })),
})
// The standard rates in the form's currency, in cents (unrounded).
const standard = computed(() => {
  const rate = platformCurrency.value === form.currency ? 1 : exchange.value?.rate
  if (!platform.value || !plans.value || !rate) return null
  return {
    post: platform.value.custom_package_post_price_cents * rate,
    video: platform.value.custom_package_video_price_cents * rate,
    credit: plans.value.credit_pricing.credit_price_cents * rate,
  }
})
const standardPackageCents = computed(() => standard.value
  ? Math.round(packageCents({ post_price_cents: standard.value.post, video_price_cents: standard.value.video }))
  : 0)
// A discount fills the prices in from the standard ones. They are saved as
// amounts, so a later change to the standard prices never moves them.
watch([() => form.mode, () => form.discount, standard], applyDiscount)
function applyDiscount() {
  if (form.mode !== 'discount' || !standard.value) return
  const share = 1 - Math.min(99, Math.max(1, form.discount || 0)) / 100
  form.post = Math.max(1, Math.round(standard.value.post * share)) / 100
  form.video = Math.max(1, Math.round(standard.value.video * share)) / 100
  form.credit = Math.max(1, Math.round(standard.value.credit * share)) / 100
}

const takenCodes = computed(() => new Set(rows.value.map(row => row.country_code)))
const countryItems = computed(() => countryOptions(locale.value)
  .filter(option => option.value === form.country_code || !takenCodes.value.has(option.value)))
const cents = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100)
const formPackageCents = computed(() => packageCents({ post_price_cents: cents(form.post), video_price_cents: cents(form.video) }))
const savingPercent = computed(() => standardPackageCents.value > 0
  ? Math.round((1 - formPackageCents.value / standardPackageCents.value) * 100)
  : 0)
const formInvalid = computed(() => !form.country_code || cents(form.post) < 1 || cents(form.video) < 1 || form.credit <= 0
  || (form.mode === 'discount' && (!standard.value || !(form.discount >= 1 && form.discount <= 99))))
const discountPresets = [20, 30, 50]
// Each standard price beside what it becomes after the discount.
const discountRows = computed(() => standard.value
  ? [
      { label: t('admin.countries.postPrice'), from: standard.value.post, to: cents(form.post) },
      { label: t('admin.countries.videoPrice'), from: standard.value.video, to: cents(form.video) },
      { label: t('admin.countries.creditPrice'), from: standard.value.credit, to: cents(form.credit) },
    ]
  : [])

function openForm(row: CountryPrice | null) {
  editing.value = row
  Object.assign(form, row
    ? {
        country_code: row.country_code, language: row.language, currency: row.currency, timezone: row.timezone ?? 'Europe/Tirane',
        mode: row.discount_percent ? 'discount' : 'fixed', discount: row.discount_percent ?? 50,
        post: row.post_price_cents / 100, video: row.video_price_cents / 100, credit: row.credit_price_cents / 100,
        active: row.active,
      }
    : { country_code: '', language: 'sq', currency: 'EUR', timezone: 'Europe/Tirane', mode: 'discount', discount: 50, post: 0, video: 0, credit: 0, active: true })
  // A new row opens on a discount; its prices come from the standard ones at
  // once, as the watcher only runs when something changes. A saved row keeps
  // the amounts it was saved with.
  if (!row) applyDiscount()
  formOpen.value = true
}

const busy = ref(false)
async function save(row: CountryPrice) {
  busy.value = true
  try {
    await $fetch('/api/admin/country-prices', { method: 'PUT', body: row })
    toast.add({ title: t('admin.countries.saved'), color: 'success' })
    await refresh()
    return true
  } catch (problem) {
    toast.add({ title: t((problem as { data?: { message?: string } }).data?.message || 'admin.countries.saveFailed'), color: 'error' })
    return false
  } finally {
    busy.value = false
  }
}
async function submit() {
  if (formInvalid.value || busy.value) return
  const saved = await save({
    country_code: form.country_code, language: form.language, currency: form.currency, timezone: form.timezone,
    post_price_cents: cents(form.post), video_price_cents: cents(form.video),
    credit_price_cents: Math.max(1, cents(form.credit)),
    discount_percent: form.mode === 'discount' ? form.discount : null,
    active: form.active,
  })
  if (saved) formOpen.value = false
}
function toggle(row: CountryPrice, active: boolean) {
  void save({ ...row, active })
}

const removing = ref<CountryPrice | null>(null)
async function remove() {
  if (!removing.value || busy.value) return
  busy.value = true
  try {
    await $fetch(`/api/admin/country-prices/${removing.value.country_code}`, { method: 'DELETE', body: {} })
    toast.add({ title: t('admin.countries.removed'), color: 'success' })
    removing.value = null
    await refresh()
  } catch {
    toast.add({ title: t('admin.countries.saveFailed'), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AdminPage :title="t('admin.countries.title')">
    <UCard class="shrink-0" :ui="{ header: 'px-4 py-3 sm:px-5', body: 'p-0 sm:p-0' }">
      <template #header>
        <div class="flex flex-wrap items-center gap-3">
          <UUser
            class="min-w-0 flex-1"
            :name="t('admin.countries.title')"
            :description="t('admin.countries.description')"
            :avatar="{ icon: 'i-lucide-globe', size: 'sm' }"
          />
          <UButton icon="i-lucide-plus" :label="t('admin.countries.add')" @click="openForm(null)" />
        </div>
      </template>
      <UProgress v-if="status === 'pending' && !data" class="m-4" />
      <div v-else-if="!rows.length" class="flex flex-col items-center gap-2 px-6 py-12 text-center">
        <UIcon name="i-lucide-globe" class="size-8 text-dimmed" />
        <p class="text-sm font-medium text-highlighted">{{ t('admin.countries.emptyTitle') }}</p>
        <p class="max-w-md text-sm text-muted">{{ t('admin.countries.emptyDescription') }}</p>
        <UButton class="mt-2" icon="i-lucide-plus" :label="t('admin.countries.add')" @click="openForm(null)" />
      </div>
      <ul v-else class="divide-y divide-default">
        <li
          v-for="row in rows"
          :key="row.country_code"
          class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] sm:px-5"
          :class="row.active ? '' : 'opacity-60'"
        >
          <div class="flex min-w-0 items-center gap-3">
            <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-elevated text-xs font-semibold tabular-nums text-highlighted">{{ row.country_code }}</span>
            <div class="min-w-0">
              <p class="truncate text-sm font-medium text-highlighted">{{ countryName(row.country_code, locale) }}</p>
              <p class="truncate text-xs text-muted">{{ languageItems.find(item => item.value === row.language)?.label }} · {{ row.currency }}</p>
            </div>
          </div>
          <div class="hidden min-w-0 text-xs text-muted sm:block">
            <p>{{ t('admin.countries.perPost', { price: money(row.post_price_cents, row.currency) }) }}</p>
            <p>{{ t('admin.countries.perVideo', { price: money(row.video_price_cents, row.currency) }) }}</p>
          </div>
          <div class="col-span-2 min-w-0 sm:col-span-1">
            <p class="text-xs text-muted">{{ t('admin.countries.packageLabel', DEFAULT_PACKAGE_REQUEST) }}</p>
            <div class="flex items-center gap-2">
              <p class="text-base font-semibold tabular-nums text-highlighted">{{ money(packageCents(row), row.currency) }}</p>
              <UBadge v-if="row.discount_percent" color="success" variant="subtle" size="sm" :label="`−${row.discount_percent}%`" />
            </div>
          </div>
          <div class="col-start-2 row-start-1 flex items-center gap-1 sm:col-start-auto sm:row-start-auto">
            <USwitch
              :model-value="row.active"
              :disabled="busy"
              :aria-label="t('admin.countries.active')"
              @update:model-value="toggle(row, $event)"
            />
            <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="sm" :aria-label="t('admin.countries.edit')" @click="openForm(row)" />
            <UButton icon="i-lucide-trash-2" color="error" variant="ghost" size="sm" :aria-label="t('admin.countries.remove')" @click="removing = row" />
          </div>
        </li>
      </ul>
      <template v-if="rows.length" #footer>
        <p class="text-xs text-muted">{{ t('admin.countries.footnote') }}</p>
      </template>
    </UCard>

    <UModal
      v-model:open="formOpen"
      :dismissible="!busy"
      :title="editing ? t('admin.countries.editTitle', { country: countryName(editing.country_code, locale) }) : t('admin.countries.add')"
      :description="t('admin.countries.formDescription')"
      :ui="{ content: 'sm:max-w-3xl', body: 'p-0 sm:p-0' }"
    >
      <template #body>
        <UForm id="country-price-form" :state="form" class="grid md:grid-cols-[minmax(0,1fr)_17rem]" @submit="submit" @error="onFormError">
          <div class="space-y-6 p-5 sm:p-6">
            <!-- 1. Where -->
            <section class="space-y-3">
              <h3 class="flex items-center gap-2 text-sm font-semibold text-highlighted">
                <span class="flex size-5 items-center justify-center rounded-full bg-primary/10 text-xs text-primary">1</span>
                {{ t('admin.countries.stepWhere') }}
              </h3>
              <UFormField name="country_code" :label="t('admin.countries.country')" required>
                <USelectMenu
                  v-model="form.country_code"
                  :items="countryItems"
                  value-key="value"
                  size="lg"
                  :disabled="!!editing"
                  :search-input="{ placeholder: t('admin.countries.searchCountry') }"
                  :placeholder="t('admin.countries.chooseCountry')"
                  class="w-full"
                />
              </UFormField>
              <div class="grid gap-4 sm:grid-cols-3">
                <UFormField name="language" :label="t('admin.countries.language')" :help="t('admin.countries.languageHelp')">
                  <USelect v-model="form.language" :items="languageItems" class="w-full" />
                </UFormField>
                <UFormField name="currency" :label="t('admin.countries.currency')">
                  <USelect v-model="form.currency" :items="currencyItems" class="w-full" />
                </UFormField>
                <UFormField name="timezone" :label="t('admin.countries.timezone')" :help="t('admin.countries.timezoneHelp')">
                  <USelect v-model="form.timezone" :items="timezoneItems" class="w-full" />
                </UFormField>
              </div>
            </section>

            <USeparator />

            <!-- 2. Price -->
            <section class="space-y-4">
              <h3 class="flex items-center gap-2 text-sm font-semibold text-highlighted">
                <span class="flex size-5 items-center justify-center rounded-full bg-primary/10 text-xs text-primary">2</span>
                {{ t('admin.countries.stepPrice') }}
              </h3>
              <div class="grid grid-cols-2 gap-2">
                <UButton
                  v-for="option in (['discount', 'fixed'] as const)"
                  :key="option"
                  color="neutral"
                  :variant="form.mode === option ? 'soft' : 'outline'"
                  :aria-pressed="form.mode === option"
                  class="items-start gap-3 p-3 text-left"
                  :class="form.mode === option ? 'ring-2 ring-primary' : ''"
                  @click="form.mode = option"
                >
                  <UIcon :name="option === 'discount' ? 'i-lucide-percent' : 'i-lucide-pencil-line'" class="mt-0.5 size-5 shrink-0" :class="form.mode === option ? 'text-primary' : 'text-muted'" />
                  <span class="min-w-0">
                    <span class="block text-sm font-medium text-highlighted">{{ t(option === 'discount' ? 'admin.countries.modeDiscount' : 'admin.countries.modeFixed') }}</span>
                    <span class="block text-xs font-normal text-muted">{{ t(option === 'discount' ? 'admin.countries.modeDiscountHint' : 'admin.countries.modeFixedHint') }}</span>
                  </span>
                </UButton>
              </div>

              <div v-if="form.mode === 'discount'" class="space-y-3">
                <UFormField name="discount" :label="t('admin.countries.discount')" required>
                  <div class="flex flex-wrap items-center gap-2">
                    <UInputNumber v-model="form.discount" :min="1" :max="99" :step="1" :format-options="{ style: 'unit', unit: 'percent' }" class="w-40" />
                    <UButton
                      v-for="preset in discountPresets"
                      :key="preset"
                      size="sm"
                      :color="form.discount === preset ? 'primary' : 'neutral'"
                      :variant="form.discount === preset ? 'soft' : 'outline'"
                      :label="`${preset}%`"
                      @click="form.discount = preset"
                    />
                  </div>
                </UFormField>
                <UAlert
                  v-if="!standard"
                  color="warning"
                  variant="subtle"
                  icon="i-lucide-loader"
                  :title="t('admin.countries.standardLoading')"
                />
                <div v-else class="grid gap-2 rounded-lg bg-elevated/50 p-3 text-sm sm:grid-cols-3">
                  <div v-for="item in discountRows" :key="item.label">
                    <p class="text-xs text-muted">{{ item.label }}</p>
                    <p class="tabular-nums">
                      <span class="text-dimmed line-through">{{ money(Math.round(item.from), form.currency) }}</span>
                      <span class="ml-1.5 font-medium text-highlighted">{{ money(item.to, form.currency) }}</span>
                    </p>
                  </div>
                </div>
              </div>

              <div v-else class="grid gap-4 sm:grid-cols-3">
                <UFormField name="post" :label="t('admin.countries.postPrice')" required>
                  <UInputNumber v-model="form.post" :min="0.01" :step="0.01" :format-options="{ style: 'currency', currency: form.currency }" class="w-full" />
                </UFormField>
                <UFormField name="video" :label="t('admin.countries.videoPrice')" required>
                  <UInputNumber v-model="form.video" :min="0.01" :step="0.01" :format-options="{ style: 'currency', currency: form.currency }" class="w-full" />
                </UFormField>
                <UFormField name="credit" :label="t('admin.countries.creditPrice')" :help="t('admin.countries.creditPriceHelp')" required>
                  <UInputNumber v-model="form.credit" :min="0.01" :step="0.01" :format-options="{ style: 'currency', currency: form.currency }" class="w-full" />
                </UFormField>
              </div>
            </section>
          </div>

          <!-- What a business there will see -->
          <aside class="flex flex-col gap-4 border-t border-default bg-elevated/40 p-5 sm:p-6 md:border-l md:border-t-0">
            <p class="text-xs font-semibold uppercase tracking-wide text-muted">{{ t('admin.countries.preview') }}</p>
            <div class="rounded-xl border border-default bg-default p-4 shadow-xs">
              <p class="text-sm text-muted">{{ form.country_code ? countryName(form.country_code, locale) : t('admin.countries.chooseCountry') }}</p>
              <p class="mt-1 text-xs text-muted">{{ t('admin.countries.packageLabel', DEFAULT_PACKAGE_REQUEST) }}</p>
              <p class="mt-2 text-3xl font-semibold tabular-nums text-highlighted">{{ money(formPackageCents, form.currency) }}</p>
              <p v-if="standardPackageCents" class="mt-1 text-xs text-muted">
                {{ t('admin.countries.insteadOf', { price: money(standardPackageCents, form.currency) }) }}
              </p>
              <UBadge
                v-if="savingPercent > 0"
                class="mt-3"
                color="success"
                variant="subtle"
                icon="i-lucide-badge-percent"
                :label="t('admin.countries.saving', { percent: savingPercent })"
              />
            </div>
            <div class="mt-auto flex items-start justify-between gap-3 rounded-lg border border-default bg-default p-3">
              <div>
                <p class="text-sm font-medium text-highlighted">{{ t('admin.countries.active') }}</p>
                <p class="text-xs text-muted">{{ t('admin.countries.activeHelp') }}</p>
              </div>
              <USwitch v-model="form.active" :aria-label="t('admin.countries.active')" />
            </div>
          </aside>
        </UForm>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="busy" :label="t('admin.countries.cancel')" @click="formOpen = false" />
          <UButton type="submit" form="country-price-form" icon="i-lucide-check" :loading="busy" :disabled="formInvalid" :label="t('admin.countries.save')" />
        </div>
      </template>
    </UModal>

    <UModal
      :open="!!removing"
      :dismissible="!busy"
      :title="t('admin.countries.removeTitle', { country: removing ? countryName(removing.country_code, locale) : '' })"
      :description="t('admin.countries.removeDescription')"
      @update:open="(open) => { if (!open) removing = null }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="busy" :label="t('admin.countries.cancel')" @click="removing = null" />
          <UButton color="error" :loading="busy" :label="t('admin.countries.remove')" @click="remove" />
        </div>
      </template>
    </UModal>
  </AdminPage>
</template>
