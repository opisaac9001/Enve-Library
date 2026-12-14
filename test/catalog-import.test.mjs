import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { catalog } from '../lib/catalog.mjs'
import { catalogImport } from '../lib/catalog-import.mjs'
import { goals } from '../lib/goals.mjs'
import { readerState } from '../lib/reader-state.mjs'
import { marks } from '../lib/marks.mjs'
import { markTransfer } from '../lib/mark-transfer.mjs'

const isbn = '9780140328721'
const finishDate = '2024-02-27T04:30:00.000Z'
const finished = { status: 'read', updatedAt: finishDate }
const readSession = { startedAt: '2024-02-27T04:20:00.000Z', endedAt: finishDate,
  sessionType: 'read', durationSeconds: 600, source: 'web', format: 'epub', endProgress: 100 }
const audioSession = { ...readSession, sessionType: 'listen', source: 'android', format: 'm4b' }

function book(id, title, options = {}) {
  const { formats = ['epub'], library = 1, authors = ['Ada Reader'], ...rest } = options
  const files = formats.map((format, at) => ({ id: id * 10 + at, fileName: title + '.' + format,
    bookType: format === 'epub' ? 'EPUB' : 'AUDIOBOOK', fileSizeKb: 12, extension: format,
    addedOn: '2026-12-13T07:00:00Z' }))
  return { id, libraryId: library, libraryName: 'Destination', metadata: { title, authors, ...rest },
    primaryFile: files[0], alternativeFormats: files.slice(1) }
}

function portable(id, title, extra = {}) {
  return { id, title, formats: ['epub'], authors: ['Ada Reader'],
    readStatus: finished, rating: 4.5, finishedDates: [finishDate], sessions: [readSession], ...extra }
}

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const own = readerState(db)
  const calendar = goals(db)
  const books = catalog(db, own)
  const activityLog = activity(db, books)
  marks(db)
  const portableMarks = markTransfer(db)
  const rows = [book(11, 'Breakwater', { isbn13: isbn, formats: ['epub', 'm4b'] }),
    book(12, 'North Beach'), book(15, 'Private edition', { library: 2 })]
  const access = { 1: [1, 2], 2: [1] }
  const updates = []
  const make = () => catalogImport(db, { books, readerState: own, activity: activityLog, marks: portableMarks, changed: user => updates.push(user) })
  const client = user => {
    async function get(path) {
      const route = new URL(path, 'https://grimmory.test')
      if (route.pathname === '/libraries') return access[user].map(id => ({ id, name: 'Library ' + id }))
      const visible = rows.filter(row => access[user].includes(row.libraryId))
      if (route.pathname === '/books/page') {
        const libraryId = Number(route.searchParams.getAll('facet').find(facet => facet.startsWith('library:')).slice(8))
        const choices = visible.filter(row => row.libraryId === libraryId)
        const page = Number(route.searchParams.get('page'))
        return { page: { number: page,totalElements: choices.length }, content: choices.slice(page * 100, (page + 1) * 100) }
      }
      if (route.pathname === '/books/batch') {
        const ids = route.searchParams.get('ids').split(',').map(Number)
        return visible.filter(row => ids.includes(row.id))
      }
      if (/^\/books\/\d+$/.test(route.pathname)) return visible.find(row => row.id === Number(route.pathname.slice(7)))
      assert.fail('Unexpected path ' + path)
    }
    return { user, get, async request(path) { return Response.json(await get(path)) } }
  }
  let service = make()
  const call = (action, body = {}, id, user = 1) => service(client(user), action, body, id)
  const preview = (books, libraryId = 1, user = 1) =>
    call('preview', { libraryId, document: { schema: 'enve-catalog-v1', books } }, undefined, user)
  return { db, call, preview, rows, updates, own, access, calendar, activityLog, client, restart() { service = make() } }
}

test('previews strong and manual matches, imports private history once, and undoes only unchanged writes', async t => {
  const { call, preview, own, db, restart, updates, calendar, client, activityLog } = setup(t)
  const first = portable(999, 'Breakwater', { isbn13: isbn, formats: ['epub', 'm4b'], sessions: [readSession, audioSession] })
  const second = portable(12, 'North Beach', { status: 'ignored' })
  const invalid = { title: 'Empty', readStatus: { status: 'random' } }
  const suggestion = await preview([first, second, portable(15, 'Unrelated'), invalid])
  assert.deepEqual(suggestion.counts, { matched: 1, review: 1, unmatched: 1, skipped: 1 })
  assert.equal(suggestion.items[0].target.id, 11)
  assert.deepEqual(suggestion.items[1].candidates.map(row => row.id), [12])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reader_state').get().n, 0)
  assert.deepEqual(updates, [])
  await assert.rejects(call('apply', { plan: suggestion.plan, choices: [{ row: 0, bookId: 11 }] }, undefined, 2), { status: 404 })
  await assert.rejects(call('apply', { plan: suggestion.plan, choices: [{ row: 2, bookId: 15 }] }), { status: 400 })

  own.setRating(1, 12, 2.5)
  own.setStatus(2, 11, 'on_hold')
  const request = { plan: suggestion.plan, choices: [{ row: 0, bookId: 11 }, { row: 1, bookId: 12 }] }
  const result = await call('apply', request)
  assert.deepEqual(result.counts, { books: 2, statuses: 2, ratings: 1, finishes: 2, sessions: 3 })
  assert.deepEqual(await call('apply', request), result)
  assert.deepEqual(calendar.exportFinishes(1, [11], 10).map(entry => entry.finishedAt), [finishDate])
  assert.deepEqual((await activityLog.history(client(1), 11, new URLSearchParams())).items.map(row => [row.sessionType, row.bookFileId]),
    [['read', 110], ['listen', 111]])
  assert.equal(own.apply(2, [{ id: 11 }])[0].readStatus.status, 'on_hold')
  assert.deepEqual((await call('history', {}, undefined, 2)).items, [])
  restart()
  assert.deepEqual(await call('apply', request), result)
  assert.equal((await call('history')).items[0].id, result.run)
  const duplicate = await preview([first, second])
  assert.deepEqual((await call('apply', { ...request, plan: duplicate.plan })).counts,
    { books: 0, statuses: 0, ratings: 0, finishes: 0, sessions: 0 })

  own.setRating(1, 11, 3)
  const undone = await call('undo', {}, result.run)
  assert.deepEqual(undone, { restored: 7, skipped: 1 })
  assert.deepEqual(await call('undo', {}, result.run), undone)
  const [one, two] = own.apply(1, [{ id: 11 }, { id: 12 }])
  assert.equal(one.rating, 3)
  assert.equal(two.rating, 2.5)
  assert.equal(one.readStatus, undefined)
  assert.equal(two.readStatus, undefined)
  assert.equal((await activityLog.history(client(1), 11, new URLSearchParams())).total, 0)
  assert.ok((await call('history')).items.find(item => item.id === result.run).undoneAt)
  assert.deepEqual(updates, [1, 1])
})

test('does not trust source IDs, refuses new duplicate targets, and stops after library access is lost', async t => {
  const { call, preview, db, rows, access } = setup(t)
  const data = portable(11, 'Breakwater', { isbn13: isbn })
  const first = await preview([data])
  rows.push(book(22, 'Breakwater copy', { isbn13: isbn }))
  await assert.rejects(call('apply', { plan: first.plan, choices: [{ row: 0, bookId: 11 }] }), { status: 409 })
  const second = await preview([data])
  assert.equal(second.items[0].status, 'review')
  assert.deepEqual(second.items[0].candidates.map(book => book.id), [11, 22])
  access[1] = [2]
  await assert.rejects(call('apply', { plan: second.plan, choices: [{ row: 0, bookId: 11 }] }), { status: 404 })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activity').get().n, 0)
})

test('a print ISBN on an audiobook cannot attach audio history to an ebook', async t => {
  const { preview } = setup(t)
  const options = { isbn13: isbn, formats: ['m4b'], sessions: [audioSession] }
  const mixed = await preview([portable(12, 'North Beach', { ...options, isbn13: null })])
  assert.equal(mixed.items[0].status, 'unmatched')
  const collisions = await preview([portable(12, 'Breakwater', options), portable(13, 'Breakwater', options)])
  assert.equal(collisions.counts.matched, 0)
  assert.equal(collisions.counts.review, 2)
  assert.equal(collisions.items[0].candidates[0].id, 11)
})


test('a marks-only catalog import records undo for the verified destination book', async t => {
  const { call, preview, db } = setup(t)
  const data = { title: 'Breakwater', isbn13: isbn, formats: ['epub'], marks: [
    { kind: 'annotations', format: 'epub', fileId: 900, text: 'A quote', note: 'Preserve this' },
  ] }
  const staged = await preview([data])
  assert.equal(staged.items[0].markCount, 1)
  const applied = await call('apply', { plan: staged.plan, choices: [{ row: 0, bookId: 11 }] })
  assert.equal(applied.counts.books, 1)
  assert.equal(applied.counts.unplacedHighlights, 1)
  assert.equal(db.prepare('SELECT book FROM marks').get().book, 11)
  assert.deepEqual(await call('undo', {}, applied.run), { restored: 1, skipped: 0 })
  assert.equal(db.prepare('SELECT count(*) AS n FROM marks').get().n, 0)
})
