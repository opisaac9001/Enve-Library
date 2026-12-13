import { computed, onScopeDispose, ref, watch } from 'vue'
import type { ClubRead, ClubThreadPage } from '@bookorbit/types'
import { clubRequest } from './useClubs'

export function useThread(props: { clubId: number; current: ClubRead; checkpoint: number }) {
  const page = ref<ClubThreadPage>()
  const loading = ref(false)
  const loadError = ref('')
  let generation = 0
  const posts = computed(() => page.value?.posts ?? props.current.posts.filter((entry) => entry.checkpoint === props.checkpoint))
  const cursor = computed(() =>
    page.value ? page.value.next : props.current.olderCheckpoints.includes(props.checkpoint) ? posts.value.at(-1)?.id : null,
  )
  function reset() {
    generation++
    page.value = undefined
    loading.value = false
    loadError.value = ''
  }
  watch([() => props.current, () => props.checkpoint, () => props.clubId], reset, { flush: 'sync' })
  onScopeDispose(reset)
  async function older() {
    if (!cursor.value || loading.value) return
    const id = ++generation
    loading.value = true
    loadError.value = ''
    try {
      const data = await clubRequest<ClubThreadPage>(
        '/' + props.clubId + '/reads/' + props.current.id + '/posts?checkpoint=' + props.checkpoint + '&before=' + cursor.value,
      )
      if (generation === id) page.value = data
    } catch {
      if (generation === id) loadError.value = 'Could not load this checkpoint. Refresh the discussion and try again.'
    } finally {
      if (generation === id) loading.value = false
    }
  }
  return { posts, loading, loadError, older, hasOlder: computed(() => !!cursor.value), showLatest: computed(() => !!page.value), latest: reset }
}
