import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { JOURNAL_IMPORT_BATCH, type AnnotationImportCandidate, type JournalImportRequest, type JournalImportResult } from '@bookorbit/types'
import { searchImportBooks } from '@/features/annotations/api/annotation-import.api'
import { api } from '@/lib/api'
import { parseJournalExport, type JournalFile } from './readExport'

export function useJournalTransfer(accountId: number) {
  const file = shallowRef<JournalFile>()
  const index = ref(0)
  const current = computed(() => file.value?.books[index.value])
  const completed = ref(new Set<number>())
  const term = ref('')
  const choices = shallowRef<AnnotationImportCandidate[]>([])
  const destination = shallowRef<AnnotationImportCandidate>()
  const searching = ref(false)
  const busy = ref(false)
  const applying = ref(false)
  const stopping = ref(false)
  const checked = ref<JournalImportResult>()
  const imported = ref<JournalImportResult>()
  const progress = ref(0)
  const error = ref('')
  const selected = ref(new Set<number>())
  const previewPage = ref(0)
  const pageSize = 5
  const page = computed(() => current.value?.entries.slice(previewPage.value * pageSize, (previewPage.value + 1) * pageSize) ?? [])
  const stopped = new AbortController()
  onScopeDispose(() => stopped.abort())

  function invalidate() {
    error.value = ''
    checked.value = undefined
    imported.value = undefined
    progress.value = 0
  }
  function changeBook(next: number) {
    invalidate()
    index.value = next
    destination.value = undefined
    previewPage.value = 0
    const book = current.value
    selected.value = new Set(book?.entries.keys())
    term.value = book && !book.unassigned ? book.title : ''
  }
  function reset() {
    file.value = undefined
    completed.value.clear()
    changeBook(0)
  }
  async function read(event: Event) {
    const input = event.target as HTMLInputElement
    const local = input.files?.[0]
    input.value = ''
    if (!local || busy.value) return
    reset()
    busy.value = true
    try {
      if (local.size > 8 * 1024 * 1024) throw new Error('Choose an export up to 8 MB.')
      const raw = await local.text()
      if (stopped.signal.aborted) return
      file.value = parseJournalExport(raw)
      changeBook(0)
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not open this file.'
    } finally {
      busy.value = false
    }
  }

  watch([current, term, destination], ([book, query, chosen], _, cleanup) => {
    choices.value = []
    searching.value = false
    if (!book || chosen || !query.trim()) return
    const controller = new AbortController()
    searching.value = true
    const timer = setTimeout(async () => {
      try {
        const matches = await searchImportBooks(query.trim(), query.trim() === book.title ? (book.author ?? null) : null, controller.signal)
        if (!controller.signal.aborted) choices.value = matches
      } catch {
        if (!controller.signal.aborted) error.value = 'Search failed. Try a different title or check your connection.'
      } finally {
        if (!controller.signal.aborted) searching.value = false
      }
    }, 300)
    cleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  })
  function choose(book?: AnnotationImportCandidate) {
    invalidate()
    destination.value = book
  }
  function toggle(row: number) {
    invalidate()
    if (selected.value.has(row)) selected.value.delete(row)
    else selected.value.add(row)
  }
  function toggleAll() {
    invalidate()
    selected.value = selected.value.size ? new Set<number>() : new Set(current.value?.entries.keys())
  }
  function stop() {
    stopping.value = true
  }
  function jump(event: Event) {
    const number = Number((event.target as HTMLInputElement).value)
    if (Number.isInteger(number) && number >= 1 && number <= (file.value?.books.length ?? 0)) changeBook(number - 1)
    else (event.target as HTMLInputElement).value = String(index.value + 1)
  }
  async function transfer(apply: boolean) {
    const book = current.value
    const source = file.value?.source
    const target = destination.value
    if (!book || !target || !source || busy.value || !selected.value.size || (apply && !checked.value?.fresh)) return
    invalidate()
    busy.value = true
    applying.value = apply
    const entries = book.entries.filter((_, i) => selected.value.has(i))
    const counts: JournalImportResult = { fresh: 0, existing: 0, elsewhere: 0, trashed: 0 }
    try {
      for (let offset = 0; offset < entries.length; offset += JOURNAL_IMPORT_BATCH) {
        if (stopped.signal.aborted) return
        if (stopping.value) {
          error.value = apply ? 'Import stopped. Saved entries are safe. Check again to finish the rest.' : 'Check stopped. No entries were saved.'
          return
        }
        const batch: JournalImportRequest = {
          accountId,
          source,
          title: book.title,
          apply,
          entries: entries.slice(offset, offset + JOURNAL_IMPORT_BATCH),
        }
        const response = await api('/api/v1/books/' + target.bookId + '/journal/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(batch),
          signal: stopped.signal,
        })
        if (!response.ok) throw new Error()
        const result: JournalImportResult = await response.json()
        counts.fresh += result.fresh
        counts.existing += result.existing
        counts.trashed += result.trashed
        counts.elsewhere += result.elsewhere
        progress.value += batch.entries.length
      }
      if (apply) {
        imported.value = counts
        completed.value.add(index.value)
      } else checked.value = counts
    } catch {
      error.value = apply
        ? 'Import interrupted. Saved entries are safe. Check again to finish the rest.'
        : 'Unable to check this book. Verify your access and try again.'
    } finally {
      busy.value = false
      applying.value = false
      stopping.value = false
    }
  }
  function review() {
    return transfer(false)
  }
  function save() {
    return transfer(true)
  }
  function previous() {
    changeBook(index.value - 1)
  }
  function next() {
    changeBook(index.value + 1)
  }
  function back() {
    previewPage.value--
  }
  function forward() {
    previewPage.value++
  }
  function changeEdition() {
    choose()
  }
  function search() {
    invalidate()
  }
  return {
    file,
    index,
    current,
    completed,
    term,
    choices,
    destination,
    searching,
    busy,
    applying,
    stopping,
    stop,
    jump,
    toggleAll,
    checked,
    imported,
    progress,
    error,
    selected,
    previewPage,
    pageSize,
    page,
    read,
    reset,
    choose,
    toggle,
    review,
    save,
    previous,
    next,
    back,
    forward,
    changeEdition,
    search,
  }
}
