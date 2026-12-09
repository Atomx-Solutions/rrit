<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'
import { navigation } from '~/data/navigation'
import { monthlyPlannerPath } from '~/utils/creation-route'
import { contentActivityDate } from '~/utils/content-activity'
import { dashboardKey } from '~/utils/dashboard'
import { emptyWorkspace } from '~~/shared/utils/empty-workspace'
const { data, base, ready, context, conflict, reload, exportData } = useWorkspace()
// The business settings decide the client app's language. A cookie left by an
// earlier visit must not override what the workspace saved.
const { t, locale: activeLocale, setLocale: applyLocale } = useI18n()
watch(
  () => ready.value && data.value.preferences.locale,
  (saved) => {
    if (saved && saved !== activeLocale.value) applyLocale(saved)
  },
  { immediate: true },
)
const toast = useToast()
const { ask: requestPackage } = useBillingRequest()
async function signOut() {
  // Loaded on demand so the Supabase SDK stays off the dashboard's first paint.
  const { authClient } = await import('~/utils/auth-client')
  const result = await authClient.signOut()
  if (result.error) {
    toast.add({ title: t('dashboard.signOutFailed'), color: 'error' })
    return
  }
  ready.value = false
  context.value = null
  clearNuxtData()
  data.value = emptyWorkspace()
  await navigateTo('/login')
}
const route = useRoute()
// The same snapshot the header already loads for the credit balance, so the
// badge costs no extra request.
const { data: billingSnapshot } = useHeaderUsage()
const pendingProposals = computed(() => billingSnapshot.value?.pendingProposals || 0)
const {
  items: notificationItems,
  unread: unreadCount,
  markRead,
  markAllRead,
  remove: removeNotification,
  removeAll,
} = useNotifications()
// Use a new preference key so every existing workspace starts with the full
// sidebar open, then retain the navigation width chosen by that user.
const collapsed = useCookie('rrit-sidebar-collapsed-v3', { default: () => false })
const sidebarOpen = ref(!collapsed.value)
// USidebar always builds its desktop column, even on a phone where CSS hides
// it, and that column (business switcher, two navigation menus, profile menu)
// was a large part of the first render's long task. /app is client-only, so the
// viewport is known at setup: on a phone the menus are built only while the
// drawer is open.
const desktopQuery = import.meta.client ? window.matchMedia('(min-width: 1024px)') : undefined
// Match the server's first render during hydration; reveal desktop navigation
// once the real viewport is known on the client.
const desktopNav = ref(false)
const updateDesktopNav = () => (desktopNav.value = desktopQuery?.matches ?? true)
onMounted(() => {
  updateDesktopNav()
  desktopQuery?.addEventListener('change', updateDesktopNav)
})
onBeforeUnmount(() => desktopQuery?.removeEventListener('change', updateDesktopNav))
// USidebar starts "open" on every viewport and only closes its phone drawer
// once it has mounted, so the drawer state is trusted from the tick after that.
const drawerStateKnown = ref(false)
onMounted(() => nextTick(() => (drawerStateKnown.value = true)))
const navContentReady = computed(
  () => desktopNav.value || (drawerStateKnown.value && sidebarOpen.value),
)
// Tooltips are useful for truncated names on desktop, but touch devices open
// them on tap and obscure the business switcher instead of helping navigation.
const touchInput = ref(false)
let touchInputMedia: MediaQueryList | undefined
function updateTouchInput() {
  touchInput.value = !!touchInputMedia?.matches
}
// A post deleted on Facebook or Instagram stops showing as published within
// a minute or two: Meta sends no notice, so the published posts are checked
// while the workspace is open and on each page change.
const publishedCheckIntervalMs = 90_000
let publishedCheckTimer: ReturnType<typeof setInterval> | undefined
let lastPublishedCheck = 0
async function checkPublishedPosts() {
  if (!ready.value || Date.now() - lastPublishedCheck < 30_000) return
  lastPublishedCheck = Date.now()
  try {
    const result = await $fetch('/api/posts/publication-check', { method: 'POST', body: {}, retry: 0 })
    if (result.removed.length) {
      await reload()
      const count = result.removed.length
      toast.add({
        title: t(count === 1 ? 'content.removedFromNetworkOne' : 'content.removedFromNetworkCount', { count }),
        color: 'warning',
      })
    }
  } catch {
    /* Posts stay as they are when the networks cannot be asked. */
  }
}
watch(() => route.path, () => void checkPublishedPosts())
function whenIdle(run: () => void) {
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 2000 })
  else setTimeout(run, 1)
}
watch(ready, (isReady) => {
  if (isReady) whenIdle(() => void checkPublishedPosts())
})
onMounted(() => {
  touchInputMedia = window.matchMedia('(hover: none), (pointer: coarse)')
  updateTouchInput()
  touchInputMedia.addEventListener('change', updateTouchInput)
  whenIdle(() => void checkPublishedPosts())
  publishedCheckTimer = setInterval(() => void checkPublishedPosts(), publishedCheckIntervalMs)
})
onBeforeUnmount(() => {
  touchInputMedia?.removeEventListener('change', updateTouchInput)
  clearInterval(publishedCheckTimer)
})
// A mobile drawer closing must not overwrite the desktop preference.
watch(sidebarOpen, (open) => {
  if (import.meta.client && !window.matchMedia('(max-width: 1023px)').matches) {
    collapsed.value = !open
  }
})
const searchOpen = ref(false)
// One or several of something, each worded in its own language.
const counted = (key: string, count: number) => t(`${key}${count === 1 ? 'One' : 'Many'}`, { count })
const notificationsOpen = ref(false)
provide(dashboardKey, { sidebarOpen, notificationsOpen })
// The command palette and notification drawer are closed on load. Mounting
// them, even on idle, was a 500 ms task on a throttled phone, so each one
// mounts the first time it is opened and then stays mounted.
const searchMounted = ref(false)
const notificationsMounted = ref(false)
watch(notificationsOpen, (open) => {
  if (open) notificationsMounted.value = true
})
// Until the palette exists nothing listens for its button or shortcut, so
// the layout opens it the first time; after that the palette handles both.
function openSearchFirstTime() {
  if (searchMounted.value) return
  searchMounted.value = true
  searchOpen.value = true
}
useRuntimeHook('dashboard:search:toggle', openSearchFirstTime)
defineShortcuts({ meta_k: { usingInput: true, handler: openSearchFirstTime } })
const copilotOpen = ref(false)
watch(searchOpen, (open) => {
  if (open && window.matchMedia('(max-width: 1023px)').matches) sidebarOpen.value = false
})
function openHelp() {
  if (window.matchMedia('(max-width: 1023px)').matches) sidebarOpen.value = false
  copilotOpen.value = true
}
const feedbackOpen = ref(false)
function openFeedback() {
  if (window.matchMedia('(max-width: 1023px)').matches) sidebarOpen.value = false
  feedbackOpen.value = true
}
function item(n: (typeof navigation)[number]): NavigationMenuItem {
  return {
    label: t(n.label),
    icon: n.icon,
    to: `${base.value}/${n.path}`,
    // Start loading the next workspace page as soon as the navigation item is
    // hovered/focused, so the click only performs the data request.
    prefetch: true,
    // A page's leave guard runs before the router's beforeEach, so a page
    // asking about unsaved changes would open its dialog under the phone menu.
    // Closing the menu on the tap itself leaves that dialog on top.
    onSelect: () => {
      if (window.matchMedia('(max-width: 1023px)').matches) sidebarOpen.value = false
    },
    active: route.path.includes(`/${n.path}`),
    tooltip: { text: t(n.label) },
    // How many posts there are, matching the count the content list shows. A
    // badge that counted only what awaited approval read as a total and
    // contradicted that list whenever nothing was waiting.
    //
    // Billing counts offers waiting for a decision instead, because an offer
    // expires unanswered if nobody notices it.
    badge:
      n.path === 'content'
        ? data.value.posts.length || undefined
        : n.path === 'billing'
          ? pendingProposals.value || undefined
          : undefined,
  }
}
function items(paths: string[]) {
  return paths
    .map((path) => navigation.find((entry) => entry.path === path))
    .filter((entry): entry is (typeof navigation)[number] => !!entry)
    .map(item)
}
function section(
  label: string,
  icon: string,
  paths: string[],
  defaultOpen = false,
): NavigationMenuItem {
  return {
    label: t(label),
    icon,
    type: 'trigger',
    value: `section-${paths[0]}`,
    active: paths.some((path) => route.path.includes(`/${path}`)),
    defaultOpen,
    popover: true,
    children: items(paths),
  }
}
const menu = computed<NavigationMenuItem[]>(() => [
  item(navigation.find((entry) => entry.path === 'overview')!),
  section(
    'nav.content',
    'i-lucide-panels-top-left',
    ['monthly-planner', 'content', 'calendar', 'templates', 'gallery'],
    true,
  ),
  section('nav.channels', 'i-lucide-briefcase-business', ['brand', 'social-posts'], true),
])
const footerMenu = computed<NavigationMenuItem[]>(() => [
  section('nav.administration', 'i-lucide-settings', ['billing', 'settings'], true),
])
const businessMenu = computed(() => [
  [{ label: data.value.brand.name, icon: 'i-lucide-check', to: `${base.value}/overview` }],
  [
    { label: t('nav.businessProfile'), icon: 'i-lucide-store', to: `${base.value}/brand` },
    {
      label: t('nav.meta'),
      icon: 'i-lucide-link',
      to: `${base.value}/social-posts`,
    },
  ],
])
const profileMenu = computed(() => [
  // Who is signed in, then what belongs to the account. Help and feedback
  // already sit in the sidebar, so they are not repeated here.
  [{ label: data.value.preferences.name, type: 'label' as const, slot: 'account' as const }],
  [{ label: t('nav.myProfile'), icon: 'i-lucide-user-round', to: `${base.value}/settings` }],
  [
    {
      label: t('nav.signOut'),
      icon: 'i-lucide-log-out',
      color: 'error' as const,
      onSelect: signOut,
    },
  ],
])
const searchTerm = ref('')
// Pages a business opens most; the rest appear once something is typed.
const everydayPages = ['content', 'monthly-planner', 'calendar', 'brand']
const recentPostCount = 5
function go(to: string) {
  searchOpen.value = false
  void navigateTo(to)
}
const pageItem = (n: (typeof navigation)[number]) => ({
  label: t(n.label),
  icon: n.icon,
  onSelect: () => go(`${base.value}/${n.path}`),
})
// A post is recognised by its picture, with where it stands and where it goes.
const postItem = (p: (typeof data.value.posts)[number]) => ({
  label: p.title,
  ...(p.image ? { avatar: { src: p.image, alt: '', ui: { root: 'rounded-md' } } } : { icon: 'i-lucide-file-text' }),
  suffix: `${['draft', 'review'].includes(p.status) ? t('overview.awaitingApproval') : t(`status.${p.status}`)} · ${p.channel}`,
  onSelect: () => go(`${base.value}/content/${p.id}`),
})
const commands = computed(() => {
  const typing = !!searchTerm.value.trim()
  const actions = {
    id: 'actions',
    label: t('nav.quickActions'),
    items: [
      { label: t('nav.createWithAi'), icon: 'i-lucide-plus', onSelect: () => go(monthlyPlannerPath(base.value)) },
      { label: t('nav.uploadPhotos'), icon: 'i-lucide-image-up', onSelect: () => go(`${base.value}/gallery`) },
    ],
  }
  const pages = {
    id: 'pages',
    label: t('nav.whereToGo'),
    items: (typing ? navigation : navigation.filter((n) => everydayPages.includes(n.path))).map(pageItem),
  }
  const recent = [...data.value.posts].sort((x, y) =>
    (contentActivityDate(y) || '').localeCompare(contentActivityDate(x) || ''),
  )
  const posts = {
    id: 'posts',
    label: typing ? t('nav.yourPosts') : t('nav.recentPosts'),
    items: (typing ? recent : recent.slice(0, recentPostCount)).map(postItem),
  }
  return [actions, pages, posts].filter((group) => group.items.length)
})
// Close the phone menu the moment a link is tapped, not once the next page has
// finished loading, so the tap gets an immediate response.
const removeNavigationGuard = useRouter().beforeEach((to, from) => {
  if (
    to.path !== from.path &&
    import.meta.client &&
    window.matchMedia('(max-width: 1023px)').matches
  ) {
    sidebarOpen.value = false
  }
})
onBeforeUnmount(removeNavigationGuard)
</script>
<template>
  <div>
    <ULink to="#main" class="skip-link">{{ t('nav.skipToContent') }}</ULink>
    <UDashboardGroup unit="px" storage-key="rrit-dashboard" class="app-shell studio-shell">
      <USidebar
        id="navigation"
        v-model:open="sidebarOpen"
        collapsible="icon"
        rail
        :menu="{
          title: t('nav.navigation'),
          description: t('nav.navigationDescription'),
          // The phone menu should feel like it follows the tap, not trail it.
          ui: {
            overlay:
              'data-[state=open]:animate-[fade-in_120ms_var(--ease-out)] data-[state=closed]:animate-[fade-out_90ms_var(--ease-out)]',
            content:
              'data-[state=open]:animate-[slide-in-from-left_140ms_var(--ease-out)] data-[state=closed]:animate-[slide-out-to-left_100ms_var(--ease-out)]',
          },
        }"
        :ui="{
          root: '[--sidebar-width:14rem] [--sidebar-width-icon:3.25rem]',
          gap: 'duration-120',
          container: 'h-full duration-120',
          inner: 'bg-elevated/25 divide-transparent',
          header: 'h-[52px] min-h-[52px] px-1.5 gap-1',
          body: 'p-2 gap-3',
          footer: 'p-2',
        }"
      >
        <template #header="{ state, close }">
          <UDropdownMenu
            v-if="navContentReady"
            :items="businessMenu"
            :content="{ align: 'start', collisionPadding: 12 }"
            :ui="{ content: 'w-72 max-w-[calc(100vw-1.5rem)]' }"
          >
            <template #item-label="{ item: menuItem }">
              <UTooltip
                v-if="menuItem.label === t('nav.meta')"
                :text="t('nav.meta')"
                :content="{ side: 'bottom', align: 'start', sideOffset: 6, collisionPadding: 8 }"
                :ui="{ content: 'h-auto rounded-md border border-default bg-default px-2.5 py-1.5 text-xs font-medium text-highlighted shadow-md' }"
              >
                <span class="block whitespace-nowrap leading-5">{{ menuItem.label }}</span>
              </UTooltip>
              <span v-else class="block truncate">{{ menuItem.label }}</span>
            </template>
            <UTooltip
              :text="data.brand.name"
              :disabled="touchInput || (state !== 'collapsed' && data.brand.name.length <= 12)"
              :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
              :ui="{ content: 'h-auto min-h-7 px-2.5 py-1.5 text-sm', text: 'font-medium' }"
            >
              <UButton
                color="neutral"
                variant="ghost"
                :square="state === 'collapsed'"
                :label="state === 'collapsed' ? undefined : data.brand.name"
                :trailing-icon="state === 'collapsed' ? undefined : 'i-lucide-chevrons-up-down'"
                :aria-label="t('nav.businessAria', { name: data.brand.name })"
                class="min-w-0 w-full data-[state=open]:bg-elevated overflow-hidden"
                :ui="{
                  label: 'truncate flex-1 text-left font-semibold',
                  trailingIcon: 'text-dimmed ms-auto',
                }"
              >
                <template #leading
                  ><img src="/f-logo.webp" alt="" width="26" height="26" class="shrink-0"
                /></template>
              </UButton>
            </UTooltip>
          </UDropdownMenu>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            :aria-label="t('nav.close')"
            class="lg:hidden"
            @click="close"
          />
        </template>
        <template v-if="navContentReady" #default="{ state }">
          <UDashboardSearchButton
            :collapsed="state === 'collapsed'"
            :label="t('nav.search')"
            :aria-label="t('nav.searchWorkspace')"
            color="neutral"
            variant="outline"
            size="md"
            class="shrink-0 font-normal text-muted"
            :ui="{ label: 'font-normal' }"
          />
          <UNavigationMenu
            :key="state"
            :items="menu"
            orientation="vertical"
            :collapsed="state === 'collapsed'"
            tooltip
            popover
            highlight
            :aria-label="t('nav.main')"
            :ui="{
              link: 'min-h-9 pointer-coarse:min-h-10 px-2 rounded-md text-sm font-normal after:w-[3px]',
              linkLeadingIcon: 'size-4',
              linkLabel: state === 'collapsed' ? 'block sr-only' : undefined,
            }"
          />
          <UNavigationMenu
            :items="[
              ...footerMenu,
              { label: t('nav.help'), icon: 'i-lucide-circle-help', onSelect: openHelp },
              { label: t('nav.feedback'), icon: 'i-lucide-message-square-heart', onSelect: openFeedback },
            ]"
            orientation="vertical"
            :collapsed="state === 'collapsed'"
            tooltip
            popover
            highlight
            :aria-label="t('nav.settingsHelp')"
            class="mt-auto"
            :ui="{
              link: 'min-h-9 pointer-coarse:min-h-10 px-2 rounded-md text-sm font-normal after:w-[3px]',
              linkLeadingIcon: 'size-4',
              linkLabel: state === 'collapsed' ? 'block sr-only' : undefined,
            }"
          />
        </template>
        <template #footer="{ state }">
          <!-- Light or dark sits beside the account as a bare icon: its sun or
               moon says what it does, and the page header stays for the page. -->
          <div class="flex w-full items-center gap-1" :class="state === 'collapsed' ? 'flex-col' : ''">
          <UDropdownMenu
            v-if="navContentReady"
            :items="profileMenu"
            :content="{ align: 'center', side: 'top', collisionPadding: 12 }"
            :ui="{ content: 'w-60' }"
          >
            <template #account>
              <div class="flex min-w-0 items-center gap-2.5 py-1">
                <UAvatar :alt="data.preferences.name" size="sm" />
                <div class="min-w-0">
                  <p class="truncate text-sm font-medium text-highlighted">{{ data.preferences.name }}</p>
                  <p class="truncate text-xs font-normal text-muted">{{ data.preferences.email }}</p>
                </div>
              </div>
            </template>
            <UButton
              color="neutral"
              variant="ghost"
              :avatar="{ alt: data.preferences.name, size: 'xs' }"
              :label="state === 'collapsed' ? undefined : data.preferences.name"
              :aria-label="t('nav.account')"
              :trailing-icon="state === 'collapsed' ? undefined : 'i-lucide-chevrons-up-down'"
              block
              class="data-[state=open]:bg-elevated overflow-hidden"
              :ui="{ label: 'flex-1 text-left truncate text-sm font-medium', trailingIcon: 'text-dimmed ms-auto' }"
            />
          </UDropdownMenu>
          <UColorModeButton :aria-label="t('dashboard.changeAppearance')" color="neutral" variant="ghost" class="shrink-0" />
          </div>
        </template>
      </USidebar>
      <main id="main" tabindex="-1" class="flex min-w-0 flex-1 overflow-hidden"><slot /></main>
    </UDashboardGroup>
    <UDashboardSearch
      v-if="searchMounted"
      v-model:open="searchOpen"
      v-model:search-term="searchTerm"
      :groups="commands"
      :color-mode="false"
      :fuse="{ fuseOptions: { threshold: 0.25, ignoreLocation: true } }"
      :placeholder="t('nav.searchPages')"
      :title="t('nav.search')"
      :description="t('nav.searchWorkspace')"
      :ui="{ modal: 'h-auto max-h-[80dvh] sm:h-auto sm:max-h-[28rem]' }"
      :command-palette="{ ui: { input: '[&>input]:text-sm', empty: 'py-8 text-sm', itemLabel: 'text-sm' } }"
    >
    </UDashboardSearch>
    <USlideover
      v-if="notificationsMounted"
      v-model:open="notificationsOpen"
      :title="t('nav.notifications')"
      :description="t('nav.notificationsDescription')"
      :ui="{ content: 'max-w-md', body: 'p-0 sm:p-0' }"
      >      <template #body>
        <!-- Unread notices carry a dot and bold title; the row opens where it
             leads and marks it read. Removing one is a small cross, shown on
             hover with a mouse and always on touch. -->
        <div v-if="notificationItems.length" class="flex h-full flex-col">
          <div class="flex items-center justify-between gap-3 border-b border-default px-5 py-2.5 text-sm">
            <span class="text-muted">{{ unreadCount ? counted('nav.unread', unreadCount) : t('nav.allRead') }}</span>
            <UButton v-if="unreadCount" color="neutral" variant="link" size="sm" class="px-0" @click="markAllRead">{{
              t('nav.markAllRead')
            }}</UButton>
          </div>
          <ul class="divide-y divide-default">
            <li
              v-for="note in notificationItems"
              :key="note.key"
              class="group relative flex items-start gap-3 px-5 py-4 hover:bg-elevated/50"
            >
              <span
                class="absolute left-2 top-[30px] size-1.5 rounded-full"
                :class="note.read ? 'bg-transparent' : 'bg-primary'"
                aria-hidden="true"
              />
              <span
                class="icon-tile size-10"
                :class="note.channel ? '' : {
                  'text-error': note.tone === 'error',
                  'text-warning': note.tone === 'warning',
                  'text-primary': note.tone === 'primary',
                  'text-toned': note.tone === 'neutral',
                }"
              >
                <FacebookLogo v-if="note.channel === 'Facebook'" class="size-5" />
                <InstagramLogo v-else-if="note.channel === 'Instagram'" class="size-5" />
                <TikTokLogo v-else-if="note.channel === 'TikTok'" class="size-5" />
                <UIcon v-else :name="note.icon" class="size-[18px]" />
              </span>
              <ULink
                :to="note.to"
                class="min-w-0 flex-1 after:absolute after:inset-0"
                @click="markRead(note); note.request && requestPackage(note.request); notificationsOpen = false"
              >
                <span class="block text-sm" :class="note.read ? 'text-toned' : 'font-semibold text-highlighted'">{{
                  note.title
                }}</span>
                <span class="mt-0.5 block text-sm text-muted leading-snug">{{ note.description }}</span>
              </ULink>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-x"
                class="relative z-1 -mr-1 opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100"
                :aria-label="t('nav.removeNotification')"
                @click="removeNotification(note)"
              />
            </li>
          </ul>
          <div class="mt-auto border-t border-default px-5 py-3">
            <UButton color="neutral" variant="link" size="sm" class="px-0 text-muted hover:text-error" @click="removeAll">{{
              t('nav.clearAll')
            }}</UButton>
          </div>
        </div>
        <div v-else class="flex flex-col items-center px-6 py-16 text-center">
          <span class="icon-tile size-12">
            <UIcon name="i-lucide-bell" class="size-5" />
          </span>
          <p class="mt-4 text-sm font-medium text-highlighted">{{ t('nav.noNotifications') }}</p>
          <p class="mt-1 text-sm text-muted">{{ t('nav.noNotificationsText') }}</p>
        </div>
      </template
      ></USlideover
    >
    <USlideover
      v-if="copilotOpen"
      v-model:open="copilotOpen"
      :title="t('nav.copilotTitle')"
      :description="t('nav.copilotDescription')"
      ><template #body><LazyCopilotPanel @navigate="copilotOpen = false" /></template
    ></USlideover>
    <LazyFeedbackForm v-if="feedbackOpen" v-model:open="feedbackOpen" />
    <UModal
      v-if="conflict"
      :open="conflict"
      :dismissible="false"
      :title="t('nav.conflictTitle')"
      :description="t('nav.conflictDescription')"
      ><template #body
        ><div class="flex flex-wrap gap-3">
          <UButton color="neutral" variant="outline" @click="exportData"
            >{{ t('nav.exportCopy') }}</UButton
          ><UButton variant="outline" @click="reload">{{ t('nav.loadLatest') }}</UButton>
        </div></template
      ></UModal
    >
  </div>
</template>
