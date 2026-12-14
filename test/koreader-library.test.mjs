import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { activity } from '../lib/activity.mjs'
import { statistics } from '../lib/statistics.mjs'
import { deviceKeys } from '../lib/device-keys.mjs'
import { koreader } from '../lib/koreader.mjs'
import { koreaderCatalog } from '../lib/koreader-catalog.mjs'
import { koreaderSessions } from '../lib/koreader-sessions.mjs'

const start = Math.floor(Date.now() / 86400000) * 86400 - 86400 - 120
const event = (offset, duration = 20, page = 1) => ({ started: start + offset, duration, page, totalPages: 100 })
const rejects = (promise, status) => assert.rejects(promise, { status })
async function lab(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE sessions(id INTEGER PRIMARY KEY,access TEXT,refresh TEXT)')
  const account = { id: 7, permissions: { canSyncKoReader: true, canDownload: true } }
  const client = {
    user: 7,
    get: async path => path === 'users/me' ? account : [{ id: 4, name: 'Sea', privateData: true }],
  }
  const keys = deviceKeys(db, {
    confirmScoped: async () => ({ user: account }),
    storeScoped() {
      const row = db.prepare('INSERT INTO sessions DEFAULT VALUES').run()
      return { session: row.lastInsertRowid, expires: Date.now() + 60000 }
    },
  })
  const create = async catalog => (await keys.create(client, { label: 'Desk', password: 'test', catalog }, 'koreader')).id
  client.syncKey = await create(true)
  const file = { id: 11, format: 'epub', kind: 'EPUB', filename: 'Sea.epub', version: 'a'.repeat(64) }
  const book = { id: 5, title: 'Sea', authors: ['Sky'], files: [file, { id: 12, kind: 'AUDIOBOOK', format: 'mp3' }] }
  const books = {
    detail: async () => book,
    batch: async () => new Map([[5, book]]),
    page: async (_, filters) => ({ items: filters.pagination.page ? [] : [book], total: 25 }),
  }
  const reader = {
    textPosition: () => ({ percentage: 36, updatedAt: '2026-01-01' }),
    recent: async () => ({ books: [{ bookId: 5, positions: [{}] }] }),
  }
  const ko = koreader(db, books, reader)
  const events = activity(db, books)
  const stats = statistics(db, books)
  const { document } = await ko.link(client, 5, 11, { method: 'filename' })
  const changes = []
  const sync = koreaderSessions(db, ko.resolve, events, { publish: (...args) => changes.push(args) })
  const access = koreaderCatalog(db, books, {}, reader, ko)
  return {
    create, client, keys, account, access, changes, file, book, document, books, db,
    send: (events, key = client.syncKey) => sync({ ...client, syncKey: key }, document, { events }),
    hello: () => sync(client, document, { hello: true }),
    history: () => events.history(client, 5, new URLSearchParams()),
    daily: () => stats.read(client, 'daily-reading', new URLSearchParams('days=3')),
  }
}

test('KOReader counts active intervals once across device keys and midnight, excluding idle time', async t => {
  const { hello, send, history, daily, changes, create } = await lab(t)
  assert.equal((await hello()).latest, 0)
  const events = [event(360, 20, 6), event(0, 30), event(10, 20, 2)]
  assert.equal((await send(events)).changed, 3)
  assert.equal((await send(events, await create(false))).changed, 0)
  assert.deepEqual(changes, [[7, 'activity']])
  const { total, items } = await history()
  assert.equal(total, 1)
  assert.equal(items[0].durationSeconds, 50)
  assert.equal(items[0].endProgress, 6)
  assert.equal(items[0].progressDelta, 5)
  assert.equal(items[0].source, 'KOReader')
  const stats = await daily()
  assert.equal(stats.eventCount, 1)
  assert.deepEqual(stats.days.map(d => d.readingSeconds), [30, 20, 0])
})

test('KOReader reconstructs bridged sessions and updates longer events without leaking previous spans', async t => {
  const { send, history, daily, db } = await lab(t)
  await send([event(0), event(3500, 25, 3), event(9000, 9, 4)])
  assert.equal((await history()).total, 2)
  await send([event(1750, 25, 2)])
  assert.equal((await history()).total, 1)
  await send([event(-60, 15), event(3500, 35, 3)])
  assert.equal((await history()).items[0].durationSeconds, 95)
  assert.equal((await daily()).totalSeconds, 95)
  assert.equal(db.prepare('SELECT count(*) n FROM activity_spans').get().n, 4)
  await send([event(9030, 1, 5)])
  assert.equal((await history()).total, 2)
  assert.equal((await daily()).totalSeconds, 105)
})

test('KOReader batches roll back bad input and reject lost access, changed files and revoked credentials', async t => {
  const { hello, send, file, client, keys, books } = await lab(t)
  await rejects(send([event(0), event(10, 15, 101)]), 400)
  await rejects(send(Array(201).fill(event(0))), 400)
  assert.equal((await hello()).latest, 0)
  file.version = 'b'.repeat(64)
  await rejects(send([event(0)]), 412)
  file.version = 'a'.repeat(64)
  const detail = books.detail
  books.detail = async () => { throw Object.assign(new Error(), { status: 403 }) }
  await rejects(send([event(0)]), 403)
  books.detail = detail
  keys.revoke(client, client.syncKey, 'koreader')
  await rejects(send([event(0)]), 401)
})

test('Reader catalog requires explicit access per key and returns a paginated ebook projection', async t => {
  const { client, create, keys, account, access, book } = await lab(t)
  const syncKey = await create(false)
  assert.throws(() => access({ ...client, syncKey }, account), { status: 403 })
  assert.throws(() => access({ ...client, user: 9 }, account), { status: 403 })
  const { query } = access(client, account)
  assert.deepEqual((await query({ section: 'libraries' })).items, [{ id: 4, name: 'Sea' }])
  await rejects(query({ section: 'title', collection: 9 }), 404)
  const page = await query({ section: 'title', collection: 4 })
  assert.equal(page.next, 1)
  assert.equal(page.items[0].files.length, 1)
  assert.equal(page.items[0].files[0].downloadable, true)
  assert.equal((await query({ section: 'continue' })).items[0].progress, 36)
  book.files.push({ ...book.files[0], id: 55 })
  assert.equal((await query({ section: 'book', id: 5 })).files[0].downloadable, false)
  keys.revoke(client, client.syncKey, 'koreader')
  assert.throws(() => access(client, account), { status: 403 })
})

test('Downloads and auto-link enforce permission, file identity, version and revocation during lookup', async t => {
  const { client, keys, account, access, file, document, books, book } = await lab(t)
  const { query, download } = access(client, account)
  const link = { section: 'link', id: 5, fileId: 11, version: file.version, method: 'filename', document }
  assert.equal((await query(link)).document, document)
  await rejects(query({ ...link, document: 'f'.repeat(32) }), 409)
  await rejects(query({ ...link, version: 'f'.repeat(64) }), 412)
  await rejects(download(null, null, 5, 11, 'old'), 412)
  await rejects(download(null, null, 5, 12, file.version), 404)
  account.permissions.canDownload = false
  const denied = access(client, account)
  await rejects(denied.download(null, null, 5, 11, file.version), 403)
  await rejects(denied.query(link), 403)
  account.permissions.canDownload = true
  books.detail = async () => {
    keys.revoke(client, client.syncKey, 'koreader')
    return book
  }
  await rejects(download(null, null, 5, 11, file.version), 403)
})

test('KOReader exact series and tag filters survive paging and sort changes', async t => {
  const { client, account, access, books, book } = await lab(t)
  const { query } = access(client, account)
  const name = 'Roads, Rivers & Rails'
  books.values = async (user, key, input) => {
    assert.equal(user, client)
    assert.equal(key, 'series')
    assert.deepEqual(input, { search: 'rivers', page: 1 })
    return { items: [{ name, bookCount: 7 }], hasMore: true }
  }
  const result = await query({ section: 'facets', field: 'series', q: 'rivers', page: 1 })
  assert.deepEqual(result, { items: [{ id: name, name, bookCount: 7 }], next: 2 })
  let last
  books.page = async (_, filters) => {
    last = filters
    return { items: [{ ...book, seriesName: name, seriesIndex: 1.5 }], total: 4 }
  }
  const items = await query({ section: 'title', field: 'series', value: name })
  assert.deepEqual(last.facets, { series: name })
  assert.deepEqual(last.sort, [{ field: 'seriesNumber', dir: 'asc' }])
  assert.equal(items.items[0].seriesIndex, 1.5)
  await query({ section: 'title', field: 'tag', value: 'Coast', order: 'publishedDate' })
  assert.equal(last.tag, 'Coast')
  assert.deepEqual(last.sort, [{ field: 'publishedDate', dir: 'desc' }])
  await rejects(query({ section: 'title', field: 'series', value: name, smart: 7 }), 400)
  await rejects(query({ section: 'recent', order: 'invalid' }), 400)
  await rejects(query({ section: 'title', field: 'invalid', value: name }), 400)
})

test('Reader thumbnails require current catalog permission and use the audiobook image only when needed', async t => {
  const { client, account, access, keys } = await lab(t)
  account.permissions.canDownload = false
  const calls = []
  const jpeg = Buffer.from([255, 216, 255, 0])
  client.request = async path => {
    calls.push(path)
    return path.endsWith('audiobook-thumbnail') ? new Response(jpeg) : new Response(null, { status: 404 })
  }
  const { cover } = access(client, account)
  let bytes
  await cover({
    writeHead(code, headers) {
      assert.equal(code, 200)
      assert.equal(headers['Content-Type'], 'image/jpeg')
      assert.equal(headers['Cache-Control'], 'private, no-store')
    },
    end(body) { bytes = body },
  }, 5)
  assert.deepEqual(bytes, jpeg)
  assert.deepEqual(calls, ['media/book/5/thumbnail', 'media/book/5/audiobook-thumbnail'])
  client.request = async () => new Response('<html>Sign in</html>')
  await rejects(cover(null, 5), 502)
  client.request = async () => new Response(Buffer.alloc(1048577))
  await rejects(cover(null, 5), 502)
  client.request = async () => new Response(null, { status: 403 })
  await rejects(cover(null, 5), 403)
  client.request = async () => {
    keys.revoke(client, client.syncKey, 'koreader')
    return new Response(jpeg)
  }
  await rejects(cover(null, 5), 403)
})

function samples(client) {
  const bytes = Buffer.alloc(5000, 3)
  const document = createHash('md5').update(bytes.subarray(0, 2048)).update(bytes.subarray(4096)).digest('hex')
  const reads = []
  client.request = async (path, range) => {
    reads.push(path)
    const [, from, limit] = /^bytes=(\d+)-(\d+)$/.exec(range)
    const end = Math.min(+limit, bytes.length - 1)
    return new Response(bytes.slice(+from, end + 1), {
      status: 206, headers: { 'content-range': 'bytes ' + from + '-' + end + '/' + bytes.length },
    })
  }
  return { document, bytes: bytes.length, reads }
}

test('KOReader discovery checks size and content without linking until an edition is selected', async t => {
  const { client, account, access, file, db } = await lab(t)
  const { query } = access(client, account)
  const { document, bytes, reads } = samples(client)
  const body = { section: 'discover', files: [{ document, bytes }] }
  file.sizeKiB = 6
  assert.deepEqual((await query(body)).items, [])
  assert.equal(reads.length, 0)
  file.sizeKiB = 4
  assert.deepEqual((await query({ ...body, files: [{ document, bytes: bytes - 1 }] })).items, [])
  assert.equal(reads.length, 1)
  assert.deepEqual((await query({ ...body, files: [{ document: 'f'.repeat(32), bytes }] })).items, [])
  const page = await query(body)
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].book.files[0].version, file.version)
  assert.equal(page.items[0].document, document)
  assert.ok(reads.every(path => path === 'books/5/content?bookType=EPUB'))
  const linked = () => db.prepare('SELECT * FROM koreader_documents WHERE document=?').get(document)
  assert.equal(linked(), undefined)
  const link = { section: 'link', method: 'binary', id: 5, fileId: file.id, version: file.version, document, bytes }
  await rejects(query({ ...link, bytes: bytes - 1 }), 409)
  await rejects(query({ ...link, method: 'filename' }), 400)
  assert.equal(linked(), undefined)
  assert.equal((await query(link)).document, document)
  assert.equal(linked().file, file.id)
  assert.equal(linked().method, 'binary')
  file.version = 'f'.repeat(64)
  await rejects(query(link), 412)
  await rejects(query({ ...link, version: file.version }), 409)
  assert.equal(linked().version, link.version)
})

test('discovery paginates expensive checks, suppresses ambiguous file kinds and rechecks access', async t => {
  const { client, account, access, file, book, books, keys } = await lab(t)
  const { document, bytes, reads } = samples(client)
  const rows = Array.from({ length: 6 }, (_, i) =>
    ({ ...book, id: i + 1, files: [{ ...file, id: i + 10, version: String(i).repeat(64) }] }))
  rows[5].files.push({ ...file })
  books.page = async (_, { pagination }) => {
    assert.equal(pagination.size, 100)
    return { items: rows, total: 101 }
  }
  books.batch = async (_, ids) => new Map(ids.filter(id => id !== 3).map(id => [id, rows[id - 1]]))
  const { query } = access(client, account)
  const body = { section: 'discover', files: [{ document, bytes }] }
  const page = await query(body)
  assert.equal(reads.length, 12)
  assert.deepEqual(page.items.map(row => row.book.id), [1, 2, 4])
  assert.deepEqual(page.next, { page: 0, offset: 4 })
  const next = await query({ ...body, ...page.next })
  assert.deepEqual(next.items.map(row => row.book.id), [5])
  assert.deepEqual(next.next, { page: 1, offset: 0 })
  assert.equal(reads.length, 15)
  for (const files of [[], [{ document, bytes: -5 }], [...body.files, ...body.files],
    [{ document: 'bad', bytes }], Array(1025).fill(body.files[0])]) await rejects(query({ ...body, files }), 400)
  account.permissions.canDownload = false
  await rejects(access(client, account).query(body), 403)
  account.permissions.canDownload = true
  const original = client.request
  client.request = async (...args) => {
    keys.revoke(client, client.syncKey, 'koreader')
    return original(...args)
  }
  await rejects(query(body), 403)
  assert.equal(reads.length, 16)
})
