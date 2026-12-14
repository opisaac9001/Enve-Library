const ROOT = 'enve-pending'
const MAX_RECORDS = 32
const MAX_BODY = 16384
const TTL = 7 * 86400000

const routes = [
  {
    method: 'PUT',
    pattern: /^\/reading-progress$/,
    describe({ writes }) {
      if (!Array.isArray(writes) || !writes.length || writes.length > 50) return null
      const times = writes.map((write) => Date.parse(write?.editedAt))
      if (times.some((t) => !Number.isFinite(t)) || writes.some((w) => !Number.isSafeInteger(w.fileId))) return null
      const [only] = writes
      return {
        group: writes.length === 1 ? `reading:${only.fileId}:${only.kind}:${only.text ? 1 : 0}` : null,
        ts: Math.max(...times),
      }
    },
  },
  {
    method: 'PUT',
    pattern: /^\/audiobooks\/(\d{1,15})\/playback-state$/,
    describe({ operationId, baseRevision, capturedAt }, bookId) {
      const ts = Date.parse(capturedAt)
      if (typeof operationId !== 'string' || !Number.isSafeInteger(baseRevision) || !Number.isFinite(ts)) return null
      return { group: `listening:${bookId}`, ts }
    },
  },
  {
    method: 'POST',
    pattern: /^\/books\/files\/(\d{1,15})\/sessions$/,
    describe({ sessionId, endedAt }, fileId) {
      const ts = Date.parse(endedAt)
      if (typeof sessionId !== 'string' || !sessionId || !Number.isFinite(ts)) return null
      return { group: `session:${fileId}:${sessionId}`, ts }
    },
  },
]

function describe(method, path, body) {
  if (typeof path !== 'string' || typeof body !== 'string' || body.length > MAX_BODY) return null
  const route = routes.find((r) => r.method === method && r.pattern.test(path))
  if (!route) return null
  let data
  try {
    data = JSON.parse(body)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return route.describe(data, path.match(route.pattern)[1])
}

// saved/rejected are final; retry and auth keep the record for a later flush.
export function classify(response) {
  const { status } = response
  if (response.redirected || response.type === 'opaqueredirect' || !status) return 'retry'
  if (status >= 200 && status < 300) return 'saved'
  if (status === 401) return 'auth'
  if (status === 408 || status === 429 || status >= 500) return 'retry'
  return 'rejected'
}

export function pendingWrites({ storage, send, now = Date.now, scope = '' }) {
  const root = `${ROOT}:${encodeURIComponent(scope)}:`
  const inflight = new Set()
  let user = null
  let generation = 0
  let flushing = null

  const prefix = (id) => root + encodeURIComponent(id) + ':'

  function keys(start) {
    const found = []
    try {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key?.startsWith(start)) found.push(key)
      }
    } catch {}
    return found
  }

  function remove(key) {
    try {
      storage.removeItem(key)
    } catch {}
  }

  function load(key) {
    let stored
    try {
      stored = JSON.parse(storage.getItem(key))
    } catch {}
    const info =
      stored?.v === 1 && Number.isFinite(stored.at) && Math.abs(now() - stored.at) <= TTL
        ? describe(stored.method, stored.path, stored.body)
        : null
    if (!info) {
      remove(key)
      return null
    }
    return { key, method: stored.method, path: stored.path, body: stored.body, at: stored.at, ...info }
  }

  function records(id) {
    return keys(prefix(id))
      .map(load)
      .filter(Boolean)
      .sort((a, b) => a.at - b.at)
  }

  // Keeps only the newest capture per group; another tab's copy may already be gone, which is harmless.
  function due(id) {
    const list = records(id)
    const newest = new Map()
    for (const record of list) {
      if (!record.group) continue
      const best = newest.get(record.group)
      if (!best || record.ts > best.ts || (record.ts === best.ts && record.at >= best.at))
        newest.set(record.group, record)
    }
    return list.filter((record) => {
      if (!record.group || newest.get(record.group) === record) return true
      if (!inflight.has(record.key)) remove(record.key)
      return false
    })
  }

  function start(id) {
    if (id == null) return stop()
    if (user !== String(id)) {
      stop()
      user = String(id)
    }
    for (const key of keys(root)) load(key)
  }

  function stop({ discard = false } = {}) {
    flushing?.controller.abort()
    if (discard && user != null) for (const key of keys(prefix(user))) remove(key)
    user = null
    generation++
  }

  function track(path, options = {}) {
    if (user == null || !storage) return null
    const method = String(options.method ?? 'GET').toUpperCase()
    const info = describe(method, path, options.body)
    if (!info) return null
    const at = now()
    const live = records(user).filter((record) => {
      if (!info.group || record.group !== info.group || record.ts > info.ts || inflight.has(record.key)) return true
      remove(record.key)
      return false
    })
    while (live.length >= MAX_RECORDS) remove(live.shift().key)
    const key = prefix(user) + at.toString(36) + '-' + crypto.randomUUID()
    try {
      storage.setItem(key, JSON.stringify({ v: 1, method, path, body: options.body, at }))
    } catch {
      return null
    }
    inflight.add(key)
    return { key }
  }

  function settle(handle, response) {
    const result = classify(response)
    if (handle) {
      inflight.delete(handle.key)
      if (result === 'saved' || result === 'rejected') remove(handle.key)
    }
    return result
  }

  function failed(handle) {
    if (handle) inflight.delete(handle.key)
    return 'retry'
  }

  async function replay(owner, run, signal) {
    const tried = new Set()
    let stalled = null
    while (run === generation && !stalled) {
      const next = due(owner).find((record) => !tried.has(record.key) && !inflight.has(record.key))
      if (!next) break
      tried.add(next.key)
      inflight.add(next.key)
      let response
      try {
        response = await send(next.path, {
          method: next.method,
          headers: { 'Content-Type': 'application/json' },
          body: next.body,
          redirect: 'error',
          signal,
        }, owner)
      } catch {}
      inflight.delete(next.key)
      const result = response ? classify(response) : 'retry'
      if (result === 'saved' || result === 'rejected') remove(next.key)
      else stalled = result
      response?.body?.cancel?.().catch(() => {})
    }
    return { remaining: user == null ? 0 : records(user).length, stalled }
  }

  function flush() {
    if (user == null) return Promise.resolve({ remaining: 0, stalled: null })
    if (flushing?.run !== generation) {
      const current = { run: generation, controller: new AbortController() }
      current.promise = replay(user, generation, current.controller.signal).finally(() => {
        if (flushing === current) flushing = null
      })
      flushing = current
    }
    return flushing.promise
  }

  return { start, stop, track, settle, failed, flush }
}
