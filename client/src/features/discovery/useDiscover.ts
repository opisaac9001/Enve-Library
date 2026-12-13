import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ENVE_DISCOVERY_MODES, ENVE_DISCOVERY_TAG_LIMIT, type EnveDiscovery, type EnveDiscoveryMode } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'

const limit = 18
export const durations = [30, 60, 120, 240, 480, 720]

export function useDiscover() {
  const route = useRoute()
  const router = useRouter()
  const { user } = useAuth()
  const search = computed(() => (typeof route.query.q === 'string' ? route.query.q.slice(0, 200) : ''))
  const query = ref(search.value)
  const mode = computed(() => ENVE_DISCOVERY_MODES.find((value) => value === route.query.mode) ?? 'all')
  const timed = computed(() => mode.value === 'listen' || mode.value === 'paired')
  const minutes = computed(() => (timed.value ? durations.find((value) => String(value) === route.query.maxMinutes) : undefined))
  const tagIds = computed(() => {
    const ids = route.query.tagIds
    const valid = (Array.isArray(ids) ? ids : [ids])
      .filter((id) => id && /^\d+$/.test(id))
      .map(Number)
      .filter((id) => id > 0 && id <= 2147483647)
    return [...new Set(valid)].slice(0, ENVE_DISCOVERY_TAG_LIMIT)
  })
  const filterQuery = computed(() => {
    const params = new URLSearchParams({ mode: mode.value })
    if (search.value) params.set('q', search.value)
    if (minutes.value) params.set('maxMinutes', String(minutes.value))
    for (const id of tagIds.value) params.append('tagIds', String(id))
    return params.toString()
  })
  const page = computed(() => {
    const value = Number(route.query.page)
    return Number.isInteger(value) && value > 0 && value <= 100000 ? value : 1
  })
  const data = ref<EnveDiscovery>()
  const selectedTags = computed(() => tagIds.value.map((id) => ({ id, name: data.value?.selectedTags?.find((tag) => tag.id === id)?.name })))
  const busy = ref(false)
  const failed = ref(false)
  let request: AbortController | undefined

  function location(selected: EnveDiscoveryMode, number = 1, maxMinutes = minutes.value, tags = tagIds.value) {
    return {
      name: 'discover',
      query: {
        tagIds: tags.length ? tags : undefined,
        mode: selected === 'all' ? undefined : selected,
        q: query.value.trim() || undefined,
        maxMinutes: selected === 'listen' || selected === 'paired' ? maxMinutes || undefined : undefined,
        page: number === 1 ? undefined : number,
      },
    }
  }

  function toggleTag(id: number) {
    const current = tagIds.value
    const next = current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
    if (next.length <= ENVE_DISCOVERY_TAG_LIMIT) void router.push(location(mode.value, 1, minutes.value, next))
  }

  function clearTags() {
    void router.push(location(mode.value, 1, minutes.value, []))
  }

  function changeDuration(event: Event) {
    void router.replace(location(mode.value, 1, Number((event.target as HTMLSelectElement).value)))
  }

  function clearSearch() {
    query.value = ''
  }

  function submit() {
    void router.replace(location(mode.value))
  }

  async function refresh() {
    request?.abort()
    if (!user.value) return
    const controller = new AbortController()
    request = controller
    busy.value = true
    failed.value = false
    const params = new URLSearchParams(filterQuery.value)
    params.set('offset', String((page.value - 1) * limit))
    params.set('limit', String(limit))
    try {
      const response = await api('/api/v1/enve/discover?' + params, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) throw new Error()
      const result: EnveDiscovery = await response.json()
      if (!controller.signal.aborted) data.value = result
    } catch {
      if (!controller.signal.aborted) {
        failed.value = true
        data.value = undefined
      }
    } finally {
      if (!controller.signal.aborted) busy.value = false
    }
  }

  watch(search, (value) => {
    query.value = value
  })
  watch(query, (_, __, onCleanup) => {
    if (query.value.trim() === search.value) return
    const timer = setTimeout(submit, 300)
    onCleanup(() => clearTimeout(timer))
  })
  watch(
    [() => user.value?.id, filterQuery, page],
    () => {
      data.value = undefined
      busy.value = failed.value = false
      void refresh()
    },
    { immediate: true },
  )
  onScopeDispose(() => request?.abort())
  return {
    data,
    user,
    tagIds,
    selectedTags,
    filterQuery,
    toggleTag,
    clearTags,
    query,
    mode,
    minutes,
    timed,
    page,
    busy,
    failed,
    refresh,
    changeDuration,
    clearSearch,
    submit,
    location,
  }
}
