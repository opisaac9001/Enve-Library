import { EventEmitter } from 'events'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { toast } from 'vue-sonner'
import type { BookProgressChangedEvent, BookTransferredEvent } from '@bookorbit/types'

const mockSocket = new EventEmitter()

vi.mock('@/features/scanner/composables/useScanProgress', () => ({
  getSocket: () => mockSocket,
}))

vi.mock('vue-sonner', () => ({
  toast: {
    warning: vi.fn<(message: string) => void>(),
    success: vi.fn<(message: string) => void>(),
    info: vi.fn<(message: string) => void>(),
  },
}))

import { useBookEvents } from '@/features/book/composables/useBookEvents'

const toastWarning = vi.mocked(toast.warning)
const toastSuccess = vi.mocked(toast.success)
const toastInfo = vi.mocked(toast.info)

beforeAll(() => {
  useBookEvents()
})

beforeEach(() => {
  vi.useFakeTimers()
  toastWarning.mockClear()
  toastSuccess.mockClear()
  toastInfo.mockClear()
  vi.clearAllTimers()
})

afterEach(() => {
  vi.runAllTimers()
  vi.useRealTimers()
})

// ── onBookMissing ──────────────────────────────────────────────────────────────

describe('onBookMissing', () => {
  it('fires the callback with the bookIds array on book:missing event', () => {
    const { onBookMissing } = useBookEvents()
    const cb = vi.fn<(bookIds: number[]) => void>()
    const cleanup = onBookMissing(cb)

    mockSocket.emit('book:missing', { libraryId: 1, bookIds: [10, 20, 30] })

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith([10, 20, 30])
    cleanup()
  })

  it('cleanup function deregisters the callback', () => {
    const { onBookMissing } = useBookEvents()
    const cb = vi.fn<(bookIds: number[]) => void>()
    const cleanup = onBookMissing(cb)
    cleanup()

    mockSocket.emit('book:missing', { libraryId: 1, bookIds: [1] })

    expect(cb).not.toHaveBeenCalled()
  })

  it('shows singular toast for 1 missing book after 1s debounce', () => {
    const { onBookMissing } = useBookEvents()
    const cleanup = onBookMissing(() => {})

    mockSocket.emit('book:missing', { libraryId: 1, bookIds: [99] })
    expect(toastWarning).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1000)

    expect(toastWarning).toHaveBeenCalledTimes(1)
    expect(toastWarning).toHaveBeenCalledWith('1 book is no longer available on disk.')
    cleanup()
  })

  it('batches multiple events into one toast with the total count', () => {
    const { onBookMissing } = useBookEvents()
    const cleanup = onBookMissing(() => {})

    mockSocket.emit('book:missing', { libraryId: 1, bookIds: [1, 2, 3] })
    mockSocket.emit('book:missing', { libraryId: 1, bookIds: [4, 5] })

    expect(toastWarning).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1000)

    expect(toastWarning).toHaveBeenCalledTimes(1)
    expect(toastWarning).toHaveBeenCalledWith('5 books are no longer available on disk.')
    cleanup()
  })
})

// ── onBookRestored ─────────────────────────────────────────────────────────────

describe('onBookRestored', () => {
  it('fires the callback with the bookIds array on book:restored event', () => {
    const { onBookRestored } = useBookEvents()
    const cb = vi.fn<(bookIds: number[]) => void>()
    const cleanup = onBookRestored(cb)

    mockSocket.emit('book:restored', { libraryId: 1, bookIds: [77] })

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith([77])
    cleanup()
  })

  it('shows success toast for 1 restored book after 1s debounce', () => {
    const { onBookRestored } = useBookEvents()
    const cleanup = onBookRestored(() => {})

    mockSocket.emit('book:restored', { libraryId: 1, bookIds: [123] })
    expect(toastSuccess).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1000)

    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('1 book was restored on disk.')
    cleanup()
  })

  it('batches multiple events into one success toast', () => {
    const { onBookRestored } = useBookEvents()
    const cleanup = onBookRestored(() => {})

    mockSocket.emit('book:restored', { libraryId: 1, bookIds: [1, 2] })
    mockSocket.emit('book:restored', { libraryId: 1, bookIds: [3] })

    vi.advanceTimersByTime(1000)

    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('3 books were restored on disk.')
    cleanup()
  })
})

// ── onBookMoved ───────────────────────────────────────────────────────────────

describe('onBookMoved', () => {
  it('fires the callback with the bookIds array on book:moved event', () => {
    const { onBookMoved } = useBookEvents()
    const cb = vi.fn<(bookIds: number[]) => void>()
    const cleanup = onBookMoved(cb)

    mockSocket.emit('book:moved', { libraryId: 1, bookIds: [44, 45] })

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith([44, 45])
    cleanup()
  })

  it('shows info toast for moved books after 1s debounce', () => {
    const { onBookMoved } = useBookEvents()
    const cleanup = onBookMoved(() => {})

    mockSocket.emit('book:moved', { libraryId: 1, bookIds: [1] })
    mockSocket.emit('book:moved', { libraryId: 1, bookIds: [2, 3] })

    vi.advanceTimersByTime(1000)

    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo).toHaveBeenCalledWith('3 books were moved to new locations.')
    cleanup()
  })
})

// ── onBookTransferred ─────────────────────────────────────────────────────────

describe('onBookTransferred', () => {
  it('fires the callback with the full transfer event without showing a toast', () => {
    const { onBookTransferred } = useBookEvents()
    const cb = vi.fn<(event: BookTransferredEvent) => void>()
    const cleanup = onBookTransferred(cb)
    const event: BookTransferredEvent = { fromLibraryId: 1, toLibraryId: 2, bookIds: [77] }

    mockSocket.emit('book:transferred', event)
    vi.advanceTimersByTime(1000)

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(event)
    expect(toastWarning).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastInfo).not.toHaveBeenCalled()
    cleanup()
  })

  it('cleanup function deregisters the transferred callback', () => {
    const { onBookTransferred } = useBookEvents()
    const cb = vi.fn<(event: BookTransferredEvent) => void>()
    const cleanup = onBookTransferred(cb)
    cleanup()

    mockSocket.emit('book:transferred', { fromLibraryId: 1, toLibraryId: 2, bookIds: [77] })

    expect(cb).not.toHaveBeenCalled()
  })

  it('automatically deregisters callbacks registered during component setup on unmount', () => {
    const cb = vi.fn<(event: BookTransferredEvent) => void>()
    const Component = defineComponent({
      setup() {
        useBookEvents().onBookTransferred(cb)
        return () => null
      },
    })

    const wrapper = mount(Component)
    wrapper.unmount()

    mockSocket.emit('book:transferred', { fromLibraryId: 1, toLibraryId: 2, bookIds: [77] })

    expect(cb).not.toHaveBeenCalled()
  })
})

describe('onBookStatusChanged', () => {
  it('forwards the affected book ID until the view unsubscribes', () => {
    const cb = vi.fn<(id: number) => void>()
    const stop = useBookEvents().onBookStatusChanged(cb)
    mockSocket.emit('book:status-changed', 17)
    stop()
    mockSocket.emit('book:status-changed', 28)
    expect(cb).toHaveBeenCalledExactlyOnceWith(17)
  })
})

describe('onBookProgressChanged', () => {
  it('fires the callback with the progress event and supports cleanup', () => {
    const { onBookProgressChanged } = useBookEvents()
    const cb = vi.fn<(event: BookProgressChangedEvent) => void>()
    const cleanup = onBookProgressChanged(cb)
    const event: BookProgressChangedEvent = { bookId: 142, progress: 61.02, source: 'koreader' }

    mockSocket.emit('book:progress-changed', event)

    expect(cb).toHaveBeenCalledExactlyOnceWith(event)

    cleanup()
    mockSocket.emit('book:progress-changed', event)
    expect(cb).toHaveBeenCalledOnce()
  })
})

describe('onBooksChanged', () => {
  it('fires on every books:changed event until cleaned up', () => {
    const cb = vi.fn<() => void>()
    const cleanup = useBookEvents().onBooksChanged(cb)

    mockSocket.emit('books:changed')
    expect(cb).toHaveBeenCalledOnce()

    cleanup()
    mockSocket.emit('books:changed')
    expect(cb).toHaveBeenCalledOnce()
  })

  it('assumes changes were missed after a dropped connection, but not on the first one', () => {
    const cb = vi.fn<() => void>()
    const cleanup = useBookEvents().onBooksChanged(cb)

    mockSocket.emit('connect')
    expect(cb).not.toHaveBeenCalled()

    mockSocket.emit('disconnect')
    expect(cb).not.toHaveBeenCalled()
    mockSocket.emit('connect')
    expect(cb).toHaveBeenCalledOnce()

    mockSocket.emit('connect')
    expect(cb).toHaveBeenCalledOnce()
    cleanup()
  })
})

it('refreshes only the private queue on queue updates and releases its subscription', () => {
  const events = useBookEvents()
  const refresh = vi.fn<() => void>()
  const counts = vi.fn<() => void>()
  const stop = events.onQueueChanged(refresh)
  const stopCounts = events.onBooksChanged(counts)
  mockSocket.emit('queue:changed')
  stop()
  mockSocket.emit('queue:changed')
  expect(refresh).toHaveBeenCalledOnce()
  expect(counts).not.toHaveBeenCalled()
  stopCounts()
})

describe.each([
  ['listening:changed', 'onListeningChanged'],
  ['reading:changed', 'onReadingChanged'],
] as const)('%s', (message, subscribe) => {
  it('refreshes positions without reloading library counts and stops on cleanup', () => {
    const events = useBookEvents()
    const refresh = vi.fn<() => void>()
    const counts = vi.fn<() => void>()
    const stop = events[subscribe](refresh)
    const stopCounts = events.onBooksChanged(counts)
    mockSocket.emit(message)
    stop()
    mockSocket.emit(message)
    expect(refresh).toHaveBeenCalledOnce()
    expect(counts).not.toHaveBeenCalled()
    stopCounts()
  })
})
