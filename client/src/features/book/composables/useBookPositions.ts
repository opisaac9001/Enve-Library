import { onActivated, onDeactivated, shallowRef, watch } from 'vue'
import { isAudioFormat, isContentBookFile, type AudiobookPlaybackState, type BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import { fetchBookProgress, type FlatReadingProgress } from '@/lib/reading-progress'
import { playbackUrl } from '@/features/listening/listeningSync'
import { useBookEvents } from './useBookEvents'
import { useRefreshOnBookChanges } from './useRefreshOnBookChanges'

export function useBookPositions(book: () => BookDetail) {
  const files = shallowRef<Record<number, FlatReadingProgress>>({})
  const audio = shallowRef<AudiobookPlaybackState | null>(null)
  const loaded = shallowRef(false)
  let textRequest = 0
  let audioRequest = 0
  let active = true

  async function refreshFiles() {
    const request = ++textRequest
    const textFiles = book().files.filter((file) => isContentBookFile(file) && !isAudioFormat(file.format!))
    if (!textFiles.length) return
    const rows = await fetchBookProgress(book().id).catch(() => null)
    if (request !== textRequest || !rows) return
    const byId = new Map(rows.map((row) => [row.fileId, row]))
    const next: Record<number, FlatReadingProgress> = {}
    for (const file of textFiles) {
      const row = byId.get(file.id)
      if (!row || !Number.isFinite(row.percentage)) continue
      // Older read-along saves have only a timestamp within the recording.
      const duration = file.mediaOverlay?.durationSeconds
      next[file.id] =
        row.narrationPercentage == null && duration && duration > 0 && row.positionSeconds != null && row.positionSeconds > 0
          ? { ...row, narrationPercentage: Math.min(100, (row.positionSeconds / duration) * 100) }
          : row
    }
    files.value = next
  }

  async function refreshAudio() {
    const request = ++audioRequest
    if (!book().files.some((file) => isContentBookFile(file) && isAudioFormat(file.format!))) return
    try {
      const res = await api(playbackUrl(book().id), { cache: 'no-store' })
      if (!res.ok) return
      const position: AudiobookPlaybackState | null = res.status === 204 ? null : await res.json()
      if (request === audioRequest && (!position || Number.isFinite(position.percentage))) audio.value = position
    } catch {
      // A failed refresh must not erase the last known position.
    }
  }

  async function refresh() {
    if (!active) return
    const id = book().id
    await Promise.all([refreshFiles(), refreshAudio()])
    if (book().id === id) loaded.value = true
  }

  watch(
    () => [book().id, ...book().files.map((file) => [file.id, file.format, file.role, file.mediaOverlay?.durationSeconds].join(':'))].join(','),
    () => {
      files.value = {}
      audio.value = null
      loaded.value = false
      void refresh()
    },
    { immediate: true },
  )

  const { onBookProgressChanged } = useBookEvents()
  onBookProgressChanged((event) => {
    if (active && event.bookId === book().id) void refreshFiles()
  })
  useRefreshOnBookChanges(refresh, false, 'all')
  onDeactivated(() => {
    active = false
  })
  onActivated(() => {
    if (active) return
    active = true
    void refresh()
  })

  return { files, audio, loaded, refresh }
}
