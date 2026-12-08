/**
 * A package chosen on the public site before the visitor has an account. It
 * waits in the browser through sign-up, email verification and onboarding,
 * and billing opens with it once the workspace exists.
 */
export type PendingPurchase = { posts: number; videos: number; autoRenew: boolean }

const STORAGE_KEY = 'framic.pending-purchase'
// A choice left behind for longer than a day is no longer what the visitor
// meant to buy, so billing stops opening it on its own.
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const MAX_AMOUNT = 1000

type Stored = PendingPurchase & { savedAt: number }

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function validAmount(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= MAX_AMOUNT
}

export function savePendingPurchase(choice: PendingPurchase, now = Date.now()) {
  if (!validAmount(choice.posts, 1) || !validAmount(choice.videos, 0)) return
  const stored: Stored = { posts: choice.posts, videos: choice.videos, autoRenew: choice.autoRenew === true, savedAt: now }
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // Storage may be full or blocked; the purchase then starts from the defaults.
  }
}

export function readPendingPurchase(now = Date.now()): PendingPurchase | null {
  const raw = storage()?.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<Stored>
    if (
      validAmount(value.posts, 1)
      && validAmount(value.videos, 0)
      && typeof value.savedAt === 'number'
      && now - value.savedAt >= 0
      && now - value.savedAt <= MAX_AGE_MS
    )
      return { posts: value.posts, videos: value.videos, autoRenew: value.autoRenew === true }
  } catch {
    // Storage may be full or blocked; the purchase then starts from the defaults.
  }
  clearPendingPurchase()
  return null
}

export function clearPendingPurchase() {
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {
    // Storage may be full or blocked; the purchase then starts from the defaults.
  }
}
