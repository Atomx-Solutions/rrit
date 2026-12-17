<script setup lang="ts">
import { DEFAULT_PACKAGE_REQUEST } from '~~/shared/utils/package-defaults'

/**
 * Choosing a package and buying it at the platform rates: how many posts and
 * videos, what that costs, and the button that goes on to pay. The server
 * prices the package again; the total here only shows what it will be.
 *
 * Signed in, the rates show in the customer's own currency and the customer
 * chooses, before Paddle opens, between paying every month and paying once:
 * Paddle's checkout cannot carry that choice itself. The public site only
 * picks the volume; the choice is made in billing.
 */
const props = withDefaults(
  defineProps<{
    signedIn?: boolean
    currency?: 'EUR' | 'CHF'
    exchangeRate?: number
    /** The signed-in business's own rates, in `currency`; they win over the public ones. */
    postPrice?: number
    videoPrice?: number
    buying?: boolean
  }>(),
  {
    signedIn: false,
    currency: 'CHF',
    exchangeRate: 1,
    postPrice: undefined,
    videoPrice: undefined,
    buying: false,
  },
)
const emit = defineEmits<{ buy: [value: { posts: number; videos: number; autoRenew: boolean }] }>()
const posts = defineModel<number>('posts', { default: DEFAULT_PACKAGE_REQUEST.posts })
const videos = defineModel<number>('videos', { default: DEFAULT_PACKAGE_REQUEST.videos })
// Monthly is the usual way to buy; the customer can untick it to pay once,
// and turn renewal off later in billing.
const autoRenew = ref(true)
const { t, locale } = useI18n()

const { data: options } = await useFetch<{
  postPriceCents: number
  videoPriceCents: number
  currency: 'CHF' | 'EUR'
}>('/api/package-requests', {
  // LandingPackageRequest reads this same response for its price summary,
  // with the same key and options, so the two never show different prices.
  key: 'package-request-form-options',
  server: false,
})
const rate = computed(() => props.signedIn ? (props.exchangeRate || 1) : 1)
const postPrice = computed(() => props.postPrice ?? ((options.value?.postPriceCents || 0) / 100) * rate.value)
const videoPrice = computed(() => props.videoPrice ?? ((options.value?.videoPriceCents || 0) / 100) * rate.value)
const total = computed(() => postPrice.value * posts.value + videoPrice.value * videos.value)
const items = computed(() => [
  { name: 'posts' as const, label: t('purchase.posts'), icon: 'i-lucide-image', price: postPrice.value, min: 1 },
  { name: 'videos' as const, label: t('purchase.videos'), icon: 'i-lucide-clapperboard', price: videoPrice.value, min: 0 },
])
const amounts = { posts, videos }
const money = (value: number) =>
  new Intl.NumberFormat(locale.value, {
    style: 'currency',
    currency: props.signedIn ? props.currency : (options.value?.currency || 'CHF'),
  }).format(value)

// The radio group works on strings; the purchase carries a boolean.
const renewal = computed({
  get: () => (autoRenew.value ? 'renew' : 'once'),
  set: (value: string) => { autoRenew.value = value === 'renew' },
})
const renewalOptions = computed(() => [
  { value: 'renew', label: t('purchase.monthly'), description: t('purchase.monthlyHint') },
  { value: 'once', label: t('purchase.once'), description: t('purchase.onceHint') },
])

function buy() {
  if (posts.value < 1 || props.buying) return
  emit('buy', { posts: posts.value, videos: videos.value, autoRenew: autoRenew.value })
}
</script>

<template>
  <div class="space-y-4" data-testid="package-purchase-form">
    <div class="landing-request-volumes divide-y divide-default rounded-lg border border-default">
      <div v-for="item in items" :key="item.name" class="landing-request-volume p-3.5">
        <div class="landing-request-volume-row flex items-center gap-3">
          <span class="landing-request-volume-icon grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <UIcon :name="item.icon" class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-highlighted">{{ item.label }}</p>
            <p v-if="item.price > 0" class="text-xs text-muted tabular-nums">{{ money(item.price) }}</p>
          </div>
          <LiveInputNumber
            v-model="amounts[item.name].value"
            :min="item.min"
            :max="1000"
            :aria-label="item.label"
            variant="soft"
            class="w-32 shrink-0"
            :ui="{ base: 'text-base font-semibold tabular-nums' }"
          />
        </div>
      </div>
    </div>
    <div v-if="postPrice > 0 || videoPrice > 0" class="rounded-lg bg-primary/10 p-4 ring-1 ring-primary/20 ring-inset">
      <p class="text-xs font-medium uppercase tracking-wide text-muted">{{ t('purchase.total') }}</p>
      <p class="mt-1 text-3xl font-semibold tabular-nums text-highlighted" data-testid="package-purchase-total">{{ money(total) }}</p>
    </div>
    <URadioGroup
      v-if="signedIn"
      v-model="renewal"
      :items="renewalOptions"
      :legend="t('purchase.renewalChoice')"
      variant="card"
      orientation="horizontal"
      indicator="start"
      data-testid="package-purchase-renewal"
      :ui="{ legend: 'sr-only', fieldset: 'grid gap-2 sm:grid-cols-2', item: 'w-full' }"
    />
    <UButton
      icon="i-lucide-credit-card"
      :loading="buying"
      :disabled="posts < 1"
      :label="signedIn ? t('purchase.continue') : t('billing.buyPackageNow')"
      size="lg"
      block
      data-testid="package-purchase-buy"
      @click="buy"
    />
  </div>
</template>
