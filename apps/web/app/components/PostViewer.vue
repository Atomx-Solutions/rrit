<script setup lang="ts">
import type { Post } from '~~/shared/schemas/workspace'
import { channelCanvas } from '~~/shared/schemas/channel-format'

/** The full-screen preview of a list of posts: photo or video, arrows, strip and download. */
const props = defineProps<{ posts: Post[] }>()
const viewerOpen = defineModel<boolean>('open', { default: false })
const viewerIndex = defineModel<number>('index', { default: 0 })
const { t } = useI18n()
const downloading = ref(false)
const toast = useToast()
const viewerPost = computed(() => props.posts[viewerIndex.value] || null)
// A ready video's playable mp4 is served through /api/videos/:renderId, so the
// viewer resolves it only after the user opens a post whose brief reports a
// finished render. The map keeps the resolution per post so flipping back and
// forth in the viewer does not re-fetch what is already known.
const videoPreviews = ref<Record<string, string | null>>({})
const resolvingVideo = ref(false)
const viewerVideoUrl = computed(() => {
  const post = viewerPost.value
  if (!post || post.video?.status !== 'ready') return null
  return videoPreviews.value[post.id] ?? null
})
// A video the user already stepped past can still finish loading after it is
// gone from the viewer, and a detached video plays its sound unseen. So only
// the video still on screen starts, and leaving a post pauses its video.
const playingVideo = ref<HTMLVideoElement | null>(null)
async function playWithSound(event: Event) {
  const video = event.target as HTMLVideoElement
  if (!video.isConnected || !viewerOpen.value) return
  playingVideo.value = video
  try {
    await video.play()
  } catch {
    if (!video.isConnected) return
    video.muted = true
    await video.play().catch(() => {})
  }
}
watch([viewerOpen, viewerIndex], () => {
  playingVideo.value?.pause()
  playingVideo.value = null
})
async function resolveViewerVideo() {
  const post = viewerPost.value
  if (!post || post.video?.status !== 'ready') return
  if (post.id in videoPreviews.value) return
  resolvingVideo.value = true
  try {
    const response = await $fetch<{ render: { previewUrl: string | null } | null }>(
      `/api/posts/${post.id}/video`,
    )
    videoPreviews.value[post.id] = response.render?.previewUrl || null
  } catch {
    videoPreviews.value[post.id] = null
  } finally {
    resolvingVideo.value = false
  }
}
// Opening, or moving to another post, fetches that post's video if it has one.
watch([viewerOpen, viewerIndex], ([open]) => {
  if (open) void resolveViewerVideo()
}, { immediate: true })
function moveViewer(offset: number) {
  if (!props.posts.length) return
  viewerIndex.value = (viewerIndex.value + offset + props.posts.length) % props.posts.length
}
// The arrow keys move through the posts like the gallery viewer, except while
// a video or a field has focus, where they belong to it.
function onViewerKeydown(event: KeyboardEvent) {
  if (!viewerOpen.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('video, input, textarea, [contenteditable="true"]')) return
  if (event.key === 'ArrowLeft') moveViewer(-1)
  if (event.key === 'ArrowRight') moveViewer(1)
}
// The stage keeps the post's channel shape while the next photo loads, so the
// controls never jump and the viewer never flashes empty.
const viewerFrame = computed(() => {
  if (!viewerPost.value) return undefined
  const { width, height } = channelCanvas(viewerPost.value.channel)
  // Sized against the stage (a size container), so the frame is exactly the
  // post's shape at the largest size that fits: the rounded corners sit on
  // the picture itself and the arrows never get pushed out.
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100cqw, 100cqh * ${width} / ${height})`,
  }
})
// The photos either side are fetched ahead, so stepping to them is instant.
watch([viewerOpen, viewerIndex], ([open]) => {
  if (!open || !import.meta.client || !props.posts.length) return
  for (const offset of [-1, 1]) {
    const neighbour = props.posts[(viewerIndex.value + offset + props.posts.length) % props.posts.length]
    if (neighbour?.image) new Image().src = neighbour.image
  }
})
const viewerStrip = ref<HTMLElement | null>(null)
useCenteredStrip(viewerStrip, viewerIndex, viewerOpen)
onMounted(() => window.addEventListener('keydown', onViewerKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onViewerKeydown))
async function downloadViewerPost() {
  if (!viewerPost.value || downloading.value) return
  downloading.value = true
  try {
    // A ready video downloads the mp4; the fallback is still the first-frame
    // image, so a static post keeps the exact behaviour it had before.
    const isVideo = viewerPost.value.video?.status === 'ready' && !!viewerVideoUrl.value
    const source = isVideo ? viewerVideoUrl.value! : viewerPost.value.image
    const response = await fetch(source, { credentials: 'include' })
    if (!response.ok) throw new Error('download failed')
    const blob = await response.blob()
    saveFile(blob, viewerPost.value.title || 'framic-post', isVideo ? 'video/mp4' : 'image/jpeg')
    // Counted for the admin funnel; the file is already saved, so a failure here is ignored.
    void $fetch(`/api/posts/${encodeURIComponent(viewerPost.value.id)}/downloaded`, { method: 'POST', body: {} }).catch(() => {})
  } finally {
    downloading.value = false
  }
}
async function copyCaption() {
  const caption = viewerPost.value?.caption
  if (!caption) return
  try {
    await navigator.clipboard.writeText(caption)
    toast.add({ title: t('post.captionCopied'), color: 'success', icon: 'i-lucide-check' })
  } catch {
    toast.add({ title: t('post.captionCopyFailed'), color: 'error' })
  }
}
</script>

<template>
  <UModal
    v-model:open="viewerOpen"
    fullscreen
    :title="viewerPost?.title || t('content.postPhotoViewer')"
    :description="t(viewerVideoUrl ? 'content.postVideoViewerDescription' : 'content.postPhotoViewerDescription')"
    :ui="{ body: 'flex min-h-0 flex-1 flex-col p-3 sm:p-4' }"
  >
    <template #body>
      <!-- Same layout as the gallery viewer: the photo takes the height that is
           left, the counter sits under it, the strip and actions share a row. -->
      <div v-if="viewerPost" class="flex min-h-0 flex-1 flex-col gap-3">
        <!-- A feed post is 4:5, so a full-width stage behind it is mostly
             empty surface. The dialog's own background carries the picture and
             the controls sit beside it, rather than a dark panel being drawn
             across the width of the screen. -->
        <div class="relative flex min-h-0 flex-1 items-center justify-center gap-3 sm:gap-5">
          <!-- With one post there is nowhere to move: no arrows, counter or strip. -->
          <UButton
            v-if="props.posts.length > 1"
            color="neutral"
            variant="ghost"
            class="absolute left-3 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/40 text-white backdrop-blur-sm hover:bg-black/60 hover:text-white sm:left-5"
            icon="i-lucide-chevron-left"
            :aria-label="t('content.previousPostPhoto')"
            @click="moveViewer(-1)"
          />
          <!-- The video starts on its own with sound when opened. Opening it is a
               click, so browsers normally allow that; one that still refuses
               gets it muted rather than not playing. The photo shows whole, at
               its own shape and the largest size that fits, so nothing is
               cropped and the corners sit on it. On a phone the arrows float
               over the picture so it can use the full width. -->
          <div class="flex h-full min-w-0 flex-1 items-center justify-center" style="container-type: size">
            <div v-if="viewerVideoUrl" class="overflow-hidden rounded-xl ring-1 ring-default" :style="viewerFrame">
              <video
                :key="`video-${viewerPost.id}`"
                :src="viewerVideoUrl"
                :poster="viewerPost.image"
                controls
                playsinline
                class="size-full bg-black object-contain"
                @loadeddata="playWithSound"
              />
            </div>
            <MediaImage
              v-else
              :src="viewerPost.image"
              :alt="viewerPost.title"
              fit="natural"
              loading="eager"
              :surface="false"
              class="size-full [&_img]:rounded-xl"
            />
          </div>
          <UButton
            v-if="props.posts.length > 1"
            color="neutral"
            variant="ghost"
            class="absolute right-3 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/40 text-white backdrop-blur-sm hover:bg-black/60 hover:text-white sm:right-5"
            icon="i-lucide-chevron-right"
            :aria-label="t('content.nextPostPhoto')"
            @click="moveViewer(1)"
          />
        </div>
        <p v-if="props.posts.length > 1" class="-mt-1 text-center text-sm text-muted">{{ viewerIndex + 1 }} / {{ props.posts.length }}</p>
        <div class="flex items-center gap-4">
          <!-- p-1/-m-1: the selected thumbnail draws its ring outside its box, and
               a scroll container clips anything outside its padding box. The
               padding gives the ring room, the negative margin keeps the strip
               aligned with the rest. -->
          <div ref="viewerStrip" class="flex min-w-0 flex-1 gap-2 overflow-x-auto p-1 -m-1" :class="props.posts.length < 2 && 'invisible'">
            <UButton
              v-for="(post, index) in props.posts"
              :key="post.id"
              color="neutral"
              variant="ghost"
              class="size-16 shrink-0 overflow-hidden rounded-lg p-0"
              :class="
                index === viewerIndex
                  ? 'ring-2 ring-primary ring-offset-2'
                  : 'opacity-70 hover:opacity-100'
              "
              :aria-label="post.title"
              @click="viewerIndex = index"
            >
              <MediaThumbnail
                :post="post"
                :alt="post.title"
                class="size-full"
                width="64"
                height="64"
              />
            </UButton>
          </div>
          <UButton v-if="viewerPost?.caption" class="shrink-0" color="neutral" variant="outline" icon="i-lucide-copy" @click="copyCaption">
            {{ t('post.copyCaption') }}
          </UButton>
          <UButton
            class="shrink-0"
            color="primary"
            icon="i-lucide-download"
            :loading="downloading"
            @click="downloadViewerPost"
          >
            {{ t('common.download') }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
