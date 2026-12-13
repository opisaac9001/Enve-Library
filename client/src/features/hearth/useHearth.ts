import { computed, onScopeDispose, ref, watch } from 'vue'
import { api } from '@/lib/api'
import type { EnveHearth } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useWidgetData } from '@/features/dashboard/composables/useWidgetData'
import { useDashboardScroller } from '@/features/dashboard/composables/useDashboardScroller'
import { localBook, resumeBook, type ShelfBook } from './catalog'

export function useHearth() {
  const { user } = useAuth()
  let pending: AbortController | undefined
  const home = useWidgetData<EnveHearth>(async () => {
    pending?.abort()
    pending = new AbortController()
    const response = await api('/api/v1/enve/hearth', { signal: pending.signal, cache: 'no-store' })
    if (!response.ok) throw new Error('Hearth unavailable')
    return response.json()
  })
  onScopeDispose(() => pending?.abort())
  const agenda = computed(() => home.data.value?.agenda ?? [])
  const goal = computed(() => home.data.value?.readingGoal ?? null)
  const agendaFailed = computed(() => home.error.value || home.data.value?.agenda === null)
  const additions = useDashboardScroller('recently-added', 12)
  const query = ref('')
  const term = ref('')
  const localBusy = ref(false)
  const localError = ref(false)
  const hits = ref<ShelfBook[]>([])
  const account = computed(() => user.value?.id)
  function refreshAll() {
    return Promise.all([home.refresh(), additions.refresh()])
  }
  watch(
    account,
    () => {
      home.data.value = null
      additions.books.value = []
      query.value = ''
      term.value = ''
      void refreshAll()
    },
    { flush: 'sync' },
  )
  watch(query, (value, _, cleanup) => {
    const timer = window.setTimeout(() => {
      term.value = value.trim()
    }, 250)
    cleanup(() => window.clearTimeout(timer))
  })

  watch([term, account], async ([value], _, cleanup) => {
    hits.value = []
    localError.value = false
    localBusy.value = !!value
    if (!value) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    try {
      const result = await api('/api/v1/books/search?limit=20&q=' + encodeURIComponent(value), { signal: controller.signal })
      if (!result.ok) {
        localError.value = true
        return
      }
      const books = await result.json()
      if (!controller.signal.aborted) hits.value = books.map(localBook)
    } catch {
      if (!controller.signal.aborted) localError.value = true
    } finally {
      if (!controller.signal.aborted) localBusy.value = false
    }
  })

  const books = computed(() => (term.value ? hits.value : (home.data.value?.currentlyReading?.books ?? []).map(resumeBook)))
  const added = computed(() => additions.books.value.map(localBook))
  const busy = computed(() => (term.value ? localBusy.value : home.loading.value))
  const error = computed(() =>
    term.value
      ? localError.value
      : home.error.value || home.data.value?.currentlyReading === null || home.data.value?.readingGoal === null || additions.error.value,
  )
  return { query, term, books, added, busy, error, agenda, agendaFailed, goal, refresh: home.refresh, refreshAll }
}
