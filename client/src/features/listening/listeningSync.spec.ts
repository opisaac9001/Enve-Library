import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { acknowledge, clearListeningQueue, recoverListening, remember, restorePosition } from './listeningSync'

let scope = '1:11'
let generation = 1
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof fetch>(), getSessionGeneration: () => generation, getSessionScope: () => scope }))

function entry() {
  return {
    kind: 'position' as const,
    bookId: 9,
    previousId: 'prior',
    body: {
      assetId: 'track',
      operationId: 'pause',
      baseRevision: 2,
      manifestRevision: 'a'.repeat(64),
      capturedAt: new Date().toISOString(),
      positionMs: 12_400,
    },
  }
}

describe('listening retries', () => {
  beforeEach(() => {
    scope = '1:11'
    generation = 1
  })
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
    vi.resetAllMocks()
  })

  it('isolates accounts and separate logins of the same reader, then forgets the signed-out session', async () => {
    remember(entry())
    for (scope of ['2:12', '1:21']) await recoverListening()
    clearListeningQueue('1:11')
    scope = '1:11'
    await recoverListening()
    expect(api).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })

  it('replays the same operation once if startup and opening a book happen together', async () => {
    const original = entry()
    remember(original)
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ assetId: 'track', positionMs: 12000, revision: 2, operationId: 'prior' }))
      .mockResolvedValueOnce(Response.json({ revision: 3, operationId: 'pause' }))
    const [, state] = await Promise.all([recoverListening(), restorePosition(9)])
    expect(state?.revision).toBe(3)
    expect(api).toHaveBeenCalledTimes(2)
    expect(JSON.parse(vi.mocked(api).mock.calls[1]![1]!.body as string)).toEqual(original.body)
    expect(localStorage.length).toBe(0)
  })

  it('ignores a new remote session that reused the old revision after a clear', async () => {
    remember(entry())
    vi.mocked(api).mockResolvedValueOnce(Response.json({ assetId: 'track', positionMs: 12000, revision: 2, operationId: 'different' }))
    await recoverListening()
    expect(api).toHaveBeenCalledTimes(1)
    expect(localStorage.length).toBe(0)
  })

  it('does not replay when the account changes during the position check', async () => {
    remember(entry())
    vi.mocked(api).mockImplementationOnce(async () => {
      generation++
      scope = '2:12'
      return Response.json({ assetId: 'track', positionMs: 12000, revision: 2, operationId: 'prior' })
    })
    await recoverListening()
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('retains a longer checkpoint when an earlier response arrives late', async () => {
    const endedAt = new Date().toISOString()
    const short = { kind: 'minutes' as const, fileId: 6, sessionId: 'a', body: JSON.stringify({ endedAt, durationSeconds: 60 }) }
    const final = { ...short, body: JSON.stringify({ endedAt, durationSeconds: 68 }) }
    remember(short)
    remember(final)
    acknowledge(short)
    vi.mocked(api)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    await recoverListening()
    expect(localStorage.length).toBe(1)
    await recoverListening()
    expect(api).toHaveBeenCalledTimes(2)
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/files/6/sessions', expect.objectContaining({ body: final.body }))
    expect(localStorage.length).toBe(0)
  })
})
