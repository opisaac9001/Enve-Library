import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { useReadingSession } from '../useReadingSession'

const apiMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>())
const generation = vi.hoisted(() => vi.fn<() => number>(() => 1))
const token = vi.hoisted(() => vi.fn<() => string | null>(() => 'access-a'))
vi.mock('@/lib/api', () => ({ api: apiMock, getSessionGeneration: generation, getSessionScope: () => '18:42', getAccessToken: token }))

enableAutoUnmount(afterEach)

function mountedSession(...args: Parameters<typeof useReadingSession>) {
  let session!: ReturnType<typeof useReadingSession>
  mount({
    setup() {
      session = useReadingSession(...args)
      return () => null
    },
  })
  return session
}

describe('useReadingSession - elapsedMinutes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    apiMock.mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('starts elapsedMinutes at 0', () => {
    const { elapsedMinutes } = mountedSession(1, () => ({ percentage: 0 }))
    expect(elapsedMinutes.value).toBe(0)
  })

  it('updates elapsedMinutes after onActivity and elapsed time', async () => {
    const { onActivity, elapsedMinutes } = mountedSession(1, () => ({ percentage: 10 }))

    onActivity()
    expect(elapsedMinutes.value).toBe(0)

    // Advance 2 minutes
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    onActivity()

    // After the 30-second interval update
    await vi.advanceTimersByTimeAsync(30 * 1000)

    expect(elapsedMinutes.value).toBeGreaterThanOrEqual(2)
  })

  it('resets elapsedMinutes to 0 when session ends', async () => {
    const { onActivity, elapsedMinutes, endSession } = mountedSession(1, () => ({ percentage: 10 }))

    onActivity()
    await vi.advanceTimersByTimeAsync(60 * 1000)
    onActivity()
    await vi.advanceTimersByTimeAsync(30 * 1000)

    expect(elapsedMinutes.value).toBeGreaterThanOrEqual(1)

    endSession()
    expect(elapsedMinutes.value).toBe(0)
  })

  it('pauses elapsed tracking when visibility is hidden', async () => {
    const { onActivity, elapsedMinutes } = mountedSession(1, () => ({ percentage: 10 }))

    onActivity()
    await vi.advanceTimersByTimeAsync(60 * 1000)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', writable: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const elapsed1 = elapsedMinutes.value

    // Time passes while hidden
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

    // Elapsed should not have increased significantly (only from the interval that ran before pause)
    expect(elapsedMinutes.value).toBeLessThanOrEqual(elapsed1 + 1)

    // Restore visibility
    Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })

  it('starts a new session after idle timeout', async () => {
    const { onActivity, elapsedMinutes } = mountedSession(1, () => ({ percentage: 10 }))

    onActivity()
    await vi.advanceTimersByTimeAsync(60 * 1000)
    onActivity()
    await vi.advanceTimersByTimeAsync(30 * 1000)

    const elapsed = elapsedMinutes.value
    expect(elapsed).toBeGreaterThanOrEqual(1)

    // Wait for idle timeout (5 minutes)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000)

    // After idle timeout, session ends, elapsedMinutes resets
    expect(elapsedMinutes.value).toBe(0)

    // New activity starts a new session
    onActivity()
    expect(elapsedMinutes.value).toBe(0)
  })

  it('does not track elapsed time or save sessions when tracking is disabled', async () => {
    const trackingEnabled = ref(false)
    const { onActivity, elapsedMinutes, endSession } = mountedSession(1, () => ({ percentage: 10 }), { trackingEnabled })

    onActivity()
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    endSession()

    expect(elapsedMinutes.value).toBe(0)
    expect(apiMock).not.toHaveBeenCalled()
  })
})

describe('useReadingSession - sessionType', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    apiMock.mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function savedBody(options?: Parameters<typeof useReadingSession>[2]): Promise<Record<string, unknown>> {
    const { onActivity, endSession } = mountedSession(7, () => ({ percentage: 10 }), options)
    onActivity()
    await vi.advanceTimersByTimeAsync(20 * 1000)
    endSession()
    expect(apiMock).toHaveBeenCalledTimes(1)
    const [url, init] = apiMock.mock.calls[0] as [string, { body: string }]
    expect(url).toBe('/api/v1/books/files/7/sessions')
    return JSON.parse(init.body) as Record<string, unknown>
  }

  it('checks in each minute and sends one final cumulative duration on page hide', async () => {
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', post)
    token.mockReturnValue('access-a')
    try {
      const session = mountedSession(7, () => ({ percentage: 31 }), { sessionType: 'listen' })
      session.onActivity()
      await vi.advanceTimersByTimeAsync(128_000)
      window.dispatchEvent(new Event('pagehide'))
      session.endSession()
      const parts = apiMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string))
      parts.push(JSON.parse(post.mock.calls[0]![1]!.body as string))
      expect(parts.map((p) => p.durationSeconds)).toEqual([60, 120, 128])
      expect(new Set(parts.map((p) => p.startedAt)).size).toBe(1)
      expect(new Set(parts.map((p) => p.sessionId)).size).toBe(1)
      expect(post).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('omits sessionType by default so the server records a read session', async () => {
    const body = await savedBody()
    expect(body).not.toHaveProperty('sessionType')
    expect(body).not.toHaveProperty('source')
  })

  it('sends the configured sessionType', async () => {
    const body = await savedBody({ sessionType: 'listen' })
    expect(body.sessionType).toBe('listen')
    expect(body).not.toHaveProperty('source')
  })
})

describe('reading session isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    generation.mockReturnValue(1)
    token.mockReturnValue('access-a')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 })))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends one same-origin keepalive with the active bearer and no cookies or redirects', async () => {
    const session = mountedSession(7, () => ({ percentage: 10 }))
    session.onActivity()
    await vi.advanceTimersByTimeAsync(20_000)
    token.mockReturnValue('rotated')
    window.dispatchEvent(new Event('beforeunload'))
    session.endSession()
    expect(apiMock).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = vi.mocked(fetch).mock.calls[0]!
    expect(String(url)).toBe(`${window.location.origin}/api/v1/books/files/7/sessions`)
    expect(init).toMatchObject({
      method: 'POST',
      keepalive: true,
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: 'Bearer rotated', 'Content-Type': 'application/json' },
    })
    expect(JSON.parse(init!.body as string)).toMatchObject({ durationSeconds: 20 })
  })

  it.each([true, false])('does not post to a replacement account (unloading %s)', async (unloading) => {
    const session = mountedSession(7, () => ({ percentage: 10 }))
    session.onActivity()
    await vi.advanceTimersByTimeAsync(20_000)
    generation.mockReturnValue(2)
    session.endSession(unloading)
    expect(apiMock).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('skips unload delivery when there is no token', async () => {
    const session = mountedSession(7, () => ({ percentage: 10 }))
    session.onActivity()
    await vi.advanceTimersByTimeAsync(20_000)
    token.mockReturnValue(null)
    session.endSession(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(apiMock).not.toHaveBeenCalled()
  })
})
