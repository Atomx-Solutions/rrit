<script setup lang="ts">
import type { Post } from '~~/shared/schemas/workspace'
import type { VideoMusicChoice as MusicChoice } from '~~/shared/schemas/music'
import { channelFormat, publishingChannels } from '~~/shared/schemas/channel-format'
import { zonedToIso } from '~~/shared/utils/format'
const props = defineProps<{ id?: string }>()
const { data, base, commit, transition, notify, conflict, initLive, syncing } = useWorkspace()
const { t } = useI18n()
const captionToast = useToast()
async function copyCaption() {
  if (!form.caption) return
  try {
    await navigator.clipboard.writeText(form.caption)
    captionToast.add({ title: t('post.captionCopied'), color: 'success', icon: 'i-lucide-check' })
  } catch {
    captionToast.add({ title: t('post.captionCopyFailed'), color: 'error' })
  }
}
function validationMessage(check: { key: string; message: string; params?: Record<string, string | number> }) {
  return check.key === 'ai_quality' && check.message === 'server.AI_QUALITY_REVIEW_NEEDED'
    ? t('validation.aiQualityReview')
    : t(check.message, check.params || {})
}
function policyDescription(reason?: string, channel?: Post['channel']) {
  if (!reason) return t('content.verifyDescription')
  // The stored reason keeps only translation keys, one or several; anything
  // else is an older free-text reason and is shown as it was written.
  const isKey = (part: string) => /^(server|validation|publication)\.[A-Za-z_.]+$/.test(part)
  // The stored reason keeps only the keys; the format keys name the post's
  // channel and its canvas, which the post itself still carries.
  const params: Record<string, string> = channel ? { channel, format: channelFormat(channel) } : {}
  const parts = reason.split(/\s+/).filter(Boolean)
  if (parts.length && parts.every(isKey))
    return parts.map((part) => t(part, params)).join(' ')
  return reason
}
const { data: capabilities } = await useFetch('/api/capabilities')
const { data: meta } = await useFetch('/api/meta/status', { key: 'meta-status' })
const { data: tiktokStatus } = await useFetch('/api/tiktok/status', { key: 'tiktok-status' })
const { data: instagramStatus } = await useFetch('/api/instagram/status', { key: 'instagram-status' })
const existing = computed(() => data.value.posts.find((p) => p.id === props.id))
// A post whose video could not be made, or whose content the checks blocked,
// has nothing that may be published: it cannot go for approval, be approved,
// scheduled or published until it is fixed.
const videoFailed = computed(() => existing.value?.video?.status === 'failed')
// The recorded reason when it is one the business can act on (no credits, the
// package's video allowance used up); otherwise the general explanation.
const videoFailureDescription = computed(() => {
  const key = `video.failure.${existing.value?.video?.failure?.code}`
  const known = t(key)
  return known !== key ? known : t('video.failedBlocksDescription')
})
const publishBlocked = computed(() => videoFailed.value || existing.value?.policy === 'block')
if (props.id && !existing.value)
  throw createError({ statusCode: 404, statusMessage: t('content.postNotFound') })
const {
  form,
  localError,
  clear: clearRecovery,
} = useDraft(
  `${base.value}:content:${props.id || 'new'}`,
  {
    title: existing.value?.title || '',
    caption: existing.value?.caption || '',
    channel: existing.value?.channel || ('Instagram' as Post['channel']),
    format: existing.value?.format || ('static' as Post['format']),
    image: existing.value?.image || '',
    pillar: existing.value?.pillar || 'Produkti',
  },
)
const savedId = ref(props.id)
const post = computed(() => data.value.posts.find((p) => p.id === savedId.value))
// The video review's findings are shown once, in the approval check, together
// with the way to act on them.
// A failed factual review shows red but never stops the post: the business
// decides at approval.
const qualityCritical = computed(() =>
  !!validation.value?.checks.some((check) => check.critical && !check.passed)
  || (videoFindingsShown.value && post.value?.video?.quality?.factuality === false))
const videoFindingsShown = computed(() => {
  const video = post.value?.video
  return video?.status === 'ready' && !!video.quality && video.quality.decision !== 'PASS' && video.quality.reasons.length > 0
})
const selectableAssets = computed(() => {
  const assets = data.value.assets.filter((asset) => asset.rights)
  if (!post.value) return assets
  const currentImage = form.image || post.value.image
  return assets.filter((asset) => asset.url === currentImage)
})
const baseline = ref(JSON.stringify(form))
const dirty = computed(() => JSON.stringify(form) !== baseline.value)
function creativeSaved(image: string) {
  form.image = image
  baseline.value = JSON.stringify(form)
}
const saving = ref(false)
const savedAt = ref('')
const error = ref('')
const imagePreviewOpen = ref(false)
const videoPreviewOpen = ref(false)
const videoBusy = ref(false)
const videoRender = ref<{
  id: string
  status: 'queued' | 'rendering' | 'ready' | 'failed'
  failureReason: string | null
  previewUrl: string | null
} | null>(null)
const videoInProgress = computed(() =>
  videoRender.value?.status === 'queued' || videoRender.value?.status === 'rendering')
const previewVideoUrl = computed(() =>
  post.value?.video?.status === 'ready' && form.image === post.value.image
    ? videoRender.value?.previewUrl || null
    : null,
)
const checking = ref(false)
const confirmed = ref(false)
const publishOpen = ref(false)
const publishing = ref(false)
const validation = ref<{
  scope: 'content' | 'publication'
  passed: boolean
  checks: { key: string; passed: boolean; message: string; params?: Record<string, string | number>; advisory?: boolean; critical?: boolean }[]
  manualReview: string
} | null>(null)
const publication = ref<{
  status: string
  failureCode: string | null
  disposition: 'retryable' | 'blocked' | 'uncertain' | 'terminal'
  remediation: string
  attempt: number
  maxAttempts: number
  runAt: string
} | null>(null)
const reconciling = ref(false)
async function reconcilePublication() {
  if (!post.value || reconciling.value) return
  reconciling.value = true
  error.value = ''
  try {
    const result = await $fetch(`/api/posts/${post.value.id}/reconcile`, {
      method: 'POST',
      body: {},
      retry: 0,
    })
    if (result.resolved) {
      notify(t('content.metaConfirmed'))
      await initLive()
      await refreshPublication()
    } else {
      error.value =
        t('content.metaUncertain')
    }
  } catch (problem) {
    error.value = t(
      (problem as { data?: { message?: string } }).data?.message || 'content.metaCheckError')
  } finally {
    reconciling.value = false
  }
}
async function checkPost(scope: 'content' | 'publication' = 'content'): Promise<boolean> {
  await save()
  if (dirty.value || !savedId.value || checking.value) return false
  checking.value = true
  error.value = ''
  confirmed.value = false
  try {
    if (post.value?.video?.status === 'ready' && post.value.video.qualityContentVersion !== (post.value.contentVersion || 1)) {
      try {
        await $fetch(`/api/posts/${savedId.value}/video-quality`, { method: 'POST', body: {}, retry: 0, timeout: 195000 })
        await initLive()
      } catch (videoQualityError) {
        // QA is advisory when the AI reviewer is unavailable (for example a
        // provider 401/403). Continue with the technical checks so a ready
        // video can still be sent to TikTok; the QA warning remains visible.
        const status = (videoQualityError as { statusCode?: number }).statusCode
        if (status !== 401 && status !== 403 && status !== 502 && status !== 503) throw videoQualityError
      }
    }
    const result = await $fetch(`/api/posts/${savedId.value}/validate`, {
      method: 'POST',
      body: { scope },
      retry: 0,
    })
    validation.value = result
    await initLive()
    return result.passed
  } catch (problem) {
    error.value = t(
      (problem as { data?: { message?: string } }).data?.message || 'content.checkError')
    return false
  } finally {
    checking.value = false
  }
}
// The check result folds to two lines; the full reasoning opens on request.
const reviewLong = 160
const reviewOpen = ref(false)
const reviewText = computed(() =>
  (videoFindingsShown.value ? post.value?.video?.quality?.reasons.join(' ') : policyDescription(post.value?.policyReason, post.value?.channel)) || '',
)
const passedOpen = ref(false)
const channelIcon = computed(() =>
  form.channel === 'TikTok' ? 'i-simple-icons-tiktok' : form.channel === 'Instagram' ? 'i-lucide-instagram' : 'i-lucide-facebook',
)
const passedChecks = computed(() => validation.value?.checks.filter((check) => check.passed) || [])
const shownChecks = computed(() =>
  (validation.value?.checks || []).filter((check) => !check.passed || passedOpen.value),
)
async function publishNow() {
  if (!post.value || publishing.value) return
  publishing.value = true
  error.value = ''
  try {
    if (!(await checkPost('publication'))) {
      error.value ||= t(form.channel === 'TikTok' ? 'content.tiktokNotConfirmed' : 'content.metaNotConfirmed')
      return
    }
    if (form.channel === 'TikTok') {
      const sent = await $fetch(`/api/posts/${post.value.id}/tiktok-upload`, { method: 'POST', body: {}, retry: 0 })
      publishOpen.value = false
      await initLive()
      // A photo TikTok will not take from this app yet stays ready for the
      // business to post by hand; it is said so, never reported as sent.
      notify(t(sent.mode === 'manual' ? 'tiktok.photoManual' : post.value.video ? 'tiktok.uploadSucceeded' : 'tiktok.photoSent'))
    } else {
      await $fetch(`/api/posts/${post.value.id}/publish`, {
        method: 'POST',
        body: { confirmed: true, version: post.value.version },
        retry: 0,
      })
      publishOpen.value = false
      await initLive()
      notify(t('content.publishQueued'))
    }
  } catch (problem) {
    error.value = t(
      (problem as { data?: { message?: string } }).data?.message || 'content.publishError')
  } finally {
    publishing.value = false
  }
}
let publicationTimer: ReturnType<typeof setInterval> | undefined
async function refreshPublication() {
  if (
    !post.value ||
    dirty.value ||
    syncing.value ||
    checking.value ||
    post.value.publicationMode !== 'automatic' ||
    !['scheduled', 'failed'].includes(post.value.status)
  )
    return
  try {
    const result = await $fetch(`/api/posts/${post.value.id}/publication`)
    publication.value = result.job
    if (
      result.job &&
      ['published', 'failed', 'uncertain'].includes(result.job.status) &&
      post.value.status === 'scheduled'
    )
      await initLive()
  } catch {
    /* Keep the last confirmed status; the user can refresh. */
  }
}
// How many videos of the business are made at once; a video beyond that
// waits its turn, and the hint says so.
const videosAtOnce = ref(0)
async function refreshVideo() {
  if (!post.value) return
  try {
    const result = await $fetch(`/api/posts/${post.value.id}/video`)
    videoRender.value = result.render || null
    videosAtOnce.value = result.perBusiness
    if (videoInProgress.value) followVideo()
  } catch {
    // Video state is optional; do not interrupt normal post editing.
  }
}
// A video takes minutes and renders on the server after the request has been
// answered. While one is queued or rendering, its status is read again until
// it is ready or has failed, also after the editor is opened again.
let videoTimer: ReturnType<typeof setInterval> | undefined
function followVideo() {
  if (videoTimer) return
  videoTimer = setInterval(async () => {
    await refreshVideo()
    if (videoInProgress.value) return
    clearInterval(videoTimer)
    videoTimer = undefined
    await initLive()
    if (videoRender.value?.status === 'ready') notify(t('video.ready'))
    else error.value = t('video.failed')
  }, videoFollowMs)
}
// What the server answers once a render is queued.
type QueuedVideo = { renderId: string; status: 'queued' }
function videoQueued(render: QueuedVideo) {
  videoRender.value = { id: render.renderId, status: 'queued', failureReason: null, previewUrl: null }
  followVideo()
  notify(t('video.rendering'))
}
// A video is first made with the music the business chooses for it here;
// nothing is chosen for it unless the video already has music.
const videoGenerateOpen = ref(false)
const videoMusicChoice = ref<MusicChoice | null>(null)
const videoMusicChosen = computed(() =>
  !!videoMusicChoice.value && (videoMusicChoice.value.source !== 'library' || !!videoMusicChoice.value.trackId))
function openVideoGenerate() {
  const music = post.value?.video?.music
  videoMusicChoice.value = !music
    ? null
    : music.source === 'library'
      ? { source: 'library', trackId: music.trackId }
      : { source: music.source }
  videoGenerateOpen.value = true
}
async function renderVideo() {
  if (!post.value || videoBusy.value || videoInProgress.value || dirty.value || !videoMusicChosen.value) return
  videoBusy.value = true
  error.value = ''
  videoGenerateOpen.value = false
  try {
    const queued = await $fetch<QueuedVideo>(`/api/posts/${post.value.id}/video-render`, {
      method: 'POST',
      body: { music: videoMusicChoice.value },
      retry: 0,
    })
    videoQueued(queued)
  } catch (problem) {
    error.value = t((problem as { data?: { message?: string } }).data?.message || 'video.failed')
  } finally {
    videoBusy.value = false
  }
}
// A video that failed is made again as it was asked for, with the music it
// already has; one with no music yet asks for it first, as a first render does.
async function retryVideo() {
  if (!post.value?.video || videoBusy.value || videoInProgress.value || dirty.value) return
  if (!post.value.video.music) return openVideoGenerate()
  videoBusy.value = true
  error.value = ''
  try {
    const queued = await $fetch<QueuedVideo>(`/api/posts/${post.value.id}/video-render`, {
      method: 'POST',
      body: {},
      retry: 0,
    })
    videoQueued(queued)
  } catch (problem) {
    error.value = t((problem as { data?: { message?: string } }).data?.message || 'video.failed')
  } finally {
    videoBusy.value = false
  }
}
// Edit video with AI: the business's own direction for the next take.
const videoEditOpen = ref(false)
const videoInstruction = ref('')
async function editVideoWithAi() {
  if (!post.value || videoBusy.value || videoInProgress.value || videoInstruction.value.trim().length < 5) return
  videoBusy.value = true
  error.value = ''
  try {
    const queued = await $fetch<QueuedVideo>(`/api/posts/${post.value.id}/video-edit`, {
      method: 'POST',
      body: { instruction: videoInstruction.value.trim() },
      retry: 0,
    })
    videoEditOpen.value = false
    videoInstruction.value = ''
    videoQueued(queued)
  } catch (problem) {
    error.value = t((problem as { data?: { message?: string } }).data?.message || 'video.failed')
  } finally {
    videoBusy.value = false
  }
}
// New music keeps the render but replaces its file, so the player is pointed
// at it again rather than replaying the copy it already loaded.
async function videoMusicChanged(remixed: boolean) {
  await initLive()
  await refreshVideo()
  if (remixed && videoRender.value?.previewUrl)
    videoRender.value.previewUrl = `${videoRender.value.previewUrl}?v=${Date.now()}`
  notify(t(remixed ? 'videoMusic.applied' : 'videoMusic.saved'))
}
async function sendVideoToTikTok() {
  if (!post.value || videoBusy.value) return
  videoBusy.value = true
  error.value = ''
  try {
    await $fetch(`/api/posts/${post.value.id}/tiktok-upload`, { method: 'POST', body: {}, retry: 0 })
    videoPreviewOpen.value = false
    notify(t('tiktok.uploadSucceeded'))
  } catch (problem) {
    error.value = t((problem as { data?: { message?: string } }).data?.message || 'tiktok.uploadFailed')
  } finally {
    videoBusy.value = false
  }
}
// A published post deleted on Facebook or Instagram returns to approved, ready
// to be published again.
async function checkPublishedPost() {
  if (post.value?.status !== 'published' || !post.value.providerPostId || post.value.channel === 'TikTok') return
  try {
    const result = await $fetch(`/api/posts/${post.value.id}/publication-check`, { method: 'POST', body: {}, retry: 0 })
    if (result.removed) {
      await initLive()
      notify(t('content.removedFromNetwork', { channel: form.channel }))
    }
  } catch {
    /* The post stays published when the network cannot be asked. */
  }
}
onMounted(() => {
  void checkPublishedPost()
  publicationTimer = setInterval(refreshPublication, 10000)
  void refreshPublication()
  void refreshVideo()
})
onBeforeUnmount(() => {
  clearInterval(publicationTimer)
  clearInterval(videoTimer)
})
const scheduleOpen = ref(false)
const schedule = ref('')
const scheduleError = ref('')
const scheduleBusy = ref(false)
const automatic = ref(false)
function proposedAtToLocalInput(value: string | null | undefined) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: data.value.preferences.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => parts.find((part) => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}
const { onFormError, watchError } = useFormFeedback()
watchError(error)
watchError(localError, 'warning')
watchError(scheduleError)
const canPublish = computed(() => {
  if (!capabilities.value?.publishing) return false
  if (form.channel === 'TikTok')
    return tiktokStatus.value?.connection?.status === 'connected'
  // An account connected through Instagram Login publishes without a Facebook page.
  if (form.channel === 'Instagram' && instagramStatus.value?.connection?.status === 'connected')
    return instagramStatus.value.connection.canPublish
  return (
    meta.value?.connection?.status === 'connected' &&
    (form.channel === 'Facebook'
      ? meta.value.connection.canPublishFacebook
      : !!meta.value.connection.instagramId && meta.value.connection.canPublishInstagram)
  )
})
watch(scheduleOpen, (open) => {
  if (open) {
    automatic.value = false
    scheduleError.value = ''
    error.value = ''
    schedule.value = proposedAtToLocalInput(post.value?.proposedAt)
  }
})
const leaving = ref(false)
let resolveLeave: ((allow: boolean) => void) | undefined
const editable = computed(() => !post.value || ['draft', 'review'].includes(post.value.status))
const workflowSteps = computed(() => [
  { title: t('content.stepLook'), value: 0, icon: 'i-lucide-eye' },
  { title: t('content.check'), value: 1, icon: 'i-lucide-check-check' },
  { title: t('content.stepPost'), value: 2, icon: 'i-lucide-send' },
])
// A published post has been through every step, reposts included, so the
// stepper moves past the last one and shows them all as done.
const workflowStep = computed(() =>
  post.value?.status === 'published'
    ? workflowSteps.value.length
    : post.value && ['scheduled', 'approved'].includes(post.value.status)
    ? 2
    : post.value?.status === 'review'
      ? 1
      : 0,
)
// The page walks look → check → post. Each status change of the post moves
// it to the step that status belongs to; a new post opens on the form.
const step = ref(Math.min(workflowStep.value, 2))
const editing = ref(!post.value)
watch(
  () => post.value?.status,
  () => {
    step.value = Math.min(workflowStep.value, 2)
    if (step.value > 0) editing.value = false
  },
)
// On a wide screen the form sits beside the preview from the start; on a
// phone the preview comes first and the form opens on request.
const wide = ref(false)
const showForm = computed(() => editing.value || wide.value)
let wideQuery: MediaQueryList | undefined
const onWide = (event: MediaQueryListEvent) => (wide.value = event.matches)
onMounted(() => {
  wideQuery = window.matchMedia('(min-width: 1024px)')
  wide.value = wideQuery.matches
  wideQuery.addEventListener('change', onWide)
})
onBeforeUnmount(() => wideQuery?.removeEventListener('change', onWide))
async function continueToCheck() {
  if (dirty.value) await save(false)
  step.value = 1
}
async function finishEditing() {
  if (dirty.value) await save(false)
  editing.value = false
}
let timer: ReturnType<typeof setTimeout> | undefined
async function save(silent = false) {
  clearTimeout(timer)
  if (!editable.value || !dirty.value || saving.value || conflict.value) return
  error.value = ''
  if (form.title.trim().length < 3 || !form.caption.trim() || !form.image) {
    if (!silent) error.value = t('content.requiredFields')
    return
  }
  saving.value = true
  const snapshot = structuredClone(toRaw(form))
  const id = savedId.value || crypto.randomUUID()
  const ok = await commit((d) => {
    const p = d.posts.find((p) => p.id === id)
    if (p) {
      p.history.push({ version: p.version, caption: p.caption, at: new Date().toISOString() })
      Object.assign(p, snapshot)
      p.version++
      p.status = 'draft'
      p.policy = 'warn'
      p.policyReason =
        t('content.changedPolicyReason')
    } else
      d.posts.unshift({
        id,
        ...snapshot,
        status: 'draft',
        scheduledAt: null,
        version: 1,
        history: [],
        policy: 'warn',
        policyReason:
          t('content.draftPolicyReason'),
      })
  })
  saving.value = false
  if (ok) {
    savedId.value = id
    baseline.value = JSON.stringify(snapshot)
    if (!dirty.value) clearRecovery()
    savedAt.value = new Intl.DateTimeFormat('sq-AL', { hour: '2-digit', minute: '2-digit' }).format(
      new Date(),
    )
    if (!silent) notify(t('common.saved'))
    if (dirty.value) timer = setTimeout(() => save(true), 900)
    else if (!props.id) await navigateTo(`${base.value}/content/${id}`, { replace: true })
  }
}
watch(form, () => {
  confirmed.value = false
  validation.value = null
  clearTimeout(timer)
  timer = setTimeout(() => save(true), 900)
})
// The status being changed to. Saving, checking and changing the status run
// one after another, so the button pressed shows it is working and none of
// them can be pressed again until all three are done.
const statusChanging = ref<Post['status'] | null>(null)
async function setStatus(next: Post['status']) {
  if (statusChanging.value) return
  if (next === 'approved' && post.value?.status !== 'scheduled' && !confirmed.value) {
    error.value = t('content.confirmFacts')
    return
  }
  statusChanging.value = next
  try {
    await save()
    if (dirty.value || !savedId.value) return
    if (next === 'approved' && post.value?.status !== 'scheduled') {
      if (!(await checkPost())) return
      confirmed.value = true
    }
    if (await transition(savedId.value, next)) {
      // Approval ends here; the calendar opens only when Schedule post is chosen.
      notify(next === 'approved' ? t('content.postApprovedToast') : t('content.statusUpdatedToast'))
    }
  } finally {
    statusChanging.value = null
  }
}
// Taking a post off the calendar cancels its automatic publication, and the
// button appears where Schedule was pressed a moment earlier, so it asks first.
const unscheduleOpen = ref(false)
async function confirmUnschedule() {
  await setStatus('approved')
  unscheduleOpen.value = false
}
async function schedulePost() {
  if (scheduleBusy.value) return
  scheduleError.value = ''
  const iso = zonedToIso(schedule.value, data.value.preferences.timezone)
  if (!iso || Date.parse(iso) <= Date.now()) {
    scheduleError.value = t('content.invalidSchedule')
    return
  }
  scheduleBusy.value = true
  try {
    if (automatic.value && !(await checkPost('publication'))) {
      scheduleError.value =
        error.value || t('content.automaticRequirements')
      return
    }
    if (
      savedId.value &&
      (await transition(savedId.value, 'scheduled', iso, automatic.value ? 'automatic' : 'manual'))
    ) {
      scheduleOpen.value = false
      notify(automatic.value ? t('content.automaticScheduled') : t('content.addedToCalendar'))
    }
  } finally {
    scheduleBusy.value = false
  }
}
onBeforeRouteLeave(() => {
  if (!dirty.value) return true
  leaving.value = true
  return new Promise<boolean>((resolve) => {
    resolveLeave = resolve
  })
})
function finishLeave(allow: boolean) {
  const resolve = resolveLeave
  resolveLeave = undefined
  leaving.value = false
  resolve?.(allow)
}
function handleLeaveOpen(open: boolean) {
  if (!open && resolveLeave) finishLeave(false)
  else leaving.value = open
}
async function saveAndLeave() {
  await save()
  if (!dirty.value) finishLeave(true)
}
function discardAndLeave() {
  clearTimeout(timer)
  clearRecovery()
  finishLeave(true)
}
onBeforeUnmount(() => {
  clearTimeout(timer)
})
</script>
<template>
  <DashboardPage
    :title="props.id ? t('content.editPost') : t('content.createPost')"
  >
    <!-- The page's actions share one row with "Why this post?" instead of a
         header band of their own, on every screen size. -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <UButton
        :to="`${base}/content`"
        variant="outline"
        color="neutral"
        size="sm"
        icon="i-lucide-arrow-left"
        :aria-label="t('nav.posts')"
      />
      <div class="ml-auto flex items-center gap-2">
        <PostProvenance v-if="post?.aiProvenance" :post="post" :disabled="dirty || syncing" />
        <span role="status" class="sr-only">{{
          saving
            ? t('content.saving')
            : dirty
              ? t('content.unsavedChanges')
              : savedAt
                ? t('content.savedAt', { time: savedAt })
                : post
                  ? t('content.savedOnServer')
                  : t('content.serverSaving')
        }}</span>
        <UButton
          v-if="editable && showForm"
          variant="outline"
          size="sm"
          :loading="saving"
          :disabled="!dirty"
          icon="i-lucide-save"
          @click="save(false)"
          >{{ t('content.saveDraft') }}</UButton
        >
      </div>
    </div>
    <UStepper
      :model-value="post?.status === 'published' ? workflowSteps.length : step"
      :items="workflowSteps"
      disabled
      size="sm"
      class="mb-8 w-full"
      :aria-label="t('content.editorSteps')"
    />
    <span class="sr-only" role="status"
      >{{ t('content.stepStatus', { step: Math.min(workflowStep + 1, workflowSteps.length), title: workflowSteps[Math.min(workflowStep, workflowSteps.length - 1)]?.title || '' }) }}</span
    >
    <!-- Step one shows the post as it will appear; the form opens only for
         someone who wants to change it. -->
    <div v-if="step === 0 && !showForm" class="mx-auto flex w-full max-w-sm flex-col gap-4">
      <ChannelPreview
        :channel="form.channel"
        :name="data.brand.name"
        :image="form.image"
        :caption="form.caption"
        :video-url="previewVideoUrl"
      />
      <div class="sticky bottom-0 z-10 -mx-4 flex gap-2 border-t border-default bg-default/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0">
        <UButton
          v-if="editable"
          color="neutral"
          variant="outline"
          icon="i-lucide-pencil"
          class="flex-1 justify-center"
          @click="editing = true"
          >{{ t('content.editPostStep') }}</UButton
        >
        <UButton class="flex-1 justify-center" trailing-icon="i-lucide-arrow-right" @click="step = 1">{{
          t('content.looksGood')
        }}</UButton>
      </div>
    </div>
    <!-- Editing keeps the form beside the preview; checking and posting are
         one centred column, as wide as the steps above them. -->
    <div v-else :class="step === 0 ? 'editor-layout' : 'grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]'">
      <div class="stack">
        <UCard v-if="step === 0" as="div" :ui="{ body: 'p-5 sm:p-6 flex flex-col gap-5' }" class="">
          <div class="actions" style="justify-content: space-between">
            <h2>{{ t('content.contentDetails') }}</h2>
            <StatusBadge v-if="post" :status="post.status" />
            <RepostBadge v-if="post" :post="post" />
          </div>
          <UFormField
            :label="t('content.postName')"
            name="title"
            :description="t('content.postNameDescription')"
            class="field"
            required
            ><UInput
              v-model="form.title"
              :disabled="!editable"
              maxlength="120"
              :placeholder="t('content.postNamePlaceholder')"
              class="w-full"
          /></UFormField>
          <div class="grid-2">
            <UFormField :label="t('content.channel')" name="channel" class="field" required
              ><USelect
                v-model="form.channel"
                :disabled="!editable"
                :items="[...publishingChannels]" /></UFormField
            ><UFormField :label="t('content.postTopic')" name="pillar" class="field" required
              ><USelect
                v-model="form.pillar"
                :disabled="!editable"
                :items="[t('strategy.intent.product'), t('strategy.intent.behind_the_scenes'), t('strategy.goal.meaningful_comments'), t('strategy.goal.profile_actions'), t('brand.offerType')]"
            /></UFormField>
          </div>
          <UFormField :label="t('content.postText')" name="caption" class="field" required
            ><UTextarea
              v-model="form.caption"
              :disabled="!editable"
              :rows="8"
              :maxlength="2200"
              :placeholder="t('content.postTextPlaceholder')"
              class="w-full"
            /><small
              >{{ t('content.characterCount', { count: form.caption.length }) }}</small
            ></UFormField
          >
          <div class="actions">
            <CaptionAssistant
              v-if="form.channel !== 'TikTok'"
              :caption="form.caption"
              :channel="form.channel"
              :disabled="!editable"
              @apply="form.caption = $event"
            />
            <UButton
              variant="outline"
              color="neutral"
              icon="i-lucide-copy"
              :disabled="!form.caption"
              @click="copyCaption"
            >
              {{ t('post.copyCaption') }}
            </UButton>
          </div>
          <USeparator class="divider" style="margin: 0" />
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h3>{{ t('content.postPhoto') }}</h3>
            <div class="flex flex-wrap items-center gap-2">
              <CreativeEditor
                v-if="post?.aiProvenance && !post?.video"
                :post="post"
                :disabled="!editable || dirty || syncing"
                @saved="creativeSaved"
              />
              <!-- A video never made yet is generated here; a failed one is tried
                   again as it was, or made anew through "Edit video with AI". -->
              <UButton
                v-if="post?.video?.status === 'brief_ready'"
                size="sm"
                icon="i-lucide-play"
                :loading="videoBusy || videoInProgress"
                :disabled="dirty || syncing || !editable || videoInProgress"
                @click="openVideoGenerate"
              >{{ t('video.generate') }}</UButton>
              <UButton
                v-if="videoFailed"
                size="sm"
                icon="i-lucide-refresh-cw"
                :loading="videoBusy || videoInProgress"
                :disabled="dirty || syncing || !editable || videoInProgress"
                @click="retryVideo"
              >{{ t('common.retry') }}</UButton>
              <UButton
                v-if="videoRender?.status === 'ready'"
                size="sm"
                variant="outline"
                color="neutral"
                icon="i-lucide-eye"
                @click="videoPreviewOpen = true"
              >{{ t('video.preview') }}</UButton>
              <UButton
                v-if="post?.video && ['ready', 'failed'].includes(post.video.status)"
                size="sm"
                variant="outline"
                color="neutral"
                icon="i-lucide-wand-sparkles"
                :loading="videoInProgress"
                :disabled="dirty || syncing || !editable || videoBusy || videoInProgress"
                @click="videoEditOpen = true"
              >{{ t('video.editWithAi') }}</UButton>
              <VideoMusicPicker
                v-if="post?.video"
                :post-id="post.id"
                :music="post.video.music"
                :ai-kept="!!post.video.aiMusicPath"
                :disabled="dirty || syncing || !editable || videoBusy || videoInProgress"
                @changed="videoMusicChanged"
              />
            </div>
          </div>
          <p v-if="post?.video" class="text-sm text-muted">
            {{ videoRender?.status === 'queued' && videosAtOnce ? t(videosAtOnce === 1 ? 'video.queuedHintOne' : 'video.queuedHintMany', { count: videosAtOnce }) : videoInProgress ? t('video.rendering') : videoRender?.status === 'ready' ? t('video.readyHint') : t('video.sourceHint') }}
          </p>
          <!-- A video the subject check doubted is kept for the business to
               judge; the check's own words say what it saw. -->
          <UAlert
            v-if="post?.video?.status === 'ready' && post.video.subjectWarning"
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            :title="t('video.subjectWarningTitle')"
            :description="t('video.subjectWarning', { detail: post.video.subjectWarning.detail })"
            :actions="[{ label: t('video.editWithAi'), icon: 'i-lucide-wand-sparkles', onClick: () => { videoEditOpen = true } }]"
          />
          <UAlert
            v-if="post?.video?.status === 'ready' && !post.video.quality"
            color="neutral"
            variant="subtle"
            icon="i-lucide-hourglass"
            :title="t('video.qualityPendingTitle')"
            :description="t('video.qualityPending')"
          />
          <div
            v-if="form.image"
            class="shrink-0"
          >
            <UButton
              type="button"
              variant="ghost"
              color="neutral"
              class="size-[68px] overflow-hidden rounded-lg border-2 border-primary bg-default p-0 transition hover:ring-2 hover:ring-primary/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              :aria-label="t('content.openPhotoPreview')"
              @click="previewVideoUrl ? videoPreviewOpen = true : imagePreviewOpen = true"
            >
              <MediaImage
                :src="form.image"
                :alt="t('photo.choosePhoto')"
                fit="contain"
                class="size-full !bg-transparent"
              />
            </UButton>
          </div>
          <div v-if="!post && selectableAssets.length" class="asset-picker">
            <UButton
              v-for="asset in selectableAssets"
              :key="asset.id"
              variant="ghost"
              color="neutral"
              :disabled="!editable"
              :aria-label="t('content.choosePhoto', { name: asset.name })"
              :aria-pressed="form.image === asset.url"
              :class="{ selected: form.image === asset.url }"
              @click="form.image = asset.url"
            >
              <MediaImage
                :src="asset.url"
                :alt="asset.name"
                fit="contain"
                class="w-full aspect-square rounded bg-elevated"
              />
            </UButton>
          </div>
          <ULink :to="`${base}/gallery`" class="text-primary small"
            >{{ t('content.managePhotos') }}</ULink
          >
        </UCard>
        <div v-if="step === 0 && post" class="flex justify-end">
          <UButton
            :icon="wide ? undefined : 'i-lucide-check'"
            :trailing-icon="wide ? 'i-lucide-arrow-right' : undefined"
            :loading="saving"
            :disabled="syncing"
            @click="wide ? continueToCheck() : finishEditing()"
            >{{ wide ? t('content.looksGood') : t('content.doneEditing') }}</UButton
          >
        </div>
        <UCard v-else as="div" :ui="{ body: 'p-5 sm:p-6 flex flex-col gap-5' }" class="">
          <div class="flex items-center justify-between gap-2">
            <h2>{{ step === 2 ? t('content.readyToPost') : t('content.preApprovalCheck') }}</h2>
            <UButton
              v-if="step === 1"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-arrow-left"
              @click="step = 0"
              >{{ t('common.back') }}</UButton
            >
          </div>
          <div class="flex gap-3 rounded-lg border border-default p-3 lg:hidden">
            <video
              v-if="previewVideoUrl"
              :src="previewVideoUrl"
              muted
              playsinline
              class="size-16 shrink-0 rounded-md bg-elevated object-cover"
            />
            <img
              v-else-if="form.image"
              :src="form.image"
              alt=""
              class="size-16 shrink-0 rounded-md bg-elevated object-cover"
            />
            <div class="min-w-0">
              <p class="flex items-center gap-1.5 text-xs text-muted">
                <UIcon :name="channelIcon" class="size-3.5" />{{ form.channel }}
              </p>
              <p class="mt-1 line-clamp-2 text-sm">{{ form.caption }}</p>
            </div>
          </div>
          <UButton
            v-if="post && step === 1"
            variant="outline"
            color="neutral"
            icon="i-lucide-shield-check"
            :loading="checking"
            :disabled="dirty || syncing"
            @click="checkPost()"
            >{{ t('content.checkContent') }}</UButton
          >
          <!-- Problems stay listed; the passed checks fold into one line. -->
          <ul v-if="validation" class="space-y-3" :aria-label="t('content.validationResult')">
            <li v-for="check in shownChecks" :key="check.key" class="flex gap-2 text-sm">
              <UIcon
                :name="check.passed ? 'i-lucide-circle-check' : check.advisory && !check.critical ? 'i-lucide-triangle-alert' : 'i-lucide-circle-x'"
                :class="check.passed ? 'text-success' : check.advisory && !check.critical ? 'text-warning' : 'text-error'"
                class="size-4 shrink-0 mt-0.5"
              /><span>{{ check.passed ? t('content.okPrefix') : check.advisory && !check.critical ? t('content.warningPrefix') : '' }}{{ validationMessage(check) }}</span>
            </li>
            <li v-if="passedChecks.length" class="flex items-center gap-2 text-sm">
              <UIcon name="i-lucide-circle-check" class="size-4 shrink-0 text-success" />
              <span>{{ t('content.checksPassed', { count: passedChecks.length }) }}</span>
              <UButton variant="link" size="xs" class="px-0" @click="passedOpen = !passedOpen">{{
                passedOpen ? t('common.showLess') : t('common.showMore')
              }}</UButton>
            </li>
          </ul>
          <UAlert
            v-if="publication?.status === 'uncertain'"
            variant="outline"
            color="warning"
            :title="t('coverage.publicationWaiting')"
            :description="t('content.uncertainDescription')"
          />
          <UAlert
            v-else-if="publication?.disposition === 'retryable'"
            variant="outline"
            color="info"
            :title="t('coverage.publicationRetry')"
            :description="`${t(publication.remediation)} ${t('content.retryAttempt', { attempt: publication.attempt, maxAttempts: publication.maxAttempts })}`"
          />
          <UAlert
            v-else-if="publication?.status === 'failed'"
            variant="outline"
            :color="publication.disposition === 'blocked' ? 'warning' : 'error'"
            :title="
              publication.disposition === 'blocked'
                ? t('coverage.publicationAction')
                : t('coverage.publicationFailed')
            "
            :description="t(publication.remediation)"
          />
          <div v-if="publication?.status === 'uncertain'" class="actions">
            <UButton
              variant="outline"
              icon="i-lucide-refresh-cw"
              :loading="reconciling"
              @click="reconcilePublication"
              >{{ t('content.checkMetaResult') }}</UButton
            ><UButton :to="`${base}/social-posts`" color="neutral" variant="outline"
              >{{ t('content.checkConnection') }}</UButton
            >
          </div>
          <!-- A published post has passed every check; it shows what the network
               confirmed instead of the review it no longer needs. -->
          <UAlert
            v-if="post?.status === 'published'"
            color="success"
            icon="i-lucide-circle-check"
            :title="t('status.published')"
            :description="policyDescription(post.policyReason, post.channel)"
          />
          <UAlert
            v-else
            :color="
              post?.policy === 'block' || qualityCritical
                ? 'error'
                : post?.policy === 'warn' || !post
                  ? 'warning'
                  : 'success'
            "
            :title="
              post?.policy === 'block' || qualityCritical
                ? t('coverage.needsCorrection')
                : post?.policy === 'pass'
                  ? t('coverage.technicalPassed')
                  : t('coverage.manualReview')
            "
            :description="reviewText"
            :ui="{ description: reviewOpen ? '' : 'line-clamp-2' }"
            :actions="videoFindingsShown ? [{ label: t('video.editWithAi'), icon: 'i-lucide-wand-sparkles', onClick: () => { videoEditOpen = true } }] : undefined"
          /><UButton
            v-if="post?.status !== 'published' && reviewText.length > reviewLong"
            variant="link"
            size="xs"
            class="-mt-2 px-0"
            @click="reviewOpen = !reviewOpen"
            >{{ reviewOpen ? t('common.showLess') : t('common.showMore') }}</UButton
          ><ULink :to="`${base}/brand`" class="text-primary small"
            >{{ t('content.businessFacts') }}</ULink
          >
          <UAlert
            v-if="videoFailed"
            color="warning"
            variant="subtle"
            icon="i-lucide-video-off"
            :title="t('video.failedBlocksTitle')"
            :description="videoFailureDescription"
          />
          <!-- Confirmation is the final deliberate step after the user has
               read every validation, policy and video finding. Keep it next
               to the approval actions on every editable post state. -->
          <div
            v-if="!post || ['draft', 'review', 'failed'].includes(post.status)"
            class="rounded-lg border border-default bg-elevated/50 p-4 sm:p-5"
          >
            <UCheckbox
              v-model="confirmed"
              class="w-full"
              :label="t('coverage.checkedFacts')"
              :description="t('coverage.approvalVersion')"
            />
          </div>
          <div class="actions">
            <UButton
              v-if="!post || post.status === 'draft'"
              icon="i-lucide-check"
              :disabled="!form.title || !form.caption || !confirmed || checking || publishBlocked || syncing || !!statusChanging"
              :loading="checking || statusChanging === 'approved'"
              @click="setStatus('approved')"
              >{{ t('content.approvePost') }}</UButton
            ><template v-if="post?.status === 'review'"
              ><UButton
                variant="outline"
                :disabled="!confirmed || checking || syncing || publishBlocked || !!statusChanging"
                :loading="checking || statusChanging === 'approved'"
                icon="i-lucide-check"
                @click="setStatus('approved')"
                >{{ t('content.approvePost') }}</UButton
              ><UButton color="neutral" variant="outline" :disabled="syncing || !!statusChanging" :loading="statusChanging === 'draft'" @click="setStatus('draft')"
                >{{ t('content.returnDraft') }}</UButton
              ></template
            ><template v-if="post?.status === 'approved'"
              ><div class="grid w-full gap-3 sm:grid-cols-3">
                <UButton
                  :disabled="publishBlocked"
                  class="flex-col items-start gap-1 p-4 text-start"
                  @click="scheduleOpen = true"
                >
                  <span class="flex items-center gap-2 text-sm font-semibold"
                    ><UIcon name="i-lucide-calendar-plus" class="size-5" />{{ t('content.schedulePost') }}</span
                  >
                  <span class="text-xs font-normal opacity-90">{{ t('content.scheduleHint') }}</span>
                </UButton>
                <UButton
                  variant="outline"
                  :disabled="publishBlocked"
                  class="flex-col items-start gap-1 p-4 text-start"
                  @click="publishOpen = true"
                >
                  <span class="flex items-center gap-2 text-sm font-semibold"
                    ><UIcon name="i-lucide-send" class="size-5" />{{
                      form.channel === 'TikTok' ? t('content.sendToTikTok') : t('content.publishNow')
                    }}</span
                  >
                  <span class="text-xs font-normal text-muted">{{ t('content.publishNowHint') }}</span>
                </UButton>
                <UButton
                  color="neutral"
                  variant="outline"
                  :disabled="syncing || !!statusChanging"
                  :loading="statusChanging === 'draft'"
                  class="flex-col items-start gap-1 p-4 text-start"
                  @click="setStatus('draft')"
                >
                  <span class="flex items-center gap-2 text-sm font-semibold"
                    ><UIcon name="i-lucide-pencil" class="size-5" />{{ t('content.reopenEditing') }}</span
                  >
                  <span class="text-xs font-normal text-muted">{{ t('content.reopenHint') }}</span>
                </UButton>
              </div></template
            ><template v-if="post?.status === 'failed'"
              ><UButton
                variant="outline"
                :disabled="!confirmed || checking || syncing || publishBlocked || !!statusChanging"
                :loading="checking || statusChanging === 'approved'"
                icon="i-lucide-rotate-ccw"
                @click="setStatus('approved')"
                >{{ t('content.reviewApproveAgain') }}</UButton
              ><UButton color="neutral" variant="outline" :disabled="syncing || !!statusChanging" :loading="statusChanging === 'draft'" @click="setStatus('draft')"
                >{{ t('content.returnForCorrection') }}</UButton
              ></template
            ><UButton
              v-if="post?.status === 'scheduled'"
              color="neutral"
              variant="outline"
              :disabled="syncing || !!statusChanging"
              :loading="statusChanging === 'approved'"
              @click="unscheduleOpen = true"
                >{{ t('content.removeFromCalendar') }}</UButton
            >
          </div>
          <UAlert
            v-if="post?.status === 'scheduled'"
            color="neutral"
            variant="outline"
            :title="
              post.publicationMode === 'automatic'
                ? t('content.automaticPlanned')
                : t('content.calendarOnlySaved')
            "
            :description="
              post.publicationMode === 'automatic'
                ? t('content.automaticDescription')
                : t('content.calendarOnlyDescription')
            "
          />
          <p v-if="form.channel !== 'TikTok' && post?.status !== 'published'" class="small muted">
            {{ t('content.approvalCalendarNote') }}
          </p>
          <UAlert
            v-if="form.channel === 'TikTok' && post?.tiktokDelivery?.mode === 'manual'"
            color="warning"
            variant="subtle"
            icon="i-lucide-hand"
            :title="t('tiktok.manualReady')"
            :description="t('tiktok.photoManual')"
            :actions="[{ label: t('tiktok.downloadPhoto'), icon: 'i-lucide-download', href: form.image, download: '', target: '_blank' }]"
          />
        </UCard>
      </div>
      <aside class="stack lg:sticky lg:top-6" :class="step > 0 && 'max-lg:!hidden'">
        <div class="actions" style="justify-content: space-between">
          <h2>{{ t('content.howItLooks') }}</h2>
          <UBadge variant="subtle" size="sm" class="">{{ t('preview.preview') }}</UBadge>
        </div>
        <ChannelPreview
          :channel="form.channel"
          :name="data.brand.name"
          :image="form.image"
          :caption="form.caption"
          :video-url="previewVideoUrl"
        />
        <p class="small muted text-center">
          {{ t('content.previewNote') }}
        </p>
      </aside>
    </div>
    <UModal
      v-model:open="publishOpen"
      :title="t('content.publishTitle', { channel: form.channel })"
      :description="t('content.publishDescription', { business: data.brand.name })"
      :ui="{ content: 'sm:max-w-md' }"
    >
      <template #body
        ><div class="space-y-5">
          <UAlert
            v-if="!canPublish"
            color="neutral"
            variant="outline"
            :title="form.channel === 'TikTok' ? t('content.tiktokConnectionRequiredTitle') : t('content.metaConnectionRequiredTitle')"
            :actions="[
              {
                label: t('content.viewConnections'),
                to: base + '/social-posts',
                variant: 'outline',
                color: 'neutral',
                // The window is left behind the page it opens otherwise.
                onClick: () => { publishOpen = false },
              },
            ]"
          />
          <!-- A short reminder of what goes out; the full preview is already
               beside the editor. -->
          <div class="flex gap-3 rounded-lg border border-default p-3">
            <video
              v-if="previewVideoUrl"
              :src="previewVideoUrl"
              muted
              playsinline
              class="size-20 shrink-0 rounded-md bg-elevated object-cover"
            />
            <img
              v-else-if="form.image"
              :src="form.image"
              alt=""
              class="size-20 shrink-0 rounded-md bg-elevated object-cover"
            />
            <p class="line-clamp-4 min-w-0 text-sm text-muted whitespace-pre-line">{{ form.caption }}</p>
          </div>
        </div></template
      >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="outline" @click="publishOpen = false">{{ t('common.cancel') }}</UButton>
          <UButton icon="i-lucide-send" :loading="publishing" :disabled="!canPublish" @click="publishNow">{{
            t('content.confirmPublishNow')
          }}</UButton>
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="unscheduleOpen"
      :title="t('content.removeFromCalendarConfirmTitle')"
      :description="t('content.removeFromCalendarConfirmDescription')"
      :ui="{ content: 'sm:max-w-md' }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="outline" @click="unscheduleOpen = false">{{ t('common.cancel') }}</UButton>
          <UButton
            color="error"
            :loading="statusChanging === 'approved'"
            :disabled="!!statusChanging"
            @click="confirmUnschedule"
          >{{ t('content.removeFromCalendar') }}</UButton>
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="imagePreviewOpen"
      :title="t('content.photoPreviewTitle')"
      :ui="{ content: 'sm:max-w-4xl' }"
    >
      <template #body>
        <div class="flex h-[70vh] max-h-[70vh] items-center justify-center overflow-hidden rounded-lg bg-transparent p-0">
          <MediaImage
            :src="form.image"
            :alt="t('photo.choosePhoto')"
            fit="contain"
            class="size-full !bg-transparent"
          />
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="videoGenerateOpen"
      :title="t('video.generate')"
      :description="t('videoMusic.chooseBeforeGenerate')"
      :ui="{ content: 'sm:max-w-lg' }"
    >
      <template #body>
        <VideoMusicChoice v-model="videoMusicChoice" />
        <div class="mt-4 flex justify-end">
          <UButton
            icon="i-lucide-play"
            :loading="videoBusy"
            :disabled="!videoMusicChosen"
            @click="renderVideo"
          >{{ t('video.generate') }}</UButton>
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="videoEditOpen"
      :title="t('video.editTitle')"
      :description="t('video.editDescription')"
      :ui="{ content: 'sm:max-w-lg' }"
    >
      <template #body>
        <UTextarea
          v-model="videoInstruction"
          :placeholder="t('video.editPlaceholder')"
          :rows="4"
          :maxlength="600"
          autoresize
          class="w-full"
        />
        <div class="mt-4 flex justify-end">
          <UButton
            icon="i-lucide-wand-sparkles"
            :loading="videoBusy"
            :disabled="videoInstruction.trim().length < 5"
            @click="editVideoWithAi"
          >{{ t('video.editSubmit') }}</UButton>
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="videoPreviewOpen"
      :title="t('video.previewTitle')"
      :description="t('video.previewDescription')"
      :ui="{ content: 'sm:max-w-md' }"
    >
      <template #body>
        <video
          v-if="videoRender?.previewUrl"
          :src="videoRender.previewUrl"
          controls
          playsinline
          class="mx-auto max-h-[72vh] w-full rounded-lg bg-black"
        />
        <!-- TikTok has no scheduled publish of its own, so a video bound for it
             is pushed as a draft the account holder finishes in the app. An
             Instagram or Facebook video goes out through the normal schedule. -->
        <div v-if="form.channel === 'TikTok'" class="mt-4 flex justify-end">
          <UButton icon="i-lucide-send" :loading="videoBusy" @click="sendVideoToTikTok">
            {{ t('tiktok.send') }}
          </UButton>
        </div>
      </template>
    </UModal>
    <UModal
      v-model:open="scheduleOpen"
      :title="t('content.addToCalendar')"
      ><template #body
        ><UForm
          :state="{ schedule, automatic }"
          class="stack"
          @submit="schedulePost"
          @error="onFormError"
        >
          <UFormField :label="t('content.dateAndTime')" name="schedule" class="field" required
            ><UInput v-model="schedule" class="w-full" type="datetime-local" required
          /></UFormField>
          <UAlert
            color="neutral"
            variant="outline"
            :title="automatic ? t('content.automaticPublication') : t('content.calendarOnly')"
            :description="
              automatic
                ? t('content.automaticAlertDescription')
                : t('content.calendarOnlyAlertDescription')
            "
          />
          <div class="rounded-lg border border-default bg-elevated/50 p-4 sm:p-5">
            <UCheckbox
              v-model="automatic"
              class="w-full"
              :disabled="!canPublish || scheduleBusy"
              :label="t('content.publishAutomatically')"
              :description="
                canPublish
                  ? t('content.automaticEnabledDescription')
                  : t('content.automaticDisabledDescription')
              "
            />
            <div class="mt-4 flex justify-end">
              <UButton variant="outline" type="submit" :loading="scheduleBusy">
                {{ t('content.confirmSchedule') }}
              </UButton>
            </div>
          </div>
        </UForm></template
      ></UModal
    >
    <UModal
      :open="leaving"
      :title="t('content.unsavedTitle')"
      :description="t('content.unsavedDescription')"
      @update:open="handleLeaveOpen"
      ><template #body
        ><div class="actions">
          <UButton
            variant="outline"
            @click="saveAndLeave"
            >{{ t('content.saveContinue') }}</UButton
          ><UButton color="error" variant="outline" @click="discardAndLeave()"
            >{{ t('content.leaveWithoutSaving') }}</UButton
          ><UButton color="neutral" variant="ghost" @click="finishLeave(false)">{{ t('content.stayHere') }}</UButton>
        </div></template
      ></UModal
    >
  </DashboardPage>
</template>
