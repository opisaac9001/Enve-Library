import { check } from './common.mjs'

const kinds = new Set(['reading', 'listening', 'queue', 'book', 'activity', 'goals', 'clubs'])

export function liveUpdates({ perAccount = 6, total = 512, heartbeat = 15000 } = {}) {
  const accounts = new Map()
  let count = 0
  let timer
  let closed = false

  function drop(subscriber) {
    if (subscriber.dropped) return
    subscriber.dropped = true
    const group = accounts.get(subscriber.userId)
    group.delete(subscriber)
    if (!group.size) accounts.delete(subscriber.userId)
    count--
    if (!count) timer = clearInterval(timer)
    subscriber.done()
  }

  function finish(subscriber) {
    const { res } = subscriber
    if (res.writableNeedDrain) res.destroy()
    else res.end()
    drop(subscriber)
  }

  function send(subscriber, chunk) {
    let allowed = false
    try {
      allowed = subscriber.stillAuthorized() === true
    } catch {}
    // A peer that has not drained earlier frames is too slow to keep; it reconciles on reconnect.
    if (!allowed || subscriber.res.writableNeedDrain || subscriber.res.destroyed) return finish(subscriber)
    subscriber.res.write(chunk)
  }

  function beat() {
    for (const group of [...accounts.values()]) for (const subscriber of [...group]) send(subscriber, ':\n\n')
  }

  function subscribe(req, res, userId, stillAuthorized) {
    check(!closed, 503, 'Live updates are unavailable')
    check(stillAuthorized() === true, 401, 'Sign in required')
    const group = accounts.get(userId) ?? new Set()
    check(group.size < perAccount, 429, 'Too many live update streams')
    check(count < total, 503, 'Live updates are busy')
    if (req.destroyed || res.destroyed) return Promise.resolve()

    const { promise, resolve } = Promise.withResolvers()
    const subscriber = { userId, res, stillAuthorized, done: resolve, dropped: false }
    accounts.set(userId, group.add(subscriber))
    count++
    timer ??= setInterval(beat, Math.min(heartbeat, 20000)).unref()
    res.once('close', () => drop(subscriber))
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-cache, no-store',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders()
    res.write('retry: 5000\nevent: ready\ndata: {}\n\n')
    return promise
  }

  function publish(userId, kind) {
    if (!kinds.has(kind)) throw new TypeError('Unknown live update kind ' + kind)
    const group = accounts.get(userId)
    if (!group) return
    const frame = 'event: library\ndata: ' + JSON.stringify({ kind }) + '\n\n'
    for (const subscriber of [...group]) send(subscriber, frame)
  }

  function close() {
    if (closed) return
    closed = true
    for (const group of [...accounts.values()]) for (const subscriber of [...group]) finish(subscriber)
  }

  return { subscribe, publish, close }
}
