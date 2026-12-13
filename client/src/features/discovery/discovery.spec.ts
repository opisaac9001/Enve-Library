import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { EnveDiscoveryBook } from '@bookorbit/types'
import { editionActions } from './editions'
import { queueMove, useQueue } from './useQueue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(url: string, options: RequestInit) => Promise<Response>>() }))
const user = ref({ id: 1 })
vi.mock('@/features/book/composables/useBookEvents', () => ({ useBookEvents: () => ({ onQueueChanged: vi.fn<(callback: () => void) => void>() }) }))
vi.mock('@/lib/api', () => ({ api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))

const mixed: EnveDiscoveryBook = {
  id: 1,
  title: 'The Crossing',
  hasCover: false,
  tags: [],
  authors: [],
  narrators: [],
  seriesName: null,
  seriesIndex: null,
  readFileId: 3,
  readFileFormat: 'epub',
  audioFile: { id: 4, format: 'mp3' },
  readAlongFileId: 5,
  durationSeconds: 3600,
  readPercentage: 0,
  audioPercentage: 60,
  narrationPercentage: 24,
}

describe('edition selection', () => {
  it('routes all three formats without projecting one position onto another', () => {
    expect(editionActions(mixed, 'read-along')).toMatchObject([
      { label: 'Read along', percentage: 24, to: { params: { bookId: 1, fileId: 5 }, query: { format: 'epub', readAlong: '1' } } },
      { label: 'Listen', percentage: 60, to: { params: { bookId: 1, fileId: 4 }, query: { format: 'mp3' } } },
      { label: 'Read', percentage: 0, to: { params: { bookId: 1, fileId: 3 }, query: { format: 'epub', readAlong: undefined } } },
    ])
    expect(editionActions(mixed, 'read')[0]?.label).toBe('Read')
    expect(editionActions({ ...mixed, audioPercentage: 100 }, 'listen')[0]?.to.query.at).toBe('0')
  })
  it('does not label a separate audiobook as a synchronized edition', () => {
    expect(editionActions({ ...mixed, readAlongFileId: null }, 'paired').map((item) => item.label)).toEqual(['Listen', 'Read'])
  })
})

describe('Up next', () => {
  afterEach(() => {
    api.mockReset()
    user.value = { id: 1 }
  })

  it('anchors downward moves beyond the target and upward moves before it', () => {
    const books = [1, 2, 3, 4].map((id) => ({ ...mixed, id }))
    expect(queueMove(books, 0, 1)).toEqual({ beforeBookId: 3 })
    expect(queueMove(books, 1, 3)).toEqual({ beforeBookId: null })
    expect(queueMove(books, 3, 0)).toEqual({ beforeBookId: 1 })
    expect(queueMove(books, 0, -1)).toBeNull()
    expect(queueMove(books, 0, 0)).toBeNull()
  })

  function setup() {
    let queue!: ReturnType<typeof useQueue>
    const wrapper = mount(
      defineComponent({
        setup() {
          queue = useQueue()
          return () => null
        },
      }),
    )
    return { queue, wrapper }
  }

  it('ignores a late response after a change of account', async () => {
    let release!: (value: Response) => void
    const response = new Promise<Response>((resolve) => {
      release = resolve
    })
    api.mockReturnValueOnce(response).mockResolvedValueOnce(Response.json({ books: [{ ...mixed, id: 2 }] }))
    const { queue, wrapper } = setup()
    user.value = { id: 2 }
    await flushPromises()
    release(Response.json({ books: [mixed] }))
    await flushPromises()
    expect([...queue.queued.value]).toEqual([2])
    wrapper.unmount()
  })

  it('reconciles with the server after a rejected edit instead of leaving a phantom item', async () => {
    api
      .mockResolvedValueOnce(Response.json({ books: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ books: [mixed] }))
    const { queue, wrapper } = setup()
    await flushPromises()
    await queue.change(3)
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/enve/queue/3', { method: 'PUT' })
    expect(queue.message.value).toContain('full')
    expect([...queue.queued.value]).toEqual([1])
    wrapper.unmount()
  })
})
