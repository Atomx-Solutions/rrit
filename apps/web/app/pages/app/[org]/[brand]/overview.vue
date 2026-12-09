<script setup lang="ts">
import { formatDate } from '~~/shared/utils/format'
import { contentActivityDate } from '~/utils/content-activity'
import { monthlyPlannerPath } from '~/utils/creation-route'
import { metaConnectionView } from '~/utils/meta-connection-view'
definePageMeta({ layout: 'dashboard', middleware: 'workspace' })
const { data, base } = useWorkspace()
const { t, locale } = useI18n()
// Picks the singular or plural copy, so a single post never reads as "1 posts".
const counted = (key: string, count: number, params: Record<string, string | number>) =>
  t(`${key}${count === 1 ? 'One' : 'Many'}`, { ...params, count })
useSeoMeta({ title: () => `${t('overview.title')} · Framic` })
// The Meta card is below the main overview; do not block navigation for it.
const { data: meta, status: metaStatus } = useFetch('/api/meta/status', {
  key: 'meta-status',
  lazy: true,
  server: false,
})
const connectionView = computed(() => metaConnectionView(metaStatus.value, meta.value?.connection))
const { data: tiktok } = await useFetch('/api/tiktok/status', { lazy: true, key: 'tiktok-status' })
const { data: instagram } = useFetch('/api/instagram/status', { lazy: true, key: 'instagram-status' })
// Instagram publishes through its own login or through the Facebook page it
// belongs to, so either one counts as connected.
const instagramAccount = computed(() => {
  if (instagram.value?.connection?.status === 'connected')
    return instagram.value.connection.username || instagram.value.connection.instagramId
  return meta.value?.connection?.status === 'connected' ? meta.value.connection.instagramUsername || null : null
})
// A connection made in another tab shows here as soon as this tab is back in
// view, instead of waiting for a reload.
function refreshConnectionsWhenVisible() {
  if (document.visibilityState === 'visible') void refreshNuxtData(['meta-status', 'tiktok-status'])
}
onMounted(() => {
  document.addEventListener('visibilitychange', refreshConnectionsWhenVisible)
  window.addEventListener('focus', refreshConnectionsWhenVisible)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', refreshConnectionsWhenVisible)
  window.removeEventListener('focus', refreshConnectionsWhenVisible)
})
// Waiting for the business by the same rule as the planner card: a draft or a
// post sent for approval, unless its video or publishing failed.
const waiting = computed(() =>
  data.value.posts.filter(
    (post) => ['draft', 'review'].includes(post.status) && post.status !== 'failed' && post.video?.status !== 'failed',
  ),
)
// Six overlapped pictures fill a phone-wide card and leave room for the count.
const waitingPreviewCount = 6
const waitingPreview = computed(() => waiting.value.filter((post) => post.image).slice(0, waitingPreviewCount))
const upcoming = computed(() =>
  data.value.posts
    .filter((p) => p.status === 'scheduled')
    .sort((a, b) => (a.scheduledAt || '').localeCompare(b.scheduledAt || '')),
)
const chartDays = 14
const chartBaseline = 40

// Building an Intl.DateTimeFormat is slow on a phone, so keep one per timezone.
const dateKeyFormatters = new Map<string, Intl.DateTimeFormat>()
function dateKey(value: Date | string, timezone: string) {
  let formatter = dateKeyFormatters.get(timezone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    dateKeyFormatters.set(timezone, formatter)
  }
  const date = typeof value === 'string' ? new Date(value) : value
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

function activityDateLabel(key: string, timezone: string) {
  // Albanian month names come back lower-case and are capitalised below.
  const isAlbanian = locale.value === 'sq-XK'
  const formatter = new Intl.DateTimeFormat(isAlbanian ? 'sq-AL' : locale.value === 'en-US' ? 'en-GB' : locale.value, {
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  })
  return formatter
    .formatToParts(new Date(`${key}T12:00:00.000Z`))
    .map((part) => {
      if (!isAlbanian || part.type !== 'month') return part.value
      const firstLetter = part.value.charAt(0)
      return `${firstLetter.toLocaleUpperCase('sq-AL')}${part.value.slice(1)}`
    })
    .join('')
}

const activity = computed(() => {
  const timezone = data.value.preferences.timezone
  const today = new Date()
  // Count posts per day once, instead of re-reading every post for each day.
  const postsPerDay = new Map<string, number>()
  for (const post of data.value.posts) {
    const source = contentActivityDate(post)
    if (!source) continue
    const key = dateKey(source, timezone)
    postsPerDay.set(key, (postsPerDay.get(key) || 0) + 1)
  }
  const days = Array.from({ length: chartDays }, (_, index) => {
    const date = new Date(today)
    date.setHours(12, 0, 0, 0)
    date.setDate(date.getDate() - (chartDays - index - 1))
    const key = dateKey(date, timezone)
    const value = postsPerDay.get(key) || 0

    return {
      key,
      label: activityDateLabel(key, timezone),
      value,
      x: (index / (chartDays - 1)) * 100,
    }
  })
  const max = Math.max(1, ...days.map((day) => day.value))
  return days.map((day) => ({
    ...day,
    y: chartBaseline - (day.value / max) * (chartBaseline - 8),
  }))
})

// Each control point stays between the two days it joins, so the curve never
// swings below an empty day or above a busy one.
function between(value: number, a: number, b: number) {
  return Math.min(Math.max(value, Math.min(a, b)), Math.max(a, b))
}
function smoothPath(points: Array<{ x: number; y: number }>) {
  if (!points.length) return ''
  let path = `M ${points[0]!.x} ${points[0]!.y}`
  for (let index = 0; index < points.length - 1; index++) {
    const previous = points[index - 1] || points[index]!
    const current = points[index]!
    const next = points[index + 1]!
    const following = points[index + 2] || next
    const controlOne = {
      x: current.x + (next.x - previous.x) / 6,
      y: between(current.y + (next.y - previous.y) / 6, current.y, next.y),
    }
    const controlTwo = {
      x: next.x - (following.x - current.x) / 6,
      y: between(next.y - (following.y - current.y) / 6, current.y, next.y),
    }
    path += ` C ${controlOne.x} ${controlOne.y}, ${controlTwo.x} ${controlTwo.y}, ${next.x} ${next.y}`
  }
  return path
}

const activityPath = computed(() => smoothPath(activity.value))
const activityAreaPath = computed(() => `${activityPath.value} L 100 44 L 0 44 Z`)
const activityPeak = computed(() =>
  activity.value.reduce((peak, day) => (day.value > peak.value ? day : peak), activity.value[0]!),
)
const activityTotal = computed(() => activity.value.reduce((total, day) => total + day.value, 0))
// Hovering (or tapping) a day shows its own figure; without it the curve only
// gives a shape. Falls back to the busiest day.
const hoveredKey = ref<string | null>(null)
const hoveredDay = computed(
  () => activity.value.find((day) => day.key === hoveredKey.value) || activityPeak.value,
)
// The readout sits just above its own point. It slides from left-anchored on
// the first day to right-anchored on the last, with a small inset, so it stays
// inside even a narrow phone chart.
const hoveredStyle = computed(() => ({
  left: `${hoveredDay.value.x}%`,
  top: `${(hoveredDay.value.y / 44) * 100}%`,
}))
const readoutInset = 6
const readoutStyle = computed(() => {
  const x = hoveredDay.value.x
  return {
    top: hoveredStyle.value.top,
    left: `calc(${x}% + ${readoutInset - (2 * readoutInset * x) / 100}px)`,
    transform: `translate(-${x}%, -150%)`,
  }
})
const published = computed(() => data.value.posts.filter((p) => p.status === 'published').length)
const anyNetworkConnected = computed(
  () => connectionView.value === 'connected' || !!instagramAccount.value || tiktok.value?.connection?.status === 'connected',
)
// One card says what to do now, so the page answers "what next?" first.
const nextStep = computed(() => {
  const planner = monthlyPlannerPath(base.value)
  if (!data.value.posts.length)
    return { kind: 'first', icon: 'i-lucide-sparkles', title: t('overview.firstPostsTitle'), text: t('overview.firstPostsText'), action: t('overview.firstPostsAction'), to: planner }
  if (waiting.value.length)
    return {
      kind: 'review',
      icon: 'i-lucide-file-check',
      title: counted('monthly.postsAwaitingApproval', waiting.value.length, {}),
      text: t('overview.reviewText'),
      action: t('overview.reviewAction'),
      to: `${base.value}/content`,
    }
  if (upcoming.value[0]) return { kind: 'upcoming' as const }
  if (connectionView.value !== 'loading' && !anyNetworkConnected.value)
    return { kind: 'connect', icon: 'i-lucide-link', title: t('overview.connectTitle'), text: t('overview.connectText'), action: t('overview.connectAction'), to: `${base.value}/social-posts` }
  return { kind: 'more', icon: 'i-lucide-sparkles', title: t('overview.moreTitle'), text: t('overview.moreText'), action: t('content.createPost'), to: planner }
})
const summaries = computed(() => [
  { label: t('overview.awaitingApproval'), value: waiting.value.length, icon: 'i-lucide-clipboard-check', to: `${base.value}/content` },
  { label: t('overview.scheduled'), value: upcoming.value.length, icon: 'i-lucide-calendar-clock', to: `${base.value}/calendar` },
  { label: t('overview.published'), value: published.value, icon: 'i-lucide-rocket', to: `${base.value}/content?status=published` },
])
// Each network in one row: a small spinner while its status is still loading.
const networks = computed(() => [
  {
    name: 'Instagram',
    logo: 'instagram',
    loading: connectionView.value === 'loading' && !instagram.value,
    connected: !!instagramAccount.value,
    detail: instagramAccount.value ? `@${instagramAccount.value}` : '',
    to: `${base.value}/social-posts?channel=Instagram`,
  },
  {
    name: 'Facebook',
    logo: 'facebook',
    loading: connectionView.value === 'loading',
    connected: connectionView.value === 'connected',
    detail: connectionView.value === 'connected' ? meta.value?.connection?.pageName || '' : '',
    to: `${base.value}/social-posts?channel=Facebook`,
  },
  {
    name: 'TikTok',
    logo: 'tiktok',
    loading: !tiktok.value,
    connected: tiktok.value?.connection?.status === 'connected',
    detail: '',
    to: `${base.value}/social-posts?channel=TikTok`,
  },
])
</script>

<template>
  <DashboardPage
    :title="t('overview.title')"
    :description="`${data.brand.name} · ${data.brand.city}`"
    :toolbar-border="false"
  >
    <template #actions
      ><UButton :to="monthlyPlannerPath(base)" icon="i-lucide-plus">{{
        t('content.createPost')
      }}</UButton></template
    >
    <!-- Phone: one column, next step first. Large screens: the next step and
         the networks side by side, then the counts and the chart full width. -->
    <div class="grid gap-4 lg:grid-cols-3 lg:gap-5">
      <UCard v-if="nextStep.kind === 'upcoming' && upcoming[0]" class="lg:col-span-2" :ui="{ body: 'p-5 sm:p-6' }">
        <p class="text-sm font-medium text-primary mb-3">{{ t('overview.nextPost') }}</p>
        <ULink :to="`${base}/content/${upcoming[0].id}`" class="flex items-center gap-4 group">
          <MediaImage :src="upcoming[0].image" alt="" width="72" height="72" class="size-18 shrink-0 rounded-md object-cover" />
          <div class="min-w-0 flex-1">
            <p class="text-sm text-muted mb-1">
              {{ formatDate(upcoming[0].scheduledAt!, data.preferences.timezone, false, locale) }} · {{ upcoming[0].channel }}
            </p>
            <h2 class="text-base font-semibold text-highlighted group-hover:text-primary">{{ upcoming[0].title }}</h2>
          </div>
          <UIcon name="i-lucide-chevron-right" class="size-5 text-muted shrink-0" />
        </ULink>
      </UCard>
      <UCard v-else-if="nextStep.kind !== 'upcoming'" class="overflow-hidden lg:col-span-2" :ui="{ body: 'p-0 sm:p-0' }">
        <div class="relative p-5 sm:p-7">
          <p class="relative text-sm font-medium text-primary">{{ t('overview.nextStep') }}</p>
          <h2 class="relative mt-1 text-xl sm:text-2xl font-semibold text-highlighted leading-tight">
            {{ nextStep.title }}
          </h2>
          <p class="relative mt-1.5 text-sm text-muted">{{ nextStep.text }}</p>
          <!-- The posts waiting are shown, so the business sees what it is about to review. -->
          <div v-if="nextStep.kind === 'review'" class="relative mt-5 flex">
              <MediaImage
                v-for="(post, index) in waitingPreview"
                :key="post.id"
                :src="post.image"
                alt=""
                width="56"
                height="56"
                class="size-14 shrink-0 rounded-lg object-cover shadow-sm ring-2 ring-(--ui-bg)"
                :class="index ? '-ml-3' : ''"
              />
              <span
                v-if="waiting.length > waitingPreview.length"
                class="-ml-3 grid size-14 shrink-0 place-items-center rounded-lg bg-elevated text-sm font-semibold text-highlighted ring-2 ring-(--ui-bg)"
                >+{{ waiting.length - waitingPreview.length }}</span
              >
            </div>
          <UButton :to="nextStep.to" size="lg" block class="relative mt-5 sm:w-auto sm:inline-flex" trailing-icon="i-lucide-arrow-right">{{
            nextStep.action
          }}</UButton>
        </div>
      </UCard>

      <UPageGrid class="grid-cols-3 sm:grid-cols-3 gap-3 lg:col-span-3 lg:gap-px">
        <UPageCard
          v-for="summary in summaries"
          :key="summary.label"
          :to="summary.to"
          :aria-label="`${summary.label}: ${summary.value}`"
          variant="outline"
          class="lg:rounded-none lg:first:rounded-l-lg lg:last:rounded-r-lg hover:z-1"
          :ui="{ container: 'p-3 sm:p-5 gap-2 sm:gap-4 items-center text-center' }"
        >
          <span class="icon-tile size-9 mx-auto">
            <UIcon :name="summary.icon" class="size-[18px]" />
          </span>
          <div>
            <span class="block text-2xl sm:text-3xl font-semibold text-highlighted tabular-nums tracking-tight">{{ summary.value }}</span>
            <span class="mt-0.5 block text-xs sm:text-sm text-muted leading-tight">{{ summary.label }}</span>
          </div>
        </UPageCard>
      </UPageGrid>

      <UCard :ui="{ body: 'p-0 sm:p-0' }" class="overflow-hidden lg:col-span-3">
        <div class="flex flex-wrap items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
          <div>
            <div class="flex items-center gap-2">
              <span class="icon-tile size-8"><UIcon name="i-lucide-chart-spline" class="size-4" /></span>
              <h2 class="text-sm font-semibold">{{ t('overview.activityTitle') }}</h2>
            </div>
            <p class="mt-1 text-sm text-muted">{{ t('overview.activityDescription') }}</p>
          </div>
          <UBadge
            color="primary"
            variant="subtle"
            :label="counted('overview.activityPosts', activityTotal, {})"
          />
        </div>

        <div class="px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
          <div class="relative h-56 overflow-hidden rounded-lg border border-default bg-elevated/20">
            <svg
              class="absolute inset-0 h-full w-full"
              viewBox="0 0 100 44"
              preserveAspectRatio="none"
              role="img"
              :aria-label="t('overview.activityDescription')"
            >
              <defs>
                <linearGradient id="overview-activity-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    class="text-primary"
                    stop-color="currentColor"
                    stop-opacity="0.22"
                  />
                  <stop
                    offset="100%"
                    class="text-primary"
                    stop-color="currentColor"
                    stop-opacity="0.01"
                  />
                </linearGradient>
                <pattern
                  id="overview-activity-grid"
                  width="5"
                  height="11"
                  patternUnits="userSpaceOnUse"
                >
                  <path d="M 5 0 L 0 0 0 11" fill="none" class="stroke-default" stroke-width="0.12" />
                </pattern>
              </defs>
              <rect width="100" height="44" fill="url(#overview-activity-grid)" />
              <path :d="activityAreaPath" fill="url(#overview-activity-fill)" class="text-primary" />
              <path
                :d="activityPath"
                fill="none"
                class="stroke-primary opacity-20"
                stroke-width="4"
                vector-effect="non-scaling-stroke"
              />
              <path
                :d="activityPath"
                fill="none"
                class="stroke-primary"
                stroke-width="1.25"
                vector-effect="non-scaling-stroke"
              />
            </svg>
            <!-- The day being read: a guide down to the axis and its point on the curve. -->
            <div
              class="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 border-l border-dashed border-primary/40 transition-[left] duration-200 ease-out"
              :style="{ left: hoveredStyle.left }"
            />
            <div
              class="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-4 ring-primary/25 transition-[left,top] duration-200 ease-out"
              :style="hoveredStyle"
            />
            <!-- One hit area per day, so every point can be read on mouse and on touch. -->
            <div class="absolute inset-0 flex">
              <UButton
                v-for="day in activity"
                :key="`hit-${day.key}`"
                color="neutral"
                variant="link"
                class="h-full min-w-0 flex-1 rounded-none p-0 pointer-coarse:min-w-0 focus-visible:ring-2 focus-visible:ring-primary/40"
                :aria-label="counted('overview.activityDay', day.value, { date: day.label })"
                @mouseenter="hoveredKey = day.key"
                @focus="hoveredKey = day.key"
                @click="hoveredKey = day.key"
              />
            </div>
            <UBadge
              color="neutral"
              variant="solid"
              class="pointer-events-none absolute whitespace-nowrap shadow transition-[left,top,transform] duration-200 ease-out"
              :style="readoutStyle"
              :label="counted('overview.activityDay', hoveredDay.value, { date: hoveredDay.label })"
            />
          </div>
          <div class="mt-2 flex justify-between px-1 text-[11px] text-muted">
            <span>{{ activity[0]?.label }}</span>
            <span>{{ activity[Math.floor(chartDays / 2)]?.label }}</span>
            <span>{{ activity[chartDays - 1]?.label }}</span>
          </div>

          <div
            class="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted"
          >
            <span>{{
              counted('overview.activityPeak', activityPeak.value, { date: activityPeak.label })
            }}</span>
            <ULink
              :to="`${base}/content`"
              class="inline-flex min-h-11 items-center gap-1 font-medium text-highlighted hover:text-primary sm:min-h-0"
            >
              {{ t('overview.viewAllPosts') }}
              <UIcon name="i-lucide-arrow-right" class="size-3.5" />
            </ULink>
          </div>
          <p v-if="!activityTotal" class="mt-3 text-sm text-muted">
            {{ t('overview.activityEmpty') }}
          </p>
        </div>
      </UCard>
      <UCard :ui="{ body: 'p-0 sm:p-0' }" class="order-last lg:order-none lg:row-start-1 lg:col-start-3">
        <h2 class="px-5 pt-4 pb-2 text-sm font-semibold">{{ t('overview.socialTitle') }}</h2>
        <ULink
          v-for="network in networks"
          :key="network.name"
          :to="network.to"
          class="flex min-h-14 items-center gap-3 border-t border-default px-5 py-3 first-of-type:border-t-0 hover:bg-elevated/40"
        >
          <span class="grid size-9 shrink-0 place-items-center rounded-lg border border-default bg-elevated/40">
            <InstagramLogo v-if="network.logo === 'instagram'" class="size-5" />
            <FacebookLogo v-else-if="network.logo === 'facebook'" class="size-5" />
            <TikTokLogo v-else class="size-5 text-highlighted" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium text-highlighted">{{ network.name }}</span>
            <span v-if="network.detail" class="block truncate text-xs text-muted">{{ network.detail }}</span>
          </span>
          <UIcon v-if="network.loading" name="i-lucide-loader-circle" class="size-4 animate-spin text-muted" :aria-label="t('common.loading')" />
          <span v-else-if="network.connected" class="inline-flex items-center gap-1 text-xs font-medium text-success">
            <UIcon name="i-lucide-check" class="size-4" />{{ t('overview.connected') }}
          </span>
          <span v-else class="text-sm font-medium text-primary">{{ t('overview.connectAction') }}</span>
        </ULink>
      </UCard>
    </div>
  </DashboardPage>
</template>
