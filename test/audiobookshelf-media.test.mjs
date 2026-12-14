import test from 'node:test'
import { applyDecision, checkLibrary, findReportRow } from '../web/migration-report.js'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { archive } from './epub-fixture.mjs'
import { fixture, epub, palmBook, password, coverImage } from './standalone-fixture.mjs'

const key = 'test.source.key'
const path = 'enve/admin/migration/'
const credentials = { username: 'admin', password }

async function source(t, { coverEncoder } = {}) {
  const libraryId = randomUUID()
  const itemId = randomUUID()
  const file = { ino: '541', metadata: { filename: 'Harbor.epub', ext: '.epub', size: epub.length, mtimeMs: 123,
    path: '/secret/media/book.epub' } }
  const item = { id: itemId, libraryId, mediaType: 'book',
    media: { id: randomUUID(), metadata: { title: 'Coastal Almanac', authors: [{ name: 'Avery Lane' }] }, ebookFile: file } }
  const user = { id: randomUUID(), username: 'Avery', permissions: { download: true }, bookmarks: [{ title: 'Private note' }] }
  const state = { item, file, user, items: [item], calls: [], fetched: [], downloads: 0, covers: [],
    sendCover: res => res.writeHead(404).end(), send: res => res.end(epub) }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const route = url.pathname.slice('/prefix/api/'.length)
    state.calls.push(route)
    const json = data => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(data))
    if (!url.pathname.startsWith('/prefix/api/') || req.headers.authorization !== 'Bearer ' + key || state.denied)
      return res.writeHead(403).end('private failure details')
    if (route === 'me') return json(user)
    if (route === 'users') return json({ users: state.users })
    if (route === 'libraries') return json({ libraries: [{ id: libraryId, mediaType: 'book', name: 'Harbor' }] })
    if (route === 'libraries/' + libraryId + '/items') {
      const page = Number(url.searchParams.get('page'))
      const limit = Number(url.searchParams.get('limit'))
      return json({ total: state.items.length, results: state.items.slice(page * limit, page * limit + limit).map(({ id }) => ({ id })) })
    }
    if (route === 'libraries/' + libraryId + '/collections') return json({ results: [], total: 0 })
    if (route === 'items/batch/get') {
      let body = ''
      for await (const part of req) body += part
      const { libraryItemIds } = JSON.parse(body)
      return json({ libraryItems: state.items.filter(entry => libraryItemIds.includes(entry.id)).reverse() })
    }
    if (route === 'items/' + itemId + '/cover') {
      state.covers.push(url.search)
      return state.sendCover(res)
    }
    if (route === 'items/' + itemId + '/file/902/download' && state.audio) return res.end(state.audio)
    if (route === 'items/' + itemId + '/file/541/download') {
      state.downloads++
      return state.send(res)
    }
    const extra = route.match(/^items\/([^/]+)\/file\/(\d+)\/download$/)
    if (extra?.[1] === itemId && state.extra?.has(extra[2])) {
      state.fetched.push(extra[2])
      return res.end(state.extra.get(extra[2]))
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const options = { coverEncoder, audiobookshelfUrl: 'http://127.0.0.1:' + server.address().port + '/prefix' }
  const f = await fixture(t)
  await f.start(credentials, undefined, options)
  const admin = await f.login('admin')
  const post = (action, fields = {}, status = 200, token = admin) => f.api(path + action, { method: 'POST', token, status,
    body: { libraryId, apiKey: key, destinationId: 1, ...fields } })
  const preview = (...args) => post('preview', ...args)
  const launch = ({ kind, itemId, revision }, status = 202, token = admin) => post('copy', { kind, itemId, revision }, status, token)
  const poll = async id => {
    for (let n = 0; n < 300; n++) {
      const job = await f.api(path + 'jobs/' + id, { token: admin })
      if (job.state !== 'copying') return job
      await delay(10)
    }
    assert.fail('Migration did not finish')
  }
  const copy = async (entry, status = 200, token = admin) => {
    if (token !== admin) return launch(entry, status, token)
    const job = await poll((await launch(entry)).id)
    assert.equal(job.state === 'completed' ? 200 : job.status, status, job.message)
    return { bookId: job.bookId, duplicate: job.duplicate }
  }
  const invite = (username, libraryIds) => f.api('enve/admin/accounts', { method: 'POST', token: admin, status: 201,
    body: { username, password, email: username + '@example.invalid', libraryIds, permissions: { canUpload: true } } })
  return { ...f, admin, state, options, post, preview, copy, launch, poll, invite }
}

test('media previews page titles in source order and disclose only the selected library audience', async t => {
  const { state, admin, preview, api, login, invite, query, copy } = await source(t)
  assert.ok((await api('enve')).features.includes('audiobookshelf-media-import-v1'))
  const { routes } = await api('enve/endpoints')
  for (const action of ['preview', 'copy']) assert.ok(routes.POST.includes(path + action))
  const { id } = await api('enve/admin/libraries', { method: 'POST', token: admin, body: { name: 'Other' }, status: 201 })
  await invite('member', [1])
  await invite('elsewhere', [id])
  const member = await login('member')
  await preview({}, 403, member)
  await preview({}, 401, null)
  await preview({ page: -1 }, 400)
  assert.deepEqual(state.calls, [])
  await preview({ libraryId: randomUUID() }, 403)
  state.user.permissions.download = false
  await preview({}, 403)
  state.user.permissions.download = true
  state.items.push(...Array.from({ length: 25 }, () => ({ ...state.item, id: randomUUID() })))
  const plan = await preview()
  assert.equal(plan.pages, 2)
  assert.equal(plan.total, 26)
  assert.equal(plan.items.length, 25)
  assert.equal(plan.items[0].itemId, state.item.id)
  assert.equal(plan.items[0].bytes, epub.length)
  assert.equal(plan.items[0].status, 'ready')
  assert.equal(plan.source.username, 'Avery')
  assert.deepEqual(plan.destination.readers, ['admin', 'member'])
  assert.ok(plan.destination.availableBytes > 0)
  assert.doesNotMatch(JSON.stringify(plan), /test.source.key|Private note|secret|elsewhere|example.invalid/)
  assert.equal((await preview({ page: 1 })).items[0].itemId, state.items.at(-1).id)
  await copy(plan.items[0], 403, member)
  assert.equal(state.downloads, 0)
  assert.equal((await query(admin)).items.length, 0)
})

test('media transfer preserves original bytes, isolates grants and recognizes completed editions after restart', async t => {
  const { state, admin, api, login, preview, copy, stop, start, options, url, query, invite } = await source(t)
  const { id } = await api('enve/admin/libraries', { method: 'POST', token: admin, body: { name: 'Elsewhere' }, status: 201 })
  await invite('other', [id])
  const reader = await login('other')
  const [entry] = (await preview()).items
  const saved = await copy(entry)
  assert.equal(saved.duplicate, false)
  const [book] = (await query(admin)).items
  assert.equal(book.id, saved.bookId)
  const get = token => fetch(url() + 'books/files/' + book.files[0].id + '/download', { headers: { Authorization: 'Bearer ' + token } })
  assert.deepEqual(Buffer.from(await (await get(admin)).arrayBuffer()), epub)
  assert.equal((await query(reader)).items.length, 0)
  assert.equal((await get(reader)).status, 404)
  await stop()
  await start({}, undefined, options)
  await copy(entry, 409)
  assert.equal((await preview()).items[0].status, 'copied')
  assert.equal(state.downloads, 1)
  state.file.metadata.mtimeMs++
  const [updated] = (await preview()).items
  assert.equal(updated.status, 'review')
  assert.deepEqual(await copy(updated), { ...saved, duplicate: true })
  assert.equal((await query(admin)).items.length, 1)
  assert.equal((await preview()).items[0].status, 'copied')
})

test('revoked access, a new audience or a changed source stops an uncommitted transfer', async t => {
  const { state, admin, preview, copy, invite, query, data } = await source(t)
  const [entry] = (await preview()).items
  await invite('newreader', [1])
  await copy(entry, 409)
  const [next] = (await preview()).items
  state.user.id = randomUUID()
  await copy(next, 409)
  assert.equal(state.downloads, 0)
  const [review] = (await preview()).items
  state.send = res => { state.denied = true; res.end(epub) }
  await copy(review, 403)
  state.denied = false
  state.send = async res => { await invite('another', [1]); res.end(epub) }
  await copy(review, 409)
  const [current] = (await preview()).items
  state.send = res => { state.file.metadata.mtimeMs++; res.end(epub) }
  await copy(current, 409)
  assert.equal((await query(admin)).items.length, 0)
  assert.deepEqual(await readdir(join(data, 'enve-uploads')), [])
})

test('truncated media, redirects, inconsistent sources and invalid tracks cannot create partial books', async t => {
  const { state, admin, preview, copy, query } = await source(t)
  const [entry] = (await preview()).items
  state.send = res => res.writeHead(302, { Location: '/other' }).end()
  await copy(entry, 502)
  assert.ok(!state.calls.includes('other'))
  state.send = res => res.end(epub.subarray(1))
  await copy(entry, 409)
  state.send = res => { res.write(epub.subarray(1)); res.end() }
  await copy(entry, 400)
  state.send = res => res.writeHead(403).end()
  await copy(entry, 403)
  state.item.media.audioFiles = [1, 1].map(index => ({ index, ino: '752', metadata: { ext: '.mp3', size: 15 } }))
  const mixed = await preview()
  assert.deepEqual(mixed.items.map(x => [x.kind, x.status]), [['audio', 'unsupported'], ['ebook', 'ready']])
  await copy(mixed.items[0], 409)
  state.file.ino = '../unexpected'
  assert.equal((await preview()).items[1].status, 'unsupported')
  state.item.libraryId = randomUUID()
  await preview({}, 409)
  assert.equal((await query(admin)).items.length, 0)
})

test('Kindle ebooks convert locally, keep the original and refuse files over the conversion limit', async t => {
  const { state, admin, api, url, preview, copy, post, poll, data } = await source(t)
  const mobi = palmBook('Harbor Tides')
  state.send = res => res.end(mobi)
  Object.assign(state.file.metadata, { filename: 'Harbor.azw', ext: '.azw', size: mobi.length })
  assert.equal((await preview()).items[0].status, 'ready')
  Object.assign(state.file.metadata, { filename: 'Harbor.mobi', ext: '.mobi' })
  state.file.ebookFormat = 'azw3'
  assert.equal((await preview()).items[0].status, 'unsupported')
  state.file.ebookFormat = 'mobi'
  const [entry] = (await preview()).items
  assert.deepEqual([entry.status, entry.format, entry.bytes], ['ready', 'MOBI', mobi.length])
  const { bookId } = await copy(entry)
  const [file] = (await api('books/' + bookId, { token: admin })).files
  assert.equal(file.format, 'epub')
  assert.equal(file.sourceFormat, 'mobi')
  const download = async suffix => Buffer.from(await (await fetch(url() + 'books/files/' + file.id + '/download' + suffix,
    { headers: { Authorization: 'Bearer ' + admin } })).arrayBuffer())
  assert.equal((await download('')).toString('ascii', 0, 2), 'PK')
  assert.deepEqual(await download('?original=true'), mobi)
  assert.equal((await preview({ verifyFiles: true })).items[0].integrity, 'verified')
  const original = join(data, 'books', 'objects', createHash('sha256').update(mobi).digest('hex'))
  await rename(original, original + '.aside')
  assert.equal((await preview({ verifyFiles: true })).items[0].integrity, 'missing')
  assert.equal((await preview()).items[0].status, 'copied')
  state.file.metadata.size = 64 * 1024 ** 2 + 1
  const [oversized] = (await preview()).items
  assert.equal(oversized.status, 'unsupported')
  assert.match(oversized.detail, /64 MiB/)
  await copy(oversized, 409)
  const job = await poll((await post('queue', { entries: [oversized] }, 202)).id)
  assert.equal(job.status, 409)
  assert.equal(job.results.length, 0)
  assert.equal(state.downloads, 1)
})

test('a matching scanned source stays read-only when a copy has identical bytes', async t => {
  const { stop, start, media, folders, options, rescan, admin, preview, copy, query } = await source(t)
  await stop()
  await writeFile(join(media, 'book.epub'), epub)
  await start({ folders }, undefined, options)
  await rescan(admin)
  const [entry] = (await preview()).items
  assert.equal(entry.status, 'review')
  assert.equal((await copy(entry)).duplicate, true)
  const report = await checkLibrary(await preview(), (page, verifyFiles) => preview({ page, verifyFiles }),
    new AbortController().signal, () => {}, true)
  assert.equal(report.totals.ebook.external, 1)
  assert.equal(report.totals.ebook.copied, 0)
  assert.equal(report.integrity.verified, 0)
  await stop()
  await start({}, undefined, options)
  assert.equal((await query(admin)).items.length, 0)
  assert.equal((await preview()).items[0].status, 'ready')
})

test('a pending invitation invalidates the preview and an active job survives loss of its launch response', async t => {
  const { api, admin, state, preview, launch, copy, poll, invite, login } = await source(t)
  await invite('reader', [1])
  const other = await login('reader')
  const [before] = (await preview()).items
  const { code } = await api('enve/admin/accounts/invitations', { token: admin, method: 'POST', status: 201,
    body: { label: 'Family', libraryIds: [1] } })
  await copy(before, 409)
  const plan = await preview()
  assert.equal(plan.destination.invitationCount, 1)
  assert.ok(!JSON.stringify(plan).includes(code))
  const { promise, resolve } = Promise.withResolvers()
  state.send = async res => { await promise; res.end(epub) }
  const { id } = await launch(plan.items[0])
  try {
    assert.equal((await api(path + 'jobs/' + id, { token: admin })).state, 'copying')
    await api(path + 'jobs/' + id, { token: other, status: 403 })
    await api(path + 'jobs/' + randomUUID(), { token: admin, status: 404 })
    await launch(plan.items[0], 429)
  } finally {
    resolve()
  }
  const job = await poll(id)
  assert.equal(job.state, 'completed')
  assert.equal(job.transferred, epub.length)
  assert.equal(job.bytes, job.transferred)
  assert.ok(!JSON.stringify(job).includes(key))
  assert.equal((await preview()).items[0].status, 'copied')
  assert.equal(state.downloads, 1)
})

test('live import uses the verified copy after a rename and never resolves it in a different library', async t => {
  const { api, admin, state, preview, copy } = await source(t)
  const { bookId } = await copy((await preview()).items[0])
  state.item.media.metadata.title = 'Renamed at source'
  state.item.media.metadata.publisher = 'Harbor Press'
  const post = (route, body, status = 200) => api(route, { token: admin, method: 'POST', body, status })
  const { document } = await post('enve/sources/audiobookshelf/live', {
    apiKey: key, libraryId: state.item.libraryId, includeReading: false,
  })
  assert.ok(document.books[0].mediaCopies.length)
  assert.ok(!JSON.stringify(document).includes(state.item.id))
  const match = async libraryId => (await post('enve/metadata-import/match', { libraryId, document })).items[0]
  assert.equal((await match(1)).target.id, bookId)
  document.books[0].rating = 4
  const reading = await post('enve/catalog-import/preview', { libraryId: 1, document })
  assert.equal(reading.items[0].reason, 'Copied from Audiobookshelf')
  assert.equal(reading.items[0].target.id, bookId)
  const { id } = await post('enve/admin/libraries', { name: 'Elsewhere' }, 201)
  assert.equal((await match(id)).status, 'unmatched')
  document.books[0].mediaCopies[0].version = 'stale'
  assert.equal((await match(1)).status, 'unmatched')
})

test('saved media batches survive restart, bind source identity and remove completed copies only', async t => {
  const { api, state, options, preview, post, stop, start, login, invite } = await source(t)
  assert.ok((await api('enve')).features.includes('media-migration-batch-v1'))
  assert.ok((await api('enve/endpoints')).routes.POST.includes(path + 'batch'))
  await invite('reader', [1])
  state.items.push(...Array.from({ length: 25 }, () => ({ ...state.item, id: randomUUID() })))
  const first = await preview()
  const second = await preview({ page: 1 })
  assert.equal(first.batch, null)
  const entries = [first, second].map(({ page, items }) => ({ page, revision: items[0].revision }))
  const save = { version: null, entries }
  await post('batch', save, 403, await login('reader'))
  await post('batch', { ...save, entries: [entries[0], entries[0]] }, 400)
  await post('batch', { ...save, entries: [{ page: 0, revision: 'not a fingerprint' }] }, 400)
  await post('batch', { ...save, entries: Array.from({ length: 21 }, (_, page) => ({ page, revision: String(page).padStart(64, '0') })) }, 400)
  const { batch } = await post('batch', { ...save, entries: entries.map(row => ({ ...row, title: 'Private note', apiKey: key })) })
  assert.deepEqual(batch.entries, entries)
  await post('batch', save, 409)
  const owner = state.user.id
  state.user.id = randomUUID()
  assert.equal((await preview()).batch, null)
  state.user.id = owner
  assert.equal(state.downloads, 0)
  await stop()
  await start(credentials, undefined, options)
  const token = await login('admin')
  const again = await preview({}, 200, token)
  assert.deepEqual(again.batch, batch)
  state.user.permissions.download = false
  await post('batch', { version: batch.version, entries: [] }, 403, token)
  state.user.permissions.download = true
  const { itemId, kind, revision } = again.items[0]
  const job = await post('copy', { itemId, kind, revision }, 202, token)
  for (let i = 0; i < 300; i++) {
    const result = await api(path + 'jobs/' + job.id, { token })
    if (result.state !== 'copying') {
      assert.equal(result.state, 'completed')
      break
    }
    await delay(10)
  }
  const remaining = await preview({}, 200, token)
  assert.deepEqual(remaining.batch.entries, [entries[1]])
  assert.equal(remaining.items[0].status, 'copied')
  assert.equal(state.downloads, 1)
  assert.equal((await post('batch', { version: batch.version, entries: [] }, 200, token)).batch, null)
  assert.equal((await preview({}, 200, token)).batch, null)
})

test('reader comparison excludes inactive and unrelated ABS users, limits output and leaves grants alone', async t => {
  const { state, post, preview, invite, admin, api } = await source(t)
  await invite('reader', [1])
  const before = await api('enve/admin/accounts', { token: admin })
  const plan = await preview()
  const { audienceRevision } = plan.destination
  assert.equal(plan.source.canCompare, false)
  await post('readers', { audienceRevision }, 403)
  assert.ok(!state.calls.includes('users'))
  state.user.type = 'admin'
  const account = { isActive: true, token: 'private.token', email: 'private@example.org',
    permissions: { accessAllLibraries: false, accessAllTags: true, accessExplicitContent: true },
    librariesAccessible: [state.item.libraryId] }
  state.users = [
    { ...account, username: 'Reader', permissions: { accessAllLibraries: true, accessAllTags: false } },
    { ...account, username: 'admin' }, { ...account, username: 'Private', librariesAccessible: [] },
    { ...account, username: 'Removed', isActive: false }, { ...account, username: 'Locked', isLocked: true },
    ...Array.from({ length: 24 }, (_, n) => ({ ...account, username: 'guest' + n })),
  ]
  const report = await post('readers', { audienceRevision })
  assert.equal(report.total, 26)
  assert.equal(report.items.length, 25)
  assert.equal(report.counts.limited, 1)
  assert.equal(report.counts.missing, 24)
  assert.doesNotMatch(JSON.stringify(report), /token|private|"Removed"|"Locked"|email|librariesAccessible/i)
  const last = await post('readers', { audienceRevision, page: 1 })
  assert.deepEqual(last.items, [{ username: 'admin', status: 'matched' }])
  assert.deepEqual(await api('enve/admin/accounts', { token: admin }), before)
  await invite('newreader', [1])
  await post('readers', { audienceRevision }, 409)
  assert.equal(state.downloads, 0)
})

test('ABS reader links preserve source restrictions and belong to the signed-in source administrator', async t => {
  const { state, post, preview, invite } = await source(t)
  await invite('riley', [1])
  state.user.type = 'admin'
  state.users = [{ id: randomUUID(), username: 'SourceKid', isActive: true, email: 'hidden@example.org',
    permissions: { accessAllLibraries: true, accessAllTags: false, accessExplicitContent: false } }]
  const { audienceRevision } = (await preview()).destination
  const list = () => post('readers', { audienceRevision })
  const { revision, items } = await list()
  const { sourceKey } = items.find(item => item.username === 'SourceKid')
  const local = await post('reader-options', { audienceRevision, query: 'ril' })
  const linked = await post('reader-link', { audienceRevision, revision, sourceKey, accountId: local.items[0].id })
  assert.equal(linked.counts.limited, 1)
  assert.equal(linked.items.find(item => item.linked).localUsername, 'riley')
  assert.doesNotMatch(JSON.stringify(linked), /hidden|email|permissions/)
  const original = state.user.id
  state.user.id = randomUUID()
  assert.equal((await list()).counts.missing, 1)
  state.user.id = original
  state.users[0].isLocked = true
  assert.equal((await list()).counts.unavailable, 1)
  assert.equal(state.downloads, 0)
})

test('Audiobookshelf chapter edits require a new preview and never replace chapters on duplicate audio', async t => {
  const { state, preview, copy, api, admin } = await source(t)
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', '-f', 'mp3', '-'])
  state.send = res => res.end(audio)
  const { media } = state.item
  media.audioFiles = [{ index: 1, ino: '541', metadata: { ext: '.mp3', filename: 'Almanac.mp3', size: audio.length } }]
  media.chapters = [{ start: 0, title: 'First' }, { start: 1.1234, title: 'Second' }]
  const edition = (await preview()).items[0]
  assert.equal(edition.chapterCount, 2)
  media.chapters[1].title = 'Revised'
  await copy(edition, 409)
  assert.equal(state.downloads, 0)
  const { bookId } = await copy((await preview()).items[0])
  const read = () => api('audiobooks/' + bookId + '/manifest', { token: admin })
  const manifest = await read()
  assert.deepEqual(manifest.chapters[1], { title: 'Revised', startMs: 1123 })
  media.chapters[1].start = 0
  media.audioFiles[0].metadata.mtimeMs = 100
  assert.equal((await preview()).items[0].chapterCount, 0)
  media.chapters[1].start = 0.9
  const duplicate = await copy((await preview()).items[0])
  assert.equal(duplicate.duplicate, true)
  assert.deepEqual(await read(), manifest)
})

test('duplicate review remembers skips privately, invalidates changed evidence and keeps prior source versions', async t => {
  const { state, admin, api, preview, copy, post, stop, start, options, query } = await source(t)
  const { bookId } = await copy((await preview()).items[0])
  state.file.metadata.mtimeMs++
  const [entry] = (await preview()).items
  const decision = ({ itemId, kind, revision }, skip, status) => post('decision', { itemId, kind, revision, skip }, status)
  const [match] = entry.comparison.matches
  assert.equal(match.bookId, bookId)
  assert.deepEqual(match.reasons, ['Previous copy', 'Same title'])
  assert.deepEqual(match.authors, ['Avery Lane'])
  assert.equal(match.hidden, false)
  assert.doesNotMatch(JSON.stringify(entry.comparison), /secret|metadata|path|hash|Private note|example.invalid/)
  await post('batch', { version: null, entries: [{ page: 0, revision: entry.revision }] })
  const initial = await preview()
  const report = await checkLibrary(initial, page => preview({ page }), new AbortController().signal, () => {})
  assert.equal(findReportRow(report, initial, entry), report.rows[0])
  const skipped = await decision(entry, true)
  assert.equal(skipped.item.status, 'skipped')
  assert.ok(applyDecision(report, initial, entry, skipped.item))
  assert.equal(report.totals.ebook.skipped, 1)
  assert.equal(findReportRow(report, initial, entry), null)
  assert.equal(skipped.batch, null)
  await decision(entry, true, 409)
  await copy(entry, 409)
  assert.equal(state.downloads, 1)
  await stop()
  await start({}, undefined, options)
  assert.equal((await preview()).items[0].status, 'skipped')
  const restored = await decision(skipped.item, false)
  assert.equal(restored.item.status, 'review')
  assert.ok(applyDecision(report, initial, skipped.item, restored.item))
  assert.equal(report.totals.ebook.review, 1)
  await decision(entry, true)
  await api('books/' + bookId + '/metadata', { token: admin, method: 'PATCH', body: { publisher: 'Morning Star' } })
  const [updated] = (await preview()).items
  assert.equal(updated.status, 'review')
  assert.equal(updated.comparison.matches[0].publisher, 'Morning Star')
  assert.equal(findReportRow(report, initial, updated), null)
  await decision(entry, false, 409)
  await copy(entry, 409)
  assert.ok((await copy(updated)).duplicate)
  state.file.metadata.mtimeMs--
  assert.equal((await preview()).items[0].status, 'copied')
  assert.equal((await query(admin)).items.length, 1)
})

test('a hidden title from another source is marked for review before any file download', async t => {
  const { state, preview, post, launch, poll } = await source(t)
  const { bookId, runId } = await poll((await launch((await preview()).items[0])).id)
  const { revision } = await post('transfers/review', { runId })
  await post('transfers/apply', { runId, revision, action: 'undo', bookIds: [bookId] })
  const report = await checkLibrary(await preview(), page => preview({ page }), new AbortController().signal, () => {})
  assert.equal(report.totals.ebook.hidden, 1)
  assert.equal(report.totals.ebook.copied, 0)
  state.item.id = randomUUID()
  const [entry] = (await preview()).items
  assert.equal(entry.status, 'review')
  assert.equal(entry.comparison.matches[0].hidden, true)
  assert.deepEqual(entry.comparison.matches[0].reasons, ['Same title'])
  assert.equal(state.downloads, 1)
})

test('Audiobookshelf restrictions block library grants even for linked readers without destination access', async t => {
  const { state, admin, preview, post, api, invite } = await source(t)
  state.user.type = 'admin'
  const permissions = { accessAllLibraries: true, accessAllTags: false, accessExplicitContent: false }
  const user = { id: randomUUID(), username: 'SourceKid', isActive: true, type: 'user', permissions }
  state.users = [user]
  const second = await api('enve/admin/libraries', { token: admin, method: 'POST', status: 201, body: { name: 'Other' } })
  const local = await invite('riley', [second.id])
  const { audienceRevision } = (await preview()).destination
  const readers = () => post('readers', { audienceRevision })
  const initial = await readers()
  const { sourceKey } = initial.items.find(row => row.username === user.username)
  const linked = await post('reader-link', { audienceRevision, revision: initial.revision, sourceKey, accountId: local.id })
  const fields = ({ revision }) => ({ audienceRevision, revision, sourceKeys: [sourceKey] })
  const blocked = async report => {
    const row = report.items.find(item => item.linked)
    assert.equal(row.status, 'blocked')
    assert.equal(row.restricted, true)
    assert.ok(!row.canGrant)
    await post('reader-grant-preview', fields(report), 409)
  }
  await blocked(linked)
  permissions.accessAllTags = true
  await blocked(await readers())
  permissions.accessExplicitContent = true
  user.type = 'guest'
  await blocked(await readers())
  user.type = 'user'
  const request = fields(await readers())
  const plan = await post('reader-grant-preview', request)
  assert.deepEqual(plan.readers, [{ username: user.username, localUsername: local.username, permissions: ['canUpload'] }])
  const apply = { ...request, confirm: true, grantRevision: plan.revision }
  user.isActive = false
  await post('reader-grant-apply', apply, 409)
  user.isActive = true
  permissions.accessAllTags = false
  await post('reader-grant-apply', apply, 409)
  permissions.accessAllTags = true
  state.user.type = 'user'
  await post('reader-grant-apply', apply, 403)
  state.user.type = 'admin'
  assert.equal((await api(path + 'reader-grants', { token: admin })).total, 0)
  const fresh = await post('reader-grant-preview', request)
  assert.deepEqual(await post('reader-grant-apply', { ...apply, grantRevision: fresh.revision }), { granted: 1 })
  assert.equal(state.downloads, 0)
})

function pairedEditions(state) {
  state.audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=4', '-f', 'mp3', 'pipe:1'])
  state.item.media.audioFiles = [{ ino: '902', index: 1, metadata: { filename: 'Harbor.mp3', ext: '.mp3', size: state.audio.length } }]
}

test('one server queue imports both formats in order with no polling and one rollback run', async t => {
  const { state, api, admin, preview, post, query, login, poll } = await source(t)
  pairedEditions(state)
  const { items } = await preview()
  const entries = items.map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
  assert.deepEqual(entries.map(e => e.kind), ['audio', 'ebook'])
  await post('queue', { entries: [] }, 400)
  await post('queue', { entries: [entries[0], entries[0]] }, 400)
  await post('queue', { entries: [entries[0], { ...entries[1], itemId: 'bad' }] }, 400)
  const saved = entries.map(({ revision }) => ({ revision, page: 0 }))
  await post('batch', { version: null, entries: saved })
  const { id, runId } = await post('queue', { entries }, 202)
  for (let i = 0; i < 300 && state.downloads === 0; i++) await delay(10)
  assert.equal(state.downloads, 1)
  const result = await poll(id)
  assert.equal(result.state, 'completed', result.message)
  assert.deepEqual(result.results.map(row => row.revision), saved.map(row => row.revision))
  const { queue } = await api(path + 'sources', { token: await login('admin') })
  assert.deepEqual(queue, result)
  assert.ok(!JSON.stringify(queue).includes(key))
  assert.equal((await preview()).batch, null)
  assert.equal((await query(admin)).items.length, 2)
  const history = await api(path + 'transfers', { token: admin })
  assert.equal(history.items[0].runId, runId)
  assert.equal(history.items[0].total, 2)
})

test('a stopped queue finishes only the current edition and leaves saved picks resumable', async t => {
  const { state, api, admin, preview, post, query, login, poll } = await source(t)
  pairedEditions(state)
  const entries = (await preview()).items.reverse()
  await post('batch', { version: null, entries: entries.map(({ revision }) => ({ revision, page: 0 })) })
  const gate = Promise.withResolvers()
  state.send = res => gate.resolve(() => res.end(epub))
  const { id } = await post('queue', { entries }, 202)
  const finish = await gate.promise
  try {
    await preview({}, 429)
    const other = await login('admin')
    const { queue } = await api(path + 'sources', { token: other })
    assert.equal(queue.id, id)
    assert.equal(queue.state, 'copying')
    await post('jobs/' + randomUUID() + '/stop', {}, 404)
    assert.equal((await post('jobs/' + id + '/stop', {}, 200, other)).stopping, true)
  } finally {
    finish()
  }
  const result = await poll(id)
  assert.equal(result.state, 'stopped', result.message)
  assert.equal(result.results.length, 1)
  assert.equal((await query(admin)).items.length, 1)
  assert.deepEqual((await preview()).batch.entries, [{ revision: entries[1].revision, page: 0 }])
})

test('changed editions halt the queue before their download and preserve earlier copies', async t => {
  const { state, preview, post, poll, admin, query } = await source(t)
  pairedEditions(state)
  const entries = (await preview()).items
  state.file.metadata.mtimeMs++
  const job = await poll((await post('queue', { entries }, 202)).id)
  assert.equal(job.status, 409)
  assert.equal(job.results.length, 1)
  assert.equal(state.downloads, 0)
  assert.equal((await query(admin)).items.length, 1)
})

test('signing out during a background transfer cancels the active download and subsequent editions', async t => {
  const { state, api, preview, post, admin, query } = await source(t)
  pairedEditions(state)
  const entries = (await preview()).items.reverse()
  const gate = Promise.withResolvers()
  state.send = res => gate.resolve(res)
  const { accessToken, refreshToken } = await api('auth/login', { method: 'POST', body: { ...credentials, clientKind: 'native' } })
  const { id } = await post('queue', { entries }, 202, accessToken)
  const response = await gate.promise
  try {
    await api('auth/logout', { method: 'POST', body: { refreshToken } })
    for (let i = 0; i < 200; i++) {
      const job = await api(path + 'jobs/' + id, { token: admin })
      if (job.state === 'failed') {
        assert.equal(job.results.length, 0)
        assert.equal((await query(admin)).items.length, 0)
        return
      }
      await delay(10)
    }
    assert.fail('The queue kept running after sign-out')
  } finally {
    response.end(epub)
  }
})

test('migration report counts paired media, excluded tracks and supplements without reading files or exposing credentials', async t => {
  const { state, preview, admin, query } = await source(t)
  pairedEditions(state)
  state.item.media.audioFiles.push({ ino: '77', exclude: true })
  state.item.libraryFiles = [
    { ino: 77, fileType: 'audio' }, { ino: 902, fileType: 'audio' }, { ino: 541, fileType: 'ebook' },
    { ino: 810, fileType: 'ebook', isSupplementary: true }, { ino: 987, fileType: 'image' },
  ]
  const view = await preview()
  const read = page => preview({ page })
  const signal = new AbortController().signal
  const report = await checkLibrary(view, read, signal, () => {})
  assert.equal(report.titles, 1)
  assert.equal(report.editions, 2)
  assert.equal(report.totals.audio.ready, 1)
  assert.equal(report.totals.ebook.ready, 1)
  assert.equal(report.extraFiles, 2)
  assert.equal(report.rows[0].author, 'Avery Lane')
  assert.ok(!JSON.stringify(report).includes('Avery Lane'))
  assert.equal(state.downloads, 0)
  assert.equal((await query(admin)).total, 0)
  for (const value of [key, state.item.id, state.user.username, view.reportScope, '/secret/'])
    assert.ok(!JSON.stringify(report).includes(value))
  state.user.id = randomUUID()
  await assert.rejects(checkLibrary(view, read, signal, () => {}), { status: 409 })
})

test('optional destination verification checks local bytes without another media download', async t => {
  const { preview, copy, state, data, login, invite } = await source(t)
  await invite('reader', [1])
  await preview({ verifyFiles: true }, 403, await login('reader'))
  await preview({ verifyFiles: 'true' }, 400)
  const view = await preview({ verifyFiles: true })
  assert.equal(view.items[0].integrity, undefined)
  await copy(view.items[0])
  const start = await preview()
  assert.equal(start.items[0].integrity, undefined)
  const calls = []
  const inspect = () => checkLibrary(start, (page, verifyFiles) => {
    calls.push(verifyFiles)
    return preview({ page, verifyFiles })
  }, new AbortController().signal, () => {}, true)
  const report = await inspect()
  assert.deepEqual(calls, [false, true])
  assert.equal(report.integrity.verified, 1)
  const hash = createHash('sha256').update(epub).digest('hex')
  const object = join(data, 'books', 'objects', hash)
  assert.ok(!JSON.stringify(report).includes(hash))
  await writeFile(object, Buffer.alloc(epub.length))
  assert.equal((await inspect()).rows[0].integrity, 'damaged')
  await rename(object, object + '.aside')
  assert.equal((await inspect()).integrity.missing, 1)
  assert.equal(state.downloads, 1)
})

const pdf = name => Buffer.from('%PDF-1.5\n' + name + '\n%%EOF')

function supplements(state) {
  const { item, file } = state
  item.media.metadata.isbn = '978-0-306-40615-7'
  state.extra = new Map([['811', pdf('Harbor charts')], ['812', pdf('Tide tables')], ['814', pdf('Unsupported')],
    ['815', pdf('Incomplete')], ['816', pdf('Excluded')]])
  const extra = (ino, filename, fields) => ({ ino, fileType: 'ebook', isSupplementary: true, metadata: {
    filename, ext: '.' + filename.split('.').pop(), size: state.extra.get(ino).length, mtimeMs: 500,
    path: '/secret/media/' + filename }, ...fields })
  item.libraryFiles = [
    { ino: file.ino, fileType: 'ebook', metadata: file.metadata },
    extra('811', 'Harbor Charts.pdf'),
    extra('812', 'Tide Tables?.pdf'),
    { ...extra('811', 'Harbor Charts.pdf'), ino: file.ino },
    extra('814', 'Notes.iso'),
    { ino: '815', fileType: 'ebook', isSupplementary: true },
    extra('816', 'Excluded.pdf', { exclude: true }),
  ]
  return { charts: state.extra.get('811'), tides: state.extra.get('812') }
}

const supplementId = itemId => new RegExp('^' + itemId + '\\.s[0-9a-f]{24}$')

test('supplementary PDFs preview as separate ebook editions while primary IDs, counts and reports stay stable', async t => {
  const { state, preview, admin, query } = await source(t)
  pairedEditions(state)
  state.item.media.audioFiles.push({ ino: '77', exclude: true, metadata: { ext: '.mp3', size: 10 } })
  const { charts, tides } = supplements(state)
  state.item.libraryFiles.push({ ino: '902', fileType: 'audio' }, { ino: '77', fileType: 'audio' })
  const view = await preview()
  assert.equal(view.total, 1)
  const [audio, primary, ...extras] = view.items
  assert.deepEqual([audio.kind, audio.itemId, audio.supplementary], ['audio', state.item.id, undefined])
  assert.deepEqual([primary.kind, primary.itemId, primary.supplementary], ['ebook', state.item.id, undefined])
  assert.equal(audio.extraFiles, 4)
  assert.equal(primary.extraFiles, undefined)
  assert.equal(extras.length, 2)
  for (const row of extras) {
    assert.match(row.itemId, supplementId(state.item.id))
    assert.deepEqual([row.kind, row.supplementary, row.status, row.files, row.format, row.extraFiles],
      ['ebook', true, 'ready', 1, 'PDF', undefined])
    assert.match(row.title, /Coastal Almanac/)
    assert.doesNotMatch(row.title, /[/?]/)
  }
  const charted = extras.find(row => row.title.includes('Harbor Charts'))
  const tabled = extras.find(row => row.title.includes('Tide Tables'))
  assert.ok(charted && tabled && charted.itemId !== tabled.itemId)
  assert.deepEqual([charted.bytes, tabled.bytes], [charts.length, tides.length])
  assert.deepEqual((await preview()).items.map(row => row.itemId), view.items.map(row => row.itemId))
  assert.doesNotMatch(JSON.stringify(view), /test\.source\.key|secret|Notes|Incomplete|Excluded|isbn|9780306406157/)
  const report = await checkLibrary(view, page => preview({ page }), new AbortController().signal, () => {})
  assert.equal(report.titles, 1)
  assert.equal(report.editions, 4)
  assert.equal(report.totals.audio.ready, 1)
  assert.equal(report.totals.ebook.ready, 3)
  assert.equal(report.extraFiles, 4)
  assert.equal(report.supplements.ready, 2)
  assert.equal(state.downloads, 0)
  assert.deepEqual(state.fetched, [])
  assert.equal((await query(admin)).total, 0)
})

test('supplementary PDFs transfer singly and in a queue with exact bytes, no inherited ISBN and stale-source checks', async t => {
  const { state, api, admin, url, preview, copy, post, poll, query } = await source(t)
  const { charts, tides } = supplements(state)
  const find = (items, name) => items.find(row => row.supplementary && row.title.includes(name))
  const stale = find((await preview()).items, 'Harbor Charts')
  state.item.libraryFiles[1].metadata.mtimeMs++
  await copy(stale, 409)
  const missing = find((await preview()).items, 'Tide Tables')
  const [removed] = state.item.libraryFiles.splice(2, 1)
  await copy(missing, 409)
  state.item.libraryFiles.splice(2, 0, removed)
  assert.deepEqual(state.fetched, [])

  const before = (await preview()).items
  assert.equal(find(before, 'Harbor Charts').itemId, stale.itemId)
  const single = await copy(find(before, 'Harbor Charts'))
  assert.equal(single.duplicate, false)
  const after = (await preview()).items
  assert.equal(find(after, 'Harbor Charts').status, 'copied')
  await copy(find(after, 'Harbor Charts'), 409)
  const [primary] = after
  assert.equal(primary.itemId, state.item.id)
  const entries = [find(after, 'Tide Tables'), primary].map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
  const job = await poll((await post('queue', { entries }, 202)).id)
  assert.equal(job.state, 'completed', job.message)
  assert.equal(job.results.length, 2)
  assert.match(job.results[0].title, /Coastal Almanac/)
  assert.ok(!JSON.stringify(job).includes(key))
  const [tideBook, primaryBook] = job.results.map(row => row.bookId)
  assert.equal(new Set([single.bookId, tideBook, primaryBook]).size, 3)
  assert.ok(job.results.every(row => row.duplicate === false))

  const download = async bookId => {
    const [file] = (await api('books/' + bookId, { token: admin })).files
    return Buffer.from(await (await fetch(url() + 'books/files/' + file.id + '/download',
      { headers: { Authorization: 'Bearer ' + admin } })).arrayBuffer())
  }
  assert.deepEqual(await download(single.bookId), charts)
  assert.deepEqual(await download(tideBook), tides)
  assert.deepEqual(await download(primaryBook), epub)
  assert.equal((await query(admin)).items.length, 3)
  const book = id => api('books/' + id, { token: admin })
  assert.equal((await book(primaryBook)).isbn13, '9780306406157')
  for (const id of [single.bookId, tideBook]) {
    const saved = await book(id)
    assert.equal(saved.isbn13, undefined)
    assert.match(saved.title, /Coastal Almanac/)
  }
  assert.deepEqual(state.fetched.toSorted(), ['811', '812'])
  assert.equal(state.downloads, 1)
  assert.ok(state.calls.every(route => !route.includes(key) && !/\.s[0-9a-f]{24}/.test(route)))

  const final = (await preview()).items
  assert.deepEqual(final.map(row => row.status), ['copied', 'copied', 'copied'])
  state.item.libraryFiles[2].metadata.mtimeMs++
  const changed = find((await preview()).items, 'Tide Tables')
  assert.equal(changed.status, 'review')
  assert.deepEqual(await copy(changed), { bookId: tideBook, duplicate: true })
  assert.equal((await query(admin)).items.length, 3)
  assert.deepEqual(state.fetched.toSorted(), ['811', '812', '812'])

  const live = async () => (await api('enve/sources/audiobookshelf/live', { token: admin, method: 'POST',
    body: { apiKey: key, libraryId: state.item.libraryId, includeReading: false } })).document
  const document = await live()
  const copies = document.books[0].mediaCopies
  assert.equal(copies.length, 1)
  delete state.item.libraryFiles
  assert.deepEqual((await live()).books[0].mediaCopies, copies)
  const { items: [match] } = await api('enve/metadata-import/match', { token: admin, method: 'POST',
    body: { libraryId: 1, document } })
  assert.equal(match.target.id, primaryBook)
})

test('changing the primary ebook recognizes both existing copies and invalidates old selections', async t => {
  const { state, preview, copy, admin, query } = await source(t)
  supplements(state)
  const { item, file } = state
  const charts = item.libraryFiles[1]
  item.libraryFiles = [item.libraryFiles[0], charts]
  const [primary, supplement] = (await preview()).items
  await copy(primary)
  await copy(supplement)
  item.media.ebookFile = charts
  charts.isSupplementary = false
  item.libraryFiles[0].isSupplementary = true
  const flipped = await preview()
  assert.deepEqual(flipped.items.map(row => row.status), ['copied', 'copied'])
  await copy(supplement, 409)
  assert.equal(state.downloads, 1)
  assert.deepEqual(state.fetched, ['811'])
  assert.equal((await query(admin)).total, 2)
  file.metadata.mtimeMs++
  assert.notEqual((await preview()).items[1].status, 'copied')
})

test('ambiguous file identities and paths stay out of the transferable supplement list', async t => {
  const { state, preview } = await source(t)
  supplements(state)
  const [primary, file] = state.item.libraryFiles
  state.item.libraryFiles = [primary, file, structuredClone(file),
    { ...file, ino: '826', metadata: { ...file.metadata, filename: '/private/Notes.pdf' } },
    { ...file, ino: '827', isSupplementary: false }]
  const { items } = await preview()
  assert.equal(items.length, 1)
  assert.equal(items[0].extraFiles, 3)
  assert.doesNotMatch(JSON.stringify(items), /private|Notes/)
})

test('a live title with ebook and audio copies imports as separate editions with their own copy targets', async t => {
  const { state, api, admin, preview, post, poll } = await source(t)
  pairedEditions(state)
  const entries = (await preview()).items.map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
  assert.deepEqual(entries.map(entry => entry.kind), ['audio', 'ebook'])
  const job = await poll((await post('queue', { entries }, 202)).id)
  assert.equal(job.state, 'completed', job.message)
  const copied = Object.fromEntries(entries.map(({ kind }, index) => [kind, job.results[index].bookId]))
  assert.notEqual(copied.audio, copied.ebook)

  state.item.media.metadata.title = 'Renamed at source'
  state.item.media.metadata.publisher = 'Harbor Press'
  const request = (route, body, status = 200) => api(route, { token: admin, method: 'POST', body, status })
  const { document, source: summary } = await request('enve/sources/audiobookshelf/live', {
    apiKey: key, libraryId: state.item.libraryId, includeReading: false,
  })
  assert.equal(summary.books, 1)
  assert.equal(summary.editions, 2)
  assert.equal(document.books.length, 2)
  assert.deepEqual(document.books.map(book => book.editionKind).toSorted(), ['audio', 'ebook'])
  for (const book of document.books) {
    assert.equal(book.mediaCopies.length, 1)
    assert.equal(book.mediaCopies[0].kind, book.editionKind)
  }
  assert.notEqual(document.books[0].mediaCopies[0].source, document.books[1].mediaCopies[0].source)
  assert.ok(!JSON.stringify(document).includes(state.item.id))

  const matched = await request('enve/metadata-import/match', { libraryId: 1, document })
  assert.equal(matched.items.length, 2)
  assert.deepEqual(matched.items.map(item => item.editionKind).toSorted(), ['audio', 'ebook'])
  for (const item of matched.items) {
    assert.equal(item.status, 'matched')
    assert.equal(item.target.id, copied[item.editionKind])
  }
  const reviewed = await request('enve/metadata-import/review', { plan: matched.plan, fields: ['publisher'], mode: 'fill',
    choices: matched.items.map(item => ({ row: item.row, bookId: item.target.id })) })
  assert.equal(reviewed.items.length, 2)
  for (const item of reviewed.items)
    assert.equal(item.fields.find(field => field.key === 'publisher').status, 'change')
  const applied = await request('enve/metadata-import/apply', { review: reviewed.review })
  assert.deepEqual(applied.items.map(item => item.status), ['updated', 'updated'])
  for (const id of Object.values(copied))
    assert.equal((await api('books/' + id, { token: admin })).publisher, 'Harbor Press')

  const audio = document.books.find(book => book.editionKind === 'audio')
  const ebook = document.books.find(book => book.editionKind === 'ebook')
  audio.readStatus = { status: 'reading', updatedAt: new Date().toISOString() }
  ebook.rating = 4
  const reading = await request('enve/catalog-import/preview', { libraryId: 1, document })
  assert.equal(reading.items.length, 2)
  for (const [index, book] of document.books.entries()) {
    assert.equal(reading.items[index].reason, 'Copied from Audiobookshelf')
    assert.equal(reading.items[index].target.id, copied[book.editionKind])
  }
  assert.equal(state.downloads, 1)
})

test('mixed Audiobookshelf editions share title metadata while supplements drop parent identifiers, tags and series', async t => {
  const { state, api, admin, preview, post, poll, copy, query } = await source(t)
  pairedEditions(state)
  supplements(state)
  const { item } = state
  item.libraryFiles = [item.libraryFiles[0], item.libraryFiles[1], { ino: '902', fileType: 'audio' }]
  Object.assign(item.media.metadata, { subtitle: 'Tide Notes', description: 'Seasons along the harbor.', genres: ['Nature'],
    series: [{ name: 'Harbor Days', sequence: '2' }], narrators: ['Rowan Pike'], asin: 'B00HARBOR1' })
  item.media.tags = ['Coastal', 'Field Guide']

  const stale = await preview()
  assert.deepEqual(stale.items.map(row => [row.kind, row.supplementary === true]), [['audio', false], ['ebook', false], ['ebook', true]])
  assert.doesNotMatch(JSON.stringify(stale), /B00HARBOR1|9780306406157|secret/)
  item.media.metadata.genres = ['Maritime']
  for (const row of stale.items.slice(0, 2)) await copy(row, 409)
  assert.equal(state.downloads, 0)
  assert.deepEqual(state.fetched, [])
  assert.equal((await query(admin)).total, 0)

  const fresh = (await preview()).items
  assert.ok(fresh.slice(0, 2).every((row, index) => row.revision !== stale.items[index].revision))
  assert.equal(fresh[2].revision, stale.items[2].revision)
  assert.equal(fresh[2].catalog, undefined)
  assert.deepEqual(fresh[0].catalog.tags, ['Coastal', 'Field Guide'])
  assert.deepEqual(fresh[0].catalog.narrator, ['Rowan Pike'])
  assert.equal(fresh[1].catalog.narrator, undefined)
  const entries = fresh.map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
  const job = await poll((await post('queue', { entries }, 202)).id)
  assert.equal(job.state, 'completed', job.message)
  assert.equal(job.results.length, 3)
  const [audio, ebook, extra] = await Promise.all(job.results.map(row => api('books/' + row.bookId, { token: admin })))
  assert.equal(new Set([audio.id, ebook.id, extra.id]).size, 3)

  const shared = book => ({ subtitle: book.subtitle, description: book.description, categories: [...book.genres ?? []].sort(),
    tags: [...book.tags ?? []].sort(), seriesName: book.seriesName, seriesNumber: book.seriesIndex })
  const expected = { subtitle: 'Tide Notes', description: 'Seasons along the harbor.', categories: ['Maritime'],
    tags: ['Coastal', 'Field Guide'], seriesName: 'Harbor Days', seriesNumber: 2 }
  for (const book of [audio, ebook]) assert.deepEqual(shared(book), expected)

  assert.deepEqual(audio.narrators, ['Rowan Pike'])
  assert.equal(audio.audibleId, 'B00HARBOR1')
  assert.deepEqual(ebook.narrators, [])
  assert.equal(ebook.audibleId, undefined)
  assert.equal(ebook.isbn13, '9780306406157')

  assert.match(extra.title, /Coastal Almanac/)
  for (const key of ['isbn13', 'isbn10', 'audibleId', 'subtitle', 'seriesName', 'seriesIndex'])
    assert.equal(extra[key] ?? undefined, undefined, key)
  assert.equal(extra.tags?.length ?? 0, 0)
  assert.doesNotMatch(JSON.stringify(extra), /B00HARBOR1|9780306406157|Harbor Days|Field Guide|Rowan Pike/)

  item.media.metadata.subtitle = 'Revised at source'
  const changed = (await preview()).items
  assert.ok(changed.every(row => row.status === 'copied'))
  assert.equal((await query(admin, { tags: ['Field Guide'] })).total, 2)
  assert.equal((await api('books/' + ebook.id, { token: admin })).subtitle, 'Tide Notes')
  await copy(fresh[1], 409)
  assert.equal(state.downloads, 1)
  assert.deepEqual(state.fetched, ['811'])
  assert.equal((await query(admin)).total, 3)
})

test('copying from Audiobookshelf validates fields separately and keeps embedded metadata for missing values', async t => {
  const { state, preview, copy, admin, api } = await source(t)
  const data = archive([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'],
    ['book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Harbor</dc:title>' +
      '<dc:language>fr</dc:language><dc:subject>Nature</dc:subject><dc:description>Original description</dc:description>' +
      '<meta name="calibre:series" content="Earlier series"/><meta name="calibre:series_index" content="7"/></metadata>' +
      '<manifest><item id="page" href="page.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="page"/></spine></package>'],
    ['page.xhtml', '<html><body>Coastal water</body></html>'],
  ])
  state.file.metadata.size = data.length
  state.send = res => res.end(data)
  const { media } = state.item
  Object.assign(media.metadata, {
    subtitle: '  Seasons  ', language: 'a'.repeat(50), description: 'x'.repeat(10001),
    publishedDate: '2023-02-29', publishedYear: 2021, genres: [],
    series: [{ name: 'New series', sequence: '1-2' }], privateNote: 'do not copy',
  })
  media.tags = [null, 'Coast', 'coast', 'one,two', '<bad>', '   ', 'x'.repeat(101), 'Sky']
  const [row] = (await preview()).items
  assert.deepEqual(row.catalog, { subtitle: 'Seasons', seriesName: 'New series', publishedDate: '2021', tags: ['Coast', 'Sky'] })
  const saved = await copy(row)
  const book = await api('books/' + saved.bookId, { token: admin })
  assert.equal(book.language, 'fr')
  assert.equal(book.publishedYear, 2021)
  assert.equal(book.seriesName, 'New series')
  assert.equal(book.seriesIndex, undefined)
  assert.deepEqual(book.genres, ['Nature'])
  assert.equal(book.description, 'Original description')
  assert.deepEqual(book.tags, ['Coast', 'Sky'])
})

test('Audiobookshelf preview keeps zero and fractional series positions and refuses a tag change during download', async t => {
  const { state, preview, copy, query, admin } = await source(t)
  const { media } = state.item
  media.tags = ['Original']
  Object.assign(media.metadata, { series: [{ name: 'Waves', sequence: '0' }], publishedDate: '2024-02-29T12:00:00Z',
    genres: ['Adventure', 'adventure'], description: '<p>High tide</p>', language: 'en-US' })
  const [row] = (await preview()).items
  assert.deepEqual(row.catalog, { seriesName: 'Waves', seriesNumber: 0, tags: ['Original'], publishedDate: '2024-02-29',
    categories: ['Adventure'], description: 'High tide', language: 'en-US' })
  state.send = res => { media.tags = ['Changed']; res.end(epub) }
  await copy(row, 409)
  assert.equal((await query(admin)).total, 0)
  media.metadata.series[0].sequence = '0.5'
  state.send = res => res.end(epub)
  await copy((await preview()).items[0])
  const [book] = (await query(admin, { tags: ['Changed'] })).items
  assert.equal(book.seriesIndex, 0.5)
  assert.equal(book.publishedYear, 2024)
})

function covered(state, color = 'navy') {
  state.item.media.coverPath = '/secret/media/cover.jpg'
  state.cover = coverImage(color)
  state.sendCover = res => res.setHeader('Content-Type', 'image/png').end(state.cover)
}

const queueEntries = items => items.map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))

async function bookCover(url, token, bookId) {
  const response = await fetch(url() + 'books/' + bookId + '/cover', { headers: { Authorization: 'Bearer ' + token } })
  return { status: response.status, type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) }
}

test('opt-in source covers copy independently to each primary edition and skip supplements', async t => {
  const { state, api, admin, url, preview, post, poll, invite, login } = await source(t, { coverEncoder: 'ffmpeg' })
  pairedEditions(state)
  supplements(state)
  state.item.libraryFiles = [state.item.libraryFiles[0], state.item.libraryFiles[1], { ino: '902', fileType: 'audio' }]
  covered(state)
  const view = await preview()
  await preview({ page: 0 })
  assert.deepEqual(view.items.map(row => [row.kind, row.supplementary === true]), [['audio', false], ['ebook', false], ['ebook', true]])
  assert.deepEqual(state.covers, [])
  assert.doesNotMatch(JSON.stringify(view), /cover\.jpg|secret/)
  const entries = queueEntries(view.items)
  await post('queue', { entries, includeCovers: 'true' }, 400)
  const job = await poll((await post('queue', { entries, includeCovers: true }, 202)).id)
  assert.equal(job.state, 'completed', job.message)
  assert.deepEqual(job.results.map(row => row.coverStatus), ['copied', 'copied', 'supplementary'])
  assert.ok(state.covers.length === 2 && state.covers.every(search => new URLSearchParams(search).get('raw') === '1'))
  assert.ok(!JSON.stringify(job).includes(key))
  const [audio, ebook, extra] = await Promise.all(job.results.map(row => api('books/' + row.bookId, { token: admin })))
  assert.ok(audio.coverArt?.custom)
  assert.ok(ebook.coverArt?.custom)
  assert.ok(!extra.coverArt?.custom)
  assert.notDeepEqual(audio.coverArt, ebook.coverArt)
  const review = () => post('transfers/review', { runId: job.runId })
  assert.ok((await review()).items.every(item => item.status === 'ready'))
  for (const book of [audio, ebook]) {
    const cover = await bookCover(url, admin, book.id)
    assert.equal(cover.status, 200)
    assert.match(cover.type, /^image\//)
    assert.ok(cover.bytes.length > 0)
  }
  const original = await bookCover(url, admin, audio.id)
  const toggle = async action => post('transfers/apply', {
    runId: job.runId, revision: (await review()).revision, action, bookIds: [audio.id],
  })
  await toggle('undo')
  assert.equal((await bookCover(url, admin, audio.id)).status, 404)
  await toggle('restore')
  assert.deepEqual((await bookCover(url, admin, audio.id)).bytes, original.bytes)
  const reset = await fetch(url() + 'books/' + ebook.id + '/cover', { method: 'DELETE',
    headers: { Authorization: 'Bearer ' + admin, 'If-Match': '"' + ebook.coverArt.revision + '"' } })
  assert.ok(reset.ok)
  assert.equal((await review()).items.find(item => item.bookId === ebook.id).status, 'protected')
  assert.ok((await api('books/' + audio.id, { token: admin })).coverArt.custom)
  const { id } = await api('enve/admin/libraries', { method: 'POST', token: admin, body: { name: 'Elsewhere' }, status: 201 })
  await invite('other', [id])
  assert.equal((await bookCover(url, await login('other'), audio.id)).status, 404)
  assert.equal(state.downloads, 1)
  assert.deepEqual(state.fetched, ['811'])
})


test('cover copying needs a decoder, explicit opt-in and new media', async t => {
  const off = await source(t)
  const view = await off.preview()
  assert.equal(view.canCopyCovers, false)
  await off.post('copy', { ...view.items[0], includeCovers: true }, 400)
  const { state, preview, copy, post, poll } = await source(t, { coverEncoder: 'ffmpeg' })
  const plan = await preview()
  assert.equal(plan.canCopyCovers, true)
  await copy(plan.items[0])
  state.file.metadata.mtimeMs++
  const [item] = (await preview()).items
  const result = await poll((await post('copy', { ...item, includeCovers: true }, 202)).id)
  assert.equal(result.coverStatus, 'unchanged')
  assert.deepEqual(state.covers, [])
})

test('cover failures keep media usable except when the source refuses access', async t => {
  for (const [status, bytes, expected] of [[404, '', 'missing'], [200, 'broken', 'unavailable'],
    [200, Buffer.alloc(4 * 1024 * 1024 + 1), 'unavailable'], [403, 'private failure', 'denied']]) {
    const { state, admin, preview, post, poll, query } = await source(t, { coverEncoder: 'ffmpeg' })
    state.sendCover = res => res.writeHead(status).end(bytes)
    const [item] = (await preview()).items
    const result = await poll((await post('copy', { ...item, includeCovers: true }, 202)).id)
    assert.doesNotMatch(JSON.stringify(result), /private failure|test\.source\.key/)
    if (expected === 'denied') {
      assert.equal(result.status, 403)
      assert.equal((await query(admin)).total, 0)
    } else {
      assert.equal(result.state, 'completed')
      assert.equal(result.coverStatus, expected)
      assert.equal((await query(admin)).total, 1)
    }
  }
})
