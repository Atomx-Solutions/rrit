<script setup lang="ts">
definePageMeta({ layout: 'dashboard', middleware: 'workspace' })
const { data } = useWorkspace()
const { t } = useI18n()
useSeoMeta({ title: () => `${t('monthly.pageTitle')} · Framic` })
const month = computed(() =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: data.value.preferences.timezone,
    year: 'numeric',
    month: '2-digit',
  }).format(new Date()),
)
</script>

<template>
  <DashboardPage :title="t('monthly.pageTitle')" :toolbar-border="false">
    <MonthlyPlannerPanel :month="month" />
  </DashboardPage>
</template>
