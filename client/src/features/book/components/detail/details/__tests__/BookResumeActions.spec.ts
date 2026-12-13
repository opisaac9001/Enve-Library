import { mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { AudiobookPlaybackState, BookDetailFile } from '@bookorbit/types'
import { bookFormatEntries } from '@/features/book/lib/book-formats'
import type { FlatReadingProgress } from '@/lib/reading-progress'
import BookResumeActions from '../BookResumeActions.vue'

const earlier = '2026-12-01T10:00:00Z'
const later = '2026-12-02T10:00:00Z'

function file(id: number, format: string, role = 'content', narrated = false): BookDetailFile {
  return {
    id,
    format,
    role,
    sizeBytes: 100,
    absolutePath: '/library/' + id,
    filename: String(id),
    createdAt: earlier,
    durationSeconds: null,
    mediaOverlay: narrated ? { available: true, durationSeconds: 600 } : null,
  }
}
function render(
  files: BookDetailFile[],
  positions: Record<number, Partial<FlatReadingProgress>> = {},
  audio: Partial<AudiobookPlaybackState> | null = null,
) {
  return mount(BookResumeActions, {
    props: {
      bookId: 10,
      entries: bookFormatEntries(files),
      positions: positions as Record<number, FlatReadingProgress>,
      audio: audio as AudiobookPlaybackState | null,
    },
    global: { stubs: { RouterLink: RouterLinkStub, Popover: true } },
  })
}

describe('BookResumeActions', () => {
  it('shows text and listening separately and opens the first track even if the second is primary', () => {
    const page = render(
      [file(1, 'epub'), file(2, 'mp3'), file(3, 'mp3', 'primary')],
      { 1: { percentage: 42, textUpdatedAt: earlier } },
      { percentage: 27, capturedAt: later },
    )
    const [read, listen, peek] = page.findAllComponents(RouterLinkStub)
    expect(read!.props('to')).toEqual({ name: 'reader', params: { bookId: 10, fileId: 1 }, query: { format: 'epub' } })
    expect(listen!.props('to')).toEqual({ name: 'reader', params: { bookId: 10, fileId: 2 }, query: { format: 'mp3' } })
    expect(read!.text()).toContain('42%')
    expect(listen!.text()).toContain('27%')
    expect(listen!.classes()).toContain('bg-primary')
    expect(peek!.props('to')).toMatchObject({ params: { fileId: 2 }, query: { mode: 'peek' } })
    expect(page.findAll('[data-test="resume-listen"]')).toHaveLength(1)
  })

  it('defaults to the plain EPUB for reading when the primary EPUB has narration', () => {
    const page = render([file(1, 'epub', 'primary', true), file(2, 'epub')], { 1: { narrationPercentage: 16, narrationUpdatedAt: later } })
    const [read, narrate] = page.findAllComponents(RouterLinkStub)
    expect(read!.props('to')).toMatchObject({ params: { fileId: 2 }, query: { format: 'epub' } })
    expect(narrate!.props('to')).toMatchObject({ params: { fileId: 1 }, query: { format: 'epub', readAlong: '1' } })
    expect(narrate!.text()).toContain('Read along')
    expect(narrate!.text()).toContain('16%')
    expect(read!.text()).not.toContain('16%')
  })

  it('opens the most recently read copy and ignores a newer reset', () => {
    const page = render([file(1, 'epub', 'primary'), file(2, 'pdf'), file(3, 'cbz')], {
      1: { percentage: 91, updatedAt: earlier },
      2: { percentage: 5, textUpdatedAt: later },
      3: { resetAt: later, percentage: 0, updatedAt: later },
    })
    const read = page.getComponent(RouterLinkStub)
    expect(read.text()).toContain('5%')
    expect(read.props('to')).toMatchObject({ params: { fileId: 2 }, query: { format: 'pdf' } })
  })

  it('ignores a fresh first-sentence marker when resuming the plain copy', () => {
    const page = render([file(1, 'epub', 'primary', true), file(2, 'epub')], {
      1: { percentage: 0, textUpdatedAt: later, updatedAt: later, narrationUpdatedAt: later, mediaOverlaySectionIndex: 0 },
      2: { percentage: 42, textUpdatedAt: earlier },
    })
    const read = page.getComponent(RouterLinkStub)
    expect(read.text()).toContain('42%')
    expect(read.props('to')).toMatchObject({ params: { fileId: 2 } })
  })

  it('starts a completed audiobook from the beginning without changing peek mode', () => {
    const page = render([file(2, 'm4b', 'primary')], {}, { percentage: 100, completed: true })
    const [listen, peek] = page.findAllComponents(RouterLinkStub)
    expect(listen!.text()).toContain('Listen again')
    expect(listen!.props('to')).toMatchObject({ query: { format: 'm4b', at: '0' } })
    expect(peek!.props('to')).toEqual({ name: 'reader', params: { bookId: 10, fileId: 2 }, query: { format: 'm4b', mode: 'peek' } })
  })

  it('omits unsupported files, artwork and sidecars', () => {
    const page = render([file(1, 'jpg', 'cover'), file(2, 'epub', 'supplement'), file(3, 'opf', 'metadata')])
    expect(page.findComponent(RouterLinkStub).exists()).toBe(false)
  })
})
