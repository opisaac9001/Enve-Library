import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import ReadingLogVitals from '../ReadingLogVitals.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const book = {
  id: 10,
  files: [
    { id: 17, role: 'primary', format: 'epub' },
    { id: 18, role: 'content', format: 'm4b' },
  ],
} as BookDetail

describe('ReadingLogVitals', () => {
  it.each([
    { scenario: 'no listening position', audio: new Response(null, { status: 204 }), expected: '42%' },
    { scenario: 'invalid playback data', audio: new Response('invalid'), expected: '42%' },
    { scenario: 'a later listening position', audio: Response.json({ percentage: 75 }), expected: '75%' },
  ])('shows the furthest available progress with $scenario', async ({ audio, expected }) => {
    const parseAudio = vi.spyOn(audio, 'json')
    vi.mocked(api).mockImplementation(async (url) => {
      if (url === '/api/v1/reading-progress?bookId=10') return Response.json({ items: [{ fileId: 17, percentage: 42 }] })
      if (url === '/api/v1/audiobooks/10/playback-state') return audio
      throw new Error(`Unexpected request ${url}`)
    })

    const wrapper = mount(ReadingLogVitals, { props: { book, stats: null, loading: false } })
    await flushPromises()
    expect(wrapper.text()).toContain(expected)
    expect(parseAudio).toHaveBeenCalledTimes(audio.status === 204 ? 0 : 1)
    wrapper.unmount()
  })
})
