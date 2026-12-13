import { onUnmounted, ref, unref, type MaybeRef } from 'vue'
import type { AudiobookManifestAsset, AudiobookPlaybackState } from '@bookorbit/types'
import { api, getSessionGeneration } from '@/lib/api'
import { acknowledge, remember, playbackUrl, restorePosition, retryable, sendPosition, trackPlayer } from '@/features/listening/listeningSync'
import { createUuid } from '@/lib/uuid'

const SAVE_THROTTLE_MS = 5_000

export interface AudioProgressOptions {
  trackingEnabled?: MaybeRef<boolean>
  manifestRevision: MaybeRef<string>
  assets?: MaybeRef<Pick<AudiobookManifestAsset, 'assetId' | 'durationMs'>[]>
  onManifestStale?: () => void
}

interface PendingWrite {
  assetId: string
  positionMs: number
  capturedAt: string
  operationId: string
}

export function useAudioProgress(bookId: number, options: AudioProgressOptions) {
  const resumeAssetId = ref<string | null>(null)
  const resumePosition = ref(0)
  const revision = ref(0)
  const loaded = ref(false)
  const trackingEnabled = options.trackingEnabled ?? true
  const syncDelayed = ref(false)
  const url = playbackUrl(bookId)
  const release = trackPlayer(bookId)
  let previousId: string | undefined
  let inFlightId: string | undefined
  const generation = getSessionGeneration()

  let disposed = false
  let pending: PendingWrite | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let saving = false
  let staleManifestRevision: string | null = null

  function canSave() {
    return generation === getSessionGeneration() && unref(trackingEnabled)
  }

  function canTrack() {
    return !disposed && canSave()
  }

  function applyState(state: AudiobookPlaybackState | null) {
    previousId = state?.operationId
    revision.value = state?.revision ?? 0
    resumeAssetId.value = state?.assetId ?? null
    resumePosition.value = (state?.positionMs ?? 0) / 1000
  }

  async function load() {
    if (!canTrack()) {
      loaded.value = true
      return
    }
    const state = await restorePosition(bookId)
    if (!canTrack()) return
    applyState(state)
    loaded.value = true
  }

  function scheduleFlush() {
    if (saveTimer || !canTrack()) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      void flushIfDirty()
    }, SAVE_THROTTLE_MS)
  }

  function update(assetId: string, positionSeconds: number) {
    if (!canTrack()) return
    pending = {
      assetId,
      positionMs: Math.max(0, Math.round(positionSeconds * 1000)),
      capturedAt: new Date().toISOString(),
      operationId: createUuid(),
    }
    scheduleFlush()
  }

  function settle(write: PendingWrite) {
    if (pending === write) pending = null
  }

  function clampToAsset(write: PendingWrite): number {
    const durationMs = unref(options.assets)?.find((asset) => asset.assetId === write.assetId)?.durationMs
    return typeof durationMs === 'number' ? Math.min(write.positionMs, durationMs) : write.positionMs
  }

  function checkpoint(write: PendingWrite) {
    return {
      kind: 'position' as const,
      bookId,
      previousId,
      inFlightId,
      body: { ...write, positionMs: clampToAsset(write), baseRevision: revision.value, manifestRevision: unref(options.manifestRevision) },
    }
  }

  async function flushIfDirty() {
    if (!canTrack()) return
    const write = pending
    if (write === null || saving) return
    const manifestRevision = unref(options.manifestRevision)
    // A 412 means this manifest is gone; hold the write until the view loads the new one.
    if (manifestRevision === staleManifestRevision) return
    const entry = checkpoint(write)
    remember(entry)
    inFlightId = write.operationId
    saving = true
    try {
      const res = await sendPosition(bookId, entry.body)
      if (!canSave()) return
      if (res.ok) {
        const state: AudiobookPlaybackState = await res.json()
        if (!canSave()) return
        syncDelayed.value = false
        inFlightId = undefined
        applyState(state)
        acknowledge(entry)
        settle(write)
        if (pending && canSave()) {
          const next = checkpoint(pending)
          remember(next)
          if (disposed) {
            const last = await sendPosition(bookId, next.body)
            if (canSave() && last.ok) acknowledge(next)
          }
        }
      } else if (disposed) {
        return
      } else if (res.status === 409) {
        const current = await api(url, { cache: 'no-store' })
        if (!canTrack()) return
        if (!current.ok) {
          syncDelayed.value = true
          return
        }
        if (current.status === 204) {
          if (pending) acknowledge(checkpoint(pending))
          acknowledge(entry)
          pending = null
          applyState(null)
          syncDelayed.value = false
          return
        }
        const server: AudiobookPlaybackState = await current.json()
        if (!canTrack()) return
        applyState(server)
        if (Date.parse(server.capturedAt) >= Date.parse(write.capturedAt) || (syncDelayed.value && server.operationId !== entry.inFlightId)) {
          acknowledge(entry)
          settle(write)
        }
        syncDelayed.value = false
      } else if (res.status === 412) {
        staleManifestRevision = manifestRevision
        syncDelayed.value = true
        options.onManifestStale?.()
      } else if (retryable(res.status)) {
        syncDelayed.value = true
      } else {
        acknowledge(entry)
        settle(write)
        syncDelayed.value = false
      }
    } catch {
      if (canTrack()) syncDelayed.value = true
    } finally {
      saving = false
      if (pending !== null && unref(options.manifestRevision) !== staleManifestRevision) scheduleFlush()
    }
  }

  function flush() {
    if (!canTrack()) return
    if (pending && saving) remember(checkpoint(pending))
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    void flushIfDirty()
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') flush()
  }

  function retry() {
    if (!canTrack()) return
    if (staleManifestRevision === unref(options.manifestRevision)) options.onManifestStale?.()
    else flush()
  }

  window.addEventListener('online', retry)
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', onVisibilityChange)
  onUnmounted(() => {
    flush()
    disposed = true
    release()
    window.removeEventListener('online', retry)
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return { resumeAssetId, resumePosition, revision, loaded, syncDelayed, load, update, flush, retry }
}
