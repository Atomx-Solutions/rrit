import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPendingPurchase,
  readPendingPurchase,
  savePendingPurchase,
} from '../../app/utils/pending-purchase'

const DAY_MS = 24 * 60 * 60 * 1000

describe('pending purchase', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the chosen package and renewal until it is read', () => {
    savePendingPurchase({ posts: 14, videos: 2, autoRenew: true }, 1_000)
    expect(readPendingPurchase(2_000)).toEqual({ posts: 14, videos: 2, autoRenew: true })
    savePendingPurchase({ posts: 14, videos: 2, autoRenew: false }, 1_000)
    expect(readPendingPurchase(2_000)).toEqual({ posts: 14, videos: 2, autoRenew: false })
  })

  it('forgets a choice older than a day', () => {
    savePendingPurchase({ posts: 14, videos: 2, autoRenew: true }, 0)
    expect(readPendingPurchase(DAY_MS + 1)).toBeNull()
    expect(store.size).toBe(0)
  })

  it('refuses a package without posts or with impossible amounts', () => {
    savePendingPurchase({ posts: 0, videos: 2, autoRenew: true })
    savePendingPurchase({ posts: 1.5, videos: 0, autoRenew: true })
    savePendingPurchase({ posts: 5, videos: -1, autoRenew: true })
    expect(store.size).toBe(0)
  })

  it('drops a tampered value', () => {
    store.set('framic.pending-purchase', JSON.stringify({ posts: 'x', videos: 2, savedAt: 0 }))
    expect(readPendingPurchase(1)).toBeNull()
    expect(store.size).toBe(0)
  })

  it('clears on request', () => {
    savePendingPurchase({ posts: 14, videos: 2, autoRenew: true })
    clearPendingPurchase()
    expect(readPendingPurchase()).toBeNull()
  })
})
