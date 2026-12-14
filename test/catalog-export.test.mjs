import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { catalog } from '../lib/catalog.mjs'
import { catalogExport } from '../lib/catalog-export.mjs'
import { collections } from '../lib/collections.mjs'
import { readerState } from '../lib/reader-state.mjs'
import { goals } from '../lib/goals.mjs'

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const own = readerState(db)
  const books = catalog(db, own)
  const events = activity(db, books)
  const shelves = collections(books)
  const browse = []
  const raw = Array.from({ length: 151 }, (_, at) => ({
    id: at + 1, libraryId: at < 150 ? 1 : 2, libraryName: at < 150 ? 'Local' : 'Private',
    metadata: { title: at === 0 ? ' =1+1' : 'Tide ' + (at + 1), authors: ['José "J." Fall'],
      tags: at < 110 ? ['water'] : ['wind'], isbn10: '0123456789' },
    shelves: [{ id: 1, name: 'Local shelf' }, { id: 99, name: 'Another reader' }],
    primaryFile: { id: 1000 + at, fileName: 'Book.epub', bookType: 'EPUB', extension: 'epub', fileSizeKb: 10,
      filePath: '/unavailable/external/path' },
  }))
  const access = { 1: [1, 2], 2: [1] }
  const client = user => ({ user, async get(path) {
    const url = new URL(path, 'http://catalog.test/')
    if (path === 'libraries') return access[user].map(id => ({ id, name: id === 1 ? 'Local' : 'Private' }))
    if (path === 'shelves') return [{ id: 1, name: 'Local shelf' }]
    const visible = raw.filter(book => access[user].includes(book.libraryId))
    if (url.pathname === '/books/batch') {
      const ids = url.searchParams.get('ids').split(',').map(Number)
      assert.ok(ids.length <= 50)
      return visible.filter(row => ids.includes(row.id))
    }
    if (url.pathname === '/books/page') {
      const facets = url.searchParams.getAll('facet')
      const tag = facets.find(item => item.startsWith('+tag:'))?.slice(5)
      const library = Number(facets.find(item => item.startsWith('library:'))?.slice(8))
      const page = +url.searchParams.get('page')
      const size = +url.searchParams.get('size')
      const matching = visible.filter(book => (!tag || book.metadata.tags.includes(tag)) &&
        (!library || book.libraryId === library))
      if (url.searchParams.get('sort') === '-title') matching.reverse()
      browse.push({ page, facets, sort: url.searchParams.get('sort') })
      return { page: { number: page, totalElements: matching.length }, content: matching.slice(page * size, (page + 1) * size) }
    }
    assert.fail('Unexpected upstream path ' + path)
  } })
  const reader = { snapshot: (user, { id }) => ({ positions: user === 2 && id === 1 ?
    [{ fileId: 1000, locator: { href: 'chapter.xhtml' }, textUpdatedAt: '2026-12-13T07:20:00Z' }] : [], audioPosition: null }) }
  const yearly = goals(db)
  const call = catalogExport({ books, editions: books, shelves, reader, activity: events, goals: yearly })
  const select = { source: { kind: 'all' }, filters: {}, format: 'json' }
  return { call, client, select, raw, own, access, events, browse, yearly }
}

const response = () => ({
  headers: {}, setHeader(name, value) { this.headers[name] = value },
  end(value) { this.content = value },
})

test('exports a sorted filter across pages and supports a spreadsheet-safe selection', async t => {
  const { call, client, select, browse } = setup(t)
  const user = client(2)
  const request = { ...select, source: { kind: 'library', id: 1 }, filters: { tags: ['water'], sort: [{ field: 'title', dir: 'desc' }] } }
  const preview = await call(user, request)
  assert.equal(preview.rows, 110)
  assert.deepEqual(browse.map(row => row.page), [0, 1])
  assert.ok(browse.every(row => row.sort === '-title' && row.facets.includes('library:1') && row.facets.includes('+tag:water')))
  const json = response()
  await call(user, { ...request, revision: preview.revision }, undefined, json)
  assert.equal(preview.bytes, Buffer.byteLength(json.content))
  const result = JSON.parse(json.content)
  assert.equal(result.schema, 'enve-catalog-v1')
  assert.deepEqual(result.books.map(book => book.id), Array.from({ length: 110 }, (_, n) => 110 - n))
  assert.equal(result.books.at(-1).isbn10, '0123456789')
  assert.doesNotMatch(json.content, /unavailable\/external|readStatus|collections/)

  const selected = { ...select, ids: [2, 1], format: 'csv', columns: ['title', 'authors'] }
  const csv = response()
  await call(user, { ...selected, revision: (await call(user, selected)).revision }, undefined, csv)
  assert.equal(csv.headers['Content-Disposition'], 'attachment; filename="enve-catalog.csv"')
  assert.equal(csv.content, '\uFEFFtitle,authors\r\n"Tide 2","[""José \\""J.\\"" Fall""]"\r\n"\' =1+1","[""José \\""J.\\"" Fall""]"\r\n')
})

test('only exports the requesting account’s private reading details and accessible collections', async t => {
  const { call, client, select, raw, own, events, yearly } = setup(t)
  yearly.status(2, 1, 'read', () => own.setStatus(2, 1, 'read', '2026-12-13T07:45:00Z'))
  yearly.status(1, 1, 'read', () => own.setStatus(1, 1, 'read', '2026-12-01T07:45:00Z'))
  own.setRating(1, 1, 5)
  own.setRating(2, 1, 3.5)
  for (const user of [1, 2]) {
    events.record({ user }, { id: 1 }, { id: 1000, format: 'epub' }, {
      startedAt: '2026-12-13T07:20:00Z', endedAt: '2026-12-13T07:21:00Z', durationSeconds: 60,
      source: user === 1 ? 'other reader' : 'browser', sessionId: 'fixture',
    })
  }
  raw[0].readStatus = 'READ'
  const request = { ...select, ids: [1], includeReading: true, includeContext: true }
  const user = client(2)
  const res = response()
  await call(user, { ...request, revision: (await call(user, request)).revision }, undefined, res)
  const [book] = JSON.parse(res.content).books
  assert.equal(book.rating, 3.5)
  assert.equal(book.readStatus.status, 'read')
  assert.deepEqual(book.finishedDates, ['2026-12-13T07:45:00Z'])
  assert.equal(book.positions[0].locator.href, 'chapter.xhtml')
  assert.equal(book.sessions[0].source, 'browser')
  assert.equal(book.sessions.length, 1)
  assert.deepEqual(book.collections, [{ id: 1, name: 'Local shelf' }])
  assert.doesNotMatch(res.content, /other reader|Another reader/)
})

test('rejects stale previews, unavailable IDs and unapproved payload fields', async t => {
  const { call, client, select, raw, access } = setup(t)
  const user = client(2)
  const request = { ...select, source: { kind: 'library', id: 1 }, ids: [1] }
  const before = await call(user, request)
  raw[0].metadata.title = 'Different'
  await assert.rejects(call(user, { ...request, revision: before.revision }, undefined, response()), { status: 409 })
  const changed = await call(user, request)
  access[2].splice(0)
  await assert.rejects(call(user, { ...request, revision: changed.revision }, undefined, response()), { status: 404 })
  await assert.rejects(call(user, { ...select, ids: [151] }), { status: 409 })
  await assert.rejects(call(user, { ...select, filters: { shelf: 99 } }), { status: 400 })
  await assert.rejects(call(user, { ...select, columns: ['filePath'] }), { status: 400 })
  await assert.rejects(call(user, select, undefined, response()), { status: 400 })
})


test('large exports and disconnected clients release the export slot', async t => {
  const { call, client, select, raw } = setup(t)
  const user = client(2)
  const count = raw.length
  for (let id = count + 1; id <= 5002; id++) raw.push({ ...raw[0], id })
  await assert.rejects(call(user, select), { status: 413 })
  raw.splice(count)
  await assert.rejects(call(user, select, AbortSignal.abort()), { status: 408 })
  assert.equal((await call(user, { ...select, ids: [1] })).rows, 1)
})
