<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'

definePageMeta({ layout: 'admin', middleware: 'superadmin' })
const { t } = useI18n()
const { showError } = useFormFeedback()
useSeoMeta({ title: () => `${t('admin.nav.funnel')} · Framic Admin`, robots: 'noindex, nofollow' })

type Steps = { signups: number; checkout: number; first_payment: number; exported: number; second_payment: number }
type Funnel = { total: Steps; sources: Array<Steps & { source: string; campaign: string }> }

const today = new Date().toISOString().slice(0, 10)
const monthStart = `${today.slice(0, 8)}01`
// The period lives in the URL, so it survives a reload.
const route = useRoute()
const router = useRouter()
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const range = reactive({
  from: isDate(route.query.from) ? route.query.from : monthStart,
  to: isDate(route.query.to) ? route.query.to : today,
})
watch(range, () => {
  router.replace({ query: { ...route.query, from: range.from, to: range.to } })
})
const { data, error } = await useFetch<Funnel>('/api/admin/funnel', {
  lazy: true,
  key: 'admin-funnel',
  query: computed(() => ({ from: range.from, to: range.to })),
})
watch(error, (value) => {
  if (value) showError(t('admin.funnel.loadFailed'))
}, { immediate: true })

const stepKeys = ['signups', 'checkout', 'first_payment', 'exported', 'second_payment'] as const
const stepIcons: Record<typeof stepKeys[number], string> = {
  signups: 'i-lucide-user-plus',
  checkout: 'i-lucide-shopping-cart',
  first_payment: 'i-lucide-credit-card',
  exported: 'i-lucide-send',
  second_payment: 'i-lucide-repeat',
}
const number = new Intl.NumberFormat('sq-XK')
// Each step as a share of the signups, so a drop between two steps shows.
function share(value: number, signups: number) {
  return signups ? `${Math.round((value / signups) * 100)}%` : '–'
}
const steps = computed(() => {
  const total = data.value?.total
  if (!total) return []
  return stepKeys.map(key => ({
    key,
    icon: stepIcons[key],
    label: t(`admin.funnel.step.${key}`),
    value: number.format(total[key]),
    share: share(total[key], total.signups),
  }))
})

const columns = computed<TableColumn<Funnel['sources'][number]>[]>(() => [
  {
    accessorKey: 'source',
    header: t('admin.funnel.source'),
    cell: ({ row }) => row.original.campaign
      ? `${row.original.source} · ${row.original.campaign}`
      : row.original.source === 'direct' ? t('admin.funnel.direct') : row.original.source,
  },
  ...stepKeys.map(key => ({
    accessorKey: key,
    header: t(`admin.funnel.step.${key}`),
    cell: ({ row }: { row: { original: Steps } }) => key === 'signups'
      ? number.format(row.original[key])
      : `${number.format(row.original[key])} (${share(row.original[key], row.original.signups)})`,
  })),
])
</script>

<template>
  <AdminPage :title="t('admin.nav.funnel')">
    <UCard class="shrink-0" :ui="{ header: 'px-4 py-3 sm:px-5', body: 'p-4 sm:p-5 space-y-4' }">
      <template #header>
        <UUser
          :name="t('admin.funnel.title')"
          :description="t('admin.funnel.description')"
          :avatar="{ icon: 'i-lucide-filter', size: 'sm' }"
        />
      </template>
      <UForm :state="range" class="flex flex-wrap items-end gap-3">
        <UFormField name="from" :label="t('admin.ai.from')" class="min-w-36 flex-1">
          <UInput v-model="range.from" type="date" :max="range.to" class="w-full" />
        </UFormField>
        <UFormField name="to" :label="t('admin.ai.to')" class="min-w-36 flex-1">
          <UInput v-model="range.to" type="date" :min="range.from" :max="today" class="w-full" />
        </UFormField>
      </UForm>
      <UPageGrid v-if="steps.length" class="grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        <UCard v-for="step in steps" :key="step.key" variant="subtle" :ui="{ body: 'p-3 sm:p-4' }" :data-testid="`funnel-${step.key}`">
          <div class="flex items-center gap-2 text-xs text-muted">
            <UIcon :name="step.icon" class="size-4" />
            <span>{{ step.label }}</span>
          </div>
          <p class="mt-2 flex items-baseline gap-2">
            <span class="text-2xl font-semibold tabular-nums">{{ step.value }}</span>
            <span v-if="step.key !== 'signups'" class="text-sm text-muted tabular-nums">{{ step.share }}</span>
          </p>
        </UCard>
      </UPageGrid>
    </UCard>

    <UCard :ui="{ header: 'px-4 py-3 sm:px-5', body: 'p-0' }">
      <template #header>
        <UUser
          :name="t('admin.funnel.bySource')"
          :description="t('admin.funnel.bySourceDescription')"
          :avatar="{ icon: 'i-lucide-megaphone', size: 'sm' }"
        />
      </template>
      <UTable :data="data?.sources ?? []" :columns="columns" :loading="!data && !error" :empty="t('admin.funnel.empty')" />
    </UCard>
  </AdminPage>
</template>
