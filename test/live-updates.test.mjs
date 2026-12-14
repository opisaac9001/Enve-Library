import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer, request } from 'node:http'
import { liveUpdates } from '../lib/live-updates.mjs'

async function setup(t, options) {
  const hub = liveUpdates(options)
  const revoked = new Set()
  const closed = []
  const server = createServer(async (req, res) => {
    const user = Number(req.headers['x-user'])
    const session = req.headers['x-session']
    closed.push(once(res, 'close'))
    try {
      await hub.subscribe(req, res, user, () => {
        if (session === 'broken') throw new Error('database unavailable')
        return !revoked.has(session)
      })
    } catch (error) {
      res.writeHead(error.status ?? 500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: error.message }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    hub.close()
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  const { port } = server.address()

  async function connect(user, session = 'session-' + user) {
    const req = request({ port, host: '127.0.0.1', path: '/api/v1/live', headers: { 'x-user': user, 'x-session': session } })
    req.end()
    const [res] = await once(req, 'response')
    res.setEncoding('utf8')
    let text = ''
    const waiters = []
    res.on('data', (chunk) => {
      text += chunk
      for (const waiter of [...waiters]) waiter()
    })
    const ended = new Promise((resolve) => res.once('close', resolve))
    const until = (predicate) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timed out with ' + JSON.stringify(text))), 2000)
        const waiter = () => {
          if (!predicate(text)) return
          clearTimeout(timeout)
          waiters.splice(waiters.indexOf(waiter), 1)
          resolve(text)
        }
        waiters.push(waiter)
        waiter()
      })
    return { res, status: res.statusCode, headers: res.headers, read: () => text, until, ended, abort: () => req.destroy() }
  }
  return { hub, revoked, closed, connect }
}

const events = (text) =>
  text
    .split('\n\n')
    .filter((frame) => frame.includes('event:'))
    .map((frame) => ({
      event: frame.match(/^event: (.+)$/m)[1],
      data: JSON.parse(frame.match(/^data: (.+)$/m)[1]),
    }))

test('stream opens with event-stream headers and a ready event', async (t) => {
  const { connect } = await setup(t)
  const stream = await connect(1)
  assert.equal(stream.status, 200)
  assert.equal(stream.headers['content-type'], 'text/event-stream; charset=utf-8')
  assert.match(stream.headers['cache-control'], /no-cache/)
  assert.equal(stream.headers['x-accel-buffering'], 'no')
  assert.equal(stream.headers['access-control-allow-origin'], undefined)
  await stream.until((text) => text.includes('event: ready'))
  assert.match(stream.read(), /^retry: \d+\n/)
  assert.deepEqual(events(stream.read()), [{ event: 'ready', data: {} }])
})

test('invalidations reach only the publishing account and carry no identifiers', async (t) => {
  const { hub, connect } = await setup(t)
  const one = await connect(1)
  const otherTab = await connect(1, 'tab-two')
  const two = await connect(2)
  await Promise.all([one, otherTab, two].map((stream) => stream.until((text) => text.includes('ready'))))

  hub.publish(1, 'reading')
  hub.publish(2, 'goals')
  hub.publish(3, 'clubs')
  hub.publish(1, 'queue')
  await one.until((text) => text.includes('queue'))
  await otherTab.until((text) => text.includes('queue'))
  await two.until((text) => text.includes('goals'))

  const expected = [
    { event: 'ready', data: {} },
    { event: 'library', data: { kind: 'reading' } },
    { event: 'library', data: { kind: 'queue' } },
  ]
  assert.deepEqual(events(one.read()), expected)
  assert.deepEqual(events(otherTab.read()), expected)
  assert.deepEqual(events(two.read()), [
    { event: 'ready', data: {} },
    { event: 'library', data: { kind: 'goals' } },
  ])
  assert.throws(() => hub.publish(1, 'book:42'), TypeError)
})

test('revoked sessions are refused and dropped before the next event or heartbeat', async (t) => {
  const { hub, revoked, connect } = await setup(t, { heartbeat: 25 })
  revoked.add('gone')
  const refused = await connect(1, 'gone')
  assert.equal(refused.status, 401)

  const evented = await connect(1, 'evented')
  const beating = await connect(2, 'beating')
  const broken = await connect(3, 'healthy')
  await Promise.all([evented, beating, broken].map((stream) => stream.until((text) => text.includes('ready'))))
  await beating.until((text) => text.includes(':\n\n'))

  revoked.add('evented')
  hub.publish(1, 'listening')
  await evented.ended
  assert.ok(!evented.read().includes('listening'))

  revoked.add('beating')
  await beating.ended
  hub.publish(2, 'activity')
  assert.ok(!beating.read().includes('activity'))

  hub.publish(3, 'book')
  await broken.until((text) => text.includes('book'))
})

test('a throwing authorization check closes the stream', async (t) => {
  const hub = liveUpdates()
  t.after(() => hub.close())
  let healthy = true
  const res = fakeResponse()
  hub.subscribe(fakeRequest(), res, 1, () => {
    if (!healthy) throw new Error('database unavailable')
    return true
  })
  healthy = false
  hub.publish(1, 'reading')
  assert.ok(res.ended)
  assert.ok(!res.chunks.join('').includes('reading'))
})

test('connection limits are enforced per account and globally and freed on abort', async (t) => {
  const { connect, closed } = await setup(t, { perAccount: 2, total: 3 })
  const first = await connect(1, 'a')
  await connect(1, 'b')
  assert.equal((await connect(1, 'c')).status, 429)
  await connect(2, 'd')
  assert.equal((await connect(3, 'e')).status, 503)

  first.abort()
  await closed[0]
  const replacement = await connect(1, 'f')
  assert.equal(replacement.status, 200)
  await replacement.until((text) => text.includes('ready'))
})

test('a backpressured peer is destroyed rather than buffered', async () => {
  const hub = liveUpdates()
  const slow = fakeResponse()
  const fast = fakeResponse()
  const slowDone = hub.subscribe(fakeRequest(), slow, 1, () => true)
  hub.subscribe(fakeRequest(), fast, 1, () => true)
  slow.writableNeedDrain = true
  hub.publish(1, 'reading')
  assert.ok(slow.destroyed)
  assert.equal(slow.chunks.length, 1)
  assert.match(fast.chunks.at(-1), /"kind":"reading"/)
  await slowDone
  hub.close()
  assert.ok(fast.ended)
})

test('close ends every stream, is idempotent and refuses new subscribers', async (t) => {
  const { hub, connect } = await setup(t)
  const streams = await Promise.all([connect(1), connect(2), connect(2, 'second')])
  await Promise.all(streams.map((stream) => stream.until((text) => text.includes('ready'))))
  hub.close()
  hub.close()
  await Promise.all(streams.map((stream) => stream.ended))
  hub.publish(1, 'reading')
  assert.equal((await connect(1)).status, 503)
})

test('aborted requests are never registered', async () => {
  const hub = liveUpdates({ perAccount: 1 })
  const res = fakeResponse()
  res.destroyed = true
  await hub.subscribe(fakeRequest(), res, 1, () => true)
  assert.equal(res.chunks.length, 0)
  const live = fakeResponse()
  hub.subscribe(fakeRequest(), live, 1, () => true)
  assert.equal(live.status, 200)
  live.emit('close')
  hub.subscribe(fakeRequest(), fakeResponse(), 1, () => true)
  hub.close()
})

function fakeRequest() {
  return { destroyed: false }
}

function fakeResponse() {
  const res = new EventEmitter()
  Object.assign(res, {
    chunks: [],
    destroyed: false,
    ended: false,
    writableNeedDrain: false,
    writeHead(status, headers) {
      res.status = status
      res.headers = headers
    },
    flushHeaders() {},
    write(chunk) {
      res.chunks.push(chunk)
      return true
    },
    end() {
      res.ended = true
      queueMicrotask(() => res.emit('close'))
    },
    destroy() {
      res.destroyed = true
      queueMicrotask(() => res.emit('close'))
    },
  })
  return res
}
