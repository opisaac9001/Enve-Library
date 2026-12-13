import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ClubHostTransfer from './ClubHostTransfer.vue'
import { clubRequest } from './useClubs'

vi.mock('./useClubs', () => ({ clubRequest: vi.fn<typeof clubRequest>() }))

describe('Transfer hosting', () => {
  it('loads only on demand, pages readers and requires explicit confirmation', async () => {
    vi.mocked(clubRequest)
      .mockResolvedValueOnce({ members: [{ id: 9, name: 'Sam' }], next: 9 })
      .mockResolvedValueOnce({ members: [{ id: 17, name: 'Sam' }], next: null })
    const wrapper = mount(ClubHostTransfer, { props: { clubId: 3, busy: false } })
    async function click(label: string) {
      const button = wrapper.findAll('button').find((b) => b.text().includes(label))!
      await button.trigger('click')
      await flushPromises()
    }
    expect(clubRequest).not.toHaveBeenCalled()
    await click('Transfer hosting')
    expect(clubRequest).toHaveBeenCalledWith('/3/members')
    await click('More readers')
    expect(clubRequest).toHaveBeenLastCalledWith('/3/members?after=9')
    await click('#17')
    expect(wrapper.text()).toContain('reader #17')
    expect(wrapper.emitted('transfer')).toBeUndefined()
    await wrapper.setProps({ busy: true })
    await click('Confirm transfer')
    expect(wrapper.emitted('transfer')).toBeUndefined()
    await wrapper.setProps({ busy: false })
    await click('Confirm transfer')
    expect(wrapper.emitted('transfer')).toEqual([[17]])
    wrapper.unmount()
  })
})
