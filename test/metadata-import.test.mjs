import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { metadataEditor } from '../lib/bulk-metadata.mjs'
import { metadataImport } from '../lib/metadata-import.mjs'

const unavailable = status => Object.assign(new Error('Unavailable'), { status })
const firstIsbn = '9780140328721'
const secondIsbn = '9780441569595'
const fields = ['tags', 'publisher', 'genres', 'ageRating', 'publishedDate', 'authors']

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'enve-metadata-import-'))
  let db
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }) })

  const editions = [
    { id: 10, libraryId: 1, title: 'Tidal Maps', isbn13: firstIsbn },
    { id: 20, libraryId: 1, title: 'The Quiet Dock', isbn13: secondIsbn },
    { id: 30, libraryId: 2, title: 'Other Library', isbn13: firstIsbn },
  ].map(book => ({ ...book, authors: ['Lee'], narrators: [], formats: ['epub'],
    files: [{ id: book.id + 100, filename: book.title + '.epub', kind: 'EPUB', version: String(book.id) }] }))

  const upstream = new Map(editions.map(book => [book.id, {
    id: book.id, libraryId: book.libraryId, primaryFile: { id: book.files[0].id },
    metadata: {
      title: book.title, authors: book.authors, authorsLocked: false, tags: [], tagsLocked: false,
      publisher: 'Destination House', publisherLocked: false, categories: ['Coast'], categoriesLocked: true,
      ageRating: null, ageRatingLocked: false, publishedDateLocked: false,
    },
  }]))
  const libraries = [{ id: 1, name: 'Archive' }]
  const writes = []
  const changes = []
  let failRead = false
  let afterPut = () => {}
  const client = {
    user: 6, allowed: true,
    async get(path) {
      if (path === 'users/me') return { id: this.user, permissions: { canBulkEditMetadata: this.allowed } }
      if (path === 'libraries') return libraries
      if (failRead) throw unavailable(503)
      const data = upstream.get(Number(path.split('/')[1]))
      if (!data) throw unavailable(404)
      return structuredClone(data)
    },
    async put(path, body) {
      assert.equal(path, 'books/bulk-edit-metadata')
      writes.push(body)
      const { bookIds, genres, ...scalars } = body
      const { metadata } = upstream.get(bookIds[0])
      if (genres) metadata.categories = genres
      Object.assign(metadata, scalars)
      return afterPut()
    },
  }
  const books = {
    async duplicatePage(_client, { library }) {
      const items = editions.filter(book => book.libraryId === library)
      return { items, total: items.length }
    },
    async duplicateBatch(_client, ids) {
      return new Map(editions.filter(book => ids.includes(book.id)).map(book => [book.id, book]))
    },
  }
  let service
  function restart() {
    db?.close()
    db = new DatabaseSync(join(dir, 'catalog.sqlite'))
    service = metadataImport(db, { books, editor: metadataEditor(), changed: user => changes.push(user) })
  }
  restart()
  const call = (action, body = {}, id, opts = {}) => service(opts.client ?? client, action, body, id, opts.signal)
  const match = (rows = [
    { title: 'Tidal Maps', authors: ['Lee'], isbn13: firstIsbn, formats: ['epub'], tags: ['New edition'],
      publisher: 'Source Press', genres: ['Geography'], ageRating: 0, publishedDate: '2020-02-30' },
    { title: 'The Quiet Dock', authors: ['Lee'], formats: ['epub'], tags: ['Quiet'] },
  ]) => call('match', { libraryId: 1, document: { schema: 'enve-catalog-v1', books: rows } })
  const review = (plan, mode = 'fill', choices = [{ row: 0, bookId: 10 }]) =>
    call('review', { plan, mode, choices, fields })
  return { client, writes, upstream, call, match, review, changes, libraries, restart,
    failRead(value) { failRead = value },
    onWrite(fn) { afterPut = fn },
  }
}

test('metadata import reviews before writing, fills only missing values and keeps field locks', async t => {
  const { match, review, call, writes, upstream } = await fixture(t)
  const { plan, counts, items } = await match()
  assert.deepEqual(counts, { matched: 1, review: 1, unmatched: 0, skipped: 0 })
  assert.equal(items[1].candidates[0].id, 20)
  const preview = await review(plan)
  assert.equal(preview.replaces, false)
  assert.deepEqual(Object.fromEntries(preview.items[0].fields.map(field => [field.key, field.status])), {
    authors: 'unchanged', publisher: 'preserved', genres: 'locked', tags: 'change', ageRating: 'change',
  })
  assert.equal(writes.length, 0)
  const result = await call('apply', { review: preview.review })
  assert.deepEqual(result.items.map(item => item.status), ['updated'])
  assert.deepEqual(writes, [{ bookIds: [10], tags: ['New edition'], ageRating: 0 }])
  assert.equal(upstream.get(10).metadata.publisher, 'Destination House')
  assert.deepEqual(await call('apply', { review: preview.review }), result)
  assert.equal(writes.length, 1)
})

test('replacing populated values requires confirmation and an unchanged review', async t => {
  const { match, review, call, writes, upstream } = await fixture(t)
  const { plan } = await match()
  const preview = await review(plan, 'replace')
  assert.equal(preview.replaces, true)
  await assert.rejects(call('apply', { review: preview.review }), { status: 400 })
  upstream.get(10).metadata.publisher = 'Later change'
  await assert.rejects(call('apply', { review: preview.review, allowReplace: true }), { status: 409 })
  assert.equal(writes.length, 0)
  const fresh = await review(plan, 'replace')
  const result = await call('apply', { review: fresh.review, allowReplace: true })
  assert.equal(result.items[0].status, 'updated')
  assert.deepEqual(writes, [{ bookIds: [10], publisher: 'Source Press', tags: ['New edition'], ageRating: 0 }])
})

test('requests recheck permissions, library access and reviewed edition IDs', async t => {
  const { client, match, review, call, libraries, writes } = await fixture(t)
  const { plan } = await match()
  await assert.rejects(review(plan, 'fill', [{ row: 0, bookId: 30 }]), { status: 400 })
  const approved = await review(plan)
  client.allowed = false
  await assert.rejects(call('apply', { review: approved.review }), { status: 403 })
  assert.equal(writes.length, 0)
  client.allowed = true
  libraries.pop()
  await assert.rejects(call('apply', { review: approved.review }), { status: 404 })
  await assert.rejects(call('apply', { review: approved.review }, null, { client: { ...client, user: 90 } }), { status: 404 })
})

test('persisted recovery reads an interrupted write back once and keeps a newer edit on a queued edition', async t => {
  const { match, review, call, writes, upstream, onWrite, failRead, restart, client } = await fixture(t)
  const { plan } = await match()
  const reviewed = await review(plan, 'fill', [{ row: 0, bookId: 10 }, { row: 1, bookId: 20 }])
  const stop = new AbortController()
  onWrite(() => {
    failRead(true)
    stop.abort()
    throw unavailable(502)
  })
  const started = await call('apply', { review: reviewed.review }, null, { signal: stop.signal })
  assert.equal(started.pending, true)
  assert.deepEqual(started.items.map(item => item.status), ['unverified', 'notAttempted'])
  assert.equal(writes.length, 1)
  restart()
  failRead(false)
  upstream.get(20).metadata.tags = ['Human edit']
  assert.equal((await call('history')).items[0].run, started.run)
  assert.deepEqual((await call('history', {}, null, { client: { ...client, user: 90 } })).items, [])
  const finished = await call('resume', {}, started.run)
  assert.equal(finished.pending, false)
  assert.deepEqual(finished.items.map(item => item.status), ['updated', 'stale'])
  assert.equal(writes.length, 1)
  assert.deepEqual(upstream.get(20).metadata.tags, ['Human edit'])
  assert.deepEqual(await call('resume', {}, started.run), finished)
})

test('resume applies a queued edition whose values and access still match the review', async t => {
  const { match, review, call, writes, onWrite, restart } = await fixture(t)
  const { plan } = await match()
  const reviewed = await review(plan, 'fill', [{ row: 0, bookId: 10 }, { row: 1, bookId: 20 }])
  const stop = new AbortController()
  onWrite(() => stop.abort())
  const started = await call('apply', { review: reviewed.review }, null, { signal: stop.signal })
  assert.equal(started.pending, true)
  assert.deepEqual(started.items.map(item => item.status), ['updated', 'notAttempted'])
  restart()
  const completed = await call('resume', {}, started.run)
  assert.equal(completed.pending, false)
  assert.deepEqual(completed.items.map(item => item.status), ['updated', 'updated'])
  assert.deepEqual(writes.map(row => row.bookIds[0]), [10, 20])
})
