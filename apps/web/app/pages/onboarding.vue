<script setup lang="ts">
import { readPendingPurchase } from '~/utils/pending-purchase'

definePageMeta({ layout: 'auth', middleware: 'workspace' })
const { t } = useI18n()
const { context, data } = useWorkspace()
useSeoMeta({ title: () => `${t('onboarding.business')} · Framic`, robots: 'noindex' })
// Someone new starts with their first post; the full setup is one click away.
// A package chosen on the public site, or a business already begun, goes
// through the full onboarding as before. The choice is made once, when the
// page opens: the first post creates the business itself, and that must not
// swap the screen away while the post is still being made.
const quickStart = ref(false)
const decided = ref(false)
onMounted(() => {
  // A business the first post began but could not finish (no posts yet, the
  // full onboarding never started past its first step) comes back here too,
  // so trying again is the same screen rather than the full setup.
  const unfinishedFirstPost = !!context.value
    && data.value.onboarding <= 1 && !data.value.onboardingSkipped && !data.value.posts.length
  quickStart.value = (!context.value || unfinishedFirstPost) && !readPendingPurchase()
  decided.value = true
})
</script>
<template>
  <ClientOnly>
    <FirstPost v-if="quickStart" @full-setup="quickStart = false" />
    <BusinessOnboarding v-else-if="decided" />
  </ClientOnly>
</template>
