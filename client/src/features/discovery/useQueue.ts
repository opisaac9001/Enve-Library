import { computed, onScopeDispose, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { EnveQueue, EnveQueueBook, EnveQueueMove } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useBookEvents } from '@/features/book/composables/useBookEvents'
import { useAuth } from '@/features/auth/composables/useAuth'

const path = '/api/v1/enve/queue'

export function addToQueue(id: number) {
  return api(path + '/' + id, { method: 'PUT' })
}

export function queueMove(books: EnveQueueBook[], index: number, target: number): EnveQueueMove | null {
  if (!books[index] || !books[target] || index === target) return null
  const anchor = books[target > index ? target + 1 : target]
  return { beforeBookId: anchor?.id ?? null }
}

export function useQueue() {
  const { user } = useAuth()
  const books = ref<EnveQueueBook[]>([])
  const queued = computed(() => new Set(books.value.map((book) => book.id)))
  const pending = ref(false)
  const loading = ref(false)
  const failed = ref(false)
  const message = ref('')
  let request: AbortController | undefined

  async function refresh() {
    if (pending.value || !user.value) return
    request?.abort()
    const controller = new AbortController()
    request = controller
    loading.value = true
    try {
      const response = await api(path, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) throw new Error()
      const data: EnveQueue = await response.json()
      if (controller.signal.aborted) return
      books.value = data.books
      failed.value = false
    } catch {
      if (!controller.signal.aborted) {
        failed.value = true
        books.value = []
      }
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }

  async function change(id: number, move?: EnveQueueMove) {
    if (pending.value || failed.value || loading.value || !user.value) return
    const controller = new AbortController()
    request = controller
    message.value = ''
    pending.value = true
    try {
      const response = await (move
        ? api(path + '/' + id + '/order', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(move) })
        : queued.value.has(id)
          ? api(path + '/' + id, { method: 'DELETE' })
          : addToQueue(id))
      if (controller.signal.aborted) return
      if (response.status === 409) message.value = 'Up next is full. Remove a book to make room.'
      else if (response.status === 404) message.value = 'This list changed. Check the new order and try again.'
      else if (!response.ok) throw new Error()
    } catch {
      if (!controller.signal.aborted) message.value = 'Could not confirm your change. Check your connection and try again.'
    } finally {
      if (!controller.signal.aborted) {
        pending.value = false
        await refresh()
      }
    }
  }

  function move(index: number, target: number) {
    const order = queueMove(books.value, index, target)
    if (order) return change(books.value[index]!.id, order)
  }

  watch(
    () => user.value?.id,
    () => {
      request?.abort()
      books.value = []
      pending.value = loading.value = failed.value = false
      message.value = ''
      void refresh()
    },
    { immediate: true, flush: 'sync' },
  )
  useBookEvents().onQueueChanged(refresh)
  useEventListener(window, 'focus', refresh)
  onScopeDispose(() => request?.abort())
  return { books, queued, failed, loading, message, busy: computed(() => loading.value || pending.value), change, move, refresh }
}
