import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import { matchingTag } from '@/features/book/lib/matching-tag'
import EditionTags from './EditionTags.vue'
import TagPicker from './TagPicker.vue'
import { useDiscover } from './useDiscover'

const { api } = vi.hoisted(() => ({ api: vi.fn<(path: string, options: RequestInit) => Promise<Response>>() }))
const user = ref({ id: 1 })
vi.mock('@/lib/api', () => ({ api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))

const coast = { id: 7, name: 'Coastal' }
const cafe = { id: 8, name: 'Café' }

afterEach(() => {
  vi.useRealTimers()
  api.mockReset()
  user.value = { id: 1 }
})

describe('Discover tag links', () => {
  it('keeps tag IDs across search, page and format changes, including tags unavailable to this account', async () => {
    api.mockImplementation(async () => Response.json({ books: [], selectedTags: [coast], hasMore: false }))
    const view = defineComponent({ setup: useDiscover, template: '<div />' })
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/discover', name: 'discover', component: view }] })
    await router.push('/discover?mode=listen&maxMinutes=60&q=Moon&tagIds=7&tagIds=9&page=3')
    const wrapper = mount(view, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.vm.selectedTags).toEqual([coast, { id: 9, name: undefined }])
    expect(api.mock.calls[0]![0]).toContain('mode=listen&q=Moon&maxMinutes=60&tagIds=7&tagIds=9&offset=36')
    await router.push(wrapper.vm.location('read', 2))
    expect(router.currentRoute.value.fullPath).toContain('tagIds=7&tagIds=9')
    expect(router.currentRoute.value.query.maxMinutes).toBeUndefined()
    wrapper.vm.toggleTag(9)
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ mode: 'read', q: 'Moon' })
    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(wrapper.vm.tagIds).toEqual([7])
    wrapper.vm.toggleTag(8)
    await flushPromises()
    expect(wrapper.vm.tagIds).toEqual([7, 8])
    wrapper.vm.clearTags()
    await flushPromises()
    expect(router.currentRoute.value.query.tagIds).toBeUndefined()
    wrapper.unmount()
  })

  it('surfaces selected and accent-insensitive matches before truncating the preview', async () => {
    const tags = ['A', 'B', 'C'].map((name, id) => ({ id, name })).concat(coast, cafe)
    const wrapper = mount(EditionTags, { props: { tags, query: 'cafe', selected: [7] } })
    expect(matchingTag(['Café club', 'Café'], ' CAFE ')).toBe('Café')
    expect(
      wrapper
        .findAll('button')
        .slice(0, 3)
        .map((button) => button.text()),
    ).toEqual(['Coastal', 'Café', 'A'])
    await wrapper.get('[aria-pressed="true"]').trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([[7]])
    await wrapper.get('[aria-expanded]').trigger('click')
    expect(wrapper.findAll('[aria-pressed]')).toHaveLength(5)
    wrapper.unmount()
  })
})

describe('Tag suggestions', () => {
  it('cancels stale counts and submits an exact match from the keyboard with current filters', async () => {
    vi.useFakeTimers()
    let late!: (response: Response) => void
    api.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        late = resolve
      }),
    )
    api.mockResolvedValueOnce(Response.json({ tags: [{ ...cafe, bookCount: 4 }], hasMore: false }))
    const wrapper = mount(TagPicker, { props: { filters: 'mode=listen&q=Moon&tagIds=7' } })
    await vi.advanceTimersByTimeAsync(0)
    const input = wrapper.get('input')
    await input.setValue('C')
    await input.setValue('cafe')
    expect(api.mock.calls[0]![1].signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(250)
    expect(api.mock.calls[1]![0]).toBe('/api/v1/enve/discover/tags?mode=listen&q=Moon&tagIds=7&tagQuery=cafe&limit=12&offset=0')
    late(Response.json({ tags: [{ ...coast, bookCount: 42 }], hasMore: false }))
    await flushPromises()
    expect(wrapper.text()).toContain('Café')
    expect(wrapper.text()).not.toContain('Coastal')
    await input.trigger('keydown.enter')
    expect(wrapper.emitted('select')).toEqual([[8]])
    expect(input.element.value).toBe('')
    await input.trigger('keydown.esc')
    expect(wrapper.emitted('dismiss')).toHaveLength(1)
    wrapper.unmount()
  })

  it('retries a failed page and resets pagination when the book filters change', async () => {
    vi.useFakeTimers()
    api.mockResolvedValueOnce(new Response('', { status: 503 }))
    api.mockResolvedValueOnce(Response.json({ tags: [{ ...coast, bookCount: 1 }], hasMore: true }))
    api.mockImplementation(async () => Response.json({ tags: [], hasMore: false }))
    const wrapper = mount(TagPicker, { props: { filters: 'mode=all' } })
    await vi.advanceTimersByTimeAsync(0)
    await wrapper.get('[role=alert] button').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await wrapper.get('nav button:last-child').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(api.mock.calls[2]![0]).toContain('offset=12')
    await wrapper.setProps({ filters: 'mode=read&tagIds=8' })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.mock.calls.at(-1)![0]).toContain('mode=read&tagIds=8&limit=12&offset=0')
    expect(wrapper.text()).toContain('No matching tags')
    wrapper.unmount()
  })
})
