import { computed, onScopeDispose, ref, watch } from 'vue'
import type { NotebookEntriesResponse, NotebookEntry, NotebookEntryKind, NotebookJournalItem, BookJournalEntryCreate } from '@bookorbit/types'
import { api } from '@/lib/api'
import { createUuid } from '@/lib/uuid'
import { useAuth } from '@/features/auth/composables/useAuth'

export function useNotebook(bookId?: number) {
  const { user } = useAuth()
  const query = ref('')
  const term = ref('')
  const filter = ref<NotebookEntryKind | 'trash' | ''>('')
  const page = ref<NotebookEntriesResponse>()
  const cursors = ref<string[]>([])
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const status = ref('')
  const editor = ref<{ bookId: number; clientId: string; body: string; quote: string; editing: boolean }>()
  const confirming = ref<string>()
  const trash = computed(() => filter.value === 'trash')
  let pending: AbortController | undefined
  let session = 0

  watch(query, (value, _, cleanup) => {
    const timer = window.setTimeout(() => {
      term.value = value.trim()
    }, 250)
    cleanup(() => window.clearTimeout(timer))
  })

  async function load(stack: string[]) {
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    confirming.value = undefined
    loading.value = true
    error.value = ''
    const params = new URLSearchParams({ limit: bookId ? '8' : '16' })
    const cursor = stack.at(-1)
    if (cursor) params.set('cursor', cursor)
    if (!trash.value) {
      if (bookId) params.set('bookId', String(bookId))
      if (term.value) params.set('q', term.value)
      if (filter.value) params.set('kinds', filter.value)
    }
    try {
      const res = await api('/api/v1/notebook/' + (trash.value ? 'trash' : 'entries') + '?' + params, {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!res.ok) throw new Error()
      const next: NotebookEntriesResponse = await res.json()
      if (!controller.signal.aborted) {
        page.value = next
        cursors.value = stack
      }
    } catch {
      if (!controller.signal.aborted) error.value = 'Could not load your notebook. Try again.'
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }

  function refresh() {
    return load([])
  }
  function next() {
    if (page.value?.nextCursor) return load([...cursors.value, page.value.nextCursor])
  }
  function previous() {
    return load(cursors.value.slice(0, -1))
  }
  watch(
    () => user.value?.id,
    () => {
      session++
      pending?.abort()
      editor.value = undefined
      status.value = ''
      error.value = ''
      saving.value = false
      loading.value = false
      query.value = ''
      term.value = ''
      filter.value = ''
      page.value = undefined
      cursors.value = []
      confirming.value = undefined
    },
    { flush: 'sync' },
  )
  watch(
    [() => user.value?.id, term, filter],
    ([id]) => {
      page.value = undefined
      cursors.value = []
      if (id) void refresh()
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    session++
    pending?.abort()
  })

  function start() {
    if (bookId) {
      status.value = ''
      editor.value = { bookId, clientId: createUuid(), body: '', quote: '', editing: false }
    }
  }
  function edit(entry: NotebookJournalItem) {
    status.value = ''
    editor.value = { bookId: entry.bookId, clientId: entry.clientId, body: entry.body, quote: entry.quote ?? '', editing: true }
  }
  function cancel() {
    editor.value = undefined
  }
  async function write(path: string, method: string, success: string, data?: object) {
    if (saving.value) return
    const owner = session
    saving.value = true
    error.value = ''
    status.value = ''
    try {
      const res = await api('/api/v1/' + path, {
        method,
        ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}),
      })
      if (owner !== session) return
      if (!res.ok) throw new Error()
      if (method === 'POST' && data) {
        const saved: BookJournalEntryCreate = await res.json()
        if (owner !== session) return
        if (editor.value && (saved.body !== editor.value.body.trim() || (saved.quote ?? '') !== editor.value.quote.trim())) {
          editor.value.editing = true
          error.value = 'A previous version was saved. Save again to update it with these edits.'
          return
        }
      }
      cancel()
      status.value = success
      const resetFilter = data && (filter.value !== 'journal' || term.value !== '')
      if (data) {
        filter.value = 'journal'
        query.value = ''
        term.value = ''
      }
      if (!resetFilter) await refresh()
    } catch {
      if (owner === session) error.value = 'Could not save this change. Check your connection and try again.'
    } finally {
      if (owner === session) saving.value = false
    }
  }
  function save() {
    const draft = editor.value
    if (!draft?.body.trim()) return
    const path = 'books/' + draft.bookId + '/journal'
    const text = { body: draft.body.trim(), quote: draft.quote.trim() || null }
    if (draft.editing) return write(path + '/' + draft.clientId, 'PATCH', 'Journal entry updated.', text)
    return write(path, 'POST', 'Saved to your private journal.', { ...text, clientId: draft.clientId } satisfies BookJournalEntryCreate)
  }
  function remove(item: NotebookJournalItem) {
    if (confirming.value !== item.clientId) {
      confirming.value = item.clientId
      return
    }
    return write('books/' + item.bookId + '/journal/' + item.clientId, 'DELETE', 'Moved to Notebook trash.')
  }
  function restore(item: NotebookEntry) {
    if (item.kind !== 'journal' && item.kind !== 'highlight') return
    const path = item.kind === 'journal' ? 'books/' + item.bookId + '/journal/' + item.clientId : 'annotations/' + item.id
    return write(path + '/restore', 'POST', 'Restored to your notebook.')
  }
  return {
    query,
    filter,
    page,
    loading,
    saving,
    error,
    status,
    editor,
    confirming,
    trash,
    cursors,
    refresh,
    next,
    previous,
    start,
    edit,
    cancel,
    save,
    remove,
    restore,
  }
}
