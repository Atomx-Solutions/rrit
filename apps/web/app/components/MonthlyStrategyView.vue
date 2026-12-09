<script setup lang="ts">
import type { SlotBrief } from '~~/shared/schemas/monthly-plan'
import { readableText } from '~/utils/readable-text'

const props = defineProps<{
  strategy: { objective: string; audience: string; rationale: string; slots: SlotBrief[] }
  assets: Array<{ id: string; name: string; url: string }>
}>()
const { t } = useI18n()

const intentLabels: Record<string, string> = {
  educate: t('strategy.intent.educate'),
  inspire: t('strategy.intent.inspire'),
  trust: t('strategy.intent.trust'),
  conversation: t('strategy.intent.conversation'),
  product: t('strategy.intent.product'),
  behind_the_scenes: t('strategy.intent.behind_the_scenes'),
  local_relevance: t('strategy.intent.local_relevance'),
  conversion: t('strategy.intent.conversion'),
}
const assetMap = computed(() => new Map(props.assets.map((asset) => [asset.id, asset])))
const copy = (value: string) => readableText(value)
</script>

<template>
  <UContainer as="div" class="space-y-6 !max-w-none !p-0">
    <UCard
      as="section"
      class="overflow-hidden rounded-2xl border border-default bg-default"
      :ui="{ root: 'ring-0', body: 'p-0' }"
    >
      <div class="border-b border-default bg-elevated/40 p-4">
        <div class="flex items-center gap-2 text-sm text-primary">
          <UIcon name="i-lucide-compass" class="size-4" /> {{ t('legacy.strategyMonth') }}
        </div>
        <h3 class="mt-2 max-w-4xl text-base font-semibold text-highlighted">
          {{ copy(strategy.objective) }}
        </h3>
        <!-- The month in a few lines; the posts below carry the detail. -->
        <p class="mt-2 line-clamp-3 max-w-4xl text-sm leading-6 text-muted">{{ copy(strategy.rationale) }}</p>
      </div>
    </UCard>

    <UContainer as="section" class="!max-w-none !p-0">
      <div class="flex items-end justify-between gap-3">
        <div>
          <h3 class="text-lg font-semibold text-highlighted">{{ t('strategy.everyPostTask') }}</h3>
        </div>
        <UBadge color="neutral" variant="subtle">{{ strategy.slots.length }} {{ t('content.post') }}</UBadge>
      </div>
      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <UCard
          v-for="(slot, index) in strategy.slots"
          :key="`${slot.day}-${slot.time}-${slot.channel}`"
          as="article"
          class="rounded-xl border border-default bg-default p-3.5"
          :ui="{ root: 'ring-0', body: 'p-0' }"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-3">
              <span
                class="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-sm font-semibold text-primary"
              >
                {{ index + 1 }}
              </span>
              <div>
                <div class="flex flex-wrap gap-1.5">
                  <UBadge
                    :color="slot.channel === 'Instagram' ? 'primary' : 'info'"
                    variant="subtle"
                  >
                    {{ slot.channel }}
                  </UBadge>
                  <UBadge color="neutral" variant="outline">{{ intentLabels[slot.intent] }}</UBadge>
                </div>
                <h4 class="mt-2 font-semibold text-highlighted">{{ copy(slot.topic) }}</h4>
              </div>
            </div>
            <span class="shrink-0 text-xs text-muted">{{ t('strategy.day') }} {{ slot.day }} · {{ slot.time }}</span>
          </div>

          <blockquote
            class="mt-4 border-l-2 border-primary/50 pl-3 text-sm font-medium leading-6 text-toned"
          >
            {{ copy(slot.hook) }}
          </blockquote>

          <div
            v-if="slot.requiredAssetId && assetMap.get(slot.requiredAssetId)"
            class="mt-4 flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-3"
          >
            <MediaImage
              :src="assetMap.get(slot.requiredAssetId)!.url"
              :alt="assetMap.get(slot.requiredAssetId)!.name"
              class="size-12 shrink-0 rounded-lg object-cover"
              width="48"
              height="48"
            />
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('strategy.selectedPhoto') }}</span>
              <strong class="block truncate text-sm text-highlighted">{{
                assetMap.get(slot.requiredAssetId)!.name
              }}</strong>
            </div>
          </div>

          <details class="mt-4 rounded-xl border border-default px-3.5 py-3">
            <summary class="cursor-pointer text-sm font-medium text-highlighted">
              {{ t('legacy.whyChannelTime') }}
            </summary>
            <div class="mt-3 space-y-2 text-xs leading-5 text-muted">
              <p>{{ copy(slot.platformRationale) }}</p>
              <p>{{ copy(slot.timingRationale) }}</p>
            </div>
          </details>
        </UCard>
      </div>
    </UContainer>
  </UContainer>
</template>
