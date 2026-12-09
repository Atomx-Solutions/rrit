<script setup lang="ts">
import { z } from 'zod'
import { factInputProblem, type BrandFact } from '~~/shared/schemas/business-brain'
import { formatMoney } from '~~/shared/utils/format'
import { eventResearchCategoryKeys, videoDeliverablesDefault } from '~~/shared/schemas/workspace'
definePageMeta({ layout: 'dashboard', middleware: 'workspace' })
const { data, base, syncing, commit, notify } = useWorkspace()
const { t } = useI18n()
const route = useRoute()
useSeoMeta({ title: () => `${t('brand.title')} · Framic` })
const { form, clear, localError } = useDraft(
  `${base.value}:brand`,
  structuredClone(toRaw(data.value.brand)),
)
const eventCategories = eventResearchCategoryKeys
// A draft saved before this permission existed has no value for it, so the
// recovered form is brought up to the current brand shape before it is bound.
if (!form.videoDeliverables) form.videoDeliverables = { ...videoDeliverablesDefault }
const baseline = ref(JSON.stringify(form))
// What "Improve with AI" reads to understand the field it improves.
const briefContext = computed(() => ({
  name: form.name,
  city: form.city,
  industry: form.industry,
  description: form.description,
  audience: form.audience,
}))
// The products, offers and details are what posts are built from, so they
// start open.
const openAccordion = ref<string | undefined>('facts')
// Form values live in the draft, so inactive tabs do not need mounted fields.
// Three tabs: who the business is (with its tone and goals), what it sells,
// and the rules and planning settings the AI follows.
type BrandTab = 'profile' | 'facts' | 'rules'
const activeTab = ref<BrandTab>('profile')
// Leaving a tab with unsaved profile changes asks first, as leaving the page does.
const pendingTab = ref<BrandTab | null>(null)
const tab = computed({
  get: () => activeTab.value,
  set: (next: BrandTab) => {
    if (next === activeTab.value) return
    if (dirty.value) pendingTab.value = next
    else activeTab.value = next
  },
})
const currentTab = computed(() => tabs.value.find((item) => item.value === activeTab.value)!)
function closeTabGuard(open: boolean) {
  if (!open) pendingTab.value = null
}
function discardAndSwitch() {
  Object.assign(form, JSON.parse(baseline.value))
  activeTab.value = pendingTab.value!
  pendingTab.value = null
}
async function saveAndSwitch() {
  await saveAll()
  if (dirty.value) return
  activeTab.value = pendingTab.value!
  pendingTab.value = null
}
const tabs = computed(() => [
  { label: t('brand.tabProfileShort'), value: 'profile', icon: 'i-lucide-store' },
  { label: t('brand.tabFactsShort'), value: 'facts', icon: 'i-lucide-badge-check' },
  { label: t('brand.tabRulesShort'), value: 'rules', icon: 'i-lucide-shield' },
])
// The tone of the posts, the same three choices as at sign-up. What is stored
// is a short description in the person's language, since that is what AI reads.
const voiceOptions = ['friendly', 'professional', 'playful'] as const
const voiceIcons = {
  friendly: 'i-lucide-smile',
  professional: 'i-lucide-briefcase',
  playful: 'i-lucide-party-popper',
} as const
const chosenVoice = computed(() =>
  voiceOptions.find((option) => form.voice === t(`onboarding.voiceValue.${option}`)),
)
const attentionTarget = ref('')
const saved = ref(false)
const formError = ref('')
const { onFormError, watchError } = useFormFeedback()
watchError(formError)
watchError(localError, 'warning')
const profileDirty = computed(() => JSON.stringify(form) !== baseline.value)
const dirty = computed(() => profileDirty.value)
// The one save button stores the whole profile, rules included.
async function saveAll() {
  return profileDirty.value ? await save() : true
}
const focusTarget = computed(() => {
  if (route.query.attention !== 'planner') return ''
  const value = route.query.focus
  return typeof value === 'string' && [
    'industry', 'audience', 'fact-text', 'fact-source', 'fact-confirmation', 'product', 'required',
  ].includes(value) ? value : ''
})
const showAllRequired = computed(() =>
  route.query.attention === 'planner' && route.query.required === '1',
)
function hasAttention(target: string) {
  if (attentionTarget.value !== target && !showAllRequired.value) return false
  const fact = form.facts[0]
  if (target === 'industry') return !form.industry.trim()
  if (target === 'audience') return !form.audience.trim()
  if (target === 'fact-text') return !fact?.text.trim()
  if (target === 'fact-source') return !fact?.source.trim()
  if (target === 'fact-confirmation') return !fact?.verified
  return false
}
function firstIncompleteTarget() {
  const fact = form.facts[0]
  if (!form.industry.trim()) return 'industry'
  if (!form.audience.trim()) return 'audience'
  if (!fact?.text.trim()) return 'fact-text'
  if (!fact?.source.trim()) return 'fact-source'
  if (!fact?.verified) return 'fact-confirmation'
  return ''
}
async function focusRequiredField(target: string) {
  if (!import.meta.client || !target) return
  activeTab.value = target === 'industry' || target === 'audience' ? 'profile' : 'facts'
  if (showAllRequired.value || target === 'required' || target.startsWith('fact-')) {
    openAccordion.value = 'facts'
    if (!form.facts.length) addFact('product')
    else editingFactId.value = form.facts[0]!.id
  }
  attentionTarget.value = target
  await nextTick()
  const focusId = target === 'required' ? firstIncompleteTarget() : target
  document.getElementById(`${focusId}-input`)?.focus()
}
watch(
  () => route.hash,
  (hash) => {
    if (hash === '#facts') {
      activeTab.value = 'facts'
      openAccordion.value = 'facts'
    }
  },
  { immediate: true },
)
const leaveOpen = ref(false)
let resolveLeave: ((allow: boolean) => void) | undefined
const schema = z.object({
  name: z.string().min(2, t('brand.nameRequired')),
  city: z.string().min(2, t('brand.cityRequired')),
  description: z.string().min(10, t('brand.descriptionRequired')),
  voice: z.string(),
  audience: z.string(),
  industry: z.string().max(200),
  goals: z
    .array(z.string().trim().min(2, t('brand.goalMinLength')).max(120))
    .max(10),
  facts: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string().max(1000),
        source: z.string().max(500),
        verified: z.boolean(),
      }),
    )
    .max(100),
  status: z.enum(['active', 'archived']),
})
function validResearchSource(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}
async function save(): Promise<boolean> {
  formError.value = ''
  const snapshot = structuredClone(toRaw(form))
  snapshot.guardrails = (snapshot.guardrails || []).map((rule) => rule.trim()).filter(Boolean)
  snapshot.researchSources = [
    ...new Set((snapshot.researchSources || []).map((url) => url.trim())),
  ].filter(Boolean)
  if (snapshot.researchSources.some((url) => !validResearchSource(url))) {
    notify(t('brand.researchSourceInvalid'))
    return false
  }
  const problem = snapshot.facts.map(factInputProblem).find(Boolean)
  if (problem) {
    notify(t(problem))
    return false
  }
  if (
    await commit((d) => {
      d.brand = snapshot
    })
  ) {
    clear()
    Object.assign(form, structuredClone(toRaw(data.value.brand)))
    baseline.value = JSON.stringify(form)
    saved.value = true
    notify(t('brand.identitySaved'))
    await refreshNuxtData('monthly-planner')
    return true
  } else {
    formError.value = t('brand.saveError')
    return false
  }
}
const goalSuggestions = computed(() =>
  ['bookings', 'followers', 'offers', 'trust']
    .map((key) => t(`brand.goalSuggestion.${key}`))
    .filter((goal) => !form.goals.includes(goal)),
)
function addGoal() {
  if (form.goals.length < 10) form.goals.push('')
}
function removeGoal(index: number) {
  form.goals.splice(index, 1)
}
// The three things a business states about itself, each added with its own
// button so nobody has to discover a type picker. An offer starts today, since
// it is almost always added for something running now.
const factKinds = [
  { kind: 'product', icon: 'i-lucide-shopping-bag' },
  { kind: 'offer', icon: 'i-lucide-tag' },
  { kind: 'fact', icon: 'i-lucide-info' },
] as const
type FactKind = (typeof factKinds)[number]['kind']
function factKindOf(fact: BrandFact): FactKind {
  return fact.kind === 'offer' || fact.kind === 'product' ? fact.kind : 'fact'
}
// Which kind the list shows. Adding an entry switches to its kind so the new
// card is always in view.
// One tab per kind, each with its own list and its own add button.
const factFilter = ref<FactKind>(factKinds[0].kind)
const factFilters = computed(() =>
  factKinds.map((option) => ({
    value: option.kind,
    icon: option.icon,
    label: t(`brand.filter.${option.kind}`),
    count: form.facts.filter((fact) => factKindOf(fact) === option.kind).length,
  })),
)
const visibleFacts = computed(() =>
  form.facts
    .map((fact, index) => ({ fact, index }))
    .filter(({ fact }) => factKindOf(fact) === factFilter.value),
)
// The list shows each entry as a short card; the full form opens in a modal.
const editingFactId = ref<string | null>(null)
const editingIndex = computed(() => form.facts.findIndex((fact) => fact.id === editingFactId.value))
const editingFact = computed(() => form.facts[editingIndex.value])
// Runs once everything it touches (the fact tabs and editor) exists: an
// immediate run earlier hit factFilter before it was declared.
watch(focusTarget, (target) => { void focusRequiredField(target) }, { immediate: true })
const factModalOpen = computed({
  get: () => !!editingFact.value,
  set: (open: boolean) => {
    if (!open) editingFactId.value = null
  },
})
function removeFact(index: number) {
  form.facts.splice(index, 1)
  editingFactId.value = null
}
// The business confirms each detail before it is saved; saving without the
// check marks the checkbox instead.
const factCheckMissing = ref(false)
watch(() => editingFact.value?.verified, () => { factCheckMissing.value = false })
watch(editingFactId, () => { factCheckMissing.value = false })
async function saveFact() {
  if (!editingFact.value?.verified) {
    factCheckMissing.value = true
    return
  }
  if (!(await saveAll())) return
  editingFactId.value = null
}
function factPrice(fact: BrandFact) {
  return fact.amountCents == null ? '' : formatMoney(fact.amountCents / 100, fact.currency || 'EUR')
}
function addFact(kind: FactKind) {
  factFilter.value = kind
  form.facts.push({
    id: crypto.randomUUID(),
    text: '',
    source: t('brand.defaultSource'),
    verified: false,
    kind,
    validFrom: kind === 'offer' ? new Date().toISOString().slice(0, 10) : null,
    validUntil: null,
  })
  editingFactId.value = form.facts.at(-1)!.id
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
  await saveAll()
  if (!dirty.value) finishLeave(true)
}
function addResearchSource() {
  if ((form.researchSources || []).length < 10) (form.researchSources ||= []).push('')
}
function invalidateFact(fact: BrandFact) {
  fact.verified = false
  fact.state = 'proposed'
}
function setPrice(fact: BrandFact, value: string | number) {
  const amount = Number(value)
  fact.amountCents =
    value !== '' && Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null
  fact.currency = fact.amountCents == null ? null : 'CHF'
  invalidateFact(fact)
}
</script>
<template>
  <DashboardPage
    :title="t('brand.title')"
    :toolbar-border="false"
  >
    <div class="mx-auto w-full max-w-5xl">
      <div class="min-w-0 space-y-4">
      <div class="flex items-center gap-2 border-b border-default">
        <UTabs
          v-model="tab"
          :items="tabs"
          :content="false"
          variant="link"
          class="min-w-0 flex-1"
          :aria-label="t('brand.sections')"
          :ui="{ list: 'border-0 flex-nowrap', trigger: 'min-w-0 flex-1 justify-center', label: 'truncate' }"
        />
      </div>
      <UCard :ui="{ body: 'p-5 sm:p-7' }"
        ><UForm
          id="brand-form"
          :schema="schema"
          :state="form"
          class="space-y-6"
          @submit="saveAll"
          @error="onFormError"
          ><div class="flex gap-3 items-center mb-2">
            <UAvatar :icon="currentTab.icon" size="md" />
            <h2 class="text-base font-semibold">{{ currentTab.label }}</h2>
          </div>
          <div v-if="activeTab === 'profile'" class="space-y-6">
          <UFormField :label="t('brand.name')" name="name" required
            ><UInput v-model="form.name" class="w-full" maxlength="120"
          /></UFormField>
          <div class="grid sm:grid-cols-2 gap-5">
            <UFormField :label="t('brand.city')" name="city" required
              ><UInput
                v-model="form.city"
                class="w-full"
                :placeholder="t('brand.cityPlaceholder')" /></UFormField
            ><UFormField id="industry" :label="t('brand.industry')" name="industry" required
              ><UInput
                id="industry-input"
                v-model="form.industry"
                class="w-full"
                :class="{ 'rounded-lg ring-2 ring-success ring-offset-2 animate-pulse': hasAttention('industry') }"
                :placeholder="t('brand.industryPlaceholder')"
            /></UFormField>
          </div>
          <UFormField
            :label="t('brand.offer')"
            name="description"
            :description="t('brand.offerDescription')"
            required
            ><UTextarea
              v-model="form.description"
              :rows="4"
              maxlength="2000"
              class="w-full" /><BriefImprove
              paid
              class="mt-2"
              field="description"
              :text="form.description"
              :business="briefContext"
              @apply="form.description = $event" /></UFormField>
          <!-- Every required field sits on this first tab, so the business can
               finish the essentials here; the other tabs are optional. -->
          <UFormField id="audience" :label="t('brand.audience')" name="audience" required
            ><UTextarea
              id="audience-input"
              v-model="form.audience"
              :rows="2"
              maxlength="1000"
              class="w-full max-sm:[&_textarea]:min-h-24"
              :class="{ 'rounded-lg ring-2 ring-success ring-offset-2 animate-pulse': hasAttention('audience') }"
              :placeholder="t('brand.audiencePlaceholder')"
          /><BriefImprove
              paid
              class="mt-2"
              field="audience"
              :text="form.audience"
              :business="briefContext"
              @apply="form.audience = $event" /></UFormField>
          <UFormField :label="t('onboarding.voice')" :description="t('brand.voiceHint')">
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
            <!-- A tone written before these choices existed is kept and shown, so
                 nothing the business wrote is lost until it picks a choice. -->
            <p v-if="form.voice.trim() && !chosenVoice" class="mt-2 text-xs text-muted">
              {{ t('brand.voiceCurrent', { voice: form.voice }) }}
            </p>
          </UFormField>
          <div class="space-y-3">
            <div>
              <h3 class="text-sm font-semibold">{{ t('brand.goals') }}</h3>
              <p class="text-sm text-muted">{{ t('brand.goalsDescription') }}</p>
            </div>
            <div v-for="(_, i) in form.goals" :key="i" class="flex gap-2">
              <UInput
                v-model="form.goals[i]"
                class="w-full"
                :placeholder="t('brand.goalPlaceholder')"
              />
              <UButton
                color="neutral"
                variant="ghost"
                icon="i-lucide-trash-2"
                :aria-label="t('brand.removeGoal', { index: i + 1 })"
                @click="removeGoal(i)"
              />
            </div>
            <!-- Ready-made goals a click adds; writing one's own stays possible. -->
            <div v-if="form.goals.length < 10" class="flex flex-wrap items-center gap-2">
              <span v-if="goalSuggestions.length" class="text-xs text-muted">{{ t('brand.goalSuggestions') }}</span>
              <UButton
                v-for="goal in goalSuggestions"
                :key="goal"
                color="neutral"
                variant="outline"
                size="sm"
                icon="i-lucide-plus"
                class="rounded-full"
                @click="form.goals.push(goal)"
                >{{ goal }}</UButton
              >
              <UButton variant="ghost" size="sm" icon="i-lucide-pencil" class="ml-auto" @click="addGoal">
                {{ t('brand.addGoal') }}
              </UButton>
            </div>
          </div>
          </div>
          <UAccordion
v-if="activeTab === 'facts'"
            id="facts"
            v-model="openAccordion"
            class="border-b border-default"
            :items="[{ label: t('brand.facts'), slot: 'facts', value: 'facts' }]"
            ><template #facts
              ><div class="space-y-4 pb-4">
                <p class="text-sm text-muted leading-relaxed">
                  {{ t('brand.factsDescription') }}
                </p>
                <div class="flex flex-wrap gap-2" role="tablist" :aria-label="t('brand.filterLabel')">
                  <UButton
                    v-for="option in factFilters"
                    :key="option.value"
                    size="sm"
                    :icon="option.icon"
                    role="tab"
                    :aria-selected="factFilter === option.value"
                    :color="factFilter === option.value ? 'primary' : 'neutral'"
                    :variant="factFilter === option.value ? 'solid' : 'outline'"
                    @click="factFilter = option.value"
                    >{{ option.label }}<UBadge
                      :color="factFilter === option.value ? 'neutral' : 'primary'"
                      variant="subtle"
                      size="sm"
                      >{{ option.count }}</UBadge
                    ></UButton
                  >
                </div>
                <p v-if="!visibleFacts.length" class="rounded-lg border border-dashed border-default p-4 text-sm text-muted">
                  {{ t('brand.filterEmpty') }}
                </p>
                <div class="grid gap-2">
                  <UButton
                    v-for="{ fact } in visibleFacts"
                    :key="fact.id"
                    color="neutral"
                    variant="outline"
                    class="w-full items-start gap-3 p-3 text-left font-normal"
                    @click="editingFactId = fact.id"
                  >
                    <UIcon
                      :name="factKinds.find((option) => option.kind === factKindOf(fact))!.icon"
                      class="mt-0.5 size-5 shrink-0 text-primary"
                    />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-sm font-medium text-highlighted">{{
                        fact.text.trim() || t(`brand.kindPlaceholder.${factKindOf(fact)}`)
                      }}</span>
                      <span class="mt-0.5 block text-xs text-muted">
                        {{ t(`brand.kind.${factKindOf(fact)}`) }}
                        <template v-if="factPrice(fact)"> · {{ factPrice(fact) }}</template>
                        <template v-if="factKindOf(fact) === 'offer' && fact.validFrom">
                          · {{ fact.validFrom }} – {{ fact.validUntil || '…' }}</template
                        >
                      </span>
                    </span>
                    <UBadge
                      :color="fact.verified ? 'success' : 'warning'"
                      variant="subtle"
                      size="sm"
                      class="shrink-0"
                      >{{ fact.verified ? t('brand.confirmedByBusiness') : t('brand.awaitingConfirmation') }}</UBadge
                    >
                  </UButton>
                </div>
                <UModal
                  v-model:open="factModalOpen"
                  :title="editingFact ? t(`brand.kind.${factKindOf(editingFact)}`) : ''"
                  :ui="{ content: 'sm:max-w-xl' }"
                >
                  <template #body>
                    <div v-for="fact in editingFact ? [editingFact] : []" :key="fact.id" class="space-y-3">
                      <template v-for="i in [editingIndex]" :key="i">
                  <UFormField
                    :label="t(`brand.kindText.${factKindOf(fact)}`)"
                    :description="t(`brand.kindHint.${factKindOf(fact)}`)"
                    required
                    ><UTextarea
                      :id="i === 0 ? 'fact-text-input' : undefined"
                      v-model="fact.text"
                      class="w-full"
                      :class="{ 'rounded-lg ring-2 ring-success ring-offset-2 animate-pulse': i === 0 && hasAttention('fact-text') }"
                      :rows="2"
                      maxlength="1000"
                      :placeholder="t(`brand.kindPlaceholder.${factKindOf(fact)}`)"
                      @update:model-value="invalidateFact(fact)" /><BriefImprove
                      paid
                      class="mt-2"
                      field="fact"
                      :text="fact.text"
                      :business="briefContext"
                      @apply="fact.text = $event; invalidateFact(fact)" /></UFormField
                  ><!-- The source has a default; it is only asked for when missing. -->
                  <UFormField v-if="!fact.source.trim()" :label="t('brand.source')" required
                    ><UInput
                      :id="i === 0 ? 'fact-source-input' : undefined"
                      v-model="fact.source"
                      class="w-full"
                      maxlength="500"
                      :class="{ 'rounded-lg ring-2 ring-success ring-offset-2 animate-pulse': i === 0 && hasAttention('fact-source') }"
                      @update:model-value="invalidateFact(fact)"
                  /></UFormField>
                  <div v-if="factKindOf(fact) === 'offer'" class="grid sm:grid-cols-2 gap-3">
                    <UFormField :label="t('brand.validFromLabel')" required>
                      <UInput
                        type="date"
                        :model-value="fact.validFrom || ''"
                        class="w-full"
                        @update:model-value="
                          (value) => {
                            fact.validFrom = String(value) || null
                            invalidateFact(fact)
                          }
                        "
                      />
                    </UFormField>
                    <UFormField :label="t('brand.validUntilLabel')" required>
                      <UInput
                        type="date"
                        :model-value="fact.validUntil || ''"
                        class="w-full"
                        @update:model-value="
                          (value) => {
                            fact.validUntil = String(value) || null
                            invalidateFact(fact)
                          }
                        "
                      />
                    </UFormField>
                  </div>
                  <UFormField
                    v-if="fact.kind === 'offer'"
                    :label="t('brand.price')"
                    :description="t('brand.priceDescription')"
                  >
                    <UInput
                      type="number"
                      min="0.01"
                      max="1000000"
                      step="0.01"
                      :model-value="fact.amountCents == null ? '' : String(fact.amountCents / 100)"
                      @update:model-value="(value) => setPrice(fact, value)"
                    />
                  </UFormField>
                  <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0">
                    <UCheckbox
                      :id="i === 0 ? 'fact-confirmation-input' : undefined"
                      v-model="fact.verified"
                      :color="factCheckMissing ? 'error' : 'primary'"
                      :label="`${t('brand.checkedInformation')} *`"
                      :ui="factCheckMissing ? { base: 'ring-2 ring-error/70', label: 'text-error' } : undefined"
                      :aria-invalid="factCheckMissing || undefined"
                      :class="{ 'rounded-lg ring-2 ring-success ring-offset-2 animate-pulse': i === 0 && hasAttention('fact-confirmation') }"
                    />
                    </div><UButton
                      color="neutral"
                      variant="ghost"
                      icon="i-lucide-trash-2"
                      :aria-label="t('brand.removeDetail', { index: i + 1 })"
                      @click="removeFact(i)"
                    /></div>
                      </template>
                    </div>
                  </template>
                  <template #footer>
                    <div class="flex w-full justify-end gap-2">
                      <UButton color="neutral" variant="ghost" @click="factModalOpen = false">{{ t('brand.factModalClose') }}</UButton>
                      <UButton icon="i-lucide-check" :loading="syncing" @click="saveFact">{{ t('common.save') }}</UButton>
                    </div>
                  </template>
                </UModal>
<div class="flex flex-wrap justify-end gap-2">
                  <UButton
                    variant="outline"
                    :icon="factKinds.find((option) => option.kind === factFilter)!.icon"
                    @click="addFact(factFilter)"
                    >{{ t(`brand.add.${factFilter}`) }}</UButton
                  >
                </div>
              </div></template
            ></UAccordion
          >
          <div v-if="activeTab === 'rules'">
          <UAccordion class="border-b border-default" :items="[{ label: t('brand.researchSources'), slot: 'sources', value: 'sources' }]">
            <template #sources>
              <div class="space-y-3 pb-4">
                <p class="text-sm text-muted leading-relaxed">
                  {{ t('brand.researchDescription') }}
                </p>
                <div v-for="(_, i) in form.researchSources || []" :key="i" class="flex gap-2">
                  <UInput
                    v-model="form.researchSources![i]"
                    type="url"
                    inputmode="url"
                    maxlength="500"
                    :placeholder="t('brand.researchSourcePlaceholder')"
                    :aria-label="t('brand.sourceNumber', { index: i + 1 })"
                    class="flex-1"
                  />
                  <UButton
                    icon="i-lucide-x"
                    color="neutral"
                    variant="ghost"
                    :aria-label="t('brand.removeSource', { index: i + 1 })"
                    @click="form.researchSources!.splice(i, 1)"
                  />
                </div>
                <UButton
                  variant="outline"
                  icon="i-lucide-plus"
                  class="ml-auto flex"
                  :disabled="(form.researchSources?.length || 0) >= 10"
                  @click="addResearchSource"
                  >{{ t('brand.addSource') }}</UButton
                >
              </div>
            </template>
          </UAccordion>
          <UAccordion class="border-b border-default" :items="[{ label: t('brand.eventResearch'), slot: 'events', value: 'events' }]">
            <template #events>
              <div class="space-y-3 pb-4">
                <p class="text-sm text-muted leading-relaxed">
                  {{ t('brand.eventResearchDescription') }}
                </p>
                <UCheckbox
                  v-model="form.eventResearch.enabled"
                  :label="t('brand.eventResearchEnabled')"
                  :description="t('brand.eventResearchEnabledHint')"
                />
                <div class="space-y-2 ps-6">
                  <UCheckbox
                    v-for="category in eventCategories"
                    :key="category"
                    v-model="form.eventResearch.categories[category]"
                    :disabled="!form.eventResearch.enabled"
                    :label="t(`brand.eventCategory.${category}`)"
                    :description="t(`brand.eventCategoryHint.${category}`)"
                  />
                </div>
              </div>
            </template>
          </UAccordion>
          <UAccordion class="border-b border-default" :items="[{ label: t('brand.videoDeliverables'), slot: 'videos', value: 'videos' }]">
            <template #videos>
              <div class="space-y-3 pb-4">
                <p class="text-sm text-muted leading-relaxed">
                  {{ t('brand.videoDeliverablesDescription') }}
                </p>
                <UCheckbox
                  v-model="form.videoDeliverables.enabled"
                  :label="t('brand.videoDeliverablesEnabled')"
                  :description="t('brand.videoDeliverablesEnabledHint')"
                />
              </div>
            </template>
          </UAccordion>
          <UAccordion class="border-b border-default" :items="[{ label: t('brand.guardrails'), slot: 'guardrails', value: 'guardrails' }]">
            <template #guardrails>
              <div class="space-y-3 pb-4">
                <p class="text-sm text-muted">
                  {{ t('brand.guardrailsDescription') }}
                </p>
                <div v-for="(_, i) in form.guardrails || []" :key="i" class="flex gap-2">
                  <UInput
                    v-model="form.guardrails![i]"
                    :aria-label="t('brand.guidanceNumber', { index: i + 1 })"
                    maxlength="500"
                    class="flex-1"
                  />
                  <UButton
                    icon="i-lucide-x"
                    color="neutral"
                    variant="ghost"
                    :aria-label="t('brand.removeGuidance', { index: i + 1 })"
                    @click="form.guardrails!.splice(i, 1)"
                  />
                </div>
                <UButton
                  variant="outline"
                  icon="i-lucide-plus"
                  class="ml-auto flex"
                  :disabled="(form.guardrails?.length || 0) >= 20"
                  @click="(form.guardrails ||= []).push('')"
                  >{{ t('brand.addGuidance') }}</UButton
                >
              </div>
            </template>
          </UAccordion>
          </div>
          <div class="-mx-5 flex items-center justify-between gap-3 border-t border-default px-5 pt-4 sm:-mx-7 sm:px-7">
            <span role="status" class="min-w-0 flex-1 truncate text-xs text-muted">{{
              dirty
                ? t('brand.unsaved')
                : saved
                  ? t('brand.identitySaved')
                  : t('brand.savedInAccount')
            }}</span
            ><UButton
              :loading="syncing"
              type="submit"
              :icon="dirty ? 'i-lucide-save' : 'i-lucide-check'"
              :variant="dirty ? 'solid' : 'soft'"
              :disabled="!dirty"
              class="shrink-0"
              >{{ dirty ? t('brand.saveIdentity') : t('brand.allSaved') }}</UButton
            >
          </div></UForm
        ></UCard
      >
            </div>
    </div>
    <!-- On a phone or tablet the save row sits a long scroll below the fields,
         so while there are unsaved changes this bar keeps saving in reach. It
         submits the same form, so validation and saving stay in one place. -->
    <div
      v-if="dirty"
      class="sticky bottom-2 z-10 mt-4 flex items-center gap-3 rounded-lg border border-default bg-default/95 py-2 ps-3 pe-2 shadow-sm backdrop-blur lg:hidden"
    >
      <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ t('brand.unsaved') }}</span>
      <UButton form="brand-form" type="submit" :loading="syncing" icon="i-lucide-check" class="shrink-0">{{
        t('brand.saveIdentity')
      }}</UButton>
    </div>
    <UnsavedChangesModal
      v-if="pendingTab"
      :open="!!pendingTab"
      :saving="syncing"
      @update:open="closeTabGuard"
      @save="saveAndSwitch"
      @discard="discardAndSwitch"
    />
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
