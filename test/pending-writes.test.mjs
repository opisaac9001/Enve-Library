import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pendingWrites, classify } from '../web/pending-writes.js'

class MemoryStorage {
  map = new Map()
  deny = false
  get length() {
    if (this.deny) throw new Error('denied')
    return this.map.size
  }
  key(i) {
    return [...this.map.keys()][i] ?? null
  }
  getItem(key) {
    if (this.deny) throw new Error('denied')
    return this.map.get(key) ?? null
  }
  setItem(key, value) {
    if (this.deny) throw new Error('denied')
    this.map.set(key, String(value))
  }
  removeItem(key) {
    if (this.deny) throw new Error('denied')
    this.map.delete(key)
  }
}

const T0 = Date.parse('2026-12-01T00:00:00Z')

function setup({ storage = new MemoryStorage(), scope = '/api/v1', respond = () => ({ status: 200 }) } = {}) {
  const clock = { now: T0 }
  const calls = []
  const queue = pendingWrites({
    storage,
    scope,
    now: () => clock.now,
    send: async (path, options, owner) => {
      calls.push({ path, ...options, owner })
      return respond(path, options)
    },
  })
  return { queue, storage, calls, clock }
}

const reading = (fileId, minute, kind = 'text') => [
  '/reading-progress',
  {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'secret' },
    keepalive: true,
    body: JSON.stringify({
      writes: [{ fileId, kind, text: { page: minute }, percentage: 1, editedAt: new Date(T0 + minute * 60000).toISOString() }],
    }),
  },
]
const listening = (bookId, minute, baseRevision = 3, operationId = crypto.randomUUID()) => [
  `/audiobooks/${bookId}/playback-state`,
  {
    method: 'PUT',
    body: JSON.stringify({
      assetId: 'a1',
      positionMs: minute * 60000,
      capturedAt: new Date(T0 + minute * 60000).toISOString(),
      operationId,
      baseRevision,
      manifestRevision: 'm1',
    }),
  },
]
const session = (fileId, sessionId = crypto.randomUUID()) => [
  `/books/files/${fileId}/sessions`,
  {
    method: 'POST',
    body: JSON.stringify({
      sessionId,
      source: 'browser',
      sessionType: 'listen',
      durationSeconds: 60,
      startedAt: new Date(T0).toISOString(),
      endedAt: new Date(T0 + 60000).toISOString(),
    }),
  },
]

test('only records recognised durable writes for a signed-in account', () => {
  const { queue, storage } = setup()
  assert.equal(queue.track(...reading(1, 1)), null)
  queue.start(7)
  const body = reading(1, 1)[1].body
  for (const [path, options] of [
    ['/reading-progress', { method: 'POST', body }],
    ['/reading-progress?x=1', { method: 'PUT', body }],
    ['/reading-progress/1', { method: 'PUT', body }],
    ['/audiobooks/abc/playback-state', listening(1, 1)[1]],
    ['/books/1/sessions', session(1)[1]],
    ['/reading-progress', { method: 'PUT', body: '{not json' }],
    ['/reading-progress', { method: 'PUT', body: JSON.stringify({ writes: [] }) }],
    ['/reading-progress', { method: 'PUT', body: new Blob([body]) }],
    ['/reading-progress', { method: 'PUT', body: body.padEnd(20000) }],
    ['/audiobooks/1/playback-state', { method: 'PUT', body: JSON.stringify({ positionMs: 1 }) }],
  ])
    assert.equal(queue.track(path, options), null, path)
  assert.equal(storage.map.size, 0)

  assert.ok(queue.track(...reading(1, 1)))
  assert.ok(queue.track(...listening(2, 1)))
  assert.ok(queue.track(...session(3)))
  assert.equal(storage.map.size, 3)
  for (const [key, value] of storage.map) {
    assert.ok(key.startsWith('enve-pending:%2Fapi%2Fv1:7:'))
    assert.deepEqual(Object.keys(JSON.parse(value)).sort(), ['at', 'body', 'method', 'path', 'v'])
    assert.ok(!value.includes('secret'))
  }
})

test('classifies statuses explicitly', () => {
  for (const status of [200, 201, 204]) assert.equal(classify({ status }), 'saved')
  for (const status of [400, 403, 404, 409, 412, 413]) assert.equal(classify({ status }), 'rejected')
  for (const status of [408, 429, 500, 502, 503, 0]) assert.equal(classify({ status }), 'retry')
  assert.equal(classify({ status: 401 }), 'auth')
  assert.equal(classify({ status: 200, redirected: true }), 'retry')
  assert.equal(classify({ status: 0, type: 'opaqueredirect' }), 'retry')
})

test('settle clears final outcomes and keeps retryable captures', () => {
  const { queue, storage } = setup()
  queue.start(7)
  const cases = [
    [{ status: 200 }, 0],
    [{ status: 409 }, 0],
    [{ status: 412 }, 0],
    [{ status: 503 }, 1],
    [{ status: 429 }, 1],
    [{ status: 401 }, 1],
  ]
  for (const [response, kept] of cases) {
    storage.map.clear()
    const handle = queue.track(...listening(1, 1))
    queue.settle(handle, response)
    assert.equal(storage.map.size, kept, String(response.status))
  }
  storage.map.clear()
  queue.failed(queue.track(...session(1)))
  assert.equal(storage.map.size, 1)
  assert.equal(queue.settle(null, { status: 500 }), 'retry')
})

test('flush replays exact bodies once and skips in-flight captures', async () => {
  const { queue, storage, calls } = setup()
  queue.start(7)
  const [path, options] = listening(4, 2, 9)
  queue.failed(queue.track(path, options))
  queue.failed(queue.track(...session(5)))
  const active = queue.track(...reading(6, 1))

  const [first, second] = [queue.flush(), queue.flush()]
  assert.equal(first, second)
  const result = await first
  assert.deepEqual(result, { remaining: 1, stalled: null })
  assert.equal(calls.length, 2)
  const replayed = calls.find((c) => c.path === path)
  assert.equal(replayed.body, options.body)
  assert.equal(replayed.method, 'PUT')
  assert.equal(replayed.redirect, 'error')
  assert.equal(JSON.parse(replayed.body).baseRevision, 9)

  queue.settle(active, { status: 200 })
  assert.equal(storage.map.size, 0)
})

test('flush stops on retryable or auth responses and keeps the rest', async () => {
  const statuses = [503]
  const { queue, storage, calls } = setup({ respond: () => ({ status: statuses.shift() ?? 200 }) })
  queue.start(7)
  queue.failed(queue.track(...session(1)))
  queue.failed(queue.track(...session(2)))
  assert.deepEqual(await queue.flush(), { remaining: 2, stalled: 'retry' })
  assert.equal(calls.length, 1)

  statuses.push(401)
  assert.deepEqual(await queue.flush(), { remaining: 2, stalled: 'auth' })
  assert.deepEqual(await queue.flush(), { remaining: 0, stalled: null })
  assert.equal(storage.map.size, 0)
})

test('network failure during replay keeps the record', async () => {
  const { queue, storage } = setup()
  const offline = pendingWrites({ storage, scope: '/api/v1', now: () => T0, send: async () => { throw new TypeError('offline') } })
  queue.start(7)
  offline.start(7)
  queue.failed(queue.track(...session(1)))
  assert.deepEqual(await offline.flush(), { remaining: 1, stalled: 'retry' })
})

test('newest unsubmitted listening capture wins without rewriting revisions', async () => {
  const { queue, storage, calls } = setup({ respond: () => ({ status: 409 }) })
  queue.start(7)
  queue.failed(queue.track(...listening(1, 1, 3)))
  queue.failed(queue.track(...listening(1, 2, 3)))
  queue.failed(queue.track(...listening(2, 1, 0)))
  assert.equal(storage.map.size, 2)

  const inflight = queue.track(...listening(1, 3, 3))
  const latest = queue.track(...listening(1, 4, 3))
  assert.equal(storage.map.size, 3, 'in-flight capture is not pruned')
  queue.failed(inflight)
  await queue.flush()
  assert.equal(calls.length, 1, 'only the other book; the newest capture is still in flight')
  queue.failed(latest)

  await queue.flush()
  const sent = calls.filter((c) => c.path === '/audiobooks/1/playback-state').map((c) => JSON.parse(c.body))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].positionMs, 4 * 60000)
  assert.equal(sent[0].baseRevision, 3)
  assert.equal(storage.map.size, 0, '409 keeps the server version and drops the stale capture')
})

test('newer reading capture supersedes older for the same file and kind', async () => {
  const { queue, storage, calls } = setup()
  queue.start(7)
  queue.failed(queue.track(...reading(1, 1)))
  queue.failed(queue.track(...reading(1, 5)))
  queue.failed(queue.track(...reading(1, 3)))
  queue.failed(queue.track(...reading(1, 2, 'narration')))
  assert.equal(storage.map.size, 3)
  await queue.flush()
  const pages = calls.map((c) => JSON.parse(c.body).writes[0]).filter((w) => w.kind === 'text').map((w) => w.text.page)
  assert.deepEqual(pages, [5])
})

test('replay never crosses accounts', async () => {
  const releases = []
  const { queue, storage, calls } = setup({
    respond: () => new Promise((resolve) => releases.push(() => resolve({ status: 200 }))),
  })
  queue.start(1)
  queue.failed(queue.track(...session(1)))
  queue.failed(queue.track(...session(2)))
  const running = queue.flush()
  await Promise.resolve()
  assert.equal(calls.length, 1)

  queue.start(2)
  queue.failed(queue.track(...session(3)))
  const second = queue.flush()
  assert.notEqual(second, running)
  assert.equal(calls[0].owner, '1')
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].owner, '2')
  for (const release of releases) release()
  await Promise.all([running, second])
  assert.deepEqual(calls.map((c) => c.path), ['/books/files/1/sessions', '/books/files/3/sessions'])
  assert.equal([...storage.map.keys()].filter((k) => k.includes(':1:')).length, 1)
})

test('expiry keeps captures, explicit sign out discards only the current account', () => {
  const { queue, storage } = setup()
  queue.start(1)
  queue.failed(queue.track(...session(1)))
  queue.stop()
  assert.equal(storage.map.size, 1)
  assert.equal(queue.track(...session(1)), null)
  queue.start(2)
  queue.failed(queue.track(...session(2)))
  queue.stop({ discard: true })
  assert.equal(storage.map.size, 1)
  assert.ok([...storage.map.keys()][0].includes(':1:'))
})

test('scopes and foreign keys are left alone', async () => {
  const storage = new MemoryStorage()
  storage.setItem('enve-theme', 'dark')
  const a = setup({ storage, scope: '/a/api/v1' })
  const b = setup({ storage, scope: '/b/api/v1' })
  a.queue.start(1)
  b.queue.start(1)
  a.queue.failed(a.queue.track(...session(1)))
  await b.queue.flush()
  assert.equal(b.calls.length, 0)
  assert.equal(storage.map.size, 2)
})

test('drops expired and malformed records and caps each account', () => {
  const { queue, storage, clock } = setup()
  queue.start(1)
  queue.failed(queue.track(...session(1)))
  storage.setItem('enve-pending:%2Fapi%2Fv1:1:bad', '{"v":1,"method":"PUT","path":"/elsewhere","body":"{}","at":0}')
  storage.setItem('enve-pending:%2Fapi%2Fv1:1:junk', 'not json')
  clock.now += 8 * 86400000
  queue.start(1)
  assert.equal(storage.map.size, 0)

  for (let i = 0; i < 40; i++) {
    clock.now += 1
    queue.failed(queue.track(...session(i + 1)))
  }
  assert.equal(storage.map.size, 32)
  const paths = [...storage.map.values()].map((v) => JSON.parse(v).path)
  assert.ok(!paths.includes('/books/files/1/sessions'))
  assert.ok(paths.includes('/books/files/40/sessions'))
})

test('denied storage degrades to untracked sends', async () => {
  const storage = new MemoryStorage()
  storage.deny = true
  const { queue } = setup({ storage })
  queue.start(1)
  assert.equal(queue.track(...session(1)), null)
  assert.deepEqual(await queue.flush(), { remaining: 0, stalled: null })

  const missing = pendingWrites({ storage: null, send: async () => ({ status: 200 }) })
  missing.start(1)
  assert.equal(missing.track(...session(1)), null)
  assert.deepEqual(await missing.flush(), { remaining: 0, stalled: null })
})

test('another tab finishing a record prevents a second replay', async () => {
  const storage = new MemoryStorage()
  let release
  const tabA = setup({ storage, respond: () => new Promise((r) => (release = () => r({ status: 200 }))) })
  const tabB = setup({ storage })
  tabA.queue.start(1)
  tabB.queue.start(1)
  tabA.queue.failed(tabA.queue.track(...session(1)))
  tabA.queue.failed(tabA.queue.track(...session(2)))
  const flushing = tabA.queue.flush()
  await Promise.resolve()
  await tabB.queue.flush()
  release()
  await flushing
  assert.equal(tabA.calls.length, 1)
  assert.equal(tabB.calls.length, 2)
  assert.equal(storage.map.size, 0)
})
