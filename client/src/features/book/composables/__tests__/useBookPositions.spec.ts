import { EventEmitter } from 'events'
import { defineComponent, shallowRef } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useBookPositions } from '../useBookPositions'

const socket = new EventEmitter()
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))
vi.mock('@/features/scanner/composables/useScanProgress', () => ({ getSocket: () => socket }))

function edition(id: number, ...formats: string[]) {
  return { id, files: formats.map((format, index) => ({ id: id * 10 + index, format, role: 'content' })) } as BookDetail
}

function open(initial: BookDetail) {
  const book = shallowRef(initial)
  let state!: ReturnType<typeof useBookPositions>
  const wrapper = mount(
    defineComponent({
      setup() {
        state = useBookPositions(() => book.value)
        return () => null
      },
    }),
  )
  return { book, state, wrapper }
}

function pages(fileId: number, percentage: number) {
  return Response.json({ items: [{ fileId, percentage }] })
}

describe('useBookPositions', () => {
  afterEach(() => {
    vi.mocked(api).mockReset()
    vi.useRealTimers()
  })

  it('ignores both late responses when navigating from a mixed book to text only', async () => {
    let finishText!: (value: Response) => void
    let finishAudio!: (value: Response) => void
    vi.mocked(api)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishText = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishAudio = resolve
        }),
      )
      .mockResolvedValueOnce(pages(20, 35))
    const { book, state, wrapper } = open(edition(1, 'epub', 'm4b'))
    book.value = edition(2, 'pdf')
    await flushPromises()
    expect(state.files.value[20]?.percentage).toBe(35)
    finishAudio(Response.json({ percentage: 58 }))
    finishText(pages(10, 61))
    await flushPromises()
    expect(state.audio.value).toBeNull()
    expect(Object.keys(state.files.value)).toEqual(['20'])
    expect(api).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })

  it('reloads a rewind, keeps the last known audio on failure and removes it on reset', async () => {
    vi.useFakeTimers()
    vi.mocked(api)
      .mockResolvedValueOnce(pages(10, 51))
      .mockResolvedValueOnce(Response.json({ percentage: 27 }))
      .mockResolvedValueOnce(pages(10, 42))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(pages(10, 42))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { state, wrapper } = open(edition(1, 'epub', 'm4b'))
    await flushPromises()
    expect(state.files.value[10]?.percentage).toBe(51)
    socket.emit('reading:changed')
    await vi.advanceTimersByTimeAsync(10)
    expect(state.files.value[10]?.percentage).toBe(42)
    expect(state.audio.value?.percentage).toBe(27)
    socket.emit('listening:changed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.audio.value).toBeNull()
    expect(state.files.value[10]?.percentage).toBe(42)
    wrapper.unmount()
    socket.emit('reading:changed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(api).toHaveBeenCalledTimes(6)
  })

  it.each([
    [null, 25],
    [0, 0],
    [48, 48],
  ])('fills in missing narration progress without moving the page (%s)', async (stored, expected) => {
    const book = edition(1, 'epub')
    book.files[0]!.mediaOverlay = { available: true, durationSeconds: 200 }
    vi.mocked(api).mockResolvedValueOnce(
      Response.json({
        items: [{ fileId: 10, percentage: 42, narration: { seconds: 50, percentage: stored } }],
      }),
    )
    const { state, wrapper } = open(book)
    await flushPromises()
    expect(state.files.value[10]).toMatchObject({ percentage: 42, narrationPercentage: expected })
    wrapper.unmount()
  })

  it('requests just the playback state for a multi-track recording', async () => {
    vi.mocked(api).mockResolvedValueOnce(Response.json({ percentage: 71 }))
    const { state, wrapper } = open(edition(3, 'mp3', 'mp3'))
    await flushPromises()
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/audiobooks/3/playback-state', { cache: 'no-store' })
    expect(state.audio.value?.percentage).toBe(71)
    wrapper.unmount()
  })
})
