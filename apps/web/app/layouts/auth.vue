<script setup lang="ts">
const { t } = useI18n()
</script>

<template>
  <div class="auth-layout">
    <aside class="auth-story">
      <BrandLogo />
      <div class="auth-story-content">
        <span class="eyebrow">{{ t('public.skipBusiness') }}</span>
        <h2 class="mt-5">{{ t('public.everyDay') }}<br />{{ t('public.growOpportunity') }}</h2>
        <p>{{ t('public.businessPosts') }}</p>
        <img
          src="/images/table.jpg"
          :alt="t('dashboard.coffeeAlt')"
          width="440"
          height="230"
          class="auth-story-image mt-8"
        />
      </div>
    </aside>
    <main class="auth-form">
      <!-- Just the arrow; its name stays for screen readers and on hover. -->
      <UTooltip :text="t('public.backToFramic')">
        <UButton
          to="/"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="soft"
          size="sm"
          square
          class="mb-8 rounded-full"
          :aria-label="t('public.backToFramic')"
        />
      </UTooltip><slot />
    </main><CookieBanner />
  </div>
</template>
