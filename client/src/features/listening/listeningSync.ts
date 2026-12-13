import type { AudiobookPlaybackState, PutAudiobookPlaybackState } from '@bookorbit/types'
import { api, getSessionGeneration, getSessionScope } from '@/lib/api'

interface Position {
  kind: 'position'
  bookId: number
  body: PutAudiobookPlaybackState
  previousId?: string
  inFlightId?: string
}

interface Minutes {
  kind: 'minutes'
  fileId: number
  sessionId: string
  body: string
}

type Checkpoint = Position | Minutes
const limit = 32
const maxAge = 7 * 86_400_000
const active = new Set<number>()
const restoring = new Map<string, Promise<AudiobookPlaybackState | null>>()

function key(scope: string) {
  return 'enve:listening:' + scope
}

function queued(scope: string): Checkpoint[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(scope)) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.slice(-limit).filter((entry) => {
      if (entry?.kind === 'position') {
        return Number.isSafeInteger(entry.bookId) && entry.bookId > 0 && Date.parse(entry.body?.capturedAt) > Date.now() - maxAge
      }
      return (
        entry?.kind === 'minutes' &&
        Number.isSafeInteger(entry.fileId) &&
        entry.fileId > 0 &&
        Date.parse(JSON.parse(entry.body).endedAt) > Date.now() - maxAge
      )
    })
  } catch {
    return []
  }
}

function store(scope: string, entries: Checkpoint[]) {
  try {
    if (entries.length) localStorage.setItem(key(scope), JSON.stringify(entries.slice(-limit)))
    else localStorage.removeItem(key(scope))
  } catch {
    // Private browsing can disable storage. Live playback sync still works.
  }
}

export function clearListeningQueue(scope: string) {
  store(scope, [])
}

export function remember(entry: Checkpoint) {
  const scope = getSessionScope()
  if (!scope) return
  const saved = queued(scope)
  if (
    entry.kind === 'position' &&
    saved.some((row) => row.kind === 'position' && row.bookId === entry.bookId && Date.parse(row.body.capturedAt) > Date.parse(entry.body.capturedAt))
  )
    return
  const other = saved.filter((row) =>
    entry.kind === 'position' ? row.kind !== 'position' || row.bookId !== entry.bookId : row.kind !== 'minutes' || row.sessionId !== entry.sessionId,
  )
  store(scope, [...other, entry])
}

export function acknowledge(entry: Checkpoint) {
  const scope = getSessionScope()
  if (!scope) return
  const kept = queued(scope).filter((row) =>
    entry.kind === 'position'
      ? row.kind !== 'position' || row.body.operationId !== entry.body.operationId
      : row.kind !== 'minutes' || row.body !== entry.body,
  )
  store(scope, kept)
}

export function playbackUrl(bookId: number) {
  return '/api/v1/audiobooks/' + bookId + '/playback-state'
}

export function retryable(status: number) {
  return status >= 500 || status === 408 || status === 429
}

export function sendPosition(bookId: number, body: PutAudiobookPlaybackState) {
  return api(playbackUrl(bookId), {
    method: 'PUT',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function readPosition(bookId: number) {
  const res = await api(playbackUrl(bookId), { cache: 'no-store' })
  if (!res.ok) throw new Error('Unable to check your listening position. Try again before playing.')
  if (res.status === 204) return { state: null, reset: res.headers?.get('X-Enve-Playback-Reset-At') }
  const state: AudiobookPlaybackState = await res.json()
  if (!state?.assetId || !Number.isSafeInteger(state.revision) || !Number.isFinite(state.positionMs)) {
    throw new Error('The server returned an invalid listening position. Try again.')
  }
  return { state, reset: null }
}

async function restore(bookId: number, scope: string | null) {
  const generation = getSessionGeneration()
  const { state, reset } = await readPosition(bookId)
  if (!scope || generation !== getSessionGeneration()) return state
  const entry = queued(scope).find((row): row is Position => row.kind === 'position' && row.bookId === bookId)
  if (!entry) return state
  const { body, previousId, inFlightId } = entry
  const revision = state?.revision ?? 0
  const unchanged = body.baseRevision === revision && (!previousId || previousId === state?.operationId)
  // The last PUT may have reached the server just as the tab closed.
  const acknowledged = inFlightId && inFlightId === state?.operationId && revision === body.baseRevision + 1
  if ((!unchanged && !acknowledged) || (reset && Date.parse(reset) >= Date.parse(body.capturedAt))) {
    acknowledge(entry)
    return state
  }
  const result = await sendPosition(bookId, { ...body, baseRevision: revision })
  if (generation !== getSessionGeneration()) return state
  if (retryable(result.status)) throw new Error('Your last position is waiting to sync. Try again in a moment.')
  if (!result.ok) {
    acknowledge(entry)
    if (result.status === 409) return (await readPosition(bookId)).state
    if (result.status === 412 || result.status === 400) return state
    throw new Error('Could not restore your listening position.')
  }
  const saved: AudiobookPlaybackState = await result.json()
  if (generation === getSessionGeneration()) acknowledge(entry)
  return saved
}

export function restorePosition(bookId: number) {
  const scope = getSessionScope()
  const id = getSessionGeneration() + ':' + bookId
  let task = restoring.get(id)
  if (!task) {
    task = restore(bookId, scope).finally(() => restoring.delete(id))
    restoring.set(id, task)
  }
  return task
}

export function trackPlayer(bookId: number) {
  active.add(bookId)
  return () => active.delete(bookId)
}

export async function recoverListening() {
  const scope = getSessionScope()
  if (!scope) return
  const generation = getSessionGeneration()
  for (const entry of queued(scope)) {
    if (generation !== getSessionGeneration()) return
    try {
      if (entry.kind === 'position') {
        if (!active.has(entry.bookId)) await restorePosition(entry.bookId)
      } else {
        const res = await api('/api/v1/books/files/' + entry.fileId + '/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: entry.body,
        })
        if (!retryable(res.status) && generation === getSessionGeneration()) acknowledge(entry)
      }
    } catch {
      // Leave a failed checkpoint for the next connection.
    }
  }
}
