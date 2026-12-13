import { effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useNotebook } from './useNotebook'

const user = ref({ id: 1 })
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof fetch>() }))
const request = vi.mocked(api)
const empty = { items: [], books: {}, nextCursor: null }
let scope = effectScope()

beforeEach(() => {
  scope = effectScope()
  user.value = { id: 1 }
  request.mockReset().mockImplementation(async () => Response.json(empty))
})
afterEach(() => scope.stop())

describe('Private notebook', () => {
  it('keeps a failed draft and retries with the same journal ID without calling a club endpoint', async () => {
    const notes = scope.run(() => useNotebook(7))!
    await flushPromises()
    notes.start()
    const id = notes.editor.value!.clientId
    notes.editor.value!.body = '  A question for Sunday.  '
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await notes.save()
    expect(notes.editor.value?.clientId).toBe(id)
    const body = { body: 'A question for Sunday.', quote: null, clientId: id }
    request.mockResolvedValueOnce(Response.json(body))
    await notes.save()
    expect(notes.editor.value).toBeUndefined()
    const writes = request.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(writes).toHaveLength(2)
    for (const [path, init] of writes) {
      expect(path).toBe('/api/v1/books/7/journal')
      expect(JSON.parse(String(init?.body))).toEqual(body)
    }
  })
  it('drops drafts and a late response when switching accounts', async () => {
    let finish!: (value: Response) => void
    const deferred = new Promise<Response>((resolve) => {
      finish = resolve
    })
    request.mockReturnValueOnce(deferred)
    const notes = scope.run(() => useNotebook(3))!
    notes.start()
    notes.editor.value!.body = 'Private draft'
    user.value = { id: 2 }
    expect(notes.editor.value).toBeUndefined()
    await nextTick()
    finish(Response.json({ ...empty, items: [{ kind: 'journal', body: 'Private from account 1' }] }))
    await flushPromises()
    expect(notes.page.value?.items).toEqual([])
  })
  it('uses the book filter on each page and clears the cursor for a new filter', async () => {
    request.mockResolvedValueOnce(Response.json({ ...empty, nextCursor: 'opaque+cursor' }))
    const notes = scope.run(() => useNotebook(5))!
    await flushPromises()
    await notes.next()
    const page = new URL(String(request.mock.calls[1]?.[0]), 'https://library.example')
    expect(Object.fromEntries(page.searchParams)).toEqual({ limit: '8', bookId: '5', cursor: 'opaque+cursor' })
    notes.filter.value = 'highlight'
    await flushPromises()
    expect(request.mock.calls[2]?.[0]).toBe('/api/v1/notebook/entries?limit=8&bookId=5&kinds=highlight')
    expect(notes.cursors.value).toEqual([])
  })
})
