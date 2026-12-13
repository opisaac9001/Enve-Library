import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ReadingSpotlight from './ReadingSpotlight.vue'
import type { ShelfBook } from './catalog'

function book(id: number): ShelfBook {
  return {
    id,
    title: 'Story ' + id,
    formats: ['epub', 'm4b'],
    byline: 'Test author',
    hasCover: false,
    progress: 29,
    actions: [
      { label: 'Read', fileId: id * 10, format: 'epub', percentage: 0 },
      { label: 'Listen', fileId: id * 10 + 1, format: 'm4b', percentage: 29 },
      { label: 'Read along', fileId: id * 10, format: 'epub', percentage: 65 },
    ],
  }
}

function render(books: ShelfBook[], recent = false) {
  return mount(ReadingSpotlight, { props: { books, recent }, global: { stubs: { HearthCover: true, RouterLink: RouterLinkStub } } })
}

describe('Hearth reading spotlight', () => {
  it('keeps the individual reading, listening and narration links with zero progress', () => {
    const page = render([book(1)])
    expect(page.find('ul').exists()).toBe(false)
    const links = page.findAllComponents(RouterLinkStub)
    expect(links.map((link) => link.props('to'))).toEqual(
      expect.arrayContaining([
        { name: 'reader', params: { bookId: 1, fileId: 10 }, query: { format: 'epub', readAlong: undefined } },
        { name: 'reader', params: { bookId: 1, fileId: 11 }, query: { format: 'm4b', readAlong: undefined } },
        { name: 'reader', params: { bookId: 1, fileId: 10 }, query: { format: 'epub', readAlong: '1' } },
        { name: 'clubs', query: { book: 1 } },
      ]),
    )
    expect(page.find('[aria-label="Read Story 1, 0%"]').exists()).toBe(true)
    expect(page.find('[aria-label="Listen Story 1, 29%"]').exists()).toBe(true)
    expect(page.find('[aria-label="Read along Story 1, 65%"]').exists()).toBe(true)
  })

  it('allows every title to be chosen and falls back when one leaves the shelf', async () => {
    const page = render([1, 2, 3, 4, 5, 6].map(book))
    const scroll = vi.fn<Element['scrollIntoView']>()
    Object.defineProperty(page.get('article').element, 'scrollIntoView', { value: scroll })
    expect(page.findAll('li')).toHaveLength(3)
    await page.get('button[aria-expanded]').trigger('click')
    expect(page.findAll('li')).toHaveLength(5)
    await page.get('li:last-child button').trigger('click')
    await flushPromises()
    expect(page.get('h2').text()).toBe('Story 6')
    expect(scroll).toHaveBeenCalledOnce()
    await page.setProps({ books: [book(6), book(2)] })
    expect(page.get('h2').text()).toBe('Story 6')
    await page.setProps({ books: [book(2)] })
    expect(page.get('h2').text()).toBe('Story 2')
    expect(page.find('ul').exists()).toBe(false)
  })

  it('only offers the details link and club action for a new arrival', () => {
    const page = render([{ ...book(7), actions: undefined, progress: undefined }], true)
    expect(page.text()).toContain('New to your library')
    expect(page.text()).toContain('Open book')
    expect(page.text()).not.toContain('Continue reading')
    expect(page.findAllComponents(RouterLinkStub).some((link) => link.props('to') === '/book/7')).toBe(true)
  })
})
