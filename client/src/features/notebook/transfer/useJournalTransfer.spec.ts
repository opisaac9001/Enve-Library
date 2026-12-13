import { effectScope, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useJournalTransfer } from './useJournalTransfer'
import { JOURNAL_IMPORT_BATCH } from '@bookorbit/types'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof fetch>() }))
vi.mock('@/features/annotations/api/annotation-import.api', () => ({ searchImportBooks: vi.fn<() => Promise<never[]>>(async () => []) }))
const request = vi.mocked(api)
const book = { bookId: 9, title: 'The Coast', author: null, year: null, format: 'epub' }
const notes = '# Notebook Export\n\n## The Coast\n\n' + '> River\n\n---\n\n'.repeat(JOURNAL_IMPORT_BATCH + 1)
const file = { target: { files: [{ size: notes.length, text: async () => notes }] } } as unknown as Event
const ok = (fresh: number) => Response.json({ fresh, existing: 0, trashed: 0, elsewhere: 0 })
afterEach(() => {
  request.mockReset()
})

describe('Import review', () => {
  it('requires a new check after changing selections or editions and stops after a failed batch', async () => {
    const owner = effectScope()
    const transfer = owner.run(() => useJournalTransfer(22))!
    await transfer.read(file)
    transfer.choose(book)
    await transfer.save()
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(ok(10)).mockResolvedValueOnce(ok(1))
    await transfer.review()
    expect(transfer.checked.value?.fresh).toBe(11)
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).apply)).toEqual([false, false])
    transfer.toggle(0)
    expect(transfer.checked.value).toBeUndefined()
    request.mockResolvedValueOnce(ok(10))
    await transfer.review()
    transfer.choose({ ...book, bookId: 10 })
    expect(transfer.checked.value).toBeUndefined()
    transfer.toggle(0)
    request
      .mockResolvedValueOnce(ok(10))
      .mockResolvedValueOnce(ok(1))
      .mockResolvedValueOnce(ok(10))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
    await transfer.review()
    await transfer.save()
    expect(transfer.error.value).toContain('interrupted')
    expect(transfer.progress.value).toBe(10)
    expect(transfer.completed.value.size).toBe(0)
    const last = request.mock.calls.at(-1)!
    expect(last[0]).toBe('/api/v1/books/10/journal/import')
    expect(JSON.parse(String(last[1]?.body))).toMatchObject({ accountId: 22, apply: true, entries: [{ occurrence: 11 }] })
    owner.stop()
  })
  it('can clear and reselect across pages and stop between batches', async () => {
    const owner = effectScope()
    const transfer = owner.run(() => useJournalTransfer(22))!
    await transfer.read(file)
    transfer.choose(book)
    transfer.toggleAll()
    expect(transfer.selected.value.size).toBe(0)
    transfer.toggleAll()
    expect(transfer.selected.value.size).toBe(11)
    request.mockResolvedValueOnce(ok(10)).mockResolvedValueOnce(ok(1)).mockResolvedValueOnce(ok(10))
    await transfer.review()
    const save = transfer.save()
    transfer.stop()
    await save
    expect(transfer.error.value).toContain('Import stopped')
    expect(transfer.progress.value).toBe(10)
    expect(request).toHaveBeenCalledTimes(3)
    expect(transfer.busy.value).toBe(false)
    owner.stop()
  })
  it('aborts in-flight requests on account change or navigation and sends no remaining batches', async () => {
    const owner = effectScope()
    const transfer = owner.run(() => useJournalTransfer(22))!
    await transfer.read(file)
    transfer.choose(book)
    request.mockResolvedValueOnce(ok(10))
    const check = transfer.review()
    owner.stop()
    await nextTick()
    await check
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
