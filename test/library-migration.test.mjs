import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { coverImage, epub, fixture, managedEdition, palmBook, password } from './standalone-fixture.mjs'
import { importRows, standaloneReadingDocument } from '../lib/catalog-import-matches.mjs'
import { grimmoryHistory } from '../lib/grimmory-history.mjs'
import { pdfFixture } from './pdf-fixture.mjs'
import { readPortableMarks } from '../lib/mark-transfer.mjs'
import { grimmorySessions } from '../lib/grimmory-sessions.mjs'

const admin = { username: 'admin', password }
const path = 'enve/admin/migration/'
const selection = { libraryId: '1', destinationId: 1 }

async function destination(t, options) {
  const server = await fixture(t)
  await server.start(admin, undefined, options)
  const token = await server.login('admin')
  const call = (route, body, status = 200, as = token) =>
    server.api(path + route, { method: body ? 'POST' : 'GET', token: as, status, body })
  async function copy(request, { kind, revision, itemId }) {
    const { id } = await call('copy', { ...request, kind, revision, itemId }, 202)
    for (let i = 0; i < 300; i++) {
      const job = await call('jobs/' + id)
      if (job.state !== 'copying') return job
      await delay(10)
    }
    assert.fail('Copy timed out')
  }
  return { ...server, token, call, copy }
}

test('Enve source access is optional, administrator-only, bound to the login and revocable', async t => {
  const source = await destination(t)
  assert.ok(!(await source.api('enve')).features.includes('library-media-import-v1'))
  await source.call('sources', undefined, 404)
  await managedEdition(source.url(), source.token, 'Coastal.epub', epub)
  const origin = new URL(source.url()).origin
  const f = await destination(t, { libraryImportUrl: origin })
  assert.ok((await f.api('enve')).features.includes('library-media-import-v1'))
  assert.deepEqual((await f.call('sources')).sources, [{ id: 'enve', name: 'Enve Library', origin }])
  await f.api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201,
    body: { username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1] } })
  const reader = await f.login('sam')
  await f.call('sources', undefined, 403, reader)
  const login = { ...admin, source: 'enve' }
  await f.call('connect', login, 403, reader)
  await f.call('connect', { ...login, url: origin }, 400)
  await f.call('connect', { ...login, password: 'wrong-password' }, 403)
  const info = await f.call('connect', login)
  assert.deepEqual(Object.keys(info).sort(), ['connection', 'libraries', 'username'])
  const request = { ...selection, source: 'enve', connection: info.connection }
  const second = await f.login('admin')
  await f.call('preview', request, 403, second)
  await f.call('disconnect', { connection: info.connection }, 204, second)
  await f.call('preview', { ...request, libraryId: '2' }, 403)
  const plan = await f.call('preview', request)
  assert.equal(plan.items.length, 1)
  assert.equal(plan.items[0].bytes, epub.length)
  assert.equal(plan.items[0].status, 'ready')
  assert.equal((await f.query(f.token)).items.length, 0)
  assert.equal((await f.copy(request, plan.items[0])).state, 'completed')
  assert.equal((await f.call('preview', request)).items[0].status, 'copied')
  await f.call('disconnect', { connection: info.connection }, 204)
  await f.call('preview', request, 403)
  await source.stop()
  assert.equal((await f.query(reader)).items[0].title, 'Coastal Almanac')
})

async function grimmory(t, coverEncoder) {
  const state = { permissions: { canDownload: true }, refreshes: 0, etag: '"one"', fetched: [] }
  const book = { id: 7, libraryId: 1, metadata: { title: 'Harbor', authors: ['Avery Lane'] },
    primaryFile: { id: 8, extension: 'epub', bookType: 'EPUB', fileName: 'Harbor.epub' },
    alternativeFormats: [{ id: 9, extension: 'kfx', bookType: 'AZW3', fileName: 'Harbor.kfx' }] }
  const server = createServer((req, res) => {
    const route = req.url.split('?')[0].slice('/books/api/v1/'.length)
    const send = value => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(value))
    if (route === 'auth/login') return send({ accessToken: 'first', refreshToken: 'secret-refresh' })
    if (route === 'auth/refresh') {
      state.refreshes++
      return send({ accessToken: 'second' })
    }
    if (state.expire && req.headers.authorization !== 'Bearer second') return res.writeHead(401).end('private details')
    if (route === 'users') return send(state.users)
    if (route === 'users/me') return send({ id: 3, username: 'sam', permissions: state.permissions })
    if (route === 'libraries') return send([{ id: 1, name: 'Harbor' }])
    if (state.audio) {
      book.alternativeFormats = [{ id: 9, extension: 'mp3', bookType: 'AUDIOBOOK', fileName: 'Harbor.mp3' }]
      if (route === 'audiobooks/7/info') return send({ bookId: 7, bookFileId: 9, chapters: state.chapters, durationMs: state.durationMs })
      if (route === 'audiobooks/7/stream') return res.writeHead(200, { 'Content-Length': state.audio.length }).end(state.audio)
    }
    if (route.startsWith('media/book/7/') && state.image) {
      state.fetched.push(route)
      return res.setHeader('Content-Type', 'image/png').end(state.image)
    }
    if (route === 'shelves') return send(book.shelves ?? [])
    if (route === 'pdf-annotations/book/7') {
      state.pdfReads = (state.pdfReads ?? 0) + 1
      return state.layer ? send({ data: state.layer }) : res.writeHead(204).end()
    }
    if (state.pdf && req.url.endsWith('/books/7/content?bookType=PDF'))
      return res.writeHead(200, { 'Content-Length': state.pdf.length }).end(state.pdf)
    if (route === 'bookmarks/book/7') return send(state.bookmarks ?? [])
    if (route === 'annotations/book/7') return send(state.annotations ?? [])
    if (state.tracks && route === 'audiobooks/7/info') return send({ bookId: 7, bookFileId: 8, folderBased: true,
      tracks: state.tracks.map((track, index) => ({ index, fileName: index + '.mp3', durationMs: track.durationMs })) })
    if (state.tracks && route === 'audiobooks/7/stream') {
      const track = state.tracks[+new URL(req.url, 'http://localhost').searchParams.get('trackIndex')]
      return res.writeHead(200, { 'Content-Length': track.data.length }).end(track.data)
    }
    if (route === 'reading-sessions/book/7') {
      state.sessionReads = (state.sessionReads ?? 0) + 1
      if (state.revoke) state.permissions.canDownload = false
      return send({ page: { number: 0, totalElements: state.sessions.length }, content: state.sessions })
    }
    if (route === 'books/page') return send({ page: { number: 0, size: 100, totalElements: 1 }, content: [book] })
    if (route === 'books/7') return send(book)
    if (req.url.endsWith('/books/7/content?bookType=EPUB')) {
      if (state.redirect) return res.writeHead(302, { Location: '/private' }).end()
      return res.writeHead(200, { 'Content-Length': epub.length, ETag: state.etag }).end(epub)
    }
    if (state.alternate && req.url.endsWith('/books/7/content?bookType=' + book.alternativeFormats[0].bookType)) {
      state.fetched.push(req.method + ' ' + book.alternativeFormats[0].bookType)
      const { data, length = data.length } = state.alternate
      return res.writeHead(200, { 'Content-Length': length }).end(req.method === 'HEAD' ? undefined : data)
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const f = await destination(t, { coverEncoder, grimmoryImportUrl: 'http://127.0.0.1:' + server.address().port + '/books' })
  const { connection } = await f.call('connect', { ...admin, source: 'grimmory' })
  return { ...f, state, book, request: { ...selection, source: 'grimmory', connection } }
}

test('Grimmory refresh, alternative formats, byte lengths and changed source files', async t => {
  const { call, copy, state, request } = await grimmory(t)
  state.expire = true
  const plan = await call('preview', request)
  assert.equal(state.refreshes, 1)
  assert.deepEqual(plan.items.map(row => [row.itemId, row.status]), [['7.8', 'ready'], ['7.9', 'unsupported']])
  assert.equal(plan.items[0].bytes, epub.length)
  assert.doesNotMatch(JSON.stringify(plan), /secret-refresh|private details/)
  state.etag = '"two"'
  assert.equal((await copy(request, plan.items[0])).status, 409)
  assert.equal((await copy(request, (await call('preview', request)).items[0])).state, 'completed')
})

test('Grimmory redirects and lost source permissions prevent transfer', async t => {
  const { call, copy, state, request, query, token } = await grimmory(t)
  state.redirect = true
  await call('preview', request, 502)
  state.redirect = false
  const plan = await call('preview', request)
  state.permissions.canDownload = false
  assert.equal((await copy(request, plan.items[0])).status, 403)
  assert.equal((await query(token)).items.length, 0)
})

test('Grimmory Kindle editions keep their source type, convert locally and refuse oversized conversions', async t => {
  const { call, copy, state, book, request, api, url, token } = await grimmory(t)
  const alternate = (extension, bookType) => {
    book.alternativeFormats = [{ id: 9, extension, bookType, fileName: 'Harbor.' + extension }]
  }
  const edition = async () => (await call('preview', request)).items[1]
  const mobi = palmBook('Harbor Tides')
  state.alternate = { data: mobi }
  alternate('mobi', 'AZW3')
  assert.equal((await edition()).status, 'unsupported')
  alternate('azw', 'AZW3')
  assert.equal((await edition()).status, 'ready')
  alternate('mobi', 'MOBI')
  const ready = await edition()
  assert.deepEqual([ready.itemId, ready.status, ready.format, ready.bytes], ['7.9', 'ready', 'MOBI', mobi.length])
  const job = await copy(request, ready)
  assert.equal(job.state, 'completed', job.message)
  assert.ok(state.fetched.includes('GET MOBI'))
  const [file] = (await api('books/' + job.bookId, { token })).files
  assert.equal(file.format, 'epub')
  assert.equal(file.sourceFormat, 'mobi')
  const download = async suffix => Buffer.from(await (await fetch(url() + 'books/files/' + file.id + '/download' + suffix,
    { headers: { Authorization: 'Bearer ' + token } })).arrayBuffer())
  assert.equal((await download('')).toString('ascii', 0, 2), 'PK')
  assert.deepEqual(await download('?original=true'), mobi)
  assert.equal((await edition()).status, 'copied')
  alternate('fb2', 'FB2')
  state.alternate = { length: 64 * 1024 ** 2 + 1 }
  state.fetched = []
  const oversized = await edition()
  assert.equal(oversized.status, 'unsupported')
  assert.match(oversized.detail, /64 MiB/)
  assert.equal((await copy(request, oversized)).status, 409)
  assert.ok(state.fetched.every(entry => entry === 'HEAD FB2'))
})

test('mixed editions route history by source file and only count one finish and rating', () => {
  const files = [{ id: 11, format: 'epub', role: 'primary' }, { id: 12, format: 'mp3', kind: 'AUDIOBOOK' }]
  const stamp = '2026-01-05T18:10:00Z'
  const session = { startedAt: '2026-01-05T18:00:00Z', endedAt: stamp, durationSeconds: 300 }
  const book = { files, rating: 4.5, finishedDates: [stamp], sessions: [
    { ...session, bookFileId: 11, sessionType: 'read', format: 'epub' },
    { ...session, sessionType: 'listen', format: 'audiobook' },
  ] }
  const document = { schema: 'enve-catalog-v1', books: [book] }
  const [text, audio] = importRows(standaloneReadingDocument(document))
  assert.equal(text.rating, 4.5)
  assert.equal(text.finishes.length, 1)
  assert.equal(audio.rating, null)
  assert.deepEqual(audio.finishes, [])
  assert.deepEqual([text, audio].map(row => row.sessions.map(s => s.sessionType)), [['read'], ['listen']])
  assert.equal(importRows(document).length, 1)
  files[1].id = 11
  assert.throws(() => standaloneReadingDocument(document), { status: 400 })
})

test('verified positions match renamed files beyond 20,000 records and support undo', async t => {
  const f = await destination(t)
  const id = await managedEdition(f.url(), f.token, 'Coastal.epub', epub)
  const stamp = '2026-01-05T18:10:00Z'
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { totalProgression: 0.42 } }
  const document = { schema: 'enve-catalog-v1', books: [{ title: 'Different source title', formats: ['epub'],
    positions: [{ fileId: 43, textUpdatedAt: stamp, percentage: 42, locator }],
    positionProof: { reading: [{ fileId: 43, format: 'epub', bytes: epub.length, sha256: createHash('sha256').update(epub).digest('hex') }] } }] }
  const post = (route, body, token = f.token) => f.api('enve/catalog-import/' + route, { method: 'POST', token, body })
  await f.api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201,
    body: { username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1], permissions: { canDownload: false } } })
  const reader = await f.login('sam')
  assert.equal((await post('preview', { document, libraryId: 1 }, reader)).counts.unmatched, 1)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<20000)
      INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,info,added)
      SELECT 1, n||'.epub', 'epub', 'EPUB', 1, printf('%064x',n),
        json_object('title','Title '||n), '{}', '2020-01-01T00:00:00Z' FROM seq`)
  } finally {
    db.close()
  }
  const last = await f.query(reader, { pagination: { page: 100, size: 200 }, sort: [{ field: 'addedOn', dir: 'asc' }] })
  assert.equal(last.total, 20001)
  assert.deepEqual(last.items.map(book => book.id), [id])
  const plan = await post('preview', { document, libraryId: 1 })
  assert.equal(plan.items[0].target.id, id)
  const applied = await post('apply', { plan: plan.plan, choices: [{ row: 0, bookId: id }] })
  assert.equal(applied.counts.textPositions, 1)
  assert.deepEqual(await post(applied.run + '/undo', {}), { restored: 1, skipped: 0 })
})

test('large destination previews keep title, ISBN and verified matches scoped to the chosen library', async t => {
  const f = await destination(t)
  const bookId = await managedEdition(f.url(), f.token, 'Coastal.epub', epub)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  t.after(() => db.close())
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<20000)
    INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,info,added)
    SELECT 1, n||'.epub', 'epub', 'EPUB', 1, printf('%064x',n),
      json_object('title','Title '||n), '{}', '2020-01-01T00:00:00Z' FROM seq;
    INSERT INTO local_libraries(id,name) VALUES(2,'Private')`)
  const add = db.prepare(`INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,info,added)
    VALUES(?,?,?, ?,1,?,?,'{}','2020-01-01T00:00:00Z')`)
  const authors = ['Jules Verne']
  const insert = (library, n, extra, ext = 'epub') => Number(add.run(library, 'Verne-' + n + '.' + ext, ext,
    ext === 'epub' ? 'EPUB' : 'PDF', String(n).padStart(64, 'e'), JSON.stringify({ title: "L’île", authors, ...extra })).lastInsertRowid)
  const isbn13 = '9780140328721'
  insert(2, 1, { isbn13, publisher: 'Other library' })
  const hidden = insert(1, 2, { isbn13, publisher: 'Offline book' })
  db.prepare("INSERT INTO local_sources VALUES(?,'offline','location','[]','old',0)").run(hidden)
  for (let i = 10; i < 25; i++) insert(1, i, {}, 'pdf')
  const first = insert(1, 25, { publisher: 'Maison', publishedDate: '1905-03-01', language: 'fr' })
  for (let i = 26; i < 41; i++) insert(1, i, {})
  const exact = insert(1, 41, { isbn13 })
  const post = (route, body, status = 200) => f.api('enve/' + route, { method: 'POST', token: f.token, body, status })
  const input = { libraryId: 1, document: { schema: 'enve-catalog-v1', books: [
    { title: 'Lile', authors, formats: ['epub'], rating: 4, tags: ['French'] },
    { title: 'Another name', formats: ['epub'], isbn10: '0140328726', rating: 3 },
    { title: 'Renamed file', formats: ['epub'], rating: 5,
      positions: [{ fileId: 43, textUpdatedAt: '2026-01-05T18:10:00Z', percentage: 42,
        locator: { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { totalProgression: 0.42 } } }],
      positionProof: { reading: [{ fileId: 43, format: 'epub', bytes: epub.length, sha256: createHash('sha256').update(epub).digest('hex') }] } },
  ] } }
  const preview = await post('catalog-import/preview', input)
  const [manual, identified, verified] = preview.items
  assert.equal(manual.status, 'review')
  assert.equal(manual.truncated, true)
  assert.equal(manual.candidates.length, 12)
  assert.deepEqual(manual.candidates[0], { id: first, title: 'L’île', authors, formats: ['epub'], publisher: 'Maison',
    year: 1905, language: 'fr', filename: 'Verne-25.epub' })
  assert.equal(identified.target.id, exact)
  assert.equal(identified.target.isbn, isbn13)
  assert.equal(verified.target.id, bookId)
  const metadata = await post('metadata-import/match', input)
  assert.deepEqual(metadata.items[0].candidates, manual.candidates)
  assert.equal(metadata.items[1].target.id, exact)
  const choices = [{ row: 0, bookId: first }, { row: 1, bookId: exact }, { row: 2, bookId }]
  const applied = await post('catalog-import/apply', { plan: preview.plan, choices })
  assert.equal(applied.counts.ratings, 3)
  assert.equal(applied.counts.textPositions, 1)
  assert.deepEqual(await post('catalog-import/' + applied.run + '/undo', {}), { restored: 4, skipped: 0 })
  const second = await post('catalog-import/preview', input)
  db.prepare("UPDATE local_books SET metadata=json_set(metadata,'$.publisher','New publisher') WHERE id=?").run(first)
  await post('catalog-import/apply', { plan: second.plan, choices }, 409)
  await post('metadata-import/review', { plan: metadata.plan, choices: choices.slice(0, 1), fields: ['tags'], mode: 'fill' }, 409)
})

test('saved Grimmory selections cannot authorize changed files, a new audience or a revoked sign-in', async t => {
  const { call, copy, state, request, query, token, api, data } = await grimmory(t)
  const first = (await call('preview', request)).items[0]
  const entries = [{ page: 0, revision: first.revision }]
  const { batch } = await call('batch', { ...request, version: null, entries })
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  const saved = db.prepare('SELECT * FROM local_media_batches').get()
  assert.deepEqual(JSON.parse(saved.entries), entries)
  assert.ok(!JSON.stringify(saved).includes(request.connection))
  assert.doesNotMatch(JSON.stringify(saved), /secret-refresh|Harbor|Avery Lane/)
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1] } })
  assert.equal((await copy(request, first)).status, 409)
  const changed = await call('preview', request)
  assert.deepEqual(changed.batch, batch)
  assert.notEqual(changed.items[0].revision, first.revision)
  state.etag = '"changed"'
  assert.equal((await copy(request, changed.items[0])).status, 409)
  assert.equal((await query(token)).total, 0)
  db.prepare('UPDATE local_media_batches SET updated=0').run()
  assert.equal((await call('preview', request)).batch, null)
  await call('disconnect', { connection: request.connection }, 204)
  await call('batch', { ...request, version: batch.version, entries: [] }, 403)
})

test('Grimmory reader comparison reports username collisions and additional local readers without granting access', async t => {
  const { call, state, request, api, token } = await grimmory(t)
  state.permissions.admin = true
  const assigned = { assignedLibraries: [{ id: 1 }], permissions: { admin: false }, email: 'private@example.org' }
  state.users = [{ ...assigned, username: 'Reader' }, { ...assigned, username: 'reader' },
    { username: 'Manager', permissions: { admin: true } }, { ...assigned, username: 'elsewhere', assignedLibraries: [] }]
  const { id } = await api('enve/admin/libraries', { method: 'POST', token, body: { name: 'Elsewhere' }, status: 201 })
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'manager', password, email: 'manager@example.invalid', libraryIds: [id] } })
  const plan = await call('preview', request)
  assert.equal(plan.source.canCompare, true)
  const compare = { ...request, audienceRevision: plan.destination.audienceRevision }
  const result = await call('readers', compare)
  assert.deepEqual(result.counts, { matched: 0, additional: 1, ambiguous: 1, missing: 0, blocked: 1, limited: 0 })
  assert.doesNotMatch(JSON.stringify(result), /email|private|elsewhere|secret-refresh/i)
  state.permissions.admin = false
  await call('readers', compare, 403)
})

test('confirmed reader links survive a reconnect, reject stale decisions and keep grants unchanged', async t => {
  const from = await destination(t)
  const options = { libraryImportUrl: new URL(from.url()).origin }
  const f = await destination(t, options)
  const reader = async (server, username, library = 1) => server.api('enve/admin/accounts', {
    token: server.token, method: 'POST', status: 201,
    body: { username, password, email: username + '@example.invalid', libraryIds: [library] },
  })
  const old = await reader(from, 'old')
  const other = await f.api('enve/admin/libraries', { token: f.token, method: 'POST', status: 201, body: { name: 'Elsewhere' } })
  const local = await reader(f, 'newname')
  const blocked = await reader(f, 'another', other.id)
  const before = await f.api('enve/admin/accounts', { token: f.token })
  const auth = async token => {
    const { connection } = await f.call('connect', { ...admin, source: 'enve' }, 200, token)
    const request = { ...selection, connection, source: 'enve' }
    const { destination } = await f.call('preview', request, 200, token)
    const base = { ...request, audienceRevision: destination.audienceRevision }
    return (route, input = {}, status = 200) => f.call(route, { ...base, ...input }, status, token)
  }
  assert.ok((await f.api('enve')).features.includes('migration-reader-links-v1'))
  const call = await auth(f.token)
  const first = await call('readers')
  const oldRow = first.items.find(item => item.username === 'old')
  assert.equal(oldRow.sourceId, String(old.id))
  const optionsPage = await call('reader-options', { query: 'WNA' })
  assert.deepEqual(optionsPage.items, [{ id: local.id, username: 'newname', access: true, admin: false }])
  const link = { sourceKey: oldRow.sourceKey, revision: first.revision, accountId: local.id }
  await call('reader-link', { ...link, sourceKey: 'a'.repeat(64) }, 409)
  const linked = await call('reader-link', link)
  assert.equal(linked.counts.linked, 1)
  assert.equal(linked.counts.additional, 0)
  assert.equal(linked.total, 2)
  assert.equal(linked.items.find(row => row.linked).localUsername, 'newname')
  await call('reader-link', { ...link, accountId: null }, 409)
  await call('reader-link', { ...link, sourceKey: linked.items.find(row => row.username === 'admin').sourceKey,
    revision: linked.revision }, 409)
  const readerToken = await f.login('newname')
  for (const route of ['reader-options', 'reader-link']) await f.call(route, { ...selection, ...link }, 403, readerToken)
  assert.deepEqual(await f.api('enve/admin/accounts', { token: f.token }), before)
  await f.stop()
  await f.start(admin, undefined, options)
  const token = await f.login('admin')
  const after = await auth(token)
  assert.deepEqual(await after('readers'), linked)
  const changed = await after('reader-link', { ...link, revision: linked.revision, accountId: blocked.id })
  assert.equal(changed.counts.blocked, 1)
  assert.equal(changed.counts.additional, 1)
  assert.deepEqual(await f.api('enve/admin/accounts', { token }), before)
  const unlinked = await after('reader-link', { ...link, revision: changed.revision, accountId: null })
  assert.deepEqual(unlinked, first)
})

test('source ID changes and reuse cannot silently pair a renamed or removed Grimmory reader', async t => {
  const { call, request, state } = await grimmory(t)
  state.permissions.admin = true
  state.users = [{ id: 7, username: 'Reader', permissions: { admin: false }, assignedLibraries: [{ id: 1 }] }]
  const { destination } = await call('preview', request)
  const args = { ...request, audienceRevision: destination.audienceRevision }
  const report = await call('readers', args)
  const row = report.items.find(item => item.username === 'Reader')
  const params = { ...args, revision: report.revision, sourceKey: row.sourceKey, accountId: 1 }
  await call('reader-link', params)
  state.users[0].username = 'Renamed'
  const stale = await call('readers', args)
  assert.equal(stale.items[0].status, 'stale')
  const confirmed = await call('reader-link', { ...params, revision: stale.revision })
  assert.equal(confirmed.items[0].status, 'linked')
  state.users[0].id++
  const missing = await call('readers', args)
  assert.equal(missing.counts.unavailable, 1)
  assert.equal(missing.counts.missing, 1)
  await call('reader-link', { ...params, revision: missing.revision }, 409)
  state.permissions.admin = false
  await call('reader-link', { ...params, revision: missing.revision, accountId: null }, 403)
  state.permissions.admin = true
  const unlinked = await call('reader-link', { ...params, revision: missing.revision, accountId: null })
  assert.equal(unlinked.counts.additional, 1)
  assert.ok(!unlinked.items.some(item => item.linked))
})

async function readingPair(t) {
  const source = await destination(t)
  const origin = new URL(source.url()).origin
  const f = await destination(t, { libraryImportUrl: origin })
  const account = (server, username) => server.api('enve/admin/accounts', { token: server.token, method: 'POST', status: 201,
    body: { username, password, email: username + '@example.invalid', libraryIds: [1], permissions: { canDownload: true } } })
  const remote = await account(source, 'alex')
  await account(f, 'riley')
  const reader = await f.login('riley')
  const live = (path, body, status = 200, token = reader) =>
    f.api('enve/sources/library/live' + path, { token, method: 'POST', body, status })
  const login = { username: 'alex', password }
  const signIn = async () => (await live('/libraries', login)).connection
  return { source, origin, f, remote, reader, live, login, signIn }
}

test('direct reading import binds one source sign-in to one session and rechecks both libraries', async t => {
  const { source, origin, f, remote, reader, live, login, signIn } = await readingPair(t)
  assert.equal((await f.api('auth/me', { token: reader })).readingImportOrigin, origin)
  assert.ok((await f.api('enve')).features.includes('library-reading-import-v1'))
  await source.api('enve/sources/library/live/libraries', { token: source.token, method: 'POST', body: login, status: 404 })
  await live('/libraries', { ...login, url: origin }, 400)
  await live('/libraries', { ...login, password: 'wrong-password' }, 403)
  const info = await live('/libraries', login)
  assert.deepEqual(Object.keys(info).sort(), ['connection', 'libraries', 'username'])
  const params = { connection: info.connection, ...selection }
  await live('', params, 403, await f.login('riley'))
  await live('', params, 403, f.token)
  await f.call('preview', { source: 'enve', ...params }, 403)
  await live('/disconnect', { connection: params.connection }, 204, f.token)
  await live('', { ...params, destinationId: 2 }, 404)
  await live('', params, 403)
  const session = await signIn()
  await live('/disconnect', { connection: session }, 204)
  await live('', { ...selection, connection: session }, 403)
  await live('', { ...selection, connection: await signIn(), libraryId: '2' }, 403)
  const connection = await signIn()
  await source.api('enve/admin/accounts/' + remote.id, { token: source.token, method: 'PATCH',
    body: { revision: remote.revision, permissions: { canDownload: false } } })
  await live('', { ...selection, connection }, 403)
  await live('/libraries', login, 403)
})

test('direct reading preview transfers only the signed-in reader’s exact position, rating and note with undo', async t => {
  const { source, f, reader, live, signIn } = await readingPair(t)
  const original = await managedEdition(source.url(), source.token, 'Almanac.epub', epub)
  const bookId = await managedEdition(f.url(), f.token, 'Destination.epub', epub)
  const token = await source.login('alex')
  const fileId = (await source.query(token)).items[0].files[0].id
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  await source.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId, percentage: 40, text: { locator } },
  ] } })
  const note = 'Keep this note private'
  const annotation = { bookFileId: fileId, text: 'harbor', style: 'highlight', color: '#F5921A', note,
    locator: { ...locator, text: { highlight: 'harbor' } } }
  await source.api('books/' + original + '/annotations', { token, method: 'POST', body: annotation })
  for (const [user, rating] of [[token, 4.5], [source.token, 2]])
    await source.api('books/' + original + '/personal-rating', { token: user, method: 'PATCH', body: { rating }, status: 204 })
  const request = { ...selection, connection: await signIn() }
  const preview = await live('', request)
  await live('', request, 403)
  assert.equal(preview.source.username, 'alex')
  assert.equal(preview.items[0].target.id, bookId)
  assert.doesNotMatch(JSON.stringify(preview), /Keep this note private|accessToken|refreshToken|connection|password/)
  const progress = async user => (await f.api('reading-progress?bookId=' + bookId, { token: user })).items[0].text
  const notes = user => f.api('books/' + bookId + '/annotations', { token: user })
  assert.deepEqual(await progress(reader), {})
  const body = { plan: preview.plan, choices: [{ row: 0, bookId }] }
  await f.api('enve/catalog-import/apply', { method: 'POST', token: f.token, body, status: 404 })
  const applied = await f.api('enve/catalog-import/apply', { method: 'POST', token: reader, body })
  assert.equal(applied.counts.textPositions, 1)
  assert.equal((await f.query(reader)).items[0].rating, 4.5)
  assert.deepEqual((await progress(reader)).locator, locator)
  assert.equal((await notes(reader))[0].note, note)
  assert.deepEqual(await notes(f.token), [])
  assert.deepEqual(await progress(f.token), {})
  await f.api('enve/catalog-import/' + applied.run + '/undo', { method: 'POST', token: reader, body: {} })
  assert.deepEqual(await progress(reader), {})
  assert.deepEqual(await notes(reader), [])
  assert.equal((await source.api('books/' + original + '/annotations', { token }))[0].note, note)
})

test('multi-track transfers preserve Enve chapter edits and independent private listening position', async t => {
  const source = await fixture(t)
  const album = join(source.media, 'Ocean')
  await mkdir(album)
  for (const [index, hz] of [440, 660].entries()) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=' + hz + ':duration=2', '-metadata', 'album=Ocean', join(album, (index + 1) + '.mp3')])
  await source.start({ ...admin, folders: source.folders })
  const token = await source.login('admin')
  await source.rescan(token)
  const [book] = (await source.query(token)).items
  const root = 'audiobooks/' + book.id + '/'
  const original = await source.api(root + 'manifest', { token })
  assert.equal(original.assets.length, 2)
  const chapters = [{ title: 'New opening', startMs: 0 }, { title: 'After the turn', startMs: 2367 }]
  await source.api(root + 'chapters', { token, method: 'PUT', body: { chapterRevision: original.chapterRevision, chapters } })
  const position = await source.api(root + 'playback-state', { token, method: 'PUT', body: {
    assetId: original.assets[1].assetId, positionMs: 513, baseRevision: 0, operationId: randomUUID(),
    capturedAt: new Date().toISOString(), manifestRevision: original.revision } })
  const f = await destination(t, { libraryImportUrl: new URL(source.url()).origin })
  const access = await f.call('connect', { source: 'enve', ...admin })
  const params = { source: 'enve', connection: access.connection, ...selection }
  const [edition] = (await f.call('preview', params)).items
  assert.equal(edition.chapterCount, 2)
  const job = await f.copy(params, edition)
  assert.equal(job.state, 'completed', job.message)
  assert.equal(job.chapterCount, 2)
  const target = 'audiobooks/' + job.bookId + '/'
  const media = await f.api(target + 'manifest', { token: f.token })
  assert.deepEqual(media.chapters, chapters)
  assert.equal(media.chaptersEdited, true)
  const transfer = { runId: job.runId, bookIds: [job.bookId] }
  const { revision } = await f.call('transfers/review', transfer)
  const hidden = await f.call('transfers/apply', { ...transfer, revision, action: 'undo' })
  await f.api(target + 'manifest', { token: f.token, status: 404 })
  await f.api(target + 'assets/' + media.assets[1].assetId + '/content', { token: f.token, status: 404 })
  const part = join(f.data, 'books', 'objects', createHash('sha256').update(await readFile(join(album, '2.mp3'))).digest('hex'))
  const bytes = await readFile(part)
  await writeFile(part, Buffer.alloc(bytes.length))
  const inspect = async () => (await f.call('preview', { ...params, verifyFiles: true })).items.find(item => item.itemId === edition.itemId)
  const damaged = await inspect()
  assert.equal(damaged.hidden, true)
  assert.equal(damaged.integrity, 'damaged')
  const restore = { ...transfer, revision: hidden.revision, action: 'restore' }
  await f.call('transfers/apply', restore, 422)
  await writeFile(part, bytes)
  assert.equal((await inspect()).integrity, 'verified')
  await f.call('transfers/apply', restore)
  assert.deepEqual((await f.api(target + 'manifest', { token: f.token })).chapters, chapters)
  const post = (path, body) => f.api('enve/' + path, { token: f.token, method: 'POST', body })
  const connection = (await post('sources/library/live/libraries', admin)).connection
  const plan = await post('sources/library/live', { connection, ...selection })
  const applied = await post('catalog-import/apply', { plan: plan.plan, choices: [{ row: 0, bookId: job.bookId }] })
  const playback = () => f.api(target + 'playback-state', { token: f.token })
  const current = await playback()
  assert.equal(current.globalPositionMs, position.globalPositionMs)
  assert.equal(current.assetId, media.assets[1].assetId)
  const reset = await f.api(target + 'chapters', { method: 'PUT', token: f.token,
    body: { chapterRevision: media.chapterRevision, chapters: null } })
  assert.equal(reset.chaptersEdited, false)
  assert.equal((await f.call('transfers/review', transfer)).items[0].status, 'protected')
  assert.notDeepEqual(reset.chapters, chapters)
  assert.deepEqual(await playback(), current)
  assert.equal((await post('catalog-import/' + applied.run + '/undo', {})).restored, 1)
  assert.deepEqual((await source.api(root + 'manifest', { token })).chapters, chapters)
})

test('Grimmory chapter times are milliseconds and an out-of-range list falls back to file markers', async t => {
  for (const startTimeMs of [712, 120000]) {
    const { call, copy, state, request, api, token } = await grimmory(t)
    state.audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'mp3', '-'])
    state.chapters = [{ title: 'Start', startTimeMs: 0 }, { title: 'End', startTimeMs }]
    const edition = (await call('preview', request)).items[1]
    const job = await copy(request, edition)
    assert.equal(job.state, 'completed', job.message)
    const media = await api('audiobooks/' + job.bookId + '/manifest', { token })
    assert.equal(media.chaptersEdited, startTimeMs === 712)
    assert.equal(job.chapterCount, startTimeMs === 712 ? 2 : 0)
    if (media.chaptersEdited) assert.equal(media.chapters[1].startMs, startTimeMs)
  }
})

test('closing the destination login releases the private source session', async t => {
  const { source, f, live, login } = await readingPair(t)
  const pair = await f.api('auth/login', { method: 'POST', body: { username: 'riley', password, clientKind: 'native' } })
  const db = new DatabaseSync(join(source.data, 'native.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const count = () => db.prepare('SELECT count(*) AS n FROM sessions').get().n
  const before = count()
  await live('/libraries', login, 200, pair.accessToken)
  assert.equal(count(), before + 1)
  await f.api('auth/logout', { method: 'POST', body: { refreshToken: pair.refreshToken } })
  for (let i = 0; i < 100 && count() !== before; i++) await delay(10)
  assert.equal(count(), before)
})

async function transferPair(t) {
  const source = await destination(t)
  await managedEdition(source.url(), source.token, 'Almanac.epub', epub)
  await managedEdition(source.url(), source.token, 'Coast.pdf', Buffer.from('%PDF-1.5\nCoast\n%%EOF'))
  const f = await destination(t, { libraryImportUrl: new URL(source.url()).origin })
  const { connection } = await f.call('connect', { ...admin, source: 'enve' })
  const request = { ...selection, connection, source: 'enve' }
  const { items } = await f.call('preview', request)
  const account = async (username, admin = false) => {
    await f.api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201,
      body: { username, password, email: username + '@example.invalid', libraryIds: admin ? [] : [1], admin } })
    return f.login(username)
  }
  return { f, source, request, items, account }
}

test('transfer history groups copies, hides only selected editions and restores verified files offline', async t => {
  const { f, source, request, items, account } = await transferPair(t)
  const { runId, bookId } = await f.copy(request, items.find(item => item.bytes === epub.length))
  const review = () => f.call('transfers/review', { runId })
  const old = await review()
  const second = items.find(item => item.bytes !== epub.length)
  assert.equal((await f.copy({ ...request, runId: randomUUID() }, second)).status, 409)
  const next = await f.copy({ ...request, runId }, second)
  assert.equal(next.state, 'completed')
  const list = await f.call('transfers')
  assert.equal(list.total, 1)
  assert.equal(list.items[0].total, 2)
  assert.equal(list.items[0].provider, 'enve')
  const undo = { runId, action: 'undo', bookIds: [bookId] }
  await f.call('transfers/apply', { ...undo, revision: old.revision }, 409)
  const grouped = await review()
  assert.deepEqual(grouped.items.map(row => row.status), ['ready', 'ready'])
  const reader = await account('sam')
  await f.call('transfers', undefined, 403, reader)
  await f.call('transfers/review', { runId }, 403, reader)
  await f.call('transfers/apply', { ...undo, revision: grouped.revision }, 409)
  const other = await account('partner', true)
  assert.equal((await f.call('transfers', undefined, 200, other)).total, 0)
  await f.call('transfers/review', { runId }, 404, other)
  const { revision } = await review()
  await f.call('transfers/apply', { ...undo, revision, bookIds: [bookId, bookId] }, 400)
  await f.call('transfers/apply', { ...undo, revision, bookIds: [bookId, 9999] }, 409)
  const { files } = await f.api('books/' + bookId, { token: f.token })
  const result = await f.call('transfers/apply', { ...undo, revision })
  assert.equal(result.hidden, 1)
  assert.deepEqual((await f.query(reader)).items.map(row => row.id), [next.bookId])
  await f.api('books/' + bookId, { token: f.token, status: 404 })
  await f.api('books/files/' + files[0].id + '/download', { token: f.token, status: 404 })
  const preview = await f.call('preview', request)
  assert.match(preview.items.find(item => item.bytes === epub.length).detail, /hidden/)
  assert.equal((await source.query(source.token)).items.length, 2)
  await source.stop()
  await f.stop()
  await f.start(admin)
  const token = await f.login('admin')
  assert.deepEqual(await f.call('sources', undefined, 200, token), { sources: [] })
  assert.equal((await f.call('transfers', undefined, 200, token)).items[0].hidden, 1)
  const restore = { runId, action: 'restore', bookIds: [bookId], revision: result.revision }
  const object = join(f.data, 'books', 'objects', createHash('sha256').update(epub).digest('hex'))
  await writeFile(object, Buffer.alloc(epub.length))
  await f.call('transfers/apply', restore, 422, token)
  assert.equal((await f.query(token)).items.length, 1)
  await writeFile(object, epub)
  assert.equal((await f.call('transfers/apply', restore, 200, token)).hidden, 0)
  await f.call('transfers/apply', { ...undo, revision }, 409, token)
  assert.equal((await f.query(token)).items.length, 2)
})

test('undo never takes an existing edition or discloses which reader used a copy', async t => {
  const { f, request, items, account } = await transferPair(t)
  const reader = await account('sam')
  await managedEdition(f.url(), f.token, 'Local.epub', epub)
  const plan = (await f.call('preview', request)).items
  const existing = await f.copy(request, plan.find(item => item.bytes === epub.length))
  assert.ok(existing.duplicate)
  const { runId } = existing
  const { bookId } = await f.copy({ ...request, runId }, plan.find(item => item.bytes !== epub.length))
  const before = await f.call('transfers/review', { runId })
  assert.deepEqual(before.items.map(row => row.status), ['existing', 'ready'])
  const undo = { runId, revision: before.revision, action: 'undo', bookIds: [bookId] }
  await f.call('transfers/apply', { ...undo, bookIds: [bookId, existing.bookId] }, 409)
  await f.api('books/' + bookId + '/personal-rating', { token: reader, method: 'PATCH', body: { rating: 4.5 }, status: 204 })
  await f.call('transfers/apply', undo, 409)
  const after = await f.call('transfers/review', { runId })
  assert.equal(after.items[1].status, 'protected')
  const { createdAt, ...details } = after
  assert.equal(createdAt, before.createdAt)
  assert.equal(new Date(createdAt).toISOString(), createdAt)
  assert.doesNotMatch(JSON.stringify(details), /sam|4\.5|rating/i)
  await f.call('transfers/apply', { ...undo, revision: after.revision }, 409)
  assert.equal((await f.query(reader)).items.length, items.length)
})

test('removing a transfer owner allows another administrator to restore hidden copies only', async t => {
  const { f, request, items, account } = await transferPair(t)
  const { runId, bookId } = await f.copy(request, items[0])
  const other = await f.copy({ ...request, runId }, items[1])
  const { revision } = await f.call('transfers/review', { runId })
  await f.call('transfers/apply', { runId, revision, action: 'undo', bookIds: [bookId] })
  const token = await account('partner', true)
  const { accounts } = await f.api('enve/admin/accounts', { token })
  const owner = accounts.find(row => row.username === 'admin')
  await f.api('enve/admin/accounts/' + owner.id + '/remove', { method: 'POST', token,
    body: { username: owner.username, revision: owner.revision } })
  const review = await f.call('transfers/review', { runId }, 200, token)
  assert.deepEqual(review.items.map(row => row.status), ['hidden', 'protected'])
  const action = { runId, revision: review.revision }
  await f.call('transfers/apply', { ...action, action: 'undo', bookIds: [other.bookId] }, 409, token)
  await f.call('transfers/apply', { ...action, action: 'restore', bookIds: [bookId] }, 200, token)
  await f.call('transfers/review', { runId }, 404, token)
  assert.equal((await f.query(token)).items.length, 2)
})

async function grantSetup(t) {
  const from = await destination(t)
  const f = await destination(t, { libraryImportUrl: new URL(from.url()).origin })
  const add = (server, username, library, permissions) => server.api('enve/admin/accounts', {
    token: server.token, method: 'POST', status: 201, body: { username, password,
      email: username + '@example.invalid', libraryIds: [library], permissions },
  })
  const update = (server, account, body) => server.api('enve/admin/accounts/' + account.id, {
    token: server.token, method: 'PATCH', body: { revision: account.revision, ...body },
  })
  const other = await f.api('enve/admin/libraries', { token: f.token, method: 'POST', status: 201, body: { name: 'Other' } })
  const source = await add(from, 'east', 1, { canDownload: true })
  const local = await add(f, 'west', other.id, { canCreateApiKeys: true, canDownload: true })
  const as = await f.login(local.username)
  const reader = async () => (await f.api('enve/admin/accounts', { token: f.token })).accounts.find(row => row.id === local.id)
  const { connection } = await f.call('connect', { ...admin, source: 'enve' })
  const request = { ...selection, connection, source: 'enve' }
  const { destination: { audienceRevision } } = await f.call('preview', request)
  const base = { ...request, audienceRevision }
  const initial = await f.call('readers', base)
  const link = async (username, accountId, report) => f.call('reader-link', {
    ...base, sourceKey: report.items.find(row => row.username === username).sourceKey, revision: report.revision, accountId,
  })
  const linked = await link(source.username, local.id, initial)
  function grant(report) {
    const sourceKeys = report.items.filter(row => row.canGrant).map(row => row.sourceKey)
    const fields = { ...base, revision: report.revision, sourceKeys }
    const review = (more, status) => f.call('reader-grant-preview', { ...fields, ...more }, status)
    const apply = (preview, more, status) => f.call('reader-grant-apply',
      { ...fields, grantRevision: preview.revision, confirm: true, ...more }, status)
    return { review, apply, fields }
  }
  const history = (token, status) => f.call('reader-grants', undefined, status, token)
  const undo = (page, more, status, token) => f.call('reader-grants/undo', {
    page: page.page, revision: page.revision, confirm: true, ids: page.items.map(item => item.id), ...more,
  }, status, token)
  return { from, f, local, as, reader, update, source, add, other, link, initial, linked, grant,
    history, undo, base, ...grant(linked) }
}

test('confirmed migration access works before copying, survives source removal and can be undone without affecting private data', async t => {
  const { f, from, review, apply, history, undo, reader, as, other, base, local } = await grantSetup(t)
  const id = await managedEdition(f.url(), f.token, 'Old.epub', epub)
  const features = (await f.api('enve')).features
  assert.ok(features.includes('migration-reader-grants-v1') && features.includes('migration-grant-history-v1'))
  const { routes } = await f.api('enve/endpoints')
  assert.ok(routes.GET.includes(path + 'reader-grants'))
  for (const route of ['reader-grant-preview', 'reader-grant-apply', 'reader-grants/undo']) assert.ok(routes.POST.includes(path + route))
  const item = await review()
  assert.equal(item.bookCount, 1)
  assert.equal(item.readers[0].username, 'east')
  assert.equal(item.readers[0].localUsername, 'west')
  assert.deepEqual(item.readers[0].permissions.sort(), ['canCreateApiKeys', 'canDownload'])
  assert.deepEqual((await reader()).libraryIds, [other.id])
  assert.equal((await f.query(as)).total, 0)
  await apply(item, { confirm: false }, 400)
  assert.deepEqual(await apply(item), { granted: 1 })
  await f.call('readers', base, 409)
  assert.deepEqual((await reader()).libraryIds, [1, other.id])
  assert.deepEqual((await reader()).permissions, local.permissions)
  assert.equal((await f.query(as)).items[0].id, id)
  await f.api('books/' + id + '/personal-rating', { token: as, method: 'PATCH', status: 204, body: { rating: 4 } })
  const key = async libraryId => (await f.api('enve/api-keys', { method: 'POST', status: 201, token: as,
    body: { password, label: 'Private', libraryId, days: 30, download: false } })).token
  const [one, two] = await Promise.all([key(1), key(other.id)])
  const page = await history()
  assert.equal(page.total, 1)
  assert.equal(page.items[0].username, 'west')
  assert.doesNotMatch(JSON.stringify(page), /east|sourceKey|connection|example.invalid|permissions|token|rating/)
  await history(as, 403)
  await undo(page, {}, 403, as)
  await from.stop()
  await f.stop()
  await f.start(admin)
  const current = await f.login('admin')
  const offline = await history(current)
  assert.deepEqual(offline, page)
  assert.deepEqual(await f.call('sources', undefined, 200, current), { sources: [] })
  assert.ok((await f.api('auth/me', { token: current })).canReviewTransfers)
  await undo(page, { confirm: false }, 400, current)
  assert.deepEqual(await undo(page, {}, 200, current), { removed: 1 })
  await undo(page, {}, 409, current)
  assert.equal((await f.query(as)).total, 0)
  await f.api('books/' + id, { token: as, status: 404 })
  await f.api('auth/api-key', { token: one, status: 401 })
  assert.equal((await f.api('auth/api-key', { token: two })).libraryId, other.id)
  const west = (await f.api('enve/admin/accounts', { token: current })).accounts.find(row => row.id === local.id)
  await f.api('enve/admin/accounts/' + west.id, { token: current, method: 'PATCH',
    body: { revision: west.revision, libraryIds: [1, other.id] } })
  assert.equal((await f.query(as)).items[0].rating, 4)
  assert.equal((await history(current)).total, 0)
})

test('grant previews reject unlinked readers, changed assignments, restricted downloads and superseded consent', async t => {
  const { f, from, linked, initial, update, local, source, reader, review, apply, history, fields, as, base, grant } = await grantSetup(t)
  await review({ sourceKeys: [] }, 400)
  await review({ sourceKeys: [...fields.sourceKeys, ...fields.sourceKeys] }, 400)
  await review({ sourceKeys: [initial.items.find(row => row.username === 'admin').sourceKey] }, 409)
  await review({ revision: initial.revision }, 409)
  await f.call('reader-grant-preview', fields, 403, as)
  const old = await review()
  const fresh = await review()
  await apply(old, {}, 409)
  await managedEdition(f.url(), f.token, 'Coastal.epub', epub)
  await apply(fresh, {}, 409)
  const current = await review()
  await update(f, local, { permissions: { canUpload: true } })
  await apply(current, {}, 409)
  const updated = await f.call('readers', base)
  const ready = await grant(updated).review()
  await update(from, source, { permissions: { canDownload: false } })
  await grant(updated).apply(ready, {}, 409)
  const blocked = await f.call('readers', base)
  const row = blocked.items.find(item => item.linked)
  assert.match(row.grantReason, /downloads/)
  assert.ok(!row.canGrant)
  await review({ revision: blocked.revision }, 409)
  assert.equal((await history()).total, 0)
  assert.deepEqual((await reader()).libraryIds, local.libraryIds)
  assert.ok(linked.items.some(item => item.canGrant))
})

test('grant batches validate every selected link and cannot remove manually restored access or the last library', async t => {
  const { f, from, add, other, link, base, grant, update, reader, history, undo } = await grantSetup(t)
  await add(from, 'second', 1, {})
  const local = await add(f, 'second', other.id, {})
  const report = await link('second', local.id, await f.call('readers', base))
  const both = grant(report)
  const plan = await both.review()
  assert.equal(plan.readers.length, 2)
  await both.apply(plan, { sourceKeys: both.fields.sourceKeys.slice(1) }, 409)
  assert.deepEqual(await both.apply(plan), { granted: 2 })
  const active = await history()
  assert.equal(active.items.length, 2)
  const one = await update(f, await reader(), { libraryIds: [1] })
  await undo(active, {}, 409)
  const now = await history()
  assert.equal(now.items.find(item => item.username === 'west').canUndo, false)
  await undo(now, {}, 409)
  assert.equal((await history()).total, 2)
  const two = await update(f, one, { libraryIds: [1, other.id] })
  assert.equal((await history()).total, 2)
  const three = await update(f, two, { libraryIds: [other.id] })
  await update(f, three, { libraryIds: [1, other.id] })
  const last = await history()
  assert.equal(last.total, 1)
  assert.equal(last.items[0].username, 'second')
  await undo(active, {}, 409)
  await undo(last)
  assert.deepEqual((await reader()).libraryIds, [1, other.id])
  assert.equal((await history()).total, 0)
})

test('Grimmory access reviews are session bound and exclude demo accounts', async t => {
  const { state, call, request, api, token, login } = await grimmory(t)
  state.permissions.admin = true
  const permissions = { admin: false, canDownload: true }
  state.users = [{ id: 7, username: 'Rae', permissions, assignedLibraries: [{ id: 1 }] }]
  const other = await api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Second' } })
  const local = await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'riley', password, email: 'riley@example.invalid', libraryIds: [other.id], permissions: { canDownload: true } } })
  const { destination } = await call('preview', request)
  const args = { ...request, audienceRevision: destination.audienceRevision }
  const first = await call('readers', args)
  const sourceKey = first.items.find(row => row.username === 'Rae').sourceKey
  const linked = await call('reader-link', { ...args, revision: first.revision, sourceKey, accountId: local.id })
  const fields = { ...args, revision: linked.revision, sourceKeys: [sourceKey] }
  const { revision } = await call('reader-grant-preview', fields)
  const second = await login('admin')
  const { connection } = await call('connect', { ...admin, source: 'grimmory' }, 200, second)
  const body = { ...fields, grantRevision: revision, confirm: true }
  await call('reader-grant-apply', { ...body, connection }, 409, second)
  permissions.demoUser = true
  await call('reader-grant-apply', body, 409)
  const limited = await call('readers', args)
  assert.ok(!limited.items.find(row => row.linked).canGrant)
  await call('reader-grant-preview', { ...fields, revision: limited.revision }, 409)
  assert.equal((await call('reader-grants')).total, 0)
  permissions.demoUser = false
  const plan = await call('reader-grant-preview', fields)
  assert.deepEqual(await call('reader-grant-apply', { ...body, grantRevision: plan.revision }), { granted: 1 })
  assert.equal((await call('reader-grants')).items[0].provider, 'grimmory')
})

test('removing several grants for one reader must leave a library across the whole selection', async t => {
  const { f, local, apply, review, base, update, reader, history, undo } = await grantSetup(t)
  await apply(await review())
  const third = await f.api('enve/admin/libraries', { token: f.token, method: 'POST', status: 201, body: { name: 'Third' } })
  const request = { ...base, destinationId: third.id }
  const { destination } = await f.call('preview', request)
  request.audienceRevision = destination.audienceRevision
  const first = await f.call('readers', request)
  const sourceKey = first.items.find(item => item.username === 'east').sourceKey
  const linked = await f.call('reader-link', { ...request, revision: first.revision, sourceKey, accountId: local.id })
  const fields = { ...request, revision: linked.revision, sourceKeys: [sourceKey] }
  const plan = await f.call('reader-grant-preview', fields)
  await f.call('reader-grant-apply', { ...fields, grantRevision: plan.revision, confirm: true })
  await update(f, await reader(), { libraryIds: [1, third.id] })
  const page = await history()
  assert.equal(page.total, 2)
  assert.ok(page.items.every(entry => entry.canUndo && entry.libraryCount === 2 && entry.grantedBy === 'admin'))
  await undo(page, {}, 409)
  assert.deepEqual((await reader()).libraryIds, [1, third.id])
  await undo(page, { ids: [page.items.find(row => row.library === 'Third').id] })
  assert.deepEqual((await reader()).libraryIds, [1])
  assert.equal((await history()).items[0].canUndo, false)
})

async function household(t) {
  const { f, from, base, apply, review, as, history, reader, other, update } = await grantSetup(t)
  await apply(await review())
  await managedEdition(from.url(), from.token, 'Almanac.epub', epub)
  await managedEdition(from.url(), from.token, 'Coast.pdf', Buffer.from('%PDF-1.5\nCoast\n%%EOF'))
  const { items } = await f.call('preview', base)
  const first = await f.copy(base, items.find(item => item.bytes === epub.length))
  const second = await f.copy(base, items.find(item => item.bytes !== epub.length))
  assert.equal(first.state, 'completed')
  assert.equal(second.state, 'completed')
  const runIds = [first.runId, second.runId]
  const plan = (fields, status, token) => f.call('rollback/review', { runIds, ...fields }, status, token)
  const commit = (review, changes, status, token) => f.call('rollback/apply', {
    runIds, revision: review.revision, bookIds: [first.bookId, second.bookId], clubIds: [],
    grantIds: review.grants.items.map(row => row.id), confirm: true, ...changes,
  }, status, token)
  async function importClub(token = f.token, name = 'Harbor') {
    const fields = { libraryId: 1, document: { schema: 'enve-club-list-v1', omitted: 0, name,
      items: [{ title: 'Coastal Almanac', authors: ['Avery Lane'], formats: ['EPUB'], stage: 'reading' }] } }
    const post = (route, body) => f.api('enve/club-import/' + route, { token, body, method: 'POST' })
    const { revision } = await post('preview', fields)
    return (await post('apply', { ...fields, revision, choices: [{ row: 0, bookId: first.bookId }] })).id
  }
  return { f, from, as, first, second, runIds, plan, commit, importClub, history, reader, other, update, base }
}

test('offline household rollback jointly hides copies, closes a private list and revokes only confirmed access', async t => {
  const { f, from, as, first, runIds, plan, commit, importClub, history } = await household(t)
  assert.ok((await f.api('enve')).features.includes('migration-rollback-v1'))
  const { routes } = await f.api('enve/endpoints')
  for (const route of ['review', 'apply']) assert.ok(routes.POST.includes(path + 'rollback/' + route))
  const club = await importClub()
  const key = await f.api('enve/api-keys', { token: as, method: 'POST', status: 201,
    body: { label: 'Primary', password, libraryId: 1, days: 30, download: false } })
  const runs = (await f.call('transfers')).items
  assert.ok(runs[0].rollbackGroup && runs[0].rollbackGroup === runs[1].rollbackGroup)
  const ordinary = await f.call('transfers/review', { runId: first.runId })
  assert.equal(ordinary.items[0].status, 'protected')
  const before = await plan()
  assert.equal(before.runs.length, 2)
  assert.equal(before.grants.total, 1)
  assert.equal(before.grants.items[0].username, 'west')
  assert.deepEqual(before.clubs, [{ id: club, name: 'Harbor', picks: 1 }])
  assert.deepEqual(before.items.find(item => item.bookId === first.bookId).clubIds, [club])
  assert.doesNotMatch(JSON.stringify(before), /scope|east|permissions|secret|connection|token|example.invalid/)
  await commit(before, {}, 409)
  assert.equal((await f.query(as)).total, 2)
  assert.equal((await history()).total, 1)
  assert.equal((await f.api('clubs', { token: f.token })).length, 1)
  await from.stop()
  await f.stop()
  await f.start(admin)
  const token = await f.login('admin')
  const opts = { clubIds: [club] }
  await commit(before, opts, 409, token)
  const live = await plan({}, 200, token)
  assert.deepEqual(await commit(live, opts, 200, token), { hidden: 2, closed: 1, revoked: 1 })
  await commit(live, opts, 409, token)
  assert.equal((await f.query(token)).total, 0)
  assert.equal((await f.api('clubs', { token })).length, 0)
  assert.equal((await history(token)).total, 0)
  await f.api('auth/api-key', { token: key.token, status: 401 })
  for (const runId of runIds) {
    const view = await f.call('transfers/review', { runId }, 200, token)
    assert.equal(view.hidden, 1)
    await f.call('transfers/apply', { runId, revision: view.revision, action: 'restore', bookIds: [view.items[0].bookId] }, 200, token)
  }
  assert.equal((await f.query(token)).total, 2)
  assert.equal((await f.query(as)).total, 0)
  assert.ok(await importClub(token) > club)
})

test('rollback rejects cross-account reviews, forged IDs, duplicate runs and changed permissions', async t => {
  const { f, as, runIds, plan, commit, importClub, history, reader, update } = await household(t)
  const club = await importClub()
  await plan({}, 403, as)
  await plan({ runIds: [] }, 400)
  await plan({ runIds: [runIds[0], runIds[0]] }, 400)
  await plan({ runIds: Array.from({ length: 26 }, () => randomUUID()) }, 400)
  await plan({ grantPage: -1 }, 400)
  const before = await plan()
  await commit(before, { clubIds: [club] }, 403, as)
  await commit(before, { clubIds: [club], confirm: false }, 400)
  await commit(before, { clubIds: [club], bookIds: [10000] }, 409)
  await commit(before, { clubIds: [club + 1] }, 409)
  await commit(before, { clubIds: [club], grantIds: [randomUUID()] }, 409)
  await commit(before, { clubIds: [club], runIds: runIds.slice(0, 1) }, 409)
  await commit(before, { bookIds: [], grantIds: [] }, 400)
  await f.api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201, body: {
    username: 'partner', email: 'partner@example.invalid', password, libraryIds: [], admin: true,
  } })
  await plan({}, 404, await f.login('partner'))
  const revised = await plan()
  await update(f, await reader(), { permissions: { canEditMetadata: true } })
  await commit(revised, { clubIds: [club] }, 409)
  assert.equal((await f.query(as)).total, 2)
  assert.equal((await history()).total, 1)
  assert.equal((await f.api('clubs', { token: f.token })).length, 1)
})

test('rollback protects private activity and clubs once discussed, shared or owned by another reader', async t => {
  const { f, as, plan, commit, importClub, first, second } = await household(t)
  const club = await importClub()
  const before = await plan()
  const post = (route, body, status = 204) => f.api('clubs/' + club + '/' + route,
    { method: 'POST', token: f.token, body, status })
  const invite = await post('invite', {}, 200)
  await post('revoke-invite', { expiresAt: invite.expiresAt })
  await commit(before, { clubIds: [club] }, 409)
  const protectedClub = await plan()
  assert.deepEqual(protectedClub.clubs, [])
  assert.equal(protectedClub.items.find(item => item.bookId === first.bookId).status, 'protected')
  const next = await importClub(as, 'Private group')
  const pickId = (await f.api('clubs/' + next, { token: as })).current.id
  await f.api('clubs/' + next + '/discuss', { token: as, method: 'POST', status: 204,
    body: { pickId, checkpoint: 0, body: 'A private discussion' } })
  await f.api('books/' + second.bookId + '/personal-rating', { token: as, method: 'PATCH', status: 204, body: { rating: 4 } })
  await commit(protectedClub, { bookIds: [second.bookId] }, 409)
  const protectedPlan = await plan()
  assert.ok(protectedPlan.items.every(item => item.status === 'protected'))
  assert.doesNotMatch(JSON.stringify(protectedPlan), /Private group|discussion|rating|Harbor/)
  await commit(protectedPlan, { clubIds: [next] }, 409)
  assert.equal((await f.query(as)).total, 2)
  assert.equal((await f.api('clubs/' + next, { token: as })).current.posts[0].body, 'A private discussion')
})

test('rollback refuses unrelated origins and leaves untracked grants and existing copies alone', async t => {
  const { f, from, first, runIds, base, plan, commit, as, history } = await household(t)
  const other = await from.api('enve/admin/libraries', { token: from.token, method: 'POST', status: 201, body: { name: 'Other' } })
  await managedEdition(from.url(), from.token, 'Again.epub', epub, other.id)
  const request = { ...base, libraryId: String(other.id) }
  const same = await f.copy(request, (await f.call('preview', request)).items[0])
  assert.equal(same.bookId, first.bookId)
  const source = await plan({ runIds: [same.runId] })
  assert.equal(source.grants.total, 0)
  assert.equal(source.items[0].status, 'existing')
  const runs = (await f.call('transfers')).items
  assert.notEqual(runs[0].rollbackGroup, runs[1].rollbackGroup)
  await plan({ runIds: [...runIds, same.runId] }, 409)
  const before = await plan()
  assert.equal(before.items.find(row => row.bookId === first.bookId).status, 'protected')
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  db.exec('DELETE FROM local_grant_origins')
  db.close()
  const legacy = await plan()
  assert.equal(legacy.grants.total, 0)
  await commit(legacy, { grantIds: [before.grants.items[0].id], bookIds: [] }, 409)
  assert.equal((await history()).total, 1)
  assert.equal((await f.query(as)).total, 2)
})

test('a failed final grant removal rolls back earlier club closures and all copy changes', async t => {
  const { f, as, plan, commit, importClub, history } = await household(t)
  const club = await importClub()
  const current = await plan()
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`CREATE TRIGGER interrupt_rollback BEFORE DELETE ON local_account_libraries
      BEGIN SELECT RAISE(ABORT,'test interruption'); END`)
    await commit(current, { clubIds: [club] }, 500)
    assert.equal((await f.query(as)).total, 2)
    assert.equal((await history()).total, 1)
    assert.equal((await f.api('clubs/' + club, { token: f.token })).name, 'Harbor')
    assert.equal((await closedLists(f)).total, 0)
    assert.deepEqual(await plan(), current)
  } finally {
    db.exec('DROP TRIGGER interrupt_rollback')
    db.close()
  }
  assert.deepEqual(await commit(current, { clubIds: [club] }), { hidden: 2, closed: 1, revoked: 1 })
})

test('partial rollback leaves unselected copies, grants, private lists and reading state intact', async t => {
  const { f, as, first, second, plan, commit, importClub, reader, update } = await household(t)
  const club = await importClub()
  const before = await plan()
  await update(f, await reader(), { libraryIds: [1] })
  await commit(before, { clubIds: [club] }, 409)
  const active = await plan()
  assert.equal(active.grants.items[0].canUndo, false)
  await commit(active, { clubIds: [club] }, 409)
  const keep = { bookIds: [second.bookId], grantIds: [] }
  assert.deepEqual(await commit(active, keep), { hidden: 1, closed: 0, revoked: 0 })
  assert.deepEqual((await f.query(as)).items.map(item => item.id), [first.bookId])
  const room = await f.api('clubs/' + club, { token: f.token })
  await f.api('clubs/' + club + '/discuss', { token: f.token, method: 'POST', status: 204,
    body: { pickId: room.current.id, checkpoint: 0, body: 'Private note' } })
  const next = await plan()
  assert.deepEqual(next.clubs, [])
  assert.equal(next.items.find(item => item.bookId === first.bookId).status, 'protected')
  assert.equal(next.items.find(item => item.bookId === second.bookId).status, 'hidden')
  assert.doesNotMatch(JSON.stringify(next), /Private note|Harbor/)
  await commit(next, { bookIds: [], grantIds: [], clubIds: [club] }, 409)
  assert.equal((await f.api('clubs/' + club, { token: f.token })).current.posts[0].body, 'Private note')
})

test('rollback bounds grant pages, rejects stale grant IDs and limits the combined edition count', async t => {
  const { f, plan, commit, first } = await household(t)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 3 UNION ALL SELECT i+1 FROM n WHERE i<27)
      INSERT INTO local_accounts(id,username,name,password) SELECT i,'Reader'||i,'Reader'||i,'unused' FROM n;
      INSERT INTO local_account_libraries(account,library) SELECT id,1 FROM local_accounts WHERE id>2;
      INSERT INTO local_account_libraries(account,library) SELECT id,2 FROM local_accounts WHERE id>2;`)
    const grant = db.prepare(`INSERT INTO local_migration_grants(id,owner,account,library,provider,createdAt)
      VALUES(?,1,?,1,'enve','2026-12-01T10:00:00.000Z')`)
    const origin = db.prepare('INSERT INTO local_grant_origins(grantId,scope) SELECT ?,scope FROM local_transfer_runs WHERE runId=?')
    for (let i = 3; i <= 27; i++) {
      const id = randomUUID()
      grant.run(id, i)
      origin.run(id, first.runId)
    }
    const start = await plan()
    const last = await plan({ grantPage: 1 })
    assert.equal(start.grants.total, 26)
    assert.equal(start.grants.items.length, 25)
    assert.equal(last.grants.items.length, 1)
    const selection = { bookIds: [], grantIds: [last.grants.items[0].id] }
    await commit(start, selection, 409)
    await commit(last, selection, 409)
    assert.deepEqual(await commit(last, { ...selection, grantPage: 1 }), { revoked: 1, hidden: 0, closed: 0 })
    assert.equal((await plan({ grantPage: 1 })).grants.page, 0)
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<499)
      INSERT INTO local_transfer_entries(runId,book,created) SELECT ?,?,0 FROM n`).run(first.runId, first.bookId)
    await plan({}, 413)
  } finally {
    db.close()
  }
})

test('Grimmory reading import previews a private account, rechecks grants and undoes only imported data', async t => {
  const f = await grimmory(t)
  const { book, state, api } = f
  book.metadata.title = 'Coastal Almanac'
  book.alternativeFormats = []
  book.personalRating = 9
  book.readStatus = 'READ'
  book.dateFinished = '2024-01-31T10:00:00Z'
  book.shelves = [
    { id: 1, userId: 3, publicShelf: false, name: 'Coast' },
    { id: 2, userId: 3, publicShelf: true, name: 'Public' },
    { id: 3, userId: 4, publicShelf: false, name: 'Private' },
    { id: 4, userId: 3, publicShelf: false, name: 'Kobo' },
  ]
  state.sessions = [{ bookId: 7, id: 10, bookType: 'EPUB', startTime: '2024-01-31T09:59:00Z',
    endTime: book.dateFinished, durationSeconds: 60, endProgress: 100, endLocation: 'private location' }]
  const bookId = await managedEdition(f.url(), f.token, 'Almanac.epub', epub)
  await api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201,
    body: { username: 'riley', password, email: 'riley@example.invalid', libraryIds: [1] } })
  const token = await f.login('riley')
  const me = await api('auth/me', { token })
  assert.match(me.grimmoryReadingImportOrigin, /\/books$/)
  assert.equal(me.readingImportOrigin, undefined)
  assert.ok((await api('enve')).features.includes('grimmory-reading-import-v1'))
  const send = (path, body, status = 200, as = token) => api('enve/sources/grimmory/live' + path,
    { token: as, method: 'POST', body, status })
  const signIn = async () => ({ ...selection, connection: (await send('/libraries', admin)).connection })
  await send('/libraries', { ...admin, url: 'https://other.invalid' }, 400)
  await send('', f.request, 400)
  await send('', { ...selection, connection: f.request.connection }, 403)
  const request = await signIn()
  await send('', request, 403, f.token)
  await send('', request, 403, await f.login('riley'))
  const preview = await send('', request)
  assert.deepEqual(preview.source.skipped, { statuses: 0, sessions: 0 })
  assert.equal(state.sessionReads, undefined)
  assert.equal(preview.source.username, 'sam')
  await send('', request, 403)
  state.revoke = true
  await send('', { ...await signIn(), includeSessions: true }, 403)
  state.permissions.canDownload = true
  state.revoke = false
  state.sessions[0].bookId = 8
  await send('', { ...await signIn(), includeSessions: true }, 409)
  state.sessions[0].bookId = 7
  book.readStatus = 'WONT_READ'
  state.sessions.push({ ...state.sessions[0], id: 11, bookType: null })
  const incomplete = await send('', { ...await signIn(), includeSessions: true })
  assert.deepEqual(incomplete.source.skipped, { statuses: 1, sessions: 1 })
  book.readStatus = 'READ'
  const plan = await send('', { ...await signIn(), includeSessions: true })
  assert.doesNotMatch(JSON.stringify(plan), /private location|secret-refresh|accessToken|refreshToken|"Kobo"|"Public"|"Private"/)
  assert.match(JSON.stringify(plan), /"Coast"/)
  const rating = async user => (await f.query(user)).items[0].rating
  assert.equal(await rating(token) ?? null, null)
  const apply = (plan, as = token, status = 200) => api('enve/catalog-import/apply', { token: as, method: 'POST', status,
    body: { plan, choices: [{ row: 0, bookId }] } })
  await apply(plan.plan, f.token, 404)
  const result = await apply(plan.plan)
  assert.equal(result.counts.ratings, 1)
  assert.equal(result.counts.statuses, 1)
  assert.equal(result.counts.finishes, 1)
  assert.equal(result.counts.sessions, 1)
  assert.equal(await rating(token), 4.5)
  assert.equal(await rating(f.token) ?? null, null)
  const retry = await send('', { ...await signIn(), includeSessions: true })
  const again = await apply(retry.plan)
  assert.equal(again.counts.sessions, 0)
  assert.equal(again.counts.finishes, 0)
  await api('enve/catalog-import/' + result.run + '/undo', { method: 'POST', token, body: {} })
  assert.equal(await rating(token) ?? null, null)
})

test('Grimmory imports separate reading and listening sessions for a shared title and keeps later edits', async t => {
  const { url, api, state, book, token, data } = await grimmory(t)
  const textId = await managedEdition(url(), token, 'Almanac.epub', epub)
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2',
    '-metadata', 'title=Coastal Almanac', '-metadata', 'artist=Avery Lane', '-f', 'mp3', '-'])
  const audioId = await managedEdition(url(), token, 'Almanac.mp3', audio)
  book.metadata.title = 'Coastal Almanac'
  book.readStatus = 'RE_READING'
  book.personalRating = 8
  book.shelves = [{ id: 23, name: 'By the sea', userId: 3, publicShelf: false }]
  book.alternativeFormats = [{ id: 9, bookType: 'AUDIOBOOK', extension: 'mp3' }]
  state.sessions = ['EPUB', 'AUDIOBOOK'].map((bookType, i) => ({
    id: i + 1, bookId: 7, bookType, durationSeconds: 2,
    startTime: '2026-01-02T12:00:00Z', endTime: '2026-01-02T12:00:02Z',
  }))
  const post = (path, body) => api('enve/' + path, { method: 'POST', token, body })
  const { connection } = await post('sources/grimmory/live/libraries', admin)
  const { plan, items } = await post('sources/grimmory/live', { connection, ...selection, includeSessions: true })
  assert.deepEqual(items.map(row => row.candidates.map(b => b.id)), [[textId], [audioId]])
  const result = await post('catalog-import/apply', { plan,
    choices: [textId, audioId].map((bookId, row) => ({ row, bookId })),
    collectionMappings: [{ sourceId: 23, createName: 'Coastal reading' }] })
  assert.equal(result.counts.sessions, 2)
  assert.equal(result.counts.ratings, 1)
  assert.equal(result.counts.statuses, 1)
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const activity = () => db.prepare('SELECT book,data FROM activity ORDER BY book').all().map(row => [row.book, JSON.parse(row.data).sessionType])
  assert.deepEqual(activity(), [[textId, 'read'], [audioId, 'listen']])
  const shelf = async () => (await api('collections', { token })).find(row => row.name === 'Coastal reading')
  assert.equal((await shelf()).bookCount, 2)
  await api('books/' + textId + '/personal-rating', { token, method: 'PATCH', status: 204, body: { rating: 5 } })
  await post('catalog-import/' + result.run + '/undo', {})
  assert.deepEqual(activity(), [])
  assert.equal(await shelf(), undefined)
  assert.equal(db.prepare('SELECT rating FROM reader_state WHERE book=?').get(textId).rating, 5)
})

test('Grimmory history paginates both books and sessions, refusing changing or oversized snapshots', async () => {
  const book = { libraryId: 3, readStatus: 'PAUSED', personalRating: 3, dateFinished: '2025-10-11T10:30:00.123456Z',
    primaryFile: { id: 5, bookType: 'MOBI', extension: 'mobi' } }
  const page = (number, content, totalElements = 101) => ({ page: { size: 100, number, totalElements }, content })
  const first = page(0, Array.from({ length: 100 }, (_, i) => ({ ...book, id: i + 1 })))
  const second = page(1, [{ ...book, id: 101 }])
  const read = last => grimmoryHistory(async path => {
    assert.match(path, /^books\/page\?facet=library:3&sort=addedOn&size=100&page=[01]$/)
    return path.endsWith('0') ? first : last
  }, 3, 7)
  await assert.rejects(read(page(1, [{ ...book, id: 1 }])), { status: 409 })
  await assert.rejects(read(page(1, [], 100)), { status: 409 })
  await assert.rejects(read(page(1, [{ ...book, id: 101, libraryId: 4 }])), { status: 502 })
  await assert.rejects(grimmoryHistory(async () => page(0, [], 5001), 3, 7), { status: 413 })
  const document = await read(second)
  assert.equal(document.books.length, 101)
  const sample = { ...document, books: document.books.slice(-1) }
  const entry = { bookId: 101, bookType: 'MOBI', durationSeconds: 30,
    startTime: '2025-10-11T10:29:30Z', endTime: '2025-10-11T10:30:00Z' }
  const sessions = last => grimmorySessions(async path => path.endsWith('0')
    ? page(0, Array.from({ length: 100 }, (_, i) => ({ ...entry, id: i + 1 })))
    : page(1, [{ ...entry, id: last }]), sample, () => {})
  await assert.rejects(sessions(1), { status: 409 })
  await sessions(101)
  const [row] = importRows(sample)
  assert.equal(row.sessions.length, 101)
  assert.equal(row.sessions[0].format, 'epub')
  assert.equal(row.rating, 1.5)
  assert.equal(row.status.status, 'on_hold')
  assert.deepEqual(row.finishes, ['2025-10-11T10:30:00.123Z'])
})

test('Grimmory folder positions and bookmarks follow the verified track and reject a changed recording', async t => {
  const f = await grimmory(t)
  const { grimmoryReadingImportOrigin } = await f.api('auth/me', { token: f.token })
  const album = join(f.media, 'Ocean')
  await mkdir(album)
  for (const [index, hz] of [440, 660].entries()) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=' + hz + ':duration=2', '-metadata', 'album=Ocean', '-metadata', 'artist=Avery Lane', join(album, (index + 1) + '.mp3')])
  await f.stop()
  await f.start({ ...admin, folders: f.folders, siloClients: true }, undefined, { grimmoryImportUrl: grimmoryReadingImportOrigin })
  const base = f.url().replace('/v1/', '/v2/')
  const session = await (await fetch(base + 'auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(admin),
  })).json()
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token, 'X-Profile-Id': session.user.id }
  const snapshot = async (request_id, status = 201) => {
    const response = await fetch(base + 'sync/progress/snapshots', { headers, method: 'POST', body: JSON.stringify({ request_id }) })
    assert.equal(response.status, status)
    return response.json()
  }
  const before = randomUUID()
  const initial = await snapshot(before)
  assert.equal(initial.item_count, 0)
  const token = await f.login('admin')
  await f.rescan(token)
  const [local] = (await f.query(token)).items
  const root = 'audiobooks/' + local.id + '/'
  const media = await f.api(root + 'manifest', { token })
  assert.equal(media.assets.length, 2)
  f.state.tracks = await Promise.all(media.assets.map(async (asset, index) => ({
    durationMs: asset.durationMs, data: await readFile(join(album, (index + 1) + '.mp3')),
  })))
  f.book.primaryFile = { id: 8, folderBased: true, bookType: 'AUDIOBOOK' }
  f.book.alternativeFormats = []
  f.book.metadata.title = local.title
  f.book.metadata.authors = local.authors
  f.book.audiobookProgress = { trackIndex: 1, positionMs: 513, percentage: 62 }
  f.book.lastReadTime = '2025-05-05T12:00:00Z'
  f.state.bookmarks = [{ id: 4, bookId: 7, userId: 3, positionMs: 901, trackIndex: 1, title: 'Second track' }]
  const post = (path, body) => f.api('enve/' + path, { token, method: 'POST', body })
  const preview = async () => {
    const { connection } = await post('sources/grimmory/live/libraries', admin)
    return post('sources/grimmory/live', { ...selection, connection, includeMarks: true, includePositions: true })
  }
  const apply = plan => post('catalog-import/apply', { plan, choices: [{ row: 0, bookId: local.id }] })
  const original = await preview()
  assert.equal(original.items[0].target.id, local.id)
  assert.doesNotMatch(JSON.stringify(original), /Second track/)
  const result = await apply(original.plan)
  assert.equal(result.counts.audioPositions, 1)
  assert.equal(result.counts.audioBookmarks, 1)
  await snapshot(before, 409)
  const after = randomUUID()
  const imported = await snapshot(after)
  assert.notEqual(initial.generation, imported.generation)
  assert.equal(imported.item_count, 1)
  const playback = await f.api(root + 'playback-state', { token })
  assert.equal(playback.assetId, media.assets[1].assetId)
  assert.equal(playback.positionMs, 513)
  const bookmarks = () => f.api(root + 'bookmarks', { token })
  assert.equal((await bookmarks())[0].positionMs, media.assets[1].startMs + 901)
  await post('catalog-import/' + result.run + '/undo', {})
  assert.deepEqual(await bookmarks(), [])
  await snapshot(after, 409)
  const undone = await snapshot(randomUUID())
  assert.notEqual(imported.generation, undone.generation)
  assert.equal(undone.item_count, 0)
  f.state.tracks[1].data[0] ^= 1
  const changed = await preview()
  assert.equal(changed.items[0].status, 'review')
  const rejected = await apply(changed.plan)
  assert.equal(rejected.counts.rejectedPositions, 1)
  assert.equal(rejected.counts.skippedMarks, 1)
  assert.deepEqual(await bookmarks(), [])
})

test('Grimmory EPUB chapter locations must resolve in the identical destination and never retain legacy coordinates', async t => {
  const { api, book, url, token, state } = await grimmory(t)
  book.metadata.title = 'Coastal Almanac'
  book.alternativeFormats = []
  book.lastReadTime = '2025-08-01T04:02:00Z'
  book.epubProgress = { href: 'Chapter%20One%2B.xhtml', contentSourceProgressPercent: 20, percentage: 84 }
  state.annotations = [{ id: 3, bookId: 7, userId: 3, cfi: 'legacy', text: 'harbor', note: 'Private note' }]
  const bookId = await managedEdition(url(), token, 'Almanac.epub', epub)
  const post = (path, body, status = 200) => api('enve/' + path, { token, method: 'POST', body, status })
  const preview = async (status = 200) => {
    const { connection } = await post('sources/grimmory/live/libraries', admin)
    return post('sources/grimmory/live', { connection, ...selection, includeMarks: true, includePositions: true }, status)
  }
  const apply = plan => post('catalog-import/apply', { plan, choices: [{ row: 0, bookId }] })
  state.annotations[0].userId = 8
  await preview(502)
  state.annotations[0].userId = 3
  const first = await preview()
  assert.doesNotMatch(JSON.stringify(first), /Private note|legacy/)
  const result = await apply(first.plan)
  assert.equal(result.counts.textPositions, 1)
  assert.equal(result.counts.unplacedHighlights, 1)
  const progress = async () => (await api('reading-progress?bookId=' + bookId, { token })).items[0].text
  const current = await progress()
  assert.equal(current.locator.href, 'OPS/Chapter%20One%2B.xhtml')
  assert.equal(current.locator.locations.progression, 0.2)
  const notes = () => api('books/' + bookId + '/annotations', { token })
  assert.equal((await notes())[0].note, 'Private note')
  assert.doesNotMatch(JSON.stringify(await notes()), /legacy/)
  await post('catalog-import/' + result.run + '/undo', {})
  assert.deepEqual(await notes(), [])
  assert.deepEqual(await progress(), {})
  book.epubProgress.href = 'Missing.xhtml'
  const missing = await apply((await preview()).plan)
  assert.equal(missing.counts.rejectedPositions, 1)
  assert.deepEqual(await progress(), {})
})

test('Grimmory whole-second metadata can resume an identical single recording', async t => {
  const { book, api, token, state, url } = await grimmory(t)
  state.audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2.6',
    '-metadata', 'title=Harbor', '-metadata', 'artist=Avery Lane', '-f', 'mp3', '-'])
  state.durationMs = 2000
  const bookId = await managedEdition(url(), token, 'Harbor.mp3', state.audio)
  book.primaryFile = null
  book.lastReadTime = '2025-05-05T12:00:00Z'
  book.audiobookProgress = { positionMs: 1250, percentage: 50 }
  const post = (path, body) => api('enve/' + path, { token, method: 'POST', body })
  const { connection } = await post('sources/grimmory/live/libraries', admin)
  const { plan, items } = await post('sources/grimmory/live', { ...selection, connection, includePositions: true })
  assert.equal(items[0].target.id, bookId)
  const result = await post('catalog-import/apply', { plan, choices: [{ row: 0, bookId }] })
  assert.equal(result.counts.audioPositions, 1)
  assert.equal((await api('audiobooks/' + bookId + '/playback-state', { token })).globalPositionMs, 1250)
})

test('PDF drawing imports are private, opt-in, file verified, repeatable and reversible', async t => {
  const { api, book, url, token, state, login, data } = await grimmory(t)
  book.primaryFile = { id: 8, extension: 'pdf', bookType: 'PDF', fileName: 'Harbor.pdf' }
  book.alternativeFormats = []
  state.pdf = pdfFixture(['BT /F1 12 Tf 10 180 Td (Harbor) Tj ET'])
  const bookId = await managedEdition(url(), token, 'Harbor.pdf', state.pdf)
  const post = (path, body) => api('enve/' + path, { token, method: 'POST', body })
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'second', password, email: 'second@example.invalid', libraryIds: [1], permissions: { canDownload: true } } })
  const second = await login('second')
  const notes = user => api('books/' + bookId + '/annotations', { token: user })
  const preview = async (includeMarks = true) => {
    const { connection } = await post('sources/grimmory/live/libraries', admin)
    return post('sources/grimmory/live', { connection, ...selection, includeMarks })
  }
  const apply = async () => {
    const plan = await preview()
    assert.doesNotMatch(JSON.stringify(plan), /Personal note|segmentRects/)
    return post('catalog-import/apply', { plan: plan.plan, choices: [{ row: 0, bookId }] })
  }
  await preview(false)
  assert.equal(state.pdfReads, undefined)
  await preview()
  assert.equal(state.pdfReads, 1)
  state.layer = JSON.stringify({ format: 'embedpdf', version: 1, annotations: [10, 70].map(x => ({
    annotation: { id: String(x), pageIndex: 0, type: 9, color: '#FFCC99', contents: 'Personal note',
      rect: { origin: { x, y: 97 }, size: { width: 36, height: 16 } } },
  })) })
  const result = await apply()
  await apply()
  const marks = await notes(token)
  assert.deepEqual(marks.map(m => m.geometry.rects[0]).sort((a, b) => a[0] - b[0]), [[10, 97, 36, 16], [70, 97, 36, 16]])
  assert.deepEqual(await notes(second), [])
  await post('catalog-import/' + result.run + '/undo', {})
  assert.deepEqual(await notes(token), [])
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  db.prepare('UPDATE local_books SET metadata=? WHERE id=?').run(JSON.stringify(book.metadata), bookId)
  db.close()
  state.pdf = pdfFixture([''], 'other edition')
  assert.equal((await apply()).counts.skippedMarks, 2)
  assert.deepEqual(await notes(token), [])
})

test('portable drawings accept only bounded PDF shapes', () => {
  const mark = { kind: 'annotations', format: 'pdf', fileId: 1, page: 0, text: 'Drawing' }
  const strokes = [[[1, 2], [3, 4]]]
  const invalid = [{ strokes, width: 0 }, { strokes: [Array(4097).fill([1, 2])], width: 1 },
    { rects: [[0, 0, Infinity, 3]] }, { rects: [[0, 0, 2, -1]] }, { rects: [], strokes, width: 3 }]
  const geometry = { strokes, width: 2 }
  const { items, rejected } = readPortableMarks([...invalid.map(geometry => ({ ...mark, geometry })),
    { ...mark, format: 'epub', geometry }, { ...mark, geometry: { ...geometry, ctx: 'ignored' } }])
  assert.equal(rejected, invalid.length + 1)
  assert.deepEqual(items.map(m => m.geometry), [geometry])
})

const closedLists = (f, token = f.token, page = 0, status = 200) =>
  f.call('closed-lists?page=' + page, undefined, status, token)

async function unhide(f, runId, bookId, token = f.token) {
  const view = await f.call('transfers/review', { runId }, 200, token)
  await f.call('transfers/apply', { runId, revision: view.revision, action: 'restore', bookIds: [bookId] }, 200, token)
}

test('rollback saves a closed private list for 90 days that restores once offline after its copies are visible', async t => {
  const { f, from, first, plan, commit, importClub } = await household(t)
  const club = await importClub()
  assert.deepEqual(await commit(await plan(), { clubIds: [club] }), { hidden: 2, closed: 1, revoked: 1 })
  const saved = await closedLists(f)
  assert.deepEqual({ ...saved, items: [] }, { page: 0, pages: 1, total: 1, items: [] })
  const [list] = saved.items
  assert.deepEqual(Object.keys(list).sort(), ['closedAt', 'expiresAt', 'id', 'name', 'picks', 'revision', 'unavailable'])
  assert.equal(typeof list.id, 'number')
  assert.equal(list.name, 'Harbor')
  assert.equal(list.picks, 1)
  assert.equal(list.unavailable, 1)
  assert.equal(typeof list.revision, 'string')
  assert.equal(new Date(list.closedAt).toISOString(), list.closedAt)
  assert.ok(Math.abs(Date.parse(list.closedAt) - Date.now()) < 60000)
  assert.equal(Date.parse(list.expiresAt) - Date.parse(list.closedAt), 90 * 86400000)

  await from.stop()
  await f.stop()
  await f.start(admin)
  const token = await f.login('admin')
  const restarted = await closedLists(f, token)
  assert.notEqual(restarted.items[0].revision, list.revision)
  assert.deepEqual(restarted.items, [{ ...list, revision: restarted.items[0].revision }])
  const restore = (fields, status) => f.call('closed-lists/restore',
    { id: list.id, revision: list.revision, confirm: true, ...fields }, status, token)
  await restore({ revision: restarted.items[0].revision }, 409)
  assert.equal((await f.api('clubs', { token })).length, 0)
  await unhide(f, first.runId, first.bookId, token)
  await restore({ revision: restarted.items[0].revision }, 409)
  const [visible] = (await closedLists(f, token)).items
  assert.equal(visible.id, list.id)
  assert.equal(visible.unavailable, 0)
  assert.notEqual(visible.revision, list.revision)

  const state = async () => ({
    copies: (await f.query(token)).items.map(item => item.id),
    accounts: (await f.api('enve/admin/accounts', { token })).accounts.map(({ id, libraryIds }) => ({ id, libraryIds })),
    grants: (await f.call('reader-grants', undefined, 200, token)).total,
    hidden: (await f.call('transfers/review', { runId: first.runId }, 200, token)).hidden,
  })
  const unchanged = await state()
  assert.deepEqual(unchanged.copies, [first.bookId])
  await restore({ revision: visible.revision, confirm: false }, 400)
  await restore({ revision: visible.revision, confirm: undefined }, 400)
  const { id } = await restore({ revision: visible.revision })
  assert.equal(typeof id, 'number')
  assert.notEqual(id, club)
  assert.deepEqual(await state(), unchanged)
  const room = await f.api('clubs/' + id, { token })
  assert.equal(room.name, 'Harbor')
  assert.equal(room.readers, 1)
  assert.equal(room.invitationExpiresAt, null)
  assert.equal(room.current.bookId, first.bookId)
  assert.deepEqual(room.current.posts, [])
  assert.equal((await f.api('clubs', { token })).length, 1)

  await restore({ revision: visible.revision }, 404)
  await f.call('closed-lists/discard', { id: list.id, revision: visible.revision, confirm: true }, 404, token)
  const after = await closedLists(f, token)
  assert.equal(after.total, 0)
  assert.deepEqual(after.items, [])
  assert.equal((await f.api('clubs', { token })).length, 1)
})

test('closed list recovery is administrator-only, owner-scoped, confirmed and discarded without touching copies or access', async t => {
  const { f, as, first, plan, commit, importClub, history } = await household(t)
  const club = await importClub()
  await commit(await plan(), { clubIds: [club] })
  const [list] = (await closedLists(f)).items
  const body = { id: list.id, revision: list.revision, confirm: true }
  const routes = ['restore', 'discard']
  await closedLists(f, as, 0, 403)
  for (const route of routes) await f.call('closed-lists/' + route, body, 403, as)
  await f.api('enve/admin/accounts', { token: f.token, method: 'POST', status: 201, body: {
    username: 'partner', email: 'partner@example.invalid', password, libraryIds: [], admin: true,
  } })
  const partner = await f.login('partner')
  const foreign = await closedLists(f, partner)
  assert.equal(foreign.total, 0)
  assert.deepEqual(foreign.items, [])
  for (const route of routes) {
    await f.call('closed-lists/' + route, body, 404, partner)
    await f.call('closed-lists/' + route, { ...body, confirm: false }, 400)
    await f.call('closed-lists/' + route, { ...body, revision: randomUUID() }, 409)
    await f.call('closed-lists/' + route, { ...body, id: list.id + 1000 }, 404)
  }
  assert.equal((await closedLists(f)).total, 1)

  const copies = (await f.query(f.token)).total
  const grants = (await history()).total
  const reader = (await f.query(as)).total
  assert.deepEqual(await f.call('closed-lists/discard', body), { discarded: true })
  assert.equal((await closedLists(f)).total, 0)
  for (const route of routes) await f.call('closed-lists/' + route, body, 404)
  assert.equal((await f.query(f.token)).total, copies)
  assert.equal((await history()).total, grants)
  assert.equal((await f.query(as)).total, reader)
  assert.equal((await f.api('clubs', { token: f.token })).length, 0)
  assert.equal((await f.call('transfers/review', { runId: first.runId })).hidden, 1)
})

test('reimporting the original list consumes its saved recovery', async t => {
  const { f, first, plan, commit, importClub } = await household(t)
  const club = await importClub()
  await commit(await plan(), { clubIds: [club] })
  const [list] = (await closedLists(f)).items
  await unhide(f, first.runId, first.bookId)
  const [visible] = (await closedLists(f)).items
  const reopened = await importClub()
  assert.notEqual(reopened, club)
  assert.equal((await closedLists(f)).total, 0)
  for (const revision of [list.revision, visible.revision]) {
    for (const route of ['restore', 'discard'])
      await f.call('closed-lists/' + route, { id: list.id, revision, confirm: true }, 404)
  }
  assert.equal((await f.api('clubs', { token: f.token })).length, 1)
  assert.equal((await f.api('clubs/' + reopened, { token: f.token })).name, 'Harbor')
})

test('closed lists page ten at a time and restore only upcoming meetings', async t => {
  const { f, first, plan, commit, importClub } = await household(t)
  const near = new Date(Date.now() + 86400000).toISOString()
  const later = new Date(Date.now() + 30 * 86400000).toISOString()
  async function scheduled(name, startsAt) {
    const fields = { libraryId: 1, document: { schema: 'enve-club-list-v1', omitted: 0, name, items: [{
      title: 'Coastal Almanac', authors: ['Avery Lane'], formats: ['EPUB'], stage: 'reading',
      meeting: { startsAt, checkpoint: 25 } }] } }
    const post = (route, body) => f.api('enve/club-import/' + route, { token: f.token, body, method: 'POST' })
    const { revision } = await post('preview', fields)
    return (await post('apply', { ...fields, revision, choices: [{ row: 0, bookId: first.bookId }] })).id
  }
  const ids = [await scheduled('Soon', near), await scheduled('Later', later)]
  for (let i = 0; i < 9; i++) ids.push(await importClub(f.token, 'List ' + i))
  const before = await plan()
  assert.equal(before.clubs.length, 11)
  assert.deepEqual(await commit(before, { clubIds: ids }), { hidden: 2, closed: 11, revoked: 1 })

  const start = await closedLists(f)
  const last = await closedLists(f, f.token, 1)
  assert.deepEqual([start.page, start.pages, start.total, start.items.length], [0, 2, 11, 10])
  assert.deepEqual([last.page, last.pages, last.total, last.items.length], [1, 2, 11, 1])
  const lists = [...start.items, ...last.items]
  assert.equal(new Set(lists.map(list => list.id)).size, 11)
  assert.deepEqual(lists.map(list => list.name).sort(),
    ['Later', 'Soon', ...Array.from({ length: 9 }, (_, i) => 'List ' + i)].sort())
  assert.ok(lists.every(list => list.picks === 1 && list.unavailable === 1))

  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`UPDATE local_closed_lists SET picks=json_set(picks,'$[0].startsAt','2000-01-01T00:00:00.000Z') WHERE name='Soon'`)
  } finally {
    db.close()
  }
  await unhide(f, first.runId, first.bookId)
  const current = [...(await closedLists(f)).items, ...(await closedLists(f, f.token, 1)).items]
  const restore = async name => {
    const list = current.find(row => row.name === name)
    const { id } = await f.call('closed-lists/restore', { id: list.id, revision: list.revision, confirm: true })
    return (await f.api('clubs/' + id, { token: f.token })).current
  }
  assert.equal((await restore('Soon')).meeting, null)
  const { meeting } = await restore('Later')
  assert.equal(meeting.startsAt, later)
  assert.equal(meeting.checkpoint, 25)
  assert.equal(meeting.going, 0)
  assert.equal((await closedLists(f)).total, 9)
})

test('changed editions block recovery and expired lists cannot be restored', async t => {
  const { f, first, plan, commit, importClub } = await household(t)
  const club = await importClub()
  await commit(await plan(), { clubIds: [club], bookIds: [], grantIds: [] })
  const [list] = (await closedLists(f)).items
  assert.equal(list.unavailable, 0)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.prepare('UPDATE local_books SET hash=? WHERE id=?').run('1'.repeat(64), first.bookId)
    const [changed] = (await closedLists(f)).items
    assert.equal(changed.unavailable, 1)
    for (const { revision } of [list, changed])
      await f.call('closed-lists/restore', { id: list.id, revision, confirm: true }, 409)
    db.exec("UPDATE local_closed_lists SET expiresAt='2000-01-01T00:00:00.000Z'")
    await f.call('closed-lists/restore', { id: list.id, revision: changed.revision, confirm: true }, 404)
    assert.equal((await closedLists(f)).total, 0)
    assert.equal((await f.api('clubs', { token: f.token })).length, 0)
  } finally {
    db.close()
  }
})

test('store identifiers follow a copy and flag a renamed destination for comparison', async t => {
  const source = await destination(t)
  const id = await managedEdition(source.url(), source.token, 'Coastal.epub', epub)
  const db = new DatabaseSync(join(source.data, 'native.sqlite'))
  try {
    db.prepare("UPDATE local_books SET metadata=json_set(metadata,'$.applebooksId','5123','$.googleId','Ab_X-1') WHERE id=?").run(id)
  } finally {
    db.close()
  }
  const origin = new URL(source.url()).origin
  const migrate = async () => {
    const f = await destination(t, { libraryImportUrl: origin })
    const { connection } = await f.call('connect', { ...admin, source: 'enve' })
    return { ...f, request: { ...selection, source: 'enve', connection } }
  }
  const f = await migrate()
  const plan = await f.call('preview', f.request)
  assert.equal((await f.copy(f.request, plan.items[0])).state, 'completed')
  const [saved] = (await f.query(f.token)).items
  assert.deepEqual([saved.applebooksId, saved.googleId], ['5123', 'Ab_X-1'])
  const input = { libraryId: 1, document: { schema: 'enve-catalog-v1', books: [
    { title: 'A Different Name', formats: ['epub'], externalIds: { applebooksId: '5123' }, rating: 4 },
  ] } }
  const preview = await f.api('enve/catalog-import/preview', { method: 'POST', token: f.token, body: input })
  assert.equal(preview.items[0].target.id, saved.id)
  const other = await migrate()
  const localId = await managedEdition(other.url(), other.token, 'Older.epub', epub)
  const local = new DatabaseSync(join(other.data, 'native.sqlite'))
  try {
    local.prepare("UPDATE local_books SET metadata=json_set(metadata,'$.title','Old title','$.applebooksId','5123','$.googleId','Ab_X-1') WHERE id=?").run(localId)
  } finally {
    local.close()
  }
  const [row] = (await other.call('preview', other.request)).items
  assert.equal(row.status, 'review')
  assert.deepEqual(row.comparison.matches[0].reasons, ['Same Apple Books ID', 'Same Google Books ID'])
})

test('Grimmory preview shows the catalog values applied to a new ebook without audio credits', async t => {
  const f = await grimmory(t)
  Object.assign(f.book.metadata, { description: '<p>Lake crossings</p>', subtitle: 'On the water', seriesName: 'Routes',
    seriesNumber: 0, publishedDate: '2019-01-08', categories: ['Travel'], tags: ['Ferry'], narrator: 'Sam',
    applebooksId: '42', applebooksRating: 4.8, applebooksReviewCount: 180, audibleRating: 4,
    audibleId: 'B00HARBOR1', language: 'en' })
  const [row] = (await f.call('preview', f.request)).items
  assert.deepEqual(row.catalog, { description: 'Lake crossings', subtitle: 'On the water', seriesName: 'Routes',
    seriesNumber: 0, publishedDate: '2019-01-08', categories: ['Travel'], tags: ['Ferry'], language: 'en',
    applebooksRating: { average: 4.8, count: 180, sourceId: '42' } })
  assert.equal((await f.copy(f.request, row)).state, 'completed')
  const [copy] = (await f.query(f.token, { tags: ['Ferry'] })).items
  assert.equal(copy.description, 'Lake crossings')
  assert.deepEqual(copy.applebooksRating, row.catalog.applebooksRating)
  assert.equal(copy.audibleRating, undefined)
  assert.equal(copy.personalRating ?? null, null)
  assert.equal(copy.seriesIndex, 0)
  assert.equal(copy.publishedYear, 2019)
  assert.deepEqual(copy.narrators, [])
  assert.equal(copy.audibleId, undefined)
})

test('a custom Enve cover survives a move, a source shutdown and destination restart', async t => {
  const coverEncoder = 'ffmpeg'
  const from = await destination(t, { coverEncoder })
  const id = await managedEdition(from.url(), from.token, 'Tides.epub', epub)
  const credits = { editors: ['Maya Hill'], translators: ['Toni Hill'], illustrators: ['Bo Rivers'], coverArtists: ['Lee Oakes'] }
  await from.api('books/' + id + '/metadata', { token: from.token, method: 'PATCH', body: credits })
  const { coverArt } = await from.api('books/' + id, { token: from.token })
  const put = await fetch(from.url() + 'books/' + id + '/cover', { method: 'PUT', body: coverImage('orange'),
    headers: { Authorization: 'Bearer ' + from.token, 'If-Match': '"' + coverArt.revision + '"', 'Content-Type': 'image/png' } })
  assert.ok(put.ok)
  const to = await destination(t, { coverEncoder, libraryImportUrl: new URL(from.url()).origin })
  const { connection } = await to.call('connect', { ...admin, source: 'enve' })
  const request = { ...selection, source: 'enve', connection }
  const [row] = (await to.call('preview', request)).items
  const result = await to.copy({ ...request, includeCovers: true }, row)
  assert.equal(result.coverStatus, 'copied')
  await to.call('disconnect', { connection }, 204)
  await from.stop()
  await to.stop()
  await to.start({}, undefined, { coverEncoder })
  const route = 'books/' + result.bookId
  const saved = await to.api(route, { token: to.token })
  assert.ok(saved.coverArt.custom)
  for (const [role, names] of Object.entries(credits)) {
    assert.deepEqual(row.catalog[role], names)
    assert.deepEqual(saved[role], names)
  }
  const cover = await fetch(to.url() + route + '/cover', { headers: { Authorization: 'Bearer ' + to.token } })
  assert.equal(cover.status, 200)
  assert.equal(cover.headers.get('content-type'), 'image/jpeg')
  assert.ok((await cover.arrayBuffer()).byteLength)
})

test('Grimmory cover copying uses the authenticated edition-specific endpoints', async t => {
  const f = await grimmory(t, 'ffmpeg')
  f.state.image = coverImage('orange')
  f.state.audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'mp3', 'pipe:1'])
  f.state.durationMs = 1000
  const plan = await f.call('preview', f.request)
  assert.deepEqual(f.state.fetched, [])
  const entries = plan.items.map(({ kind, itemId, revision }) => ({ kind, itemId, revision }))
  const job = await f.call('queue', { ...f.request, includeCovers: true, entries }, 202)
  let result
  for (let i = 0; i < 300; i++) {
    result = await f.call('jobs/' + job.id)
    if (result.state !== 'copying') break
    await delay(10)
  }
  assert.equal(result.state, 'completed', result.message)
  assert.deepEqual(result.results.map(row => row.coverStatus), ['copied', 'copied'])
  assert.deepEqual(f.state.fetched, ['media/book/7/cover', 'media/book/7/audiobook-cover'])
})
