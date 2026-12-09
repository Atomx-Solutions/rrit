<script setup lang="ts">
import { dashboardKey } from '~/utils/dashboard'
import { dashboardToolbarUi } from '~/utils/dashboard-header'

const props = withDefaults(
  defineProps<{
    title: string
    description?: string
    eyebrow?: string
    toolbarBorder?: boolean
    mobileTitle?: string
  }>(),
  { description: undefined, eyebrow: undefined, toolbarBorder: true, mobileTitle: undefined },
)
const route = useRoute()
const chrome = inject(dashboardKey)
if (!chrome) throw new Error('DashboardPage requires the dashboard layout')
const { sidebarOpen, notificationsOpen } = chrome
const { base, storageError, syncing } = useWorkspace()
const { t, locale } = useI18n()
const { watchError } = useFormFeedback()
watchError(storageError, 'error')
const { data: headerUsage } = useHeaderUsage()
const { unread: unreadNotifications } = useNotifications()
// Show settled customer credits in the global header. `spendable` subtracts
// temporary reservations and can rise again when a cheaper AI run settles,
// which makes the balance look like credits were returned during generation.
// The server still uses spendable for entitlement checks. The low-credit
// reminder reads the same settled balance: a running generation reserves
// credits for a moment, and that is not a balance the customer has run out of.
const credits = computed(() => headerUsage.value?.credits?.remaining)
// Grouped by the reader's language (3 971 / 3.971), so a large balance reads at a glance.
const creditsLabel = computed(() =>
  typeof credits.value === 'number' ? new Intl.NumberFormat(locale.value).format(credits.value) : '—',
)
// `basis` rather than `flex-1` on the description: the row has to decide to
// wrap before it decides to squeeze. With flex-1 the editor's three actions
// left the description about sixty pixels wide, one word per line and
// overlapping the save status. A wide set of actions now drops to its own line
// and the description keeps the row, while a single button still shares it.
const toolbarUi = computed(() => dashboardToolbarUi(props.toolbarBorder))
let creditTimer: ReturnType<typeof setInterval>
// Coming back to the tab (after the team changed a package, for example)
// reads the balance at once instead of waiting for the next tick.
function refreshWhenVisible() {
  if (document.visibilityState === 'visible') void refreshCreditBalance()
}
// Pages are kept alive, so each one's balance refresh runs only while it is
// shown; otherwise every page visited kept refreshing it in the background.
let creditTimerRunning = false
function startCreditRefresh() {
  if (creditTimerRunning) return
  creditTimerRunning = true
  creditTimer = setInterval(() => refreshCreditBalance(), 30_000)
  document.addEventListener('visibilitychange', refreshWhenVisible)
  window.addEventListener('focus', refreshWhenVisible)
}
function stopCreditRefresh() {
  if (!creditTimerRunning) return
  creditTimerRunning = false
  clearInterval(creditTimer)
  document.removeEventListener('visibilitychange', refreshWhenVisible)
  window.removeEventListener('focus', refreshWhenVisible)
}
onMounted(startCreditRefresh)
onActivated(startCreditRefresh)
onDeactivated(stopCreditRefresh)
onBeforeUnmount(stopCreditRefresh)
</script>
<template>
  <UDashboardPanel
    :id="`page-${route.path}`"
    :ui="{ root: 'min-w-0 bg-default', body: 'p-0 sm:p-0 gap-0' }"
  >
    <template #header>
      <UDashboardNavbar
        :title="title"
        :toggle="false"
        :ui="{
          root: 'min-h-[52px] h-auto flex-wrap gap-y-1 px-3 py-1.5 md:py-0 md:h-[52px]',
          left: 'min-w-0 flex-1',
          title: 'text-sm font-semibold tracking-normal truncate',
          right: 'gap-1 sm:gap-1.5',
        }"
      >
        <template v-if="mobileTitle" #title>
          <span class="sm:hidden">{{ mobileTitle }}</span>
          <span class="hidden sm:inline">{{ title }}</span>
        </template>
        <template #leading>
          <UButton
            icon="i-lucide-panel-left"
            color="neutral"
            variant="ghost"
            :aria-label="t('nav.toggle')"
            :aria-expanded="sidebarOpen"
            aria-controls="navigation"
            class="hidden lg:inline-flex"
            @click="sidebarOpen = !sidebarOpen"
          />
          <UButton
            icon="i-lucide-menu"
            color="neutral"
            variant="ghost"
            :aria-label="t('nav.open')"
            :aria-expanded="sidebarOpen"
            aria-controls="navigation"
            class="lg:hidden"
            @click="sidebarOpen = true"
          />
        </template>
        <template #right>
          <!-- On a phone search is at the top of the menu, which leaves the title room. -->
          <UDashboardSearchButton
            :collapsed="true"
            :aria-label="t('nav.searchWorkspace')"
            color="neutral"
            variant="ghost"
            class="hidden sm:inline-flex lg:hidden"
          />
          <!-- On a phone the balance shows only its figure, so the page title
               keeps room; the word is still read out. -->
          <!-- The balance reads as plain text, like a figure in a statement, and
               still opens billing. -->
          <UTooltip :text="t('dashboard.aiBalance')">
            <ULink
              :to="`${base}/billing`"
              :aria-label="`${creditsLabel} ${t('dashboard.credits')}`"
              class="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted tabular-nums hover:text-highlighted"
            >
              <UIcon name="i-lucide-zap" class="size-4 text-primary" />
              <span class="font-medium text-highlighted">{{ creditsLabel }}</span>
              <span class="hidden sm:inline">{{ t('dashboard.credits') }}</span>
            </ULink>
          </UTooltip>
          <!-- The bell carries how many things need attention; package, credit
               and trial reminders are listed there instead of on every page. -->
          <UChip :text="unreadNotifications" :show="unreadNotifications > 0" size="3xl" color="error" inset>
            <UButton
              icon="i-lucide-bell"
              :aria-label="t('nav.notifications')"
              color="neutral"
              variant="ghost"
              @click="notificationsOpen = true"
            />
          </UChip>
          <!-- The page's main action closes the row on the right, after a thin rule. -->
          <template v-if="$slots.actions">
            <span class="hidden xl:block h-5 w-px bg-(--ui-border) mx-1" aria-hidden="true" />
            <div class="hidden xl:flex items-center gap-2"><slot name="actions" /></div>
          </template>
        </template>
      </UDashboardNavbar>
      <!-- Below xl the navbar has no room for the page actions. They share the
           description's row rather than taking a band of their own, which on a
           phone cost a third of the height above the content. -->
      <UDashboardToolbar
        v-if="$slots.toolbar || description || $slots.actions"
        :ui="toolbarUi"
      >
        <template #left
          ><slot name="toolbar"
            ><p class="text-xs text-muted leading-relaxed">{{ description }}</p></slot
          ></template
        >
        <template v-if="$slots.actions" #right>
          <!-- On a phone the page actions are compact (smaller type, icons and
               padding) so they take less of the screen; touch keeps them tall
               enough to tap. -->
          <div class="page-actions flex flex-wrap items-center justify-end gap-1.5 xl:hidden">
            <slot name="actions" />
          </div>
        </template>
      </UDashboardToolbar>
    </template>
    <template #body>
      <div class="page dashboard-page-body space-y-4">
        <slot />
      </div>
    </template>
    <template #footer>
      <!-- On a phone the bar takes room for nothing to act on, so it shows only
           while changes are being saved. -->
      <div
        :class="syncing ? 'flex' : 'hidden sm:flex'"
        class="items-center gap-2 border-t border-default px-3 sm:px-4 py-1.5 text-[11px] text-muted bg-elevated/25"
      >
        <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />
        <span role="status">{{ syncing ? t('dashboard.savingStatus') : t('dashboard.savedStatus') }}</span>
      </div>
    </template>
  </UDashboardPanel>
</template>
