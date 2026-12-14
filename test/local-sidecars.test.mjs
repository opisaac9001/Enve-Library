import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { archive } from './epub-fixture.mjs'
import { digest } from '../lib/common.mjs'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { coverImage, epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const path = 'enve/admin/metadata/writeback'
const folder = (data, book) => join(data, 'sidecars', String(book))
const file = (data, book) => join(folder(data, book), 'book.metadata.json')
const read = async (data, book) => JSON.parse(await readFile(file(data, book), 'utf8'))

function controls(api, token) {
  const get = () => api(path, { token })
  const patch = (revision, sidecar, status = 200) => api(path, { token, method: 'PATCH', body: { revision, sidecar }, status })
  const run = (revision, failedOnly = false, status = 200) => api(path + '/run', {
    token, method: 'POST', body: { revision, failedOnly }, status,
  })
  async function settle() {
    for (let i = 0; i < 300; i++) {
      const { status } = await get()
      if (!status.pending) return status
      await delay(20)
    }
    assert.fail('Sidecars did not finish')
  }
  return { get, patch, run, settle }
}

test('native sidecars require admin opt-in, handle stale revisions and survive restarts without touching source files', async t => {
  const { start, stop, login, api, data, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const { get, patch, run, settle } = controls(api, token)
  assert.ok((await api('enve')).features.includes('metadata-sidecars-v1'))
  const initial = await get()
  assert.equal(initial.standalone, true)
  assert.deepEqual(initial.settings.sidecar, { enabled: false, writeOnScan: false, writeOnUpdate: false, includeCoverFile: false })
  await run(initial.revision, false, 409)
  await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'helper', name: 'Helper', email: 'helper@example.invalid', password, libraryIds: [1],
    permissions: { canEditMetadata: true, canManageLibrary: true, canAccessTaskManager: true } } })
  const helper = await login('helper')
  await api(path, { token: helper, status: 403 })
  await controls(api, helper).patch(initial.revision, { enabled: true }, 403)
  await controls(api, helper).run(initial.revision, false, 403)
  const id = await managedEdition(url(), token, 'Sea.epub', epub)
  await assert.rejects(stat(join(data, 'sidecars')), { code: 'ENOENT' })
  await patch(initial.revision, { writeOnScan: 1 }, 400)
  await api(path, { token, method: 'PATCH', status: 400, body: { revision: initial.revision, saveToOriginalFile: { epub: true } } })
  const { revision } = await patch(initial.revision, { enabled: true, writeOnUpdate: true })
  await patch(initial.revision, { enabled: false }, 409)
  await run(initial.revision, false, 409)
  await run(revision, true, 409)
  assert.equal((await run(revision)).status.pending, 1)
  const first = await settle()
  assert.equal(first.written, 1)
  assert.equal(first.failed, 0)
  const saved = await read(data, id)
  assert.equal(saved.edition.filename, 'Sea.epub')
  assert.equal(saved.metadata.title, 'Coastal Almanac')
  assert.deepEqual(saved.metadata.authors, ['Avery Lane'])
  assert.doesNotMatch(JSON.stringify(saved), /enve-standalone-|password|token|username|progress/i)
  const edited = 'books/' + id + '/metadata'
  await api(edited, { token: helper, method: 'PATCH', body: { tags: ['Sea'], seriesName: 'Coast', seriesNumber: 2 } })
  await api(edited, { token: helper, method: 'PATCH', body: { publisher: 'Anchor Press' } })
  assert.equal((await settle()).failed, 0)
  const latest = await read(data, id)
  assert.deepEqual(latest.metadata.tags, ['Sea'])
  assert.equal(latest.metadata.publisher, 'Anchor Press')
  assert.deepEqual(latest.metadata.series, { name: 'Coast', number: 2 })
  assert.deepEqual(await readFile(join(data, 'books', 'objects', saved.edition.fingerprint)), epub)
  await stop()
  await start()
  const admin = await login('admin')
  const restored = controls(api, admin)
  assert.equal((await restored.get()).revision, revision)
  await restored.patch(revision, { enabled: false })
  await api(edited, { token: admin, method: 'PATCH', body: { tags: ['Another'] } })
  assert.deepEqual(await read(data, id), latest)
  assert.equal((await restored.get()).status.pending, 0)
})

test('sidecars skip foreign files, isolate per-book failures, block symlinks and support targeted retry', async t => {
  const { start, login, api, data, media, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const { get, patch, run, settle } = controls(api, token)
  const { revision } = await patch((await get()).revision, { enabled: true, writeOnScan: true, writeOnUpdate: true })
  await mkdir(join(data, 'sidecars'))
  await symlink(media, folder(data, 1))
  const id = await managedEdition(url(), token, 'Book.epub', epub)
  const good = await managedEdition(url(), token, 'Other.pdf', '%PDF-1.7\nOther')
  const summary = await settle()
  assert.equal(summary.failed, 1)
  assert.equal(summary.written, 1)
  assert.equal(summary.issues[0].bookId, id)
  assert.doesNotMatch(JSON.stringify(summary), /enve-standalone-/)
  assert.deepEqual(await readdir(media), [])
  const before = await stat(file(data, good))
  await rm(folder(data, id))
  await run(revision, true)
  assert.equal((await settle()).failed, 0)
  assert.equal((await stat(file(data, good))).ino, before.ino)
  await rename(file(data, id), file(data, id) + '.backup')
  await writeFile(file(data, id), 'Owner edits')
  await api('books/' + id + '/metadata', { token, method: 'PATCH', body: { tags: ['Favorite'] } })
  assert.equal((await settle()).failed, 1)
  assert.equal(await readFile(file(data, id), 'utf8'), 'Owner edits')
  await rename(file(data, id) + '.backup', file(data, id))
  await run(revision, true)
  assert.equal((await settle()).failed, 0)
  assert.deepEqual((await read(data, id)).metadata.tags, ['Favorite'])
})

test('read-only scans and cover replacements update sidecar JPEGs without modifying the media folder',
  { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async t => {
    const { start, login, folders, rescan, api, data, media, query, url } = await fixture(t)
    await writeFile(join(media, 'Book.epub'), epub)
    const source = coverImage('red')
    await writeFile(join(media, 'Book.png'), source)
    await start({ username: 'admin', password, folders }, undefined, { coverEncoder: 'ffmpeg' })
    const token = await login('admin')
    const { get, patch, run, settle } = controls(api, token)
    const { revision } = await patch((await get()).revision, { enabled: true, writeOnUpdate: true, writeOnScan: true, includeCoverFile: true })
    await rescan(token)
    const [{ id }] = (await query(token)).items
    assert.equal((await settle()).failed, 0)
    const path = 'books/' + id
    const cover = async () => {
      const { cover } = await read(data, id)
      const image = join(folder(data, id), cover.path)
      assert.equal((await readFile(image)).readUInt16BE(), 0xffd8)
      return image
    }
    let current = await cover()
    for (const color of ['blue', 'orange']) {
      const { coverArt } = await api(path, { token })
      const result = await fetch(url() + path + '/cover', { method: 'PUT', body: coverImage(color),
        headers: { Authorization: 'Bearer ' + token, 'If-Match': '"' + coverArt.revision + '"' } })
      assert.equal(result.status, 200)
      assert.equal((await settle()).failed, 0)
      await assert.rejects(stat(current), { code: 'ENOENT' })
      current = await cover()
    }
    const noCover = await patch(revision, { includeCoverFile: false })
    await run(noCover.revision)
    assert.equal((await settle()).failed, 0)
    assert.equal((await read(data, id)).cover, undefined)
    assert.deepEqual(await readdir(folder(data, id)), ['book.metadata.json'])
    await rm(file(data, id))
    await rescan(token)
    assert.equal((await settle()).written, 1)
    assert.equal((await read(data, id)).metadata.title, 'Coastal Almanac')
    assert.deepEqual((await readdir(media)).sort(), ['Book.epub', 'Book.png'])
    assert.deepEqual(await readFile(join(media, 'Book.epub')), epub)
    assert.deepEqual(await readFile(join(media, 'Book.png')), source)
  })

test('queued sidecars resume on startup and keep library assignment after a move', async t => {
  const { start, stop, login, api, data, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const { get, patch } = controls(api, token)
  const id = await managedEdition(url(), token, 'Test.epub', epub)
  await patch((await get()).revision, { enabled: true, writeOnUpdate: true })
  await stop()
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  await mkdir(folder(data, id), { recursive: true })
  const bytes = Buffer.from('interrupted cover')
  const sha = digest(bytes)
  const abandoned = join(folder(data, id), 'book.' + sha + '.cover.jpg')
  await writeFile(abandoned, bytes)
  const untracked = join(folder(data, id), 'book.' + digest('owner') + '.cover.jpg')
  await writeFile(untracked, 'owner')
  db.prepare('INSERT INTO local_sidecar_artwork VALUES(?,?)').run(id, sha)
  db.prepare('INSERT INTO local_sidecar_queue(book) VALUES(?)').run(id)
  db.close()
  await start()
  const owner = await login('admin')
  const { settle } = controls(api, owner)
  assert.equal((await settle()).written, 1)
  await assert.rejects(stat(abandoned), { code: 'ENOENT' })
  assert.equal(await readFile(untracked, 'utf8'), 'owner')
  const library = await api('enve/admin/libraries', { token: owner, method: 'POST', body: { name: 'Sea' }, status: 201 })
  const move = (action, body) => api('enve/file-moves/' + action, { token: owner, method: 'POST', body })
  const body = { bookIds: [id], libraryId: library.id, folderId: library.id }
  const { revision } = await move('preview', body)
  await move('apply', { ...body, revision })
  assert.equal((await settle()).failed, 0)
  const document = await read(data, id)
  assert.equal(document.edition.libraryId, library.id)
  await api('enve/admin/accounts', { token: owner, method: 'POST', status: 201, body: {
    username: 'editor', name: 'Editor', email: 'editor@example.invalid', password, libraryIds: [1],
    permissions: { canBulkEditMetadata: true } } })
  const editor = await login('editor')
  const match = (libraryId, status) => api('enve/metadata-import/match', {
    token: editor, method: 'POST', body: { libraryId, document }, status })
  await match(library.id, 404)
  assert.equal((await match(1, 200)).counts.unmatched, 1)
})

test('sidecar recovery matches file content, reviews locks and verifies title and series changes', async t => {
  const { start, login, api, data, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const { patch, get, settle } = controls(api, token)
  await patch((await get()).revision, { enabled: true, writeOnScan: true })
  const id = await managedEdition(url(), token, 'Sea.epub', epub)
  await settle()
  const original = await read(data, id)
  const current = () => api('books/' + id, { token })
  const edit = body => api('books/' + id + '/metadata', { method: 'PATCH', token, body })
  const post = (path, body, status = 200) => api('enve/metadata-import/' + path, { token, method: 'POST', body, status })
  const match = (document, status) => post('match', { document, libraryId: 1 }, status)
  await match({ ...original, edition: { id } }, 400)
  const wrong = await match({ ...original, edition: { id, fingerprint: '0'.repeat(64) } })
  assert.equal(wrong.counts.unmatched, 1)
  const choices = [{ row: 0, bookId: id }]
  await post('review', { plan: wrong.plan, choices, fields: ['title'], mode: 'fill' }, 400)
  await edit({ title: 'Replacement title', seriesNumber: 3, publisher: 'Original publisher' })
  const embedded = 'books/' + id + '/embedded-metadata'
  const { revision } = await api(embedded, { token })
  await api(embedded, { token, method: 'POST', body: { action: 'write', revision, fields: ['title'] } })
  await edit({ locks: { revision: (await current()).metadataLocks.revision, fields: { publisher: true } } })
  const saved = { ...original, edition: { ...original.edition, id: 998, libraryId: 3 },
    cover: { path: 'file:///do-not-read' },
    metadata: { ...original.metadata, publisher: 'New publisher', series: { name: 'Seas', number: 1.5, total: 4 },
      categories: ['Travel'], description: '<b>Restored</b>', isbn13: 'invalid', pageCount: 225 } }
  const { plan, items, fields } = await match(saved)
  assert.equal(items[0].target.id, id)
  assert.equal(items[0].reason, 'Matching file fingerprint')
  assert.ok(fields.every(field => field.optIn))
  const keys = fields.map(field => field.key)
  assert.ok(!keys.includes('cover') && !keys.includes('isbn13'))
  const preview = mode => post('review', { plan, choices, fields: keys, mode })
  const fill = await preview('fill')
  assert.equal(fill.items[0].fields.find(f => f.key === 'title').status, 'preserved')
  const replace = await preview('replace')
  assert.equal(replace.items[0].fields.find(f => f.key === 'publisher').status, 'locked')
  await post('apply', { review: replace.review }, 400)
  await edit({ title: 'Edited again' })
  await post('apply', { review: replace.review, allowReplace: true }, 409)
  const again = await match(saved)
  const { review } = await post('review', { plan: again.plan, choices, fields: keys, mode: 'replace' })
  const result = await post('apply', { review, allowReplace: true })
  assert.equal(result.items[0].status, 'updated')
  const book = await current()
  assert.equal(book.title, 'Coastal Almanac')
  assert.equal(book.seriesIndex, 1.5)
  assert.equal(book.publisher, 'Original publisher')
  assert.equal(book.description, 'Restored')
  assert.equal(book.pageCount, 225)
  assert.deepEqual(book.genres, ['Travel'])
  assert.deepEqual(await read(data, id), original)
  const catalog = await match({ schema: 'enve-catalog-v1', books: [{ ...original.metadata, publisher: 'Export Press' }] })
  assert.equal(catalog.fields.find(field => field.key === 'title').optIn, true)
  assert.equal(catalog.fields.find(field => field.key === 'publisher').optIn, undefined)
  const portable = await match({ generatedBy: 'grimmory', version: '1.0', metadata: original.metadata })
  assert.equal(portable.items[0].status, 'review')
  assert.equal(portable.items[0].candidates[0].id, id)
})

test('narrator credits keep billing order through edits, locks, sidecar recovery and playback details',
  { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }, async t => {
    const { start, login, api, data, url, query } = await fixture(t)
    await start({ username: 'admin', password })
    const token = await login('admin')
    const { patch, get, settle } = controls(api, token)
    await patch((await get()).revision, { enabled: true, writeOnUpdate: true })
    const audio = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-metadata', 'narrator=Lee Casey;Lee Casey;Rae, Jo', '-f', 'mp3', 'pipe:1'])
    const id = await managedEdition(url(), token, 'Read.mp3', audio.stdout)
    const current = () => api('books/' + id, { token })
    assert.deepEqual((await current()).narrators, ['Lee Casey', 'Rae, Jo'])
    const edit = (body, status = 200) => api('books/' + id + '/metadata', { token, method: 'PATCH', body, status })
    await edit({ narrators: ['Alex', 'alex'] }, 400)
    await edit({ narrators: ['No\nLines'] }, 400)
    const cast = ['Zoe, Ann', 'Alex Reed']
    await edit({ narrators: cast })
    await settle()
    const document = await read(data, id)
    assert.deepEqual(document.metadata.narrators, cast)
    assert.equal(document.metadata.narrator, 'Zoe, Ann, Alex Reed')
    assert.deepEqual((await current()).audioMetadata.narrators, cast.map(name => ({ name })))
    const lock = async narrator => edit({ locks: { revision: (await current()).metadataLocks.revision, fields: { narrator } } })
    const post = (action, body) => api('enve/metadata-import/' + action, { method: 'POST', token, body })
    async function review() {
      const { plan } = await post('match', { libraryId: 1, document })
      return post('review', { plan, choices: [{ row: 0, bookId: id }], fields: ['narrator'], mode: 'fill' })
    }
    await edit({ narrators: [] })
    await lock(true)
    assert.equal((await review()).items[0].fields[0].status, 'locked')
    assert.deepEqual((await current()).narrators, [])
    await lock(false)
    const restored = await post('apply', { review: (await review()).review })
    assert.equal(restored.items[0].status, 'updated')
    assert.deepEqual((await query(token, { facets: { narrator: 'Alex Reed' } })).items[0].narrators, cast)
    await settle()
    assert.deepEqual((await read(data, id)).metadata.narrators, cast)
  })

test('comic sidecars preserve contributor roles and restore missing credits to the matching issue', async t => {
  const { start, login, api, data, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const { patch, get, settle } = controls(api, token)
  await patch((await get()).revision, { enabled: true, writeOnScan: true, writeOnUpdate: true })
  const id = await managedEdition(url(), token, 'Night.cbz', archive([
    ['page.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')],
    ['ComicInfo.xml', '<ComicInfo><Penciller>Zoe, Ari</Penciller><Inker>Cam</Inker></ComicInfo>'],
  ]))
  await settle()
  const document = await read(data, id)
  assert.deepEqual(document.metadata.pencillers, ['Zoe', 'Ari'])
  assert.deepEqual(document.metadata.inkers, ['Cam'])
  await api('books/' + id + '/metadata', { method: 'PATCH', token, body: { inkers: [], pencillers: ['Ari'] } })
  const post = (action, body) => api('enve/metadata-import/' + action, { method: 'POST', token, body })
  const { plan, fields } = await post('match', { document, libraryId: 1 })
  assert.ok(fields.some(f => f.key === 'inkers' && f.optIn))
  const { review } = await post('review', { plan, choices: [{ row: 0, bookId: id }], fields: ['inkers', 'pencillers'], mode: 'fill' })
  const restored = await post('apply', { review })
  assert.equal(restored.items[0].status, 'updated')
  await settle()
  const { metadata } = await read(data, id)
  assert.deepEqual(metadata.inkers, ['Cam'])
  assert.deepEqual(metadata.pencillers, ['Ari'])
})
