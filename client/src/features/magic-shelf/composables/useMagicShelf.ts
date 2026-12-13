import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '@/lib/api'
import { useSmartScopes } from '@/features/smart-scope/composables/useSmartScopes'
import type { GroupRule, SortSpec } from '@bookorbit/types'

export type ShelfDraft = {
  name: string
  icon: string
  filter: GroupRule
  defaultSort: SortSpec[]
}

export function useMagicShelf() {
  const router = useRouter()
  const { createSmartScope } = useSmartScopes()
  const busyKey = ref<string | null>(null)
  const createError = ref<string | null>(null)

  async function matchCount(filter: GroupRule): Promise<number> {
    const res = await api('/api/v1/books/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filter, sort: [], pagination: { page: 0, size: 1 } }),
    })
    if (!res.ok) throw new Error('The server rejected this filter, so nothing was saved.')
    return ((await res.json()) as { total: number }).total
  }

  async function createShelf(key: string, draft: ShelfDraft): Promise<void> {
    if (busyKey.value) return
    busyKey.value = key
    createError.value = null
    try {
      await matchCount(draft.filter)
      const { name, icon, filter, defaultSort } = draft
      const scope = await createSmartScope({ name, icon, filter, defaultSort, isPublic: false, syncToKobo: false })
      await router.push(`/smart-scope/${scope.id}`)
    } catch (e: unknown) {
      createError.value = e instanceof Error ? e.message : 'The shelf could not be created.'
    } finally {
      busyKey.value = null
    }
  }

  return { busyKey, createError, matchCount, createShelf }
}
