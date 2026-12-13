import { effectScope, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { downloadFromUrl } from '@/lib/download'
import { useListening } from './useListening'
import { useM4bExport } from './useM4bExport'

const user = ref<{ id: number }>()
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof fetch>(), getSessionGeneration: () => 1 }))
vi.mock('@/lib/download', () => ({ downloadFromUrl: vi.fn<(url: string, name: string) => Promise<void>>() }))

describe('listening account boundaries', () => {
  let scope = effectScope()
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    scope = effectScope()
    user.value = { id: 1 }
  })
  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it('discards the previous reader’s response even if the server ignores cancellation', async () => {
    let finish!: (response: Response) => void
    vi.mocked(api)
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
      )
      .mockResolvedValueOnce(Response.json({ listening: [], saved: [{ bookId: 1 }], recent: [{ bookId: 1 }, { bookId: 2 }] }))
    const home = scope.run(useListening)!
    user.value = { id: 2 }
    await flushPromises()
    finish(Response.json({ listening: [{ bookId: 3 }], saved: [], recent: [] }))
    await flushPromises()
    expect(home.recent.value).toEqual([{ bookId: 2 }])
    user.value = undefined
    expect(home.data.value).toBeUndefined()
  })

  it('stops polling a running job on sign out', async () => {
    vi.mocked(api).mockResolvedValueOnce(Response.json({ id: 'job', status: 'preparing' }))
    const task = scope.run(() => useM4bExport(7))!
    await task.start()
    expect(task.job.value?.id).toBe('job')
    user.value = undefined
    await vi.advanceTimersByTimeAsync(3000)
    expect(task.job.value).toBeUndefined()
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('checks download permission again before handing off a ready file', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ id: 'job', status: 'ready', filename: 'Winter.m4b' }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    const task = scope.run(() => useM4bExport(7))!
    await task.start()
    await task.download()
    expect(downloadFromUrl).not.toHaveBeenCalled()
    expect(task.job.value).toBeUndefined()
    expect(task.error.value).toContain('cannot download')
  })
})
