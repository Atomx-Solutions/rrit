<script setup lang="ts">
import { TIMEZONE_OPTIONS } from '~~/shared/schemas/workspace'
import { monthlyPlannerPath } from '~/utils/creation-route'
import { readPendingPurchase } from '~/utils/pending-purchase'
import { authClient } from '~/utils/auth-client'
import { emptyWorkspace } from '~~/shared/utils/empty-workspace'
import { countryOptions, isCountryCode } from '~~/shared/utils/countries'

const { data, base, context, ready, applyBusiness, commit, syncing } = useWorkspace()
const { setLocale, t, locale: activeLocale } = useI18n()
// Three steps: the business, what it sells, then its photos and networks.
// What AI needs to make a good first post is asked for here, not left for
// later: a product to show and a photograph to build on.
const step = ref(context.value ? Math.min(data.value.onboarding, 2) : 0)

// Onboarding is the one signed-in screen with no way out. Somebody who opened
// the wrong account, or whose workspace is gone, would otherwise be stuck here
// through every reload.
const leaving = ref(false)
async function signOut() {
  if (leaving.value) return
  leaving.value = true
  const result = await authClient.signOut()
  if (result.error) {
    error.value = t('onboarding.signOutFailed')
    leaving.value = false
    return
  }
  ready.value = false
  context.value = null
  clearNuxtData()
  data.value = emptyWorkspace()
  await navigateTo('/login')
}
const busy = ref(false)
const error = ref('')
// The first screen asks only what AI planning needs; the rest (voice, goals,
// more facts) is filled in later under My business. Language and time zone
// are taken from what the person is already using.
function browserTimezone() {
  if (!import.meta.client) return ''
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return TIMEZONE_OPTIONS.some((option) => option.value === zone) ? zone : ''
}
const { onFormError, watchError } = useFormFeedback()
watchError(error)
const {
  form,
  localError,
  clear: clearRecovery,
} = useDraft(`onboarding:${context.value?.id || data.value.preferences.email}`, {
  name: data.value.brand.name,
  country: '',
  city: data.value.brand.city,
  industry: data.value.brand.industry,
  description: data.value.brand.description,
  voice: data.value.brand.voice,
  audience: data.value.brand.audience,
  goals: [...data.value.brand.goals],
  timezone: browserTimezone() || data.value.preferences.timezone,
  // The language the person is already reading is the one they chose; a new
  // workspace's stored default must not contradict the screen.
  locale: activeLocale.value,
})
watchError(localError, 'warning')
// The tone of the posts, chosen with a tap. What is stored is a short
// description in the person's language, since that is what AI reads.
const voiceOptions = ['friendly', 'professional', 'playful'] as const
const voiceIcons = {
  friendly: 'i-lucide-smile',
  professional: 'i-lucide-briefcase',
  playful: 'i-lucide-party-popper',
} as const
const chosenVoice = computed(() =>
  voiceOptions.find((option) => form.voice === t(`onboarding.voiceValue.${option}`)),
)
// Up to three products; the first is required. Each is stored as a confirmed
// product fact, the kind the planner shows in pictures and cites in posts.
// A product carries no price: a business publishes prices with its offers.
const maxProducts = 3
const products = reactive(
  (() => {
    const existing = data.value.brand.facts
      .filter((fact) => fact.kind === 'product')
      .map((fact) => ({
        id: fact.id,
        text: fact.text,
      }))
    return existing.length ? existing : [{ id: crypto.randomUUID(), text: '' }]
  })(),
)
const productsChecked = ref(
  data.value.brand.facts.some((fact) => fact.kind === 'product' && fact.verified),
)
function addProduct() {
  if (products.length < maxProducts) products.push({ id: crypto.randomUUID(), text: '' })
}
function removeProduct(id: string) {
  const index = products.findIndex((product) => product.id === id)
  if (products.length <= 1 || index === -1) return
  products.splice(index, 1)
}
// Photographs the business owns and may use; at least one is needed to plan.
const ownedPhotos = computed(() =>
  data.value.assets.filter((asset) => asset.kind === 'photo' && asset.rights && !asset.generated),
)
watch(
  () => form.locale,
  (value) => {
    if (value) setLocale(value, { chosen: true })
  },
)
const steps = computed(() => [
  t('onboarding.business'),
  t('onboarding.products'),
  t('onboarding.networks'),
])
// The free "Improve with AI" allowance, shared by every field.
const improvementsLeft = ref<number | null>(null)
onMounted(async () => {
  try {
    improvementsLeft.value = (await $fetch<{ remaining: number }>('/api/onboarding/improve')).remaining
  } catch {
    // The count is only shown; the server still enforces the limit.
  }
})
// The country sets the prices and is chosen once. It starts at the country
// the visitor is in, which the business only has to confirm.
const countries = computed(() => countryOptions(activeLocale.value))
// A business that exists already (an invited client) may have its country set;
// then it is shown and cannot be changed here.
const countryLocked = ref(false)
onMounted(async () => {
  try {
    if (context.value) {
      const { countryCode } = await $fetch<{ countryCode: string | null }>('/api/business/country')
      if (isCountryCode(countryCode)) {
        form.country = countryCode
        countryLocked.value = true
        return
      }
    }
    if (form.country) return
    const { country } = await $fetch<{ country: string | null }>('/api/geo')
    if (!form.country && isCountryCode(country)) form.country = country
  } catch {
    // Without a guess the business simply picks its country.
  }
})
// An invited business saves its country on its own; its time zone follows the
// country when Admin gave that country one.
const countryCurrency = ref<'EUR' | 'CHF' | null>(null)
async function saveCountry() {
  const saved = await $fetch<{ countryCode: string | null; timezone: string | null; currency: string | null }>('/api/business/country', {
    method: 'PUT', body: { countryCode: form.country }, retry: 0,
  })
  if (saved.timezone && TIMEZONE_OPTIONS.some(zone => zone.value === saved.timezone)) form.timezone = saved.timezone
  if (saved.currency === 'EUR' || saved.currency === 'CHF') countryCurrency.value = saved.currency
  return true
}
// A business with a website types its address once; AI reads the site and
// fills the fields below, which the person then checks and corrects. Nothing
// is saved until they continue.
const website = ref('')
const websiteBusy = ref(false)
const websiteError = ref('')
const websiteFilled = ref(false)
const websiteImportsLeft = ref<number | null>(null)
// Step one opens with a choice: read the business's website, or type it in.
// Someone coming back to a brief already started goes straight to the form.
const entry = ref<'choose' | 'website' | 'manual'>(form.name.trim() || form.description.trim() ? 'manual' : 'choose')
const showBusinessForm = computed(() => entry.value === 'manual' || websiteFilled.value)
onMounted(async () => {
  try {
    websiteImportsLeft.value = (await $fetch<{ remaining: number }>('/api/onboarding/website')).remaining
    if (websiteImportsLeft.value === 0 && entry.value === 'choose') entry.value = 'manual'
  } catch {
    // The count is only shown; the server still enforces the limit.
  }
})
type WebsiteBrief = {
  name: string; country: string; city: string; industry: string; description: string; audience: string
  voice: (typeof voiceOptions)[number]; products: string[]; remaining: number
}
async function importWebsite() {
  if (websiteBusy.value || !website.value.trim() || websiteImportsLeft.value === 0) return
  websiteBusy.value = true
  websiteError.value = ''
  try {
    const brief = await $fetch<WebsiteBrief>('/api/onboarding/website', {
      method: 'POST',
      body: { url: website.value, locale: activeLocale.value },
      retry: 0,
    })
    websiteImportsLeft.value = brief.remaining
    // What the site does not say is left as the person typed it.
    for (const key of ['name', 'city', 'industry', 'description', 'audience'] as const)
      if (brief[key]) form[key] = brief[key]
    if (!countryLocked.value && isCountryCode(brief.country)) form.country = brief.country
    if (voiceOptions.includes(brief.voice)) form.voice = t(`onboarding.voiceValue.${brief.voice}`)
    if (brief.products.length)
      products.splice(0, products.length, ...brief.products.slice(0, maxProducts).map((text) => ({ id: crypto.randomUUID(), text })))
    websiteFilled.value = true
  } catch (problem) {
    const message = (problem as { data?: { message?: string } }).data?.message
    if (message === 'server.WEBSITE_IMPORTS_USED') websiteImportsLeft.value = 0
    websiteError.value = t(message || 'onboarding.websiteFailed')
  } finally {
    websiteBusy.value = false
  }
}
const briefContext = computed(() => ({
  name: form.name,
  city: form.city,
  industry: form.industry,
  description: form.description,
  audience: form.audience,
}))
async function next() {
  if (busy.value || syncing.value) return
  error.value = ''
  busy.value = true
  try {
    if (step.value === 0) {
      if (
        form.name.trim().length < 2 ||
        !isCountryCode(form.country) ||
        form.city.trim().length < 2 ||
        !form.industry.trim() ||
        form.description.trim().length < 10 ||
        !form.audience.trim() ||
        !form.voice.trim()
      ) {
        error.value = t('onboarding.requiredBusinessFields')
        return
      }
      if (!context.value)
        applyBusiness(
          await $fetch('/api/business', {
            method: 'POST',
            body: {
              name: form.name,
              countryCode: form.country,
              city: form.city,
              industry: form.industry,
              description: form.description,
              voice: form.voice,
              audience: form.audience,
              goals: form.goals,
              timezone: form.timezone,
              locale: form.locale,
            },
            retry: 0,
          }),
        )
      else if (
        !(await saveCountry()) ||
        !(await commit((d) => {
          Object.assign(d.brand, {
            name: form.name,
            city: form.city,
            industry: form.industry,
            description: form.description,
            voice: form.voice,
            audience: form.audience,
            goals: form.goals,
          })
          Object.assign(d.preferences, {
            timezone: form.timezone,
            locale: form.locale,
          })
          if (countryCurrency.value) d.preferences.currency = countryCurrency.value
          d.onboarding = 1
        }))
      )
        return
      step.value = 1
    } else if (step.value === 1) {
      const listed = products.filter((product) => product.text.trim())
      if (!listed.length || !productsChecked.value) {
        error.value = t('onboarding.requiredProducts')
        return
      }
      const others = data.value.brand.facts.filter((fact) => fact.kind !== 'product')
      if (
        !(await commit((d) => {
          d.brand.facts = [
            ...listed.map((product) => ({
              id: product.id,
              text: product.text.trim(),
              source: t('brand.defaultSource'),
              verified: true,
              kind: 'product' as const,
            })),
            ...others,
          ]
          d.onboarding = Math.max(d.onboarding, 2)
        }))
      )
        return
      clearRecovery()
      step.value = 2
    } else {
      if (!ownedPhotos.value.length) {
        error.value = t('onboarding.requiredPhoto')
        return
      }
      // The networks are the last step; the planner is where the first post
      // is made, so saving them leads straight there.
      if (
        await commit((d) => {
          d.onboarding = 3
        })
      ) {
        clearRecovery()
        // A package chosen on the public site is paid for before anything else.
        await navigateTo(readPendingPurchase() ? `${base.value}/billing` : monthlyPlannerPath(base.value))
      }
    }
  } catch (problem) {
    error.value = t(
      (problem as { data?: { message?: string } }).data?.message || 'onboarding.saveError')
  } finally {
    busy.value = false
  }
}
async function finishLater() {
  if (busy.value || syncing.value || !context.value) return
  error.value = ''
  // "Later" skips the step on screen, one at a time: photos and networks are
  // still offered before the dashboard, since the first posts need them.
  if (step.value < steps.value.length - 1) {
    step.value++
    return
  }
  busy.value = true
  try {
    if (await commit((draft) => { draft.onboardingSkipped = true }))
      await navigateTo(`${base.value}/${readPendingPurchase() ? 'billing' : 'overview'}`)
  } catch (problem) {
    error.value = t(
      (problem as { data?: { message?: string } }).data?.message || 'onboarding.saveError')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="business-onboarding space-y-6">
    <div>
      <h1>
        {{
          [
            t('onboarding.businessIntro'), t('onboarding.productsIntro'), t('onboarding.networksIntro'),
          ][step]
        }}
      </h1>
      <p class="text-sm text-muted leading-relaxed mt-3">
        {{
          [
            t('onboarding.businessDescription'), t('onboarding.productsDescription'), t('onboarding.photosDescription'),
          ][step]
        }}
      </p>
    </div>
    <UStepper
      :model-value="step"
      :items="steps.map((title, value) => ({ title, value }))"
      disabled
      size="sm"
      :aria-label="t('onboarding.businessSetup')"
    />
    <span role="status" class="sr-only">{{ t('onboarding.stepStatus', { step: step + 1 }) }}: {{ steps[step] }}</span>
    <UForm :state="form" class="space-y-5" @submit="next" @error="onFormError">
      <template v-if="step === 0">
        <div v-if="entry === 'choose'" class="space-y-3">
          <p class="text-sm font-medium text-highlighted">{{ t('onboarding.hasWebsite') }}</p>
          <div class="grid gap-3 sm:grid-cols-2">
            <UButton
              v-for="option in (['website', 'manual'] as const)"
              :key="option"
              type="button"
              color="neutral"
              variant="outline"
              class="h-full flex-col items-start gap-2 rounded-xl p-4 text-left font-normal hover:ring-1 hover:ring-primary/40"
              @click="entry = option"
            >
              <span class="flex size-9 items-center justify-center rounded-full bg-elevated text-primary">
                <UIcon :name="option === 'website' ? 'i-lucide-globe' : 'i-lucide-pencil-line'" class="size-5" />
              </span>
              <span class="text-sm font-semibold text-highlighted">{{ t(`onboarding.entry.${option}`) }}</span>
              <span class="text-xs leading-5 text-muted">{{ t(`onboarding.entry.${option}Hint`) }}</span>
            </UButton>
          </div>
        </div>
        <div v-else-if="entry === 'website'" class="space-y-2">
          <UFormField name="website">
            <div class="flex flex-col gap-2 sm:flex-row">
              <UInput
                v-model="website"
                type="url"
                inputmode="url"
                autocomplete="url"
                maxlength="2048"
                icon="i-lucide-globe"
                size="lg"
                :aria-label="t('onboarding.website')"
                :placeholder="t('onboarding.websitePlaceholder')"
                :disabled="websiteBusy || websiteImportsLeft === 0"
                class="w-full"
                @keydown.enter.prevent="importWebsite"
              />
              <UButton
                type="button"
                icon="i-lucide-sparkles"
                size="lg"
                :loading="websiteBusy"
                :disabled="!website.trim() || websiteImportsLeft === 0"
                class="shrink-0 justify-center"
                @click="importWebsite"
                >{{ t('onboarding.websiteFill') }}</UButton
              >
            </div>
          </UFormField>
          <p v-if="websiteBusy" role="status" class="text-xs text-muted">{{ t('onboarding.websiteReading') }}</p>
          <p v-else-if="websiteError" role="alert" class="text-xs text-error">{{ websiteError }}</p>
          <p v-else-if="websiteFilled" role="status" class="flex items-center gap-1.5 text-xs text-success">
            <UIcon name="i-lucide-circle-check" class="size-3.5 shrink-0" />{{ t('onboarding.websiteFilled') }}
          </p>
          <UButton
            v-if="!websiteFilled"
            type="button"
            size="xs"
            color="neutral"
            variant="link"
            class="px-0"
            :disabled="websiteBusy"
            @click="entry = 'manual'"
            >{{ t('onboarding.entry.switchManual') }}</UButton
          >
        </div>
        <template v-if="showBusinessForm">
        <UFormField :label="t('onboarding.businessName')" name="name" required
          ><UInput
            v-model="form.name"
            required
            minlength="2"
            maxlength="120"
            class="w-full"
            :placeholder="t('onboarding.businessNamePlaceholder')"
        /></UFormField>
        <div class="grid sm:grid-cols-2 gap-4">
          <UFormField
            :label="t('onboarding.country')"
            name="country"
            required
            ><USelectMenu
              v-model="form.country"
              :items="countries"
              :disabled="countryLocked"
              value-key="value"
              :search-input="{ placeholder: t('onboarding.countrySearch') }"
              :placeholder="t('onboarding.countryPlaceholder')"
              class="w-full" /></UFormField
          ><UFormField :label="t('onboarding.city')" name="city" required
            ><UInput
              v-model="form.city"
              required
              minlength="2"
              maxlength="120"
              :placeholder="t('onboarding.cityPlaceholder')"
              class="w-full" /></UFormField
          ><UFormField :label="t('onboarding.industry')" name="industry" required class="sm:col-span-2"
            ><UInput
              v-model="form.industry"
              required
              maxlength="200"
              :placeholder="t('onboarding.industryPlaceholder')"
              class="w-full"
          /></UFormField>
        </div>
        <UFormField :label="t('onboarding.offer')" name="description" required
          ><UTextarea
            v-model="form.description"
            required
            minlength="10"
            maxlength="2000"
            :rows="3"
            :placeholder="t('onboarding.offerDescription')"
            class="w-full"
          /><BriefImprove
            v-model:remaining="improvementsLeft"
            class="mt-2"
            field="description"
            :text="form.description"
            :business="briefContext"
            @apply="form.description = $event"
        /></UFormField>
        <UFormField :label="t('brand.audience')" name="audience" required
          ><UTextarea
            v-model="form.audience"
            required
            maxlength="1000"
            :rows="2"
            :placeholder="t('brand.audiencePlaceholder')"
            class="w-full"
          /><BriefImprove
            v-model:remaining="improvementsLeft"
            class="mt-2"
            field="audience"
            :text="form.audience"
            :business="briefContext"
            @apply="form.audience = $event"
        /></UFormField>
        <UFormField :label="t('onboarding.voice')" :description="t('onboarding.voiceHint')" required>
          <div class="grid gap-3 sm:grid-cols-3" role="radiogroup" :aria-label="t('onboarding.voice')">
            <UButton
              v-for="option in voiceOptions"
              :key="option"
              type="button"
              role="radio"
              :aria-checked="chosenVoice === option"
              color="neutral"
              variant="outline"
              class="relative h-full flex-col items-start gap-2 rounded-xl p-4 text-left font-normal transition"
              :class="
                chosenVoice === option
                  ? 'ring-2 ring-primary bg-primary/5 hover:bg-primary/10'
                  : 'hover:ring-1 hover:ring-primary/40'
              "
              @click="form.voice = t(`onboarding.voiceValue.${option}`)"
            >
              <span
                class="flex size-9 items-center justify-center rounded-full"
                :class="chosenVoice === option ? 'bg-primary text-inverted' : 'bg-elevated text-primary'"
              >
                <UIcon :name="voiceIcons[option]" class="size-5" />
              </span>
              <span class="text-sm font-semibold text-highlighted">{{ t(`onboarding.voiceOption.${option}`) }}</span>
              <span class="text-xs leading-5 text-muted">{{ t(`onboarding.voiceExample.${option}`) }}</span>
              <UIcon
                v-if="chosenVoice === option"
                name="i-lucide-circle-check"
                class="absolute right-3 top-3 size-5 text-primary"
              />
            </UButton>
          </div>
        </UFormField>
        </template>
      </template>
      <template v-else-if="step === 1">
        <div v-for="(product, i) in products" :key="product.id">
          <UFormField>
            <template #label>
              <span class="flex min-h-7 items-center justify-between gap-3 w-full">
                <span>{{ t('onboarding.productLabel', { index: i + 1 }) }}<span v-if="i === 0" class="text-error"> *</span></span>
                <UButton
                  type="button"
                  color="error"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-trash-2"
                  :class="{ invisible: products.length === 1 }"
                  :aria-hidden="products.length === 1"
                  :tabindex="products.length === 1 ? -1 : 0"
                  :aria-label="`${t('common.delete')} ${t('onboarding.productLabel', { index: i + 1 })}`"
                  @click="removeProduct(product.id)"
                >{{ t('common.delete') }}</UButton>
              </span>
            </template>
            <UInput
              v-model="product.text"
              maxlength="1000"
              class="w-full"
              :placeholder="t('brand.kindPlaceholder.product')"
            />
            <BriefImprove
              v-model:remaining="improvementsLeft"
              class="mt-2"
              field="fact"
              :text="product.text"
              :business="briefContext"
              @apply="product.text = $event"
            />
          </UFormField>
        </div>
        <UButton
          v-if="products.length < maxProducts"
          type="button"
          variant="outline"
          icon="i-lucide-plus"
          @click="addProduct"
          >{{ t('brand.add.product') }}</UButton
        >
        <UCheckbox v-model="productsChecked" :label="t('onboarding.productsChecked')" />
      </template>
      <template v-else>
        <UFormField :label="t('onboarding.photos')" :description="t('onboarding.photosHint')" required>
          <div class="flex flex-wrap items-center gap-3">
            <PhotoUpload />
            <UBadge :color="ownedPhotos.length ? 'success' : 'warning'" variant="subtle">{{
              t('onboarding.photosCount', { count: ownedPhotos.length })
            }}</UBadge>
          </div>
        </UFormField>
        <LogoUpload />
        <div class="grid gap-3 sm:grid-cols-2">
          <SocialConnections compact />
          <InstagramConnection />
          <TikTokConnection />
        </div>
      </template>
      <div class="flex gap-3">
        <UButton
          v-if="step > 0"
          type="button"
          :disabled="busy"
          color="neutral"
          variant="outline"
          icon="i-lucide-arrow-left"
          @click="step--"
          >{{ t('onboarding.back') }}</UButton
        ><UButton
          v-if="step > 0 || showBusinessForm"
          :loading="busy"
          type="submit"
          trailing-icon="i-lucide-arrow-right"
          class="flex-1 justify-center"
          >{{
            step === 2 ? t('onboarding.saveContinue') : t('onboarding.continue')
          }}</UButton
        >
      </div>
      <UButton v-if="context" type="button" variant="ghost" color="neutral" block @click="finishLater"
        >{{ t('onboarding.finishLater') }}</UButton
      >
      <!-- The one way out of onboarding, for someone signed in to the wrong
           account; kept small, since it is rarely what anyone came for. -->
      <div class="flex justify-center">
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="link"
          icon="i-lucide-log-out"
          :loading="leaving"
          @click="signOut"
          >{{ t('onboarding.signOut') }}</UButton
        >
      </div>
    </UForm>
  </div>
</template>
