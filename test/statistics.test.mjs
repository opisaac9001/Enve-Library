import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { readerState } from '../lib/reader-state.mjs'
import { goals } from '../lib/goals.mjs'
import { statistics } from '../lib/statistics.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const libraries = { 1: 7, 2: 9, 3: 7 }
const hidden = new Set([3])

function setup(t, now = '2026-03-10T12:00:00Z', genres = {}) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(now) })
  t.after(() => mock.timers.reset())
  const db = new DatabaseSync(':memory:')
  const catalog = {
    byFiles: async (_, [file]) => ({ book: { id: Math.floor(file / 10) }, file: { kind: 'EPUB', format: 'epub' } }),
    batch: async (_, ids) =>
      new Map(ids.filter((id) => libraries[id] && !hidden.has(id)).map((id) => [id, { id, libraryId: libraries[id], genres: genres[id] }])),
  }
  const events = activity(db, {
    byFiles: async (_, [file]) => [{ book: { id: Math.floor(file / 10) }, file: { kind: 'EPUB', format: 'epub' } }],
  })
  const states = readerState(db)
  const finishes = goals(db)
  const stats = statistics(db, catalog)
  let serial = 0
  const user = (id) => ({ user: id })
  return {
    stats,
    db,
    user,
    session: (id, book, startedAt, seconds, extra = {}) =>
      events.log(user(id), book * 10, {
        sessionId: 's' + ++serial,
        startedAt,
        endedAt: new Date(Date.parse(startedAt) + seconds * 1000).toISOString(),
        durationSeconds: seconds,
        sessionType: 'read',
        source: 'Enve',
        ...extra,
      }),
    finish(id, book, at) {
      mock.timers.setTime(Date.parse(at))
      finishes.status(id, book, 'read', () => states.setStatus(id, book, 'read'))
      mock.timers.setTime(Date.parse(now))
    },
    read: (id, measurement, query = '') => stats.read(user(id), measurement, new URLSearchParams(query)),
  }
}

const rejects = (promise, status) =>
  assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)

test('daily reading includes quiet days, eligible read sessions only, and isolates accounts', async (t) => {
  const { session, read } = setup(t)
  await session(1, 1, '2026-03-09T10:00:00Z', 600)
  await session(1, 1, '2026-03-09T11:00:00Z', 300, { source: ' ENVE ' })
  await session(1, 1, '2026-03-09T12:00:00Z', 900, { sessionType: 'listen' })
  await session(1, 1, '2026-03-09T13:00:00Z', 0)
  await session(1, 1, '2026-03-05T13:00:00Z', 500)
  await session(2, 1, '2026-03-10T09:00:00Z', 1200)
  const result = await read(1, 'daily-reading', 'days=3')
  assert.deepEqual(result, {
    from: '2026-03-08',
    to: '2026-03-10',
    days: [
      { date: '2026-03-08', readingSeconds: 0, eventCount: 0 },
      { date: '2026-03-09', readingSeconds: 900, eventCount: 2 },
      { date: '2026-03-10', readingSeconds: 0, eventCount: 0 },
    ],
    totalSeconds: 900,
    eventCount: 2,
    sources: [{ bucket: 'enve', readingSeconds: 900 }],
  })
  assert.deepEqual(await read(1, 'reading-heatmap', 'days=3'), result)
  assert.equal((await read(2, 'daily-reading', 'days=1')).totalSeconds, 1200)
  assert.equal((await read(3, 'daily-reading', 'days=30')).totalSeconds, 0)
  assert.equal((await read(1, 'daily-reading')).days.length, 30)
  assert.equal((await read(1, 'daily-reading', 'days=3650')).days.length, 3650)
})

test('sessions split across local midnight without double counting', async (t) => {
  const { session, read } = setup(t)
  await session(1, 1, '2026-03-09T23:30:00Z', 3600)
  const utc = await read(1, 'daily-reading', 'days=2')
  assert.deepEqual(
    utc.days.map((d) => [d.date, d.readingSeconds, d.eventCount]),
    [
      ['2026-03-09', 1800, 1],
      ['2026-03-10', 1800, 0],
    ],
  )
  const plus1 = await read(1, 'daily-reading', 'days=2&offsetMinutes=-60')
  assert.deepEqual(plus1.days.map((d) => [d.readingSeconds, d.eventCount]), [[0, 0], [3600, 1]])
  const west = await read(1, 'daily-reading', 'days=2&offsetMinutes=300')
  assert.deepEqual(west.days.map((d) => d.readingSeconds), [3600, 0])
  assert.equal(plus1.totalSeconds, 3600)

  const clipped = await read(1, 'daily-reading', 'days=1')
  assert.deepEqual([clipped.totalSeconds, clipped.eventCount], [1800, 0])

  await session(1, 1, '2026-03-08T14:30:00Z', 3600)
  const tokyo = await read(1, 'daily-reading', 'days=3&timeZone=Asia/Tokyo')
  const fixed = await read(1, 'daily-reading', 'days=3&offsetMinutes=-540')
  assert.deepEqual(tokyo.days, fixed.days)
  assert.deepEqual(tokyo.days.map((d) => d.readingSeconds), [1800, 1800, 3600])
  assert.equal(tokyo.totalSeconds, 7200)
})

test('peak hours and favorite days follow the local clock, including DST', async (t) => {
  const { session, read } = setup(t, '2026-03-09T18:00:00Z')
  await session(1, 1, '2026-03-08T06:30:00Z', 7200)
  const hours = (await read(1, 'peak-hours', 'days=3&timeZone=America/New_York')).hours
  assert.equal(hours.length, 24)
  assert.deepEqual(hours.map((h) => h.hour), [...Array(24).keys()])
  assert.deepEqual([1, 2, 3, 4].map((h) => hours[h].readingSeconds), [1800, 0, 3600, 1800])
  assert.equal(hours.reduce((sum, h) => sum + h.readingSeconds, 0), 7200)

  const days = (await read(1, 'favorite-days', 'days=7')).days
  assert.deepEqual(days.map((d) => d.dayOfWeek), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(days[0].readingSeconds, 7200)
  assert.equal(days.reduce((sum, d) => sum + d.readingSeconds, 0), 7200)
  const split = (await read(1, 'peak-hours', 'days=3&offsetMinutes=-45')).hours
  assert.deepEqual([7, 8, 9].map((h) => split[h].readingSeconds), [2700, 3600, 900])
  assert.equal(split.reduce((sum, h) => sum + h.readingSeconds, 0), 7200)
})

test('source distribution folds blank sources and long tails', async (t) => {
  const { session, read } = setup(t)
  await session(1, 1, '2026-03-09T01:00:00Z', 100, { source: 'Kobo' })
  await session(1, 1, '2026-03-09T02:00:00Z', 50, { source: 'kobo ' })
  await session(1, 1, '2026-03-09T03:00:00Z', 70, { source: '' })
  await session(2, 1, '2026-03-09T03:00:00Z', 999, { source: 'Other' })
  assert.deepEqual(await read(1, 'reading-source-distribution'), {
    totalSeconds: 220,
    slices: [
      { bucket: 'kobo', readingSeconds: 150 },
      { bucket: 'unknown', readingSeconds: 70 },
    ],
  })
  for (let i = 0; i < 22; i++) await session(1, 1, '2026-03-08T0' + (i % 10) + ':00:00Z', 1, { source: 'tail' + i })
  const { slices, totalSeconds } = await read(1, 'reading-source-distribution')
  assert.equal(slices.length, 21)
  assert.equal(slices.at(-1).bucket, 'other')
  assert.equal(slices.reduce((sum, s) => sum + s.readingSeconds, 0), totalSeconds)
})

test('library filters apply after catalog visibility and stay bounded', async (t) => {
  const { session, read } = setup(t)
  await session(1, 1, '2026-03-09T01:00:00Z', 100)
  await session(1, 2, '2026-03-09T02:00:00Z', 200)
  await session(1, 3, '2026-03-09T03:00:00Z', 400)
  assert.equal((await read(1, 'daily-reading', 'days=3')).totalSeconds, 700)
  assert.equal((await read(1, 'daily-reading', 'days=3&libraryIds=7')).totalSeconds, 100)
  assert.equal((await read(1, 'daily-reading', 'days=3&libraryIds=7&libraryIds=9')).totalSeconds, 300)
  assert.equal((await read(1, 'peak-hours', 'libraryIds=9')).hours[2].readingSeconds, 200)
  assert.equal((await read(1, 'daily-reading', 'libraryIds=8')).totalSeconds, 0)
  const many = Array.from({ length: 50 }, (_, i) => 'libraryIds=' + (i + 1)).join('&')
  assert.equal((await read(1, 'daily-reading', many)).totalSeconds, 300)
  await rejects(read(1, 'daily-reading', many + '&libraryIds=51'), 400)
})

test('completion timeline counts finish records by local calendar month', async (t) => {
  const { finish, read, stats, db } = setup(t)
  finish(1, 1, '2025-12-31T23:30:00Z')
  finish(1, 2, '2026-01-15T12:00:00Z')
  finish(1, 3, '2026-03-02T12:00:00Z')
  finish(2, 1, '2026-03-03T12:00:00Z')
  const all = await read(1, 'completion-timeline', 'days=120')
  assert.deepEqual(all.months.map((m) => m.month), ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03'])
  assert.deepEqual(all.months.map((m) => m.finishCount), [0, 1, 1, 0, 1])
  assert.equal(all.totalFinishes, 3)
  const local = await read(1, 'completion-timeline', 'days=120&offsetMinutes=-60')
  assert.deepEqual(local.months.map((m) => m.finishCount), [0, 0, 2, 0, 1])
  assert.equal((await read(1, 'completion-timeline', 'days=120&libraryIds=9')).totalFinishes, 1)
  assert.equal((await read(1, 'completion-timeline', 'days=1')).totalFinishes, 0)
  assert.equal((await read(2, 'completion-timeline', 'days=30')).totalFinishes, 1)
  db.exec('DROP TABLE book_finishes')
  assert.equal((await stats.read({ user: 1 }, 'completion-timeline', new URLSearchParams('days=31'))).totalFinishes, 0)
})

test('inputs are validated', async (t) => {
  const { read } = setup(t)
  await rejects(read(1, 'unknown'), 404)
  for (const query of [
    'days=0',
    'days=3651',
    'days=abc',
    'days=1.5',
    'days=-1',
    'libraryIds=x',
    'libraryIds=0',
    'libraryIds=1.5',
    'offsetMinutes=841',
    'offsetMinutes=-841',
    'offsetMinutes=1.5',
    'timeZone=Mars/Base',
    'timeZone=UTC&offsetMinutes=0',
    'timeZone=' + 'a'.repeat(65),
  ])
    await rejects(read(1, 'daily-reading', query), 400)
  assert.equal((await read(1, 'daily-reading', 'timeZone=UTC')).days.length, 30)
  assert.equal((await read(1, 'daily-reading', 'offsetMinutes=-840')).days.length, 30)
})

test('activity comparisons split actual reading and listening seconds across local dates and both periods', async t => {
  const { session, stats, user } = setup(t, undefined, { 1: ['Drama', ' Mystery ', 'drama'], 3: ['Private'] })
  const query = new URLSearchParams('days=3&timeZone=America/Los_Angeles')
  await session(1, 1, '2026-03-08T07:58:00Z', 300)
  await session(1, 1, '2026-03-08T09:30:00Z', 7200, { sessionType: 'listen' })
  await session(1, 1, '2026-03-09T06:59:00Z', 180)
  await session(1, 2, '2026-03-05T07:50:00Z', 900, { sessionType: 'listen' })
  await session(1, 3, '2026-03-08T09:30:00Z', 500)
  await session(2, 1, '2026-03-08T10:30:00Z', 700)
  const result = await stats.overview(user(1), query, true)
  assert.deepEqual(result.current, { from: '2026-03-08', to: '2026-03-10', readingSeconds: 360, listeningSeconds: 7200, activeDays: 2 })
  assert.deepEqual(result.previous, { from: '2026-03-05', to: '2026-03-07', readingSeconds: 120, listeningSeconds: 300, activeDays: 2 })
  assert.deepEqual(result.days, [
    { date: '2026-03-08', readingSeconds: 240, listeningSeconds: 7200 },
    { date: '2026-03-09', readingSeconds: 120, listeningSeconds: 0 },
    { date: '2026-03-10', readingSeconds: 0, listeningSeconds: 0 },
  ])
  assert.equal(result.hours.length, 24)
  assert.deepEqual(result.hours.map(h => h.listeningSeconds).slice(0, 5), [0, 1800, 0, 3600, 1800])
  assert.equal(result.hours[0].readingSeconds, 300)
  assert.equal(result.hours[23].readingSeconds, 60)
  assert.deepEqual(result.genres.map(row => row.kind), ['genre', 'genre', 'unclassified'])
  assert.deepEqual(result.genres[1], { label: 'Mystery', kind: 'genre', current: { readingSeconds: 180, listeningSeconds: 3600 },
    previous: { readingSeconds: 60, listeningSeconds: 0 } })
  assert.equal(result.genres[2].previous.listeningSeconds, 300)
  const shelf = await stats.overview(user(1), query)
  assert.deepEqual(shelf.days, result.days)
  assert.equal(shelf.readingSessions, 1)
  assert.equal(shelf.listeningSessions, 1)
  query.append('libraryIds', 9)
  const scoped = await stats.overview(user(1), query, true)
  assert.equal(scoped.current.activeDays, 0)
  assert.equal(scoped.genres.length, 1)
  assert.equal(scoped.previous.listeningSeconds, 300)
})

test('the comparison keeps both sides of a repeated hour and uses current permissions for both windows', async t => {
  const { session, stats, user } = setup(t, '2026-11-01T17:00:00Z', { 1: ['Nature'] })
  const query = new URLSearchParams('days=1&timeZone=America/New_York')
  await session(1, 1, '2026-11-01T05:30:00Z', 3600)
  await session(1, 1, '2026-11-01T03:30:00Z', 7200, { sessionType: 'listen' })
  const report = await stats.overview(user(1), query, true)
  assert.deepEqual(report.days, [{ date: '2026-11-01', readingSeconds: 3600, listeningSeconds: 5400 }])
  assert.equal(report.previous.listeningSeconds, 1800)
  assert.deepEqual(report.hours[1], { hour: 1, readingSeconds: 3600, listeningSeconds: 1800 })
  assert.equal(report.hours[0].listeningSeconds, 3600)
  hidden.add(1)
  try {
    const revoked = await stats.overview(user(1), query, true)
    assert.equal(revoked.current.activeDays + revoked.previous.activeDays, 0)
    assert.deepEqual(revoked.genres, [])
    assert.equal((await stats.overview(user(1), query)).readingSeconds, 0)
  } finally {
    hidden.delete(1)
  }
})

test('genre totals reconcile after rounding, long tails and a change of favorites', async t => {
  const genres = Array.from({ length: 17 }, (_, i) => 'Genre ' + i)
  const { session, stats, user } = setup(t, undefined, { 1: genres, 2: ['Travel', 'TRAVEL'] })
  await session(1, 1, '2026-03-09T01:00:00Z', 100)
  await session(1, 1, '2026-03-09T02:00:00Z', 19, { sessionType: 'listen' })
  await session(1, 2, '2026-03-08T01:00:00Z', 777)
  const data = await stats.overview(user(1), new URLSearchParams('days=2'), true)
  assert.equal(data.genres.length, 13)
  assert.equal(data.genres.at(-1).kind, 'other')
  assert.equal(data.genres[0].previous.readingSeconds, 777)
  assert.equal(data.genres[0].current.readingSeconds, 0)
  for (const period of ['current', 'previous']) {
    for (const field of ['readingSeconds', 'listeningSeconds']) {
      assert.ok(data.genres.every(g => Number.isInteger(g[period][field])))
      assert.equal(data.genres.reduce((n, g) => n + g[period][field], 0), data[period][field])
    }
  }
})

test('comparison rejects unbounded or ambiguous filters and asks for a shorter range before catalog expansion', async t => {
  const { session, stats, user } = setup(t)
  const get = query => stats.overview(user(1), new URLSearchParams(query), true)
  for (const query of ['days=0', 'days=366', 'days=7&days=30', 'timeZone=Unknown', 'offsetMinutes=1&timeZone=UTC', 'user=2'])
    await rejects(get(query), 400)
  assert.equal((await get('days=365')).days.length, 365)
  for (let i = 1; i <= 501; i++) await session(1, i, '2026-03-08T01:00:00Z', 30)
  await rejects(get('days=7'), 422)
})

test('a skipped local midnight attributes each active span to its calendar date and ignores the pause', async t => {
  const { db, session, stats, user } = setup(t, '2026-09-06T18:00:00Z', { 1: ['Science'] })
  await session(1, 1, '2026-09-06T03:58:00Z', 240)
  const add = db.prepare('INSERT INTO activity_spans SELECT id,?,? FROM activity')
  add.run('2026-09-06T03:58:00.000Z', 60)
  add.run('2026-09-06T04:01:00.000Z', 60)
  const query = new URLSearchParams('days=1&timeZone=America/Santiago')
  const report = await stats.overview(user(1), query, true)
  assert.equal(report.current.from, '2026-09-06')
  assert.equal(report.previous.to, '2026-09-05')
  assert.equal(report.current.readingSeconds, 60)
  assert.equal(report.previous.readingSeconds, 60)
  assert.equal(report.genres[0].current.readingSeconds, 60)
  assert.equal(report.genres[0].previous.readingSeconds, 60)
  assert.equal((await stats.overview(user(1), query)).readingSessions, 0)
})

test('finishes without sessions use the local month and count rereads only for accessible books', async t => {
  const { db, stats, user } = setup(t)
  const add = db.prepare('INSERT INTO book_finishes(user, book, finishedAt) VALUES(?, ?, ?)')
  add.run(1, 1, '2026-01-01T07:59:59.000Z')
  add.run(1, 1, '2026-01-01T08:00:00.000Z')
  add.run(1, 1, '2026-03-01T07:59:59.000Z')
  add.run(1, 2, '2026-03-01T08:00:00.000Z')
  add.run(1, 3, '2026-03-01T08:00:00.000Z')
  add.run(2, 1, '2026-03-01T08:00:00.000Z')
  const query = new URLSearchParams('days=69&timeZone=America/Los_Angeles')
  const report = await stats.overview(user(1), query, true)
  assert.equal(report.current.from, '2026-01-01')
  assert.equal(report.current.activeDays, 0)
  assert.equal(report.totalFinishes, 3)
  assert.deepEqual(report.months, ['01', '02', '03'].map(month => ({ month: '2026-' + month, finishCount: 1 })))
  query.append('libraryIds', '7')
  const filtered = await stats.overview(user(1), query, true)
  assert.equal(filtered.totalFinishes, 2)
  assert.deepEqual(filtered.months.map(m => m.finishCount), [1, 1, 0])
  assert.deepEqual(filtered.genres, [])
})

test('local hours reconcile with the calendar across half-hour daylight saving changes', async t => {
  const { session, stats, user } = setup(t, '2026-10-05T00:00:00Z')
  await session(1, 1, '2026-10-03T15:15:00Z', 3600, { sessionType: 'listen' })
  const query = new URLSearchParams('days=2&timeZone=Australia/Lord_Howe')
  const report = await stats.overview(user(1), query, true)
  assert.deepEqual(report.hours.slice(1, 4).map(h => h.listeningSeconds), [900, 1800, 900])
  assert.equal(report.hours.reduce((sum, h) => sum + h.listeningSeconds, 0), report.current.listeningSeconds)
  assert.equal(report.days[0].listeningSeconds, 3600)
})
