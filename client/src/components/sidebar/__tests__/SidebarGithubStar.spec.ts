import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { TooltipProvider } from '@/components/ui/tooltip'
import SidebarGithubStar from '../SidebarGithubStar.vue'

let wrapper: VueWrapper | null = null

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function mountStar() {
  return mount(TooltipProvider, {
    props: { delayDuration: 0 },
    slots: { default: () => h(SidebarGithubStar, { isRail: false }) },
    attachTo: document.body,
  })
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('SidebarGithubStar', () => {
  it('links directly to the Enve Library repository', () => {
    wrapper = mountStar()
    const star = wrapper.get('a[aria-label="Star on GitHub"]')
    expect(star.attributes('href')).toBe('https://github.com/opisaac9001/Enve-Library')
    expect(star.attributes('rel')).toContain('noopener')
  })

  it('shows the GitHub star tooltip on focus', async () => {
    wrapper = mountStar()

    wrapper.get<HTMLAnchorElement>('a[aria-label="Star on GitHub"]').element.focus()

    await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('Star on GitHub'))
  })
})
