import { computed, onScopeDispose, ref, watch } from 'vue'
import type { EnveListening } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useAuth } from '@/features/auth/composables/useAuth'

export function useListening() {
  const { user } = useAuth()
  const data = ref<EnveListening>()
  const busy = ref(false)
  const failed = ref(false)
  let request: AbortController | undefined

  async function refresh() {
    request?.abort()
    failed.value = false
    busy.value = !!user.value
    if (!user.value) return
    const controller = new AbortController()
    request = controller
    try {
      const res = await api('/api/v1/enve/listening', { signal: controller.signal, cache: 'no-store' })
      if (!res.ok) throw new Error()
      const page: EnveListening = await res.json()
      if (!controller.signal.aborted) data.value = page
    } catch {
      if (!controller.signal.aborted) {
        failed.value = true
        data.value = undefined
      }
    } finally {
      if (!controller.signal.aborted) busy.value = false
    }
  }

  onScopeDispose(() => request?.abort())
  watch(
    () => user.value?.id,
    () => {
      data.value = undefined
      void refresh()
    },
    { immediate: true, flush: 'sync' },
  )
  const recent = computed(() => {
    const shown = new Set([...(data.value?.listening ?? []), ...(data.value?.saved ?? [])].map((b) => b.bookId))
    return data.value?.recent.filter((book) => !shown.has(book.bookId)) ?? []
  })
  return { data, busy, failed, recent, refresh }
}

export function listeningTime(ms: number) {
  const seconds = Math.round(Math.max(0, ms) / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours ? hours + 'h ' + minutes + 'm' : minutes ? minutes + 'm ' + (seconds % 60) + 's' : seconds + 's'
}
