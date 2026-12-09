<script setup lang="ts">
import { statusLabels } from '~~/shared/utils/format'
import { postSchema } from '~~/shared/schemas/workspace'
definePageMeta({ layout: 'dashboard', middleware: 'workspace' })
const { data, base, initLive, notify } = useWorkspace()
useFollowVideos()
const { t } = useI18n()
useSeoMeta({ title: () => `${t('content.yourPosts')} · Framic` })
const route = useRoute()
const search = ref('')
const filter = computed({
  get: () =>
    typeof route.query.status === 'string' && Object.hasOwn(statusLabels, route.query.status)
      ? route.query.status
      : 'all',
  set: (status: string) => {
    void navigateTo(
      {
        path: route.path,
        query: { ...route.query, status: status === 'all' ? undefined : status },
      },
      { replace: true },
    )
  },
})
// Format and network are toggles: nothing chosen filters nothing, and each
// chosen option widens what is shown within its group.
const channels = ref<string[]>([])
const formats = ref<('video' | 'post')[]>([])
const toggled = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
function resetFilters() {
  search.value = ''
  filter.value = 'all'
  channels.value = []
  formats.value = []
}
// A post whose video could not be made is not ready, whatever its own status,
// so it is listed with the failed posts and nowhere else.
function inTab(p: (typeof data.value.posts)[number], tab: string) {
  if (tab === 'all') return true
  return p.video?.status === 'failed' ? tab === 'failed' : p.status === tab
}
const tabs = computed(() => [
  { value: 'all', label: t('overview.all') },
  ...Object.keys(statusLabels).map((value) => ({ value, label: t(`status.${value}`) })),
])
// Short labels with an icon each, shown as toggles above the table.
const formatItems = computed(() => [
  { label: t('content.filterPosts'), value: 'post' as const, icon: 'i-lucide-image' },
  { label: t('content.filterVideos'), value: 'video' as const, icon: 'i-lucide-circle-play' },
])
const networkIcons: Record<string, string> = { Facebook: 'i-lucide-facebook', Instagram: 'i-lucide-instagram', TikTok: 'i-simple-icons-tiktok' }
const networkItems = computed(() => [
  ...postSchema.shape.channel.options.map((value) => ({ label: value, value: value as string, icon: networkIcons[value] })),
])
const filterCount = computed(() => formats.value.length + channels.value.length)
const filterMenu = computed(() => [
  formatItems.value.map((item) => ({
    ...item,
    type: 'checkbox' as const,
    checked: formats.value.includes(item.value),
    onUpdateChecked: () => (formats.value = toggled(formats.value, item.value)),
    onSelect: (event: Event) => event.preventDefault(),
  })),
  networkItems.value.map((item) => ({
    ...item,
    type: 'checkbox' as const,
    checked: channels.value.includes(item.value),
    onUpdateChecked: () => (channels.value = toggled(channels.value, item.value)),
    onSelect: (event: Event) => event.preventDefault(),
  })),
  ...(filterCount.value
    ? [[{ label: t('content.clearFilters'), icon: 'i-lucide-x', onSelect: resetFilters }]]
    : []),
])
const posts = computed(() =>
  data.value.posts.filter(
    (p) =>
      inTab(p, filter.value) &&
      (!channels.value.length || channels.value.includes(p.channel)) &&
      (!formats.value.length || formats.value.includes(p.video ? 'video' : 'post')) &&
      `${p.title} ${p.caption}`
        .toLocaleLowerCase('sq')
        .includes(search.value.trim().toLocaleLowerCase('sq')),
  ),
)
const { page, pageSize, total, paginated } = usePagination(posts)
// Selecting and deleting work as in the gallery: tick the rows, then remove
// them from the toolbar after one warning.
const selected = ref<string[]>([])
watch([search, filter, channels, formats], () => {
  page.value = 1
  selected.value = []
})
const deleteOpen = ref(false)
const removing = ref(false)
const deleteError = ref('')
function openDelete() {
  deleteError.value = ''
  deleteOpen.value = true
}
// One request for the whole selection; a post the server refuses (one still
// rendering, or one already sent for publication) comes back with its reason
// and does not keep the others from going.
async function remove() {
  if (removing.value || !selected.value.length) return
  removing.value = true
  deleteError.value = ''
  try {
    const result = await $fetch<{ deleted: string[]; failed: { id: string; message: string }[] }>(
      '/api/posts/delete',
      { method: 'POST', body: { ids: selected.value }, retry: 0 },
    )
    if (result.deleted.length) await initLive()
    selected.value = result.failed.map((item) => item.id)
    if (!result.failed.length) {
      deleteOpen.value = false
      notify(t('content.postsDeleted', { count: result.deleted.length }))
      return
    }
    const reason = t(result.failed[0]!.message)
    deleteError.value = result.deleted.length
      ? t('content.postsDeletePartial', { deleted: result.deleted.length, failed: result.failed.length, reason })
      : reason
  } catch (problem) {
    deleteError.value = t((problem as { data?: { message?: string } }).data?.message || 'gallery.saveError')
  } finally {
    removing.value = false
  }
}
</script>
<template>
  <DashboardPage
    :title="t('content.yourPosts')"
    :toolbar-border="false"
  >
    <!-- Seven statuses do not fit one row below desktop width: as tabs they
         were cut off on a phone and wrapped onto a second row on a tablet, so
         there they are one dropdown instead. -->
    <div class="flex min-w-0 items-end gap-3 border-default max-lg:items-center lg:border-b">
      <UTabs
        v-model="filter"
        :items="tabs"
        value-key="value"
        :content="false"
        variant="link"
        class="min-w-0 flex-1 max-lg:hidden"
        :ui="{ list: 'gap-1 flex-nowrap', trigger: 'grow-0 shrink-0 px-3 min-h-10' }"
      />
      <USelect
        v-model="filter"
        :items="tabs"
        value-key="value"
        icon="i-lucide-list-filter"
        :aria-label="t('content.status')"
        class="min-w-0 flex-1 sm:max-w-64 lg:hidden"
      />
      <UButton
        :to="`${base}/monthly-planner`"
        variant="outline"
        icon="i-lucide-plus"
        :aria-label="t('content.createPost')"
        class="ms-auto shrink-0 lg:mb-1"
      >
        <span class="hidden sm:inline">{{ t('content.createPost') }}</span>
      </UButton>
    </div>
    <!-- Search and filters sit on the table they narrow, instead of a panel of
         their own; the count of posts shown is in the pagination below. On a
         phone the filter row scrolls sideways and its right edge fades, so the
         filters past the edge read as reachable rather than cut off. -->
    <UCard v-if="data.posts.length" as="div" :ui="{ body: 'p-0 sm:p-0' }" class="table-wrap">
      <div class="flex flex-wrap items-center gap-2 border-b border-default p-3">
        <UInput
          v-model="search"
          icon="i-lucide-search"
          :placeholder="t('content.searchPlaceholder')"
          :aria-label="t('content.searchPosts')"
          class="min-w-0 flex-1"
        />
        <!-- Type and network sit behind one button, so the bar stays a search
             and a single control on every screen. -->
        <UDropdownMenu :items="filterMenu" :content="{ align: 'end' }" :ui="{ content: 'min-w-52' }">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-list-filter"
            class="shrink-0"
            :aria-label="t('content.filters')"
          >
            {{ t('content.filters') }}
            <UBadge v-if="filterCount" size="sm" color="primary" variant="solid" class="ms-0.5 rounded-full">{{ filterCount }}</UBadge>
          </UButton>
        </UDropdownMenu>
      </div>
      <template v-if="posts.length">
        <PostsTable v-model:selected="selected" :posts="paginated" selectable />
        <ListPagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
      </template>
      <DashboardEmpty
        v-else
        :title="t('content.noPosts')"
        :description="t('content.noPostsDescription')"
        icon="i-lucide-search-x"
      />
    </UCard>
    <DashboardEmpty
      v-else
      :title="t('content.noPosts')"
      :description="t('content.noPostsDescription')"
      icon="i-lucide-search-x"
      :actions="[{ label: t('content.createPost'), to: `${base}/monthly-planner`, color: 'primary' }]"
    />
    <!-- Chosen posts get the same floating bar as the gallery. -->
    <div
      v-if="selected.length"
      class="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit items-center gap-1 rounded-full border border-default bg-default py-1.5 ps-4 pe-1.5 shadow-lg"
    >
      <span class="me-2 text-sm font-medium">{{ t('gallery.selectedCount', { count: selected.length }) }}</span>
      <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-x" class="rounded-full" @click="selected = []">{{
        t('common.cancel')
      }}</UButton>
      <UButton color="error" size="sm" icon="i-lucide-trash-2" class="rounded-full" @click="openDelete">{{
        t('content.deleteSelected')
      }}</UButton>
    </div>
    <UModal
      v-if="deleteOpen"
      v-model:open="deleteOpen"
      :dismissible="!removing"
      :close="!removing"
      :title="t('content.deletePostsTitle')"
      :description="t('content.deletePostsDescription')"
      ><template #body
        ><div class="stack">
          <UAlert v-if="deleteError" color="error" :description="deleteError" />
          <p>{{ t('content.postsWillBeDeleted', { count: selected.length }) }}</p>
          <UButton
            variant="outline"
            color="error"
            :loading="removing"
            :disabled="removing || !selected.length"
            @click="remove"
            >{{ t('content.confirmDelete') }}</UButton
          >
        </div></template
      ></UModal
    >
  </DashboardPage>
</template>
