import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useHearth } from './useHearth'

const { api } = vi.hoisted(() => ({ api: vi.fn<(path: string, options: RequestInit) => Promise<Response>>() }))
const user = ref({ id: 1 })
vi.mock('@/lib/api', () => ({ api, onAuthRecovered: () => () => {} }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/features/book/composables/useBookProgressRefresh', () => ({ useBookProgressRefresh: vi.fn<() => void>() }))

describe('Hearth', () => {
  it('discards an old account response and recovers an unavailable section on retry', async () => {
    let first = true
    let agendaFailed = true
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    api.mockImplementation(async (path: string, options: RequestInit) => {
      const id = user.value.id
      if (first) await waiting
      const book = { id, title: 'Book ' + id, authors: [], formats: ['epub'] }
      if (path === '/api/v1/enve/hearth') {
        return Response.json({ currentlyReading: { books: [] }, readingGoal: { year: 2026, completedBooks: id }, agenda: agendaFailed ? null : [] })
      }
      const items = JSON.parse(String(options.body)).items as { id: string }[]
      return Response.json({ items: items.map((item) => ({ id: item.id, books: [book], failed: false })) })
    })
    let hearth!: ReturnType<typeof useHearth>
    const wrapper = mount(
      defineComponent({
        setup() {
          hearth = useHearth()
          return () => null
        },
      }),
    )
    try {
      await flushPromises()
      expect(api).toHaveBeenCalledTimes(2)
      first = false
      user.value = { id: 2 }
      await flushPromises()
      expect(hearth.agendaFailed.value).toBe(true)
      expect(hearth.goal.value?.completedBooks).toBe(2)
      release()
      await flushPromises()
      expect(hearth.goal.value?.completedBooks).toBe(2)
      expect(hearth.added.value.map((book) => book.id)).toEqual([2])
      agendaFailed = false
      await hearth.refreshAll()
      expect(hearth.agendaFailed.value).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
})
