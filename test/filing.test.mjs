import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { digest } from '../lib/common.mjs'
import { createSnapshot, recoverSnapshot } from '../lib/backup-files.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const admin = { username: 'admin', password }
const endpoint = 'enve/admin/filing/'

async function library(t) {
  const f = await fixture(t)
  const folder = await mkdtemp(join(f.data, '..', 'filing-'))
  const options = { ...admin, filingDirectory: folder, folders: f.folders }
  await f.start(options)
  const token = await f.login('admin')
  const id = await managedEdition(f.url(), token, 'Book.epub', epub)
  const post = (action, body, status, as = token) => f.api(endpoint + action, { token: as, method: 'POST', body, status })
  const request = { bookIds: [id], naming: 'title' }
  const preview = (body = request, status) => post('preview', body, status)
  const apply = (plan, status, body = request) => post('apply', { ...body, revision: plan.revision }, status)
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const review = (source = 'organized', selection = request, status) => post('source-preview', { ...selection, source }, status)
  const switchTo = (plan, status, selection = request) => post('source-apply',
    { ...selection, source: plan.source, revision: plan.revision }, status)
  return { ...f, token, id, post, preview, apply, patch, request, folder, options, review, switchTo }
}

test('filing copies verified managed bytes once, preserves identity and keeps external changes independent', async t => {
  const { api, id, data, folder, token, preview, apply, stop, start, options } = await library(t)
  assert.equal((await api('auth/me', { token })).canFileBooks, true)
  assert.ok((await api('enve')).features.includes('managed-filing-v1'))
  for (const action of ['preview', 'apply']) assert.ok((await api('enve/endpoints', { token })).routes.POST.includes(endpoint + action))
  const before = await api('books/' + id, { token })
  const result = await preview()
  const name = 'Avery Lane – Coastal Almanac.epub'
  assert.equal(result.requiredBytes, epub.length)
  assert.ok(result.freeBytes >= epub.length)
  assert.deepEqual(result.items[0].files, [{ name, status: 'ready', bytes: epub.length }])
  assert.deepEqual(await readdir(folder), [])
  assert.ok(!JSON.stringify(result).includes(folder))
  assert.equal((await apply(result)).items[0].status, 'copied')
  assert.deepEqual(await readdir(folder), [name])
  assert.deepEqual(await readFile(join(folder, name)), epub)
  await apply(result, 409)
  await stop()
  await start(options)
  assert.equal((await preview()).items[0].status, 'present')
  await writeFile(join(folder, name), Buffer.alloc(epub.length))
  assert.equal((await preview()).items[0].status, 'conflict')
  const objects = join(data, 'books', 'objects')
  assert.deepEqual(await readFile(join(objects, (await readdir(objects))[0])), epub)
  assert.deepEqual(await api('books/' + id, { token }), before)
})

test('review freezes metadata, names, destinations and file stamps, preserving collisions and symlink targets', async t => {
  const { preview, apply, request, folder, media, id, patch, data } = await library(t)
  const first = await preview()
  await patch(id, { title: '../bad:name/?', authors: ['A / B'] })
  await apply(first, 409)
  const plan = await preview()
  const path = join(folder, plan.items[0].files[0].name)
  assert.equal(plan.items[0].files[0].name, 'A B – .. bad name.epub')
  await writeFile(join(media, 'keep'), epub)
  await symlink(join(media, 'keep'), path)
  await apply(plan, 409)
  const conflict = await preview()
  assert.equal(conflict.items[0].status, 'conflict')
  assert.equal(conflict.requiredBytes, 0)
  const numbered = { ...request, naming: 'numbered' }
  const ready = await preview(numbered)
  assert.equal(ready.items[0].files[0].name, 'A B – .. bad name [' + id + '].epub')
  await apply(conflict, 409, numbered)
  const root = join(data, 'books', 'objects')
  const file = join(root, (await readdir(root))[0])
  await writeFile(file, Buffer.alloc(epub.length))
  await apply(ready, 409, numbered)
  const failed = await apply(await preview(numbered), 200, numbered)
  assert.equal(failed.items[0].status, 'failed')
  assert.deepEqual(await readdir(folder), [plan.items[0].files[0].name])
  assert.deepEqual(await readFile(join(media, 'keep')), epub)
  await rename(folder, folder + '-old')
  await symlink(media, folder)
  await preview(request, 503)
})

test('filing requires a configured standalone admin and excludes scanned sources', async t => {
  const { post, preview, request, api, token, media, folder, rescan, query, start, stop } = await library(t)
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'editor', email: 'e@example.invalid', password, permissions: { canManageLibrary: true }, libraryIds: [1] } })
  const other = (await api('auth/login', { method: 'POST', body: { username: 'editor', password, clientKind: 'native' } })).accessToken
  assert.ok(!(await api('auth/me', { token: other })).canFileBooks)
  await post('preview', request, 403, other)
  await post('apply', request, 403, other)
  await preview({ ...request, bookIds: [1, 1] }, 400)
  await preview({ ...request, bookIds: Array.from({ length: 21 }, (_, i) => i + 1) }, 400)
  await preview({ ...request, naming: '../' }, 400)
  await writeFile(join(media, 'Scan.pdf'), '%PDF-1.5\nscan\n%%EOF')
  await rescan(token)
  const records = (await query(token)).items
  const plan = await preview({ ...request, bookIds: records.map(row => row.id) })
  assert.deepEqual(plan.items.map(row => row.status).sort(), ['ready', 'unavailable'])
  assert.deepEqual(await readdir(folder), [])
  await stop()
  await start(admin)
  assert.ok(!(await api('auth/me', { token })).canFileBooks)
  await preview(request, 404)
})

test('filing refuses output directories inside a scan, backup or managed storage', async t => {
  const f = await fixture(t)
  const backupDirectory = join(f.data, '..', 'backups')
  await mkdir(backupDirectory)
  for (const base of [f.data, f.media, backupDirectory]) {
    await assert.rejects(f.start({ ...admin, folders: f.folders, filingDirectory: join(base, 'copies'), backupDirectory }),
      /separate|distinct/)
  }
})

test('two same-titled editions get distinct numbered paths and only one copy request wins', async t => {
  const { id, token, folder, url, preview, apply, patch } = await library(t)
  const first = await managedEdition(url(), token, 'Sea.pdf', Buffer.from('%PDF-1.5\nsea\n%%EOF'))
  const second = await managedEdition(url(), token, 'Shore.pdf', Buffer.from('%PDF-1.5\nshore\n%%EOF'))
  for (const book of [first, second]) await patch(book, { title: 'Tide', authors: ['Robin'] })
  const bookIds = [id, first, second]
  const normal = await preview({ bookIds, naming: 'title' })
  assert.deepEqual(normal.items.map(row => row.status), ['ready', 'ready', 'conflict'])
  const numbered = { bookIds, naming: 'numbered' }
  const result = await preview(numbered)
  assert.deepEqual(result.items.map(row => row.status), ['ready', 'ready', 'ready'])
  const send = () => fetch(url() + endpoint + 'apply', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...numbered, revision: result.revision }),
  })
  const responses = await Promise.all([send(), send()])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  for (const response of responses) await response.body.cancel()
  assert.deepEqual((await readdir(folder)).sort(), result.items.map(row => row.files[0].name).sort())
  await apply(result, 409, numbered)
  assert.equal((await preview(numbered)).requiredBytes, 0)
})

test('switching delivery preserves links, Readium positions and ranges across restart and folder outages', async t => {
  const f = await library(t)
  const { api, token, id, folder, data, review, switchTo } = f
  assert.ok((await api('enve')).features.includes('filing-sources-v1'))
  const { routes } = await api('enve/endpoints')
  for (const action of ['source-preview', 'source-apply']) assert.ok(routes.POST.includes(endpoint + action))
  assert.equal((await review()).items[0].status, 'unavailable')
  const book = await api('books/' + id, { token })
  const fileId = book.files[0].id
  const root = 'books/' + id + '/files/' + fileId
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.5 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt: new Date().toISOString(), percentage: 50, text: { locator } },
  ] } })
  await f.apply(await f.preview())
  const plan = await review()
  assert.equal(plan.items[0].current, 'managed')
  assert.equal(plan.items[0].status, 'ready')
  assert.ok(!JSON.stringify(plan).includes(folder))
  assert.equal((await switchTo(plan)).items[0].status, 'switched')
  await switchTo(plan, 409)
  await f.stop()
  await f.start(f.options)
  const active = (await review()).items[0]
  assert.equal(active.current, 'organized')
  assert.equal(active.status, 'unchanged')
  const get = (path, headers = {}) => fetch(f.url() + path, { headers: { Authorization: 'Bearer ' + token, ...headers } })
  const download = 'books/files/' + fileId + '/download'
  const object = join(data, 'books', 'objects', digest(epub))
  await rename(object, object + '.off')
  const part = await get(download, { Range: 'bytes=10-100' })
  assert.equal(part.status, 206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), epub.subarray(10, 101))
  const { version } = await api(root + '/epub', { token })
  assert.match(await (await get(root + '/epub/' + version + '/OPS/Chapter%20One%2B.xhtml')).text(), /harbor/)
  assert.equal((await review('managed')).items[0].status, 'unavailable')
  await rename(object + '.off', object)
  await rename(folder, folder + '.off')
  assert.deepEqual(Buffer.from(await (await get(download)).arrayBuffer()), epub)
  await review('organized', f.request, 503)
  const undo = await review('managed')
  assert.equal(undo.items[0].current, 'fallback')
  await switchTo(undo)
  await rename(folder + '.off', folder)
  assert.equal((await review()).items[0].current, 'managed')
  assert.deepEqual(await readFile(join(folder, active.files[0].name)), epub)
  assert.deepEqual((await api('reading-progress?bookId=' + id, { token })).items[0].text.locator, locator)
  assert.equal((await api('books/' + id, { token })).files[0].id, fileId)
})

test('organized delivery rejects stale approvals and falls back on replacement, symlink and remount', async t => {
  const f = await library(t)
  const { folder, url, token, id, review, switchTo } = f
  await f.apply(await f.preview())
  const plan = await review()
  const file = join(folder, plan.items[0].files[0].name)
  await writeFile(file, Buffer.alloc(epub.length))
  await switchTo(plan, 409)
  assert.equal((await review()).items[0].status, 'unavailable')
  await writeFile(file, epub)
  await switchTo(await review())
  const checkFallback = async () => {
    const result = await fetch(url() + 'books/files/' + id + '/download', { headers: { Authorization: 'Bearer ' + token } })
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), epub)
    assert.equal((await review('managed')).items[0].current, 'fallback')
  }
  await writeFile(file, Buffer.alloc(epub.length))
  await checkFallback()
  await unlink(file)
  await symlink(join(f.data, 'native.sqlite'), file)
  await checkFallback()
  await rename(folder, folder + '.old')
  await mkdir(folder)
  await writeFile(file, epub)
  await checkFallback()
  await switchTo(await review())
  assert.equal((await review()).items[0].current, 'organized')
  const undo = await review('managed')
  await f.patch(id, { title: 'New name' })
  await switchTo(undo, 409)
  assert.equal((await review('managed')).items[0].files[0].name, plan.items[0].files[0].name)
  await switchTo(await review('managed'))
})

test('source previews bind the administrator, operation, exact selection and current access', async t => {
  const f = await library(t)
  const { post, token, api, request } = f
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'helper', email: 'helper@example.invalid', password, permissions: { canManageLibrary: true }, libraryIds: [1] } })
  const other = await f.login('helper')
  const body = { ...request, source: 'organized' }
  await post('source-preview', body, 403, other)
  await post('source-preview', { ...body, source: 'anything' }, 400)
  await post('source-preview', { ...body, bookIds: [f.id, f.id] }, 400)
  await f.apply(await f.preview())
  const plan = await f.review()
  await post('source-apply', { ...body, revision: plan.revision }, 403, other)
  await post('source-apply', { ...body, revision: plan.revision, source: 'managed' }, 409)
  await f.switchTo(plan, 409, { ...request, naming: 'numbered' })
  await f.switchTo(plan)
  const result = await fetch(f.url() + 'books/files/' + f.id + '/download', { headers: { Authorization: 'Bearer ' + other } })
  assert.equal(result.status, 403)
  await result.body.cancel()
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'second', password, email: 'second@example.invalid', admin: true, libraryIds: [] } })
  const second = await f.login('second')
  const undo = await f.review('managed')
  await post('source-apply', { ...request, source: 'managed', revision: undo.revision }, 409, second)
  assert.equal((await f.review()).items[0].current, 'organized')
})

test('restoring a backup clears delivery choices and keeps the verified managed original', async t => {
  const f = await library(t)
  await f.apply(await f.preview())
  await f.switchTo(await f.review())
  const root = await realpath(await mkdtemp(join(f.data, '..', 'backups-')))
  const id = '11111111-1111-1111-1111-111111111111'
  const target = join(f.data, '..', 'restored')
  await createSnapshot({ root, data: await realpath(f.data), source: join(f.data, 'native.sqlite'),
    id, kind: 'manual', created: new Date().toISOString(), signal: AbortSignal.timeout(10000) })
  await recoverSnapshot(join(root, id), target)
  const db = new DatabaseSync(join(target, 'library-native.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) total FROM local_filing_sources').get().total, 0)
  } finally { db.close() }
  assert.deepEqual(await readFile(join(target, 'books', 'objects', digest(epub))), epub)
  assert.equal((await f.review()).items[0].current, 'organized')
})

test('batch delivery uses the reviewed files for PDF and comic pages and skips scanned books', async t => {
  const f = await library(t)
  const page = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const comic = archive([['art.gif', page]])
  const pdf = Buffer.from('%PDF-1.5\nReady\n%%EOF')
  const id = await managedEdition(f.url(), f.token, 'Art.cbz', comic)
  const doc = await managedEdition(f.url(), f.token, 'Ready.pdf', pdf)
  await writeFile(join(f.media, 'Index.pdf'), '%PDF-1.5\nScan\n%%EOF')
  await f.rescan(f.token)
  const [{ id: scanned }] = (await f.query(f.token, { query: 'Index' })).items
  const selection = { bookIds: [id, doc, scanned], naming: 'numbered' }
  await f.apply(await f.preview(selection), 200, selection)
  const review = await f.review('organized', selection)
  assert.deepEqual(review.items.map(item => item.status), ['ready', 'ready', 'unavailable'])
  await f.switchTo(review, 409, { ...selection, bookIds: [id] })
  await f.switchTo(review, 200, selection)
  const [file] = (await f.api('books/' + id, { token: f.token })).files
  const pages = 'books/' + id + '/files/' + file.id + '/pages'
  const { version } = await f.api(pages, { token: f.token })
  const headers = { Authorization: 'Bearer ' + f.token }
  for (const [path, bytes, expected] of [[pages + '/' + version + '/1', comic, page], ['books/files/' + doc + '/download', pdf, pdf]]) {
    const object = join(f.data, 'books', 'objects', digest(bytes))
    await rename(object, object + '.off')
    const response = await fetch(f.url() + path, { headers })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected)
    await rename(object + '.off', object)
  }
})

test('a multi-track audiobook switches only as a complete set and falls back track by track',
  { skip: ['ffmpeg', 'ffprobe'].some(name => spawnSync(name, ['-version']).status !== 0) }, async t => {
    const f = await library(t)
    const files = [330, 440].map(freq => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi',
      '-i', 'sine=duration=1:frequency=' + freq, '-f', 'mp3', 'pipe:1']))
    const route = 'enve/uploads/audiobooks'
    const { id } = await f.api(route, { token: f.token, method: 'POST', status: 201, body: {
      title: 'Frequencies', libraryId: 1, pathId: 1,
      tracks: files.map((data, i) => ({ name: i + '.mp3', bytes: data.length, lastModified: 1 })),
    } })
    const headers = { Authorization: 'Bearer ' + f.token }
    for (const [i, data] of files.entries()) {
      const response = await fetch(f.url() + route + '/' + id + '/tracks/' + i, { method: 'PUT', body: data,
        headers: { ...headers, 'Content-Type': 'application/octet-stream' } })
      assert.ok(response.ok)
      await response.body.cancel()
    }
    const { bookId } = await f.api(route + '/' + id + '/finish', { token: f.token, status: 201, method: 'POST', body: {} })
    const path = 'audiobooks/' + bookId
    const manifest = () => f.api(path + '/manifest', { token: f.token })
    const before = await manifest()
    const selection = { bookIds: [bookId], naming: 'numbered' }
    const result = await f.apply(await f.preview(selection), 200, selection)
    const second = join(f.folder, result.items[0].files[1].name)
    const review = () => f.review('organized', selection)
    const stale = await review()
    await unlink(second)
    await f.switchTo(stale, 409, selection)
    const partial = (await review()).items[0]
    assert.equal(partial.status, 'unavailable')
    assert.equal(partial.current, 'managed')
    await writeFile(second, files[1])
    await f.switchTo(await review(), 200, selection)
    await writeFile(second, files[0])
    const first = join(f.data, 'books', 'objects', digest(files[0]))
    await rename(first, first + '.off')
    for (const [i, asset] of before.assets.entries()) {
      const response = await fetch(f.url() + path + '/assets/' + asset.assetId + '/content',
        { headers: { ...headers, Range: 'bytes=5-113' } })
      assert.equal(response.status, 206)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), files[i].subarray(5, 114))
    }
    await rename(first + '.off', first)
    assert.equal((await review()).items[0].current, 'fallback')
    await f.switchTo(await f.review('managed', selection), 200, selection)
    assert.deepEqual(await manifest(), before)
  })

test('a failed batch rolls back every delivery preference and permits retrying the reviewed switch', async t => {
  const f = await library(t)
  const second = await managedEdition(f.url(), f.token, 'Other.pdf', Buffer.from('%PDF-1.5\nOther\n%%EOF'))
  const selection = { bookIds: [f.id, second], naming: 'title' }
  await f.apply(await f.preview(selection), 200, selection)
  const plan = await f.review('organized', selection)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`CREATE TRIGGER interrupt_delivery BEFORE INSERT ON local_filing_sources
      WHEN NEW.book=${second} BEGIN SELECT RAISE(ABORT,'interrupted delivery preference'); END`)
    await f.switchTo(plan, 500, selection)
    assert.equal(db.prepare('SELECT count(*) total FROM local_filing_sources').get().total, 0)
    db.exec('DROP TRIGGER interrupt_delivery')
    const result = await f.switchTo(plan, 200, selection)
    assert.deepEqual(result.items.map(item => item.status), ['switched', 'switched'])
    assert.equal(db.prepare('SELECT count(*) total FROM local_filing_sources').get().total, 2)
  } finally { db.close() }
})
