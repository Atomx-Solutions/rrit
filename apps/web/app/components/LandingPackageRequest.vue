<script setup lang="ts">
import { DEFAULT_PACKAGE_REQUEST } from '~~/shared/utils/package-defaults'
import { savePendingPurchase } from '~/utils/pending-purchase'

/**
 * The package on the public site: the visitor picks it, signs up, and billing
 * opens with it once onboarding is done.
 */
const postsRequested = ref<number>(DEFAULT_PACKAGE_REQUEST.posts)
const videosRequested = ref<number>(DEFAULT_PACKAGE_REQUEST.videos)
async function buy(value: { posts: number; videos: number }) {
  savePendingPurchase({ posts: value.posts, videos: value.videos })
  // Someone already signed in goes straight to payment: the workspace home
  // sends a waiting purchase to billing, which opens the checkout.
  const { authClient } = await import('~/utils/auth-client')
  const signedIn = await authClient.hasSession().catch(() => false)
  await navigateTo(signedIn ? '/app' : '/signup')
}
</script>

<template>
  <div class="landing-request">
    <div class="landing-request-form">
      <PackagePurchaseForm
        v-model:posts="postsRequested"
        v-model:videos="videosRequested"
        @buy="buy"
      />
    </div>
  </div>
</template>
