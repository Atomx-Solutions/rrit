<script setup lang="ts">
import { photoAssetFromFile, PhotoAssetError } from '~/utils/photo-asset'

/**
 * The quick way in after sign-up: a business name, one offer and one photo
 * become a first draft post, with no onboarding and no networks to connect.
 * It reuses what the app already does — the gallery's photo upload, the
 * caption assistant and "Improve with AI" on the photo — so the free trial
 * pays for it like any other draft. The full profile can be filled in later.
 */
const emit = defineEmits<{ fullSetup: [] }>()
const { data, base, context, applyBusiness, commit } = useWorkspace()
const { t, locale } = useI18n()
const { watchError } = useFormFeedback()

const name = ref(data.value.brand.name || '')
const offer = ref('')
const file = ref<File | null>(null)
const rights = ref(false)
const error = ref('')
watchError(error)
// Which part of the work is running, shown under the button while it waits.
const phase = ref<'business' | 'photo' | 'caption' | 'post' | null>(null)
const busy = computed(() => phase.value !== null)
const ready = computed(
  () => name.value.trim().length >= 2 && offer.value.trim().length >= 3 && !!file.value && rights.value,
)

function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

async function create() {
  if (!ready.value || busy.value || !file.value) return
  error.value = ''
  try {
    phase.value = 'photo'
    // The photo is checked before anything is saved, so a file that cannot be
    // used leaves no half-made business behind.
    const asset = await photoAssetFromFile(file.value)
    phase.value = 'business'
    // A try that stopped part way has already made the business; it is reused.
    if (!context.value)
      applyBusiness(
        await $fetch('/api/business', {
          method: 'POST',
          body: { name: name.value.trim(), locale: locale.value, timezone: browserTimezone() },
          retry: 0,
        }),
      )
    const offerText = offer.value.trim()
    // The offer is the business's one confirmed product so far, and skipping
    // onboarding lets the person into the app with the rest left for later.
    if (
      !(await commit((draft) => {
        draft.brand.name = name.value.trim()
        draft.assets.unshift(asset)
        draft.brand.facts.unshift({
          id: crypto.randomUUID(),
          text: offerText,
          source: t('brand.defaultSource'),
          verified: true,
          kind: 'product',
        })
        draft.onboardingSkipped = true
      }))
    )
      throw new Error('onboarding.saveError')
    const image = data.value.assets.find((item) => item.id === asset.id)?.url
    if (!image) throw new Error('onboarding.saveError')

    phase.value = 'caption'
    // A caption that cannot be written still leaves a draft to work on: the
    // offer itself stands in, and the editor can prepare the text again.
    let caption = offerText
    try {
      const result = await $fetch<{ variants: { caption: string }[] }>('/api/ai/captions', {
        method: 'POST',
        body: { requestId: crypto.randomUUID(), idea: offerText, caption: '', channel: 'Instagram' },
        retry: 0,
        timeout: 55000,
      })
      caption = result.variants[0]?.caption || offerText
    } catch {
      // The draft is made with the offer as its text.
    }

    phase.value = 'post'
    const id = crypto.randomUUID()
    if (
      !(await commit((draft) => {
        draft.posts.unshift({
          id,
          title: offerText.slice(0, 120),
          caption,
          channel: 'Instagram',
          format: 'static',
          image,
          pillar: '',
          status: 'draft',
          scheduledAt: null,
          version: 1,
          history: [],
          policy: 'warn',
          policyReason: t('content.draftPolicyReason'),
        })
      }))
    )
      throw new Error('onboarding.saveError')
    // Improving the photo is queued like "Improve with AI" in the editor, which
    // follows it; a queue that refuses leaves the original photo in the draft.
    const contentVersion = data.value.posts.find((post) => post.id === id)?.contentVersion ?? 1
    await $fetch(`/api/posts/${id}/creative`, {
      method: 'POST',
      body: { action: 'ai-edit', contentVersion, instruction: t('firstPost.photoInstruction', { offer: offerText }) },
      retry: 0,
    }).catch(() => {})
    await navigateTo(`${base.value}/content/${id}`)
  } catch (problem) {
    const message =
      problem instanceof PhotoAssetError
        ? problem.message
        : (problem as { data?: { message?: string } }).data?.message
          || (problem instanceof Error && problem.message.includes('.') ? problem.message : 'onboarding.saveError')
    error.value = t(message)
  } finally {
    phase.value = null
  }
}
</script>

<template>
  <div class="mx-auto w-full max-w-lg space-y-6">
    <div class="space-y-1">
      <h1 class="text-xl font-semibold">{{ t('firstPost.title') }}</h1>
      <p class="text-sm text-muted">{{ t('firstPost.description') }}</p>
    </div>
    <UFormField :label="t('firstPost.name')" required>
      <UInput v-model="name" :maxlength="120" :disabled="busy" class="w-full" :placeholder="t('firstPost.namePlaceholder')" />
    </UFormField>
    <UFormField :label="t('firstPost.offer')" :description="t('firstPost.offerHint')" required>
      <UInput v-model="offer" :maxlength="300" :disabled="busy" class="w-full" :placeholder="t('firstPost.offerPlaceholder')" />
    </UFormField>
    <UFormField :label="t('firstPost.photo')" required>
      <div class="space-y-3">
        <UFileUpload
          v-model="file"
          :disabled="busy"
          accept="image/jpeg,image/png,image/webp"
          :label="t('photo.choosePhoto')"
          :description="t('photo.formats')"
          class="min-h-40"
        />
        <UCheckbox v-model="rights" :disabled="busy" :label="t('photo.rightsLabel')" />
      </div>
    </UFormField>
    <div class="space-y-2">
      <UButton
        block
        size="lg"
        icon="i-lucide-sparkles"
        :loading="busy"
        :disabled="!ready || busy"
        data-testid="first-post-create"
        @click="create"
      >
        {{ t('firstPost.create') }}
      </UButton>
      <p v-if="phase" class="text-center text-sm text-muted" role="status">{{ t(`firstPost.phase.${phase}`) }}</p>
      <p class="text-center text-xs text-muted">{{ t('firstPost.free') }}</p>
    </div>
    <div class="text-center">
      <UButton variant="link" color="neutral" size="sm" :disabled="busy" @click="emit('fullSetup')">
        {{ t('firstPost.fullSetup') }}
      </UButton>
    </div>
  </div>
</template>
