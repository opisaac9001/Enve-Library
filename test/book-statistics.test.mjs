import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { audio } from '../lib/audio.mjs'
import { goals } from '../lib/goals.mjs'
import { reading } from '../lib/reading.mjs'
import { readerState } from '../lib/reader-state.mjs'
import { bookStatistics } from '../lib/book-statistics.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const day = 86400

function setup(t, { now = '2026-03-10T12:00:00Z', seed } = {}) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(now) })
  t.after(() => mock.timers.reset())
  const db = new DatabaseSync(':memory:')
  const shelf = new Map()
  const edition = (fileId) => ({
    book: { id: Math.floor(fileId / 10) },
    file: { id: fileId, kind: 'EPUB', format: 'epub', version: 'v' + fileId },
  })
  const files = { byFiles: async (_, ids) => ids.map(edition) }
  const catalog = {
    batch: async (_, ids) => {
      assert.ok(ids.length <= 50)
      return new Map(ids.filter((id) => shelf.has(id)).map((id) => [id, { id, ...shelf.get(id) }]))
    },
  }
  const states = readerState(db)
  seed?.(states)
  const finishes = goals(db)
  const events = activity(db, files)
  const player = audio(db)
  const positions = reading(db, files, player)
  const stats = bookStatistics(db, catalog)
  const user = (id) => ({ user: id })
  let serial = 0
  return {
    db,
    shelf,
    at(time) {
      mock.timers.setTime(Date.parse(time))
    },
    session: (id, book, startedAt, seconds, extra = {}) =>
      events.log(user(id), book * 10, {
        sessionId: 's' + ++serial,
        startedAt,
        endedAt: new Date(Date.parse(startedAt) + seconds * 1000).toISOString(),
        durationSeconds: seconds,
        sessionType: 'read',
        source: 'ios',
        ...extra,
      }),
    position: (id, book, percentage, editedAt) =>
      positions.save(user(id), [{ fileId: book * 10, kind: 'text', percentage, editedAt }]),
    listen(id, book, positionMs, capturedAt) {
      const media = {
        revision: 'r',
        totalDurationMs: 1000,
        assets: [{ assetId: 'a', fileId: book * 10 + 1, startMs: 0, durationMs: 1000 }],
      }
      const target = { id: book, files: [{ id: book * 10 + 1, version: 'a' + book }] }
      const baseRevision = player.read(id, target)?.revision ?? 0
      player.save(id, target, media, {
        operationId: crypto.randomUUID(),
        assetId: 'a',
        positionMs,
        manifestRevision: 'r',
        baseRevision,
        capturedAt,
      })
    },
    status(id, book, next, time) {
      const back = Date.now()
      mock.timers.setTime(Date.parse(time))
      finishes.status(id, book, next, () => states.setStatus(id, book, next))
      mock.timers.setTime(back)
    },
    read: (id, measurement, query = '') => stats.read(user(id), measurement, new URLSearchParams(query)),
  }
}

const rejects = (promise, status) =>
  assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)

const emptyHistogram = [0, 1, 7, 14, 30, 60, 90, 180, 365].map((minDays, i, all) => ({
  minDays,
  maxDays: all[i + 1] ?? null,
  count: 0,
}))

test('every measurement is empty for a new account', async (t) => {
  const { read, session } = setup(t)
  await session(2, 1, '2026-03-09T10:00:00Z', 600, { endProgress: 40 })
  assert.deepEqual(await read(1, 'summary'), {
    trackedBooks: 0,
    startedBooks: 0,
    inProgressBooks: 0,
    completedBooks: 0,
    meanProgressPercent: null,
  })
  const zero = { started: 0, reached25: 0, reached50: 0, reached75: 0, completed: 0 }
  assert.deepEqual(await read(1, 'progress-funnel', 'days=7&comparePrevious=true'), {
    from: '2026-03-04',
    to: '2026-03-10',
    ...zero,
    previous: { from: '2026-02-25', to: '2026-03-03', ...zero },
  })
  assert.deepEqual(await read(1, 'completion-latency'), {
    from: '2026-02-09',
    to: '2026-03-10',
    finishEvents: 0,
    matchedFinishes: 0,
    unmatchedFinishes: 0,
    medianSeconds: null,
    p90Seconds: null,
    histogram: emptyHistogram,
  })
  assert.deepEqual(await read(1, 'genre-reading-time'), {
    from: '2026-02-09',
    to: '2026-03-10',
    totalSeconds: 0,
    genres: [],
  })
})

test('summary classifies tracked, started, in-progress and completed books per account', async (t) => {
  const { read, session, position, listen, status, shelf } = setup(t)
  await position(1, 1, 30, '2026-03-01T10:00:00Z')
  status(1, 2, 'read', '2026-02-01T10:00:00Z')
  status(1, 3, 'want_to_read', '2026-02-02T10:00:00Z')
  await session(1, 4, '2026-03-02T10:00:00Z', 600, { sessionType: 'listen' })
  await position(1, 5, 100, '2026-03-03T10:00:00Z')
  status(1, 6, 'read', '2026-01-01T10:00:00Z')
  status(1, 6, 'rereading', '2026-03-01T10:00:00Z')
  await position(1, 6, 20, '2026-03-04T10:00:00Z')
  await position(1, 7, 45, '2026-03-04T10:00:00Z')
  status(1, 7, 'abandoned', '2026-03-05T10:00:00Z')
  listen(1, 8, 500, '2026-03-05T10:00:00Z')
  await position(2, 9, 90, '2026-03-05T10:00:00Z')

  assert.deepEqual(await read(1, 'summary'), {
    trackedBooks: 8,
    startedBooks: 7,
    inProgressBooks: 4,
    completedBooks: 3,
    meanProgressPercent: Math.round(((30 + 100 + 0 + 100 + 20 + 45 + 50) / 7) * 10) / 10,
  })
  assert.deepEqual(await read(2, 'summary'), {
    trackedBooks: 1,
    startedBooks: 1,
    inProgressBooks: 1,
    completedBooks: 0,
    meanProgressPercent: 90,
  })

  for (const id of [1, 2, 3, 5, 6]) shelf.set(id, { libraryId: 7 })
  shelf.set(4, { libraryId: 9 })
  assert.deepEqual(await read(1, 'summary', 'libraryIds=7'), {
    trackedBooks: 5,
    startedBooks: 4,
    inProgressBooks: 2,
    completedBooks: 3,
    meanProgressPercent: 62.5,
  })
  shelf.delete(6)
  assert.equal((await read(1, 'summary', 'libraryIds=7&libraryIds=9')).trackedBooks, 5)
  assert.equal((await read(1, 'summary', 'libraryIds=8')).trackedBooks, 0)
})

test('progress funnel follows reads that start inside the window and compares the previous window', async (t) => {
  const { read, session, position, status } = setup(t)
  await session(1, 1, '2026-03-05T10:00:00Z', 600, { endProgress: 30 })
  await session(1, 1, '2026-03-06T10:00:00Z', 600, { endProgress: 60 })
  status(1, 1, 'read', '2026-03-07T10:00:00Z')
  await session(1, 2, '2026-02-20T10:00:00Z', 600, { endProgress: 10 })
  await session(1, 2, '2026-03-06T10:00:00Z', 600, { endProgress: 80 })
  await session(1, 3, '2026-03-08T10:00:00Z', 600, { endProgress: 26 })
  await position(1, 4, 75, '2026-03-09T10:00:00Z')
  await session(1, 5, '2026-03-01T10:00:00Z', 600, { endProgress: 50 })
  await session(1, 5, '2026-03-05T10:00:00Z', 600, { endProgress: 100, progressDelta: 50 })
  await session(1, 6, '2026-02-26T10:00:00Z', 300)
  await session(2, 7, '2026-03-06T10:00:00Z', 600, { endProgress: 90 })

  const result = await read(1, 'progress-funnel', 'days=7&comparePrevious=true')
  assert.deepEqual(result, {
    from: '2026-03-04',
    to: '2026-03-10',
    started: 3,
    reached25: 3,
    reached50: 2,
    reached75: 2,
    completed: 1,
    previous: {
      from: '2026-02-25',
      to: '2026-03-03',
      started: 2,
      reached25: 1,
      reached50: 1,
      reached75: 0,
      completed: 0,
    },
  })
  assert.equal((await read(1, 'progress-funnel', 'days=7')).previous, undefined)
  assert.equal((await read(1, 'progress-funnel', 'days=7&comparePrevious=false')).previous, undefined)

  const tokyo = await read(1, 'progress-funnel', 'days=1&timeZone=Asia/Tokyo')
  assert.deepEqual([tokyo.from, tokyo.started, tokyo.reached75], ['2026-03-10', 0, 0])
  const west = await read(1, 'progress-funnel', 'days=2&offsetMinutes=480')
  assert.deepEqual([west.from, west.started, west.reached75], ['2026-03-09', 1, 1])
  assert.equal((await read(2, 'progress-funnel', 'days=7')).reached75, 1)
})

test('a reread opens a new funnel entry after the previous finish', async (t) => {
  const { read, session, status } = setup(t)
  await session(1, 1, '2026-01-01T10:00:00Z', 600, { endProgress: 90 })
  status(1, 1, 'read', '2026-01-02T10:00:00Z')
  await session(1, 1, '2026-03-08T10:00:00Z', 600, { endProgress: 100 })
  assert.equal((await read(1, 'progress-funnel', 'days=7')).started, 0)
  await session(1, 1, '2026-03-09T10:00:00Z', 600, { endProgress: 30 })
  assert.deepEqual(await read(1, 'progress-funnel', 'days=7'), {
    from: '2026-03-04',
    to: '2026-03-10',
    started: 1,
    reached25: 1,
    reached50: 0,
    reached75: 0,
    completed: 0,
  })
})

test('completion latency measures matched finishes and counts backfilled finishes separately', async (t) => {
  const { read, session, status, shelf } = setup(t, {
    seed(states) {
      mock.timers.setTime(Date.parse('2025-06-01T00:00:00Z'))
      states.setStatus(1, 9, 'read')
      mock.timers.setTime(Date.parse('2026-03-10T12:00:00Z'))
    },
  })
  await session(1, 1, '2026-03-01T10:00:00Z', 600, { endProgress: 20 })
  await session(1, 1, '2026-03-02T10:00:00Z', 600, { endProgress: 90 })
  status(1, 1, 'read', '2026-03-04T10:00:00Z')
  await session(1, 2, '2026-01-01T10:00:00Z', 600, { endProgress: 50 })
  status(1, 2, 'read', '2026-01-10T10:00:00Z')
  status(1, 2, 'rereading', '2026-02-20T09:00:00Z')
  await session(1, 2, '2026-02-20T10:00:00Z', 600, { endProgress: 40 })
  status(1, 2, 'read', '2026-03-07T10:00:00Z')
  status(1, 3, 'read', '2026-03-05T10:00:00Z')
  await session(1, 4, '2026-03-09T11:00:00Z', 3600, { endProgress: 100, progressDelta: 100 })
  status(1, 4, 'read', '2026-03-09T12:30:00Z')
  await session(2, 1, '2026-03-01T10:00:00Z', 600)
  status(2, 1, 'read', '2026-03-08T10:00:00Z')

  const result = await read(1, 'completion-latency', 'days=30')
  assert.deepEqual(
    { ...result, histogram: undefined },
    {
      from: '2026-02-09',
      to: '2026-03-10',
      finishEvents: 4,
      matchedFinishes: 3,
      unmatchedFinishes: 1,
      medianSeconds: 259200,
      p90Seconds: 15 * day,
      histogram: undefined,
    },
  )
  assert.deepEqual(
    result.histogram.map((bucket) => bucket.count),
    [1, 1, 0, 1, 0, 0, 0, 0, 0],
  )

  const backfilled = await read(1, 'completion-latency', 'days=3650')
  assert.deepEqual(
    [backfilled.finishEvents, backfilled.matchedFinishes, backfilled.unmatchedFinishes],
    [6, 4, 2],
  )
  assert.deepEqual(
    backfilled.histogram.map((bucket) => bucket.count),
    [1, 1, 1, 1, 0, 0, 0, 0, 0],
  )

  const other = await read(2, 'completion-latency', 'days=30')
  assert.deepEqual([other.finishEvents, other.medianSeconds], [1, 7 * day])

  shelf.set(1, { libraryId: 7 })
  shelf.set(2, { libraryId: 9 })
  shelf.set(3, { libraryId: 7 })
  const scoped = await read(1, 'completion-latency', 'days=30&libraryIds=7')
  assert.deepEqual([scoped.finishEvents, scoped.matchedFinishes, scoped.medianSeconds], [2, 1, 259200])
  shelf.delete(1)
  const revoked = await read(1, 'completion-latency', 'days=30&libraryIds=7&libraryIds=9')
  assert.deepEqual([revoked.finishEvents, revoked.matchedFinishes], [2, 1])
})

test('unread removes a mistaken finish from latency', async (t) => {
  const { read, session, status } = setup(t)
  await session(1, 1, '2026-03-01T10:00:00Z', 600, { endProgress: 20 })
  status(1, 1, 'read', '2026-03-02T10:00:00Z')
  assert.equal((await read(1, 'completion-latency', 'days=30')).finishEvents, 1)
  status(1, 1, 'unread', '2026-03-03T10:00:00Z')
  assert.equal((await read(1, 'completion-latency', 'days=30')).finishEvents, 0)
})

test('genre reading time splits active reading across visible catalog genres', async (t) => {
  const { read, session, shelf } = setup(t)
  shelf.set(1, { libraryId: 7, genres: ['Fantasy', 'Adventure'] })
  shelf.set(2, { libraryId: 7, genres: [' fantasy ', 'FANTASY'] })
  shelf.set(3, { libraryId: 9, genres: [] })
  await session(1, 1, '2026-03-09T10:00:00Z', 1000)
  await session(1, 2, '2026-03-09T11:00:00Z', 300)
  await session(1, 3, '2026-03-09T12:00:00Z', 200)
  await session(1, 4, '2026-03-09T13:00:00Z', 900)
  await session(1, 1, '2026-03-09T14:00:00Z', 5000, { sessionType: 'listen' })
  await session(1, 2, '2026-03-09T23:30:00Z', 3600)
  await session(2, 1, '2026-03-09T10:00:00Z', 7777)

  assert.deepEqual(await read(1, 'genre-reading-time', 'days=1'), {
    from: '2026-03-10',
    to: '2026-03-10',
    totalSeconds: 1800,
    genres: [{ genre: 'fantasy', readingSeconds: 1800, bookCount: 1 }],
  })
  assert.equal((await read(1, 'genre-reading-time', 'days=1&offsetMinutes=-60')).totalSeconds, 3600)
  assert.deepEqual(await read(1, 'genre-reading-time', 'days=2'), {
    from: '2026-03-09',
    to: '2026-03-10',
    totalSeconds: 5100,
    genres: [
      { genre: 'fantasy', readingSeconds: 4400, bookCount: 2 },
      { genre: 'adventure', readingSeconds: 500, bookCount: 1 },
      { genre: 'unknown', readingSeconds: 200, bookCount: 1 },
    ],
  })
  assert.deepEqual((await read(1, 'genre-reading-time', 'days=2&libraryIds=9')).genres, [
    { genre: 'unknown', readingSeconds: 200, bookCount: 1 },
  ])
  assert.equal((await read(2, 'genre-reading-time', 'days=2')).totalSeconds, 7777)
  shelf.delete(1)
  assert.equal((await read(1, 'genre-reading-time', 'days=2')).totalSeconds, 4100)
  assert.equal((await read(2, 'genre-reading-time', 'days=2')).totalSeconds, 0)
})

test('genre reading time folds long tails', async (t) => {
  const { read, session, shelf } = setup(t)
  for (let book = 1; book <= 22; book++) {
    shelf.set(book, { libraryId: 7, genres: ['g' + String(book).padStart(2, '0')] })
    await session(1, book, '2026-03-09T10:00:00Z', 100 + book)
  }
  const { genres, totalSeconds } = await read(1, 'genre-reading-time', 'days=2')
  assert.equal(genres.length, 21)
  assert.deepEqual(genres.at(-1), { genre: 'other', readingSeconds: 203, bookCount: 2 })
  assert.equal(genres.reduce((sum, item) => sum + item.readingSeconds, 0), totalSeconds)
})

test('catalog lookups stay bounded', async (t) => {
  const { read, position, shelf } = setup(t)
  for (let book = 1; book <= 501; book++) {
    shelf.set(book, { libraryId: 7 })
    await position(1, book, 10, '2026-03-09T10:00:00Z')
  }
  await rejects(read(1, 'summary', 'libraryIds=7'), 400)
  await rejects(read(1, 'progress-funnel', 'libraryIds=7'), 400)
  assert.equal((await read(1, 'summary')).startedBooks, 501)
  assert.equal((await read(1, 'progress-funnel')).started, 501)
})

test('inputs are validated', async (t) => {
  const { read } = setup(t)
  await rejects(read(1, 'unknown'), 404)
  await rejects(read(1, 'daily-reading'), 404)
  const many = Array.from({ length: 51 }, (_, i) => 'libraryIds=' + (i + 1)).join('&')
  for (const measurement of ['summary', 'progress-funnel', 'completion-latency', 'genre-reading-time'])
    for (const query of [
      'days=0',
      'days=3651',
      'days=1.5',
      'libraryIds=0',
      'libraryIds=x',
      many,
      'offsetMinutes=841',
      'timeZone=Mars/Base',
      'timeZone=UTC&offsetMinutes=0',
      'comparePrevious=yes',
      'comparePrevious=1',
    ])
      await rejects(read(1, measurement, query), 400)
  assert.equal((await read(1, 'progress-funnel', 'days=3650&timeZone=UTC')).from, '2016-03-13')
})
