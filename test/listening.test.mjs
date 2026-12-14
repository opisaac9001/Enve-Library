import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { listeningHistory } from '../lib/listening.mjs'

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const visible = new Set([1, 2, 3])
  const catalog = {
    batch: async ({ user }, ids) => {
      assert.ok(ids.length <= 50)
      return new Map(ids.filter(id => visible.has(id)).map(id => [id, {
        id, title: ['Wind', 'Tide', '=HYPERLINK("X")'][id - 1], libraryId: id + 5,
        authors: [id === 2 ? 'José' : 'A. Reader'], owner: user, privateField: 'unused',
      }]))
    },
  }
  const events = activity(db, catalog)
  const history = listeningHistory(db, catalog)
  let serial = 0
  function save(book, start, durationSeconds, source = 'ios', extra = {}, user = 1) {
    const startedAt = new Date(start).toISOString()
    const endedAt = new Date(Date.parse(start) + durationSeconds * 1000).toISOString()
    events.record({ user }, { id: book }, { id: book * 10, kind: 'AUDIOBOOK', format: 'm4b' }, {
      startedAt, endedAt, source, durationSeconds, sessionId: 'session-' + ++serial, ...extra,
    })
  }
  const read = (query = '', res) => history({ user: 1 }, new URLSearchParams(query), res, Date.parse('2026-11-04T12:00:00Z') / 1000)
  return { read, save, visible, db }
}

test('listening clips to local days, counts separate sessions, and never returns another reader’s time', async t => {
  const { read, save } = setup(t)
  save(1, '2026-11-01T23:30Z', 3600, ' IOS ', { endProgress: 10 })
  save(1, '2026-11-02T00:15Z', 900, 'ios')
  save(2, '2026-11-03T23:30Z', 3600, 'android')
  save(1, '2026-11-02T09:00Z', 1800, 'browser', { sessionType: 'read' })
  save(2, '2026-11-02T10:00Z', 2000, 'browser', {}, 2)
  save(1, '2026-11-03T09:00Z', 0)
  const result = await read('endDate=2026-11-03&days=2&sort=oldest')
  assert.equal(result.total, 3)
  assert.equal(result.totalSeconds, 4500)
  assert.equal(result.activeDays, 2)
  assert.equal(result.longestStreak, 2)
  assert.equal(result.bookCount, 2)
  assert.deepEqual(result.items.map(item => item.seconds), [1800, 900, 1800])
  assert.equal(result.items[0].durationSeconds, 3600)
  assert.equal(result.items[0].endProgress, 10)
  assert.deepEqual(result.books.map(item => [item.title, item.sessionCount, item.seconds]), [['Wind', 2, 2700], ['Tide', 1, 1800]])
  assert.deepEqual(result.availableSources, ['android', 'ios'])
  assert.deepEqual(result.days.map(item => item.seconds), [2700, 1800])
  assert.deepEqual(result.weekdays.map(item => item.seconds), [0, 2700, 1800, 0, 0, 0, 0])
  for (const key of ['days', 'hours', 'weekdays', 'sources', 'books'])
    assert.equal(result[key].reduce((n, item) => n + item.seconds, 0), 4500)
  assert.doesNotMatch(JSON.stringify(result), /unused|session-/)
})

test('repeated and skipped local hours preserve elapsed time through daylight saving', async t => {
  const { read, save } = setup(t)
  save(1, '2026-03-08T09:30Z', 7200)
  save(1, '2026-11-01T07:30Z', 10800)
  const spring = await read('days=1&endDate=2026-03-08&timeZone=America/Los_Angeles')
  const fall = await read('days=1&endDate=2026-11-01&timeZone=America/Los_Angeles')
  assert.deepEqual(spring.hours.slice(0, 5).map(h => h.seconds), [0, 1800, 0, 3600, 1800])
  assert.deepEqual(fall.hours.slice(0, 4).map(h => h.seconds), [1800, 7200, 1800, 0])
  assert.equal(fall.weekdays[0].seconds, 10800)
  const nepal = await read('days=1&endDate=2026-11-01&offsetMinutes=-345')
  assert.deepEqual(nepal.hours.slice(13, 17).map(h => h.seconds), [2700, 3600, 3600, 900])
})

test('a skipped midnight starts at the first local hour and a repeated midnight includes both hours', async t => {
  const { read, save } = setup(t)
  save(1, '2018-11-04T02:30Z', 3600)
  save(1, '2025-11-02T04:00Z', 7200)
  const brazil = await read('days=1&endDate=2018-11-04&timeZone=America/Sao_Paulo')
  assert.equal(brazil.totalSeconds, 1800)
  assert.equal(brazil.hours[1].seconds, 1800)
  const cuba = await read('days=1&endDate=2025-11-02&timeZone=America/Havana')
  assert.equal(cuba.totalSeconds, 7200)
  assert.equal(cuba.hours[0].seconds, 7200)
})

test('filtering precedes paging, ranking, totals and export, including after a permission change', async t => {
  const { read, save, visible } = setup(t)
  save(1, '2026-11-01T12:00Z', 3600)
  save(2, '2026-11-02T12:00Z', 1200, 'android')
  save(2, '2026-11-02T12:00Z', 3500, 'browser')
  save(2, '2026-11-03T12:00Z', 500, 'android')
  const filter = 'libraryIds=7&search=Jose%CC%81&source=ANDROID&pageSize=1&sort=longest'
  const result = await read(filter)
  assert.equal(result.total, 2)
  assert.equal(result.totalSeconds, 1700)
  assert.equal(result.items[0].seconds, 1200)
  assert.deepEqual(result.availableSources, ['android', 'browser'])
  assert.equal((await read(filter + '&page=2')).items[0].seconds, 500)
  assert.equal((await read('search=WIN')).total, 1)
  assert.equal((await read('libraryIds=6&libraryIds=7')).total, 4)
  const response = { setHeader() {}, end(content) { this.content = content } }
  await read(filter + '&format=json', response)
  assert.equal(JSON.parse(response.content).length, 2)
  visible.delete(2)
  assert.deepEqual((await read(filter)).availableSources, [])
  await read(filter + '&format=json', response)
  assert.deepEqual(JSON.parse(response.content), [])
  assert.equal((await read()).totalSeconds, 3600)
})

test('listening exports escape spreadsheet expressions and reject oversized results', async t => {
  const { read, save, db } = setup(t)
  save(3, '2026-11-03T07:00Z', 1800, '+formula')
  const response = { setHeader() {}, end(content) { this.content = content } }
  await read('format=csv', response)
  assert.ok(response.content.includes('"\'=HYPERLINK(""X"")"'))
  assert.ok(response.content.includes('"\'+formula"'))
  db.exec(`INSERT INTO activity(user,book,session,started,seconds,data)
    WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000)
    SELECT user,book,'bulk-'||x,started,seconds,data FROM n,activity WHERE id=1`)
  await assert.rejects(read('format=json', response), { status: 413 })
})

test('history rejects invalid intervals, filters, paging and unsupported export options', async t => {
  const { read } = setup(t)
  for (const query of ['endDate=2026-02-29', 'endDate=2026-11-05', 'days=0', 'page=0', 'pageSize=101', 'page=1&page=2',
    'sort=random', 'format=csv', 'user=1', 'timeZone=UTC&offsetMinutes=0', 'libraryIds=0', 'search=' + 'x'.repeat(101)])
    await assert.rejects(read(query), { status: 400 })
  await assert.rejects(read('format=html', {}), { status: 400 })
  const empty = await read('days=30')
  assert.equal(empty.days.length, 30)
  assert.equal(empty.activeDays, 0)
  assert.equal(empty.longestStreak, 0)
})

