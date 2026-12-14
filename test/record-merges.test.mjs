import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { pdfFixture } from './pdf-fixture.mjs'
import { pdfTools } from '../lib/pdf-fingerprint.mjs'
import { digest } from '../lib/common.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const base = 'enve/duplicates/'
const setup = { username: 'admin', password }
const edition = { title: 'Coastal Almanac', authors: ['Avery Lane'], language: 'en', isbn13: '9780306406157' }

function annotated(value) {
  const copy = Buffer.from(epub)
  copy.writeUInt16LE(value.length, copy.length - 2)
  return Buffer.concat([copy, Buffer.from(value)])
}

async function library(t, folders = false) {
  const f = await fixture(t)
  const options = folders ? { ...setup, folders: f.folders } : setup
  await f.start(options)
  const token = await f.login('admin')
  const get = (path, as = token, status) => f.api(path, { token: as, status })
  const post = (path, body, status = 200, as = token) => f.api(path, { token: as, method: 'POST', body, status })
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const upload = (name, bytes, libraryId) => managedEdition(f.url(), token, name, bytes, libraryId)
  const scan = async (mainId, copy, user = token) => {
    const { scan } = await post(base + 'scan', { mode: 'balanced', query: '' }, 200, user)
    return (action, revision, status) => post(base + scan + '/review', { ids: [mainId, copy], mainId, action, revision }, status, user)
  }
  const combine = async (mainId, copy) => {
    const review = await scan(mainId, copy)
    assert.ok((await review('review')).canMergeRecords)
    const plan = await review('record-preview')
    assert.equal(plan.main.id, mainId)
    assert.equal(plan.copy.id, copy)
    return review('record-apply', plan.revision)
  }
  const undo = (item, status, user) => post(base + 'records/undo', { id: item.id, revision: item.revision }, status, user)
  return { ...f, options, token, get, post, patch, upload, scan, combine, undo }
}

test('one catalog listing keeps direct files, personal positions, private shelf membership and club picks through restart and undo', async t => {
  const f = await library(t)
  const { token, get, post, upload } = f
  const main = await upload('Coast.epub', epub)
  const copy = await upload('Harbor.epub', annotated('import'))
  const { routes } = await get('enve/endpoints')
  assert.ok(routes.GET.includes(base + 'records') && routes.POST.includes(base + 'records/undo'))
  assert.ok((await get('enve')).features.includes('duplicate-record-merge-v1'))
  assert.ok((await get(base + 'libraries')).canMergeRecords)
  const reader = await post('enve/admin/accounts', { username: 'reader', email: 'reader@example.invalid',
    password, permissions: { canDownload: true, canEditMetadata: true }, libraryIds: [1] }, 201)
  const as = await f.login('reader')
  const shelf = await post('collections', { name: 'Weekend' }, 201, as)
  await f.api('collections/' + shelf.id + '/books/' + copy, { token: as, method: 'PUT', body: {} })
  const club = 'clubs/' + (await post('clubs', { name: 'The Coast' })).id
  await post(club + '/nominate', { bookId: copy }, 204)
  const ballot = (await get(club)).ballot
  assert.equal(ballot[0].bookId, copy)
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.4 } }
  const original = (await get('books/' + copy, as)).files[0]
  await f.api('reading-progress', { token: as, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: original.id, percentage: 40, text: { locator } },
  ] } })
  await (await f.scan(main, copy, as))('record-preview', undefined, 403)
  const item = await f.combine(main, copy)
  assert.deepEqual((await f.query(as)).items.map(b => b.id), [main])
  assert.deepEqual((await f.query(as, { shelf: shelf.id })).items.map(b => b.id), [copy])
  assert.deepEqual(await get('collections'), [])
  assert.equal((await post(base + 'scan', { mode: 'balanced', query: '' })).counts.duplicates, 0)
  await f.stop()
  await f.start(f.options)
  const details = await get('books/' + copy, as)
  assert.equal(details.id, copy)
  assert.deepEqual(details.files[0], original)
  assert.deepEqual(details.recordMerge, (await get('books/' + main, as)).recordMerge)
  assert.deepEqual(details.recordMerge.items.map(i => i.id), [main, copy])
  assert.equal((await get('books/' + copy + '/editions')).canEdit, false)
  assert.deepEqual((await get(club)).ballot, ballot)
  assert.deepEqual((await get('reading-progress?bookId=' + copy, as)).items[0].text.locator, locator)
  assert.equal((await get('reading-progress?bookId=' + main, as)).items[0].percentage, 0)
  const file = await fetch(f.url() + 'books/files/' + copy + '/download', { headers: { Authorization: 'Bearer ' + as } })
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), annotated('import'))
  const { id } = await post('enve/admin/libraries', { name: 'Archive' }, 201)
  const move = await post('enve/file-moves/preview', { bookIds: [main, copy], libraryId: id, folderId: id })
  assert.deepEqual(move.items.map(i => i.status), ['unavailable', 'unavailable'])
  await f.api('enve/admin/accounts/' + reader.id, { token, method: 'PATCH', body: { revision: reader.revision, libraryIds: [id] } })
  await get('books/' + copy, as, 404)
  await get(base + 'records', as, 403)
  await f.undo(item, 403, as)
  assert.doesNotMatch(JSON.stringify(await get(base + 'records')), /Weekend|locator|reader|progression|The Coast/)
  await f.patch(copy, { tags: ['Later edit'] })
  await f.undo(item, 409)
  const [fresh] = (await get(base + 'records')).items
  await f.undo(fresh)
  await f.undo(fresh, 404)
  assert.equal((await f.query(token)).total, 2)
  assert.deepEqual((await get('books/' + copy)).tags, ['Later edit'])
  assert.equal((await get('books/' + main)).recordMerge, undefined)
  assert.deepEqual((await get(club)).ballot, ballot)
})

test('a fresh reader can follow a combined file link only while authorized to download that copy', async t => {
  const { upload, combine, post, api, url, login, token } = await library(t)
  const a = await upload('First.epub', epub)
  const b = await upload('Second.epub', annotated('backup'))
  await combine(a, b)
  const other = (await post('enve/admin/libraries', { name: 'Restricted' }, 201)).id
  const account = await post('enve/admin/accounts', { username: 'fresh', password, libraryIds: [1],
    email: 'fresh@example.invalid', permissions: { canDownload: true } }, 201)
  const fresh = await login('fresh')
  const download = path => fetch(url() + 'books/' + path, { headers: { Authorization: 'Bearer ' + fresh } })
  const link = 'files/' + b + '/download'
  assert.deepEqual(Buffer.from(await (await download(link)).arrayBuffer()), annotated('backup'))
  assert.equal((await download(a + '/files/' + b + '/content')).status, 404)
  const change = body => api('enve/admin/accounts/' + account.id, { token, method: 'PATCH', body })
  const updated = await change({ revision: account.revision, permissions: { canDownload: false } })
  assert.equal((await download(link)).status, 403)
  await change({ revision: updated.revision, permissions: { canDownload: true }, libraryIds: [other] })
  assert.equal((await download(link)).status, 404)
})

test('combination refuses different EPUB contents, stale previews, cross-library pairs and chained aliases', async t => {
  const { scan, post, patch, upload, combine, get } = await library(t)
  const main = await upload('First.epub', epub)
  const copy = await upload('Second.epub', annotated('backup'))
  const third = await upload('Third.epub', annotated('transfer'))
  const other = (await post('enve/admin/libraries', { name: 'Elsewhere' }, 201)).id
  const away = await upload('Other.epub', epub, other)
  await (await scan(main, away))('record-preview', undefined, 409)
  const changed = Buffer.from(epub)
  assert.ok(changed.indexOf('harbor') >= 0)
  changed.write('forest', changed.indexOf('harbor'))
  const different = await upload('Different.epub', changed)
  await (await scan(main, different))('record-preview', undefined, 422)
  const review = await scan(main, copy)
  const plan = await review('record-preview')
  await patch(copy, { tags: ['New'] })
  await review('record-apply', plan.revision, 409)
  await combine(main, copy)
  await (await scan(third, main))('record-preview', undefined, 409)
  await combine(main, third)
  assert.equal((await get('books/' + copy)).recordMerge.items.length, 3)
})

test('a separate contributor with the same display name invalidates an open combination', async t => {
  const { scan, get, post, upload } = await library(t)
  const main = await upload('First.epub', epub)
  const copy = await upload('Second.epub', annotated('different author'))
  const review = await scan(main, copy)
  const plan = await review('record-preview')
  const path = 'enve/contributors/' + (await get('enve/contributors')).items[0].id
  await post(path + '/assign', { revision: (await get(path)).revision, label: 'Poet',
    credits: [{ bookId: copy, role: 'author' }] })
  await review('record-apply', plan.revision, 409)
  assert.match((await review('review')).recordReason, /credits/)
  assert.equal((await get(base + 'records')).total, 0)
})

test('a scanned main disappearing restores the managed copy until its return, and offline undo stays available', async t => {
  const f = await library(t, true)
  const path = join(f.media, 'First.epub')
  await writeFile(path, epub)
  await writeFile(join(f.media, 'Anchor.pdf'), '%PDF-1.5\nAnchor\n%%EOF')
  await f.rescan(f.token)
  const list = async () => (await f.query(f.token, { query: 'Almanac' })).items.map(row => row.id)
  const [main] = await list()
  const copy = await f.upload('Second.epub', annotated('second'))
  const item = await f.combine(main, copy)
  for (const missing of [true, false, true]) {
    await rename(missing ? path : path + '.off', missing ? path + '.off' : path)
    await f.rescan(f.token)
    assert.deepEqual(await list(), [missing ? copy : main])
  }
  assert.equal((await f.get('books/' + copy)).recordMerge, undefined)
  await f.undo(item, 409)
  const [current] = (await f.get(base + 'records')).items
  assert.equal(current.main.available, false)
  await f.undo(current)
  await rename(path + '.off', path)
  await f.rescan(f.token)
  assert.equal((await list()).length, 2)
})

const pdf = { skip: !pdfTools }
const pages = ['BT /F1 18 Tf 10 180 Td (First) Tj ET', '0 0 1 rg 10 20 40 40 re f', 'BT /F1 12 Tf 3 Tr 5 40 Td (Index) Tj ET']

async function identify({ post }, bookId, format, bytes) {
  const document = { version: '1.0', generatedBy: 'Enve Library', metadata: edition,
    edition: { format, fingerprint: digest(bytes) } }
  const { plan } = await post('enve/metadata-import/match', { libraryId: 1, document })
  const { review } = await post('enve/metadata-import/review', { plan, choices: [{ row: 0, bookId }],
    fields: ['language', 'isbn13'], mode: 'fill' })
  await post('enve/metadata-import/apply', { review })
}

async function uploadEdition(f, name, bytes) {
  const id = await f.upload(name, bytes)
  await f.patch(id, { title: edition.title, authors: edition.authors })
  await identify(f, id, name.split('.').at(-1), bytes)
  return id
}

test('PDFs need matching credits and identifiers even when every page matches', pdf, async t => {
  const f = await library(t)
  const { scan, patch, upload, combine } = f
  assert.ok((await f.get('enve')).features.includes('duplicate-pdf-verification-v1'))
  const a = await upload('A.pdf', pdfFixture(pages, 'A'))
  const b = await upload('B.pdf', pdfFixture(pages, 'B'))
  for (const id of [a, b]) await patch(id, { title: edition.title, authors: edition.authors })
  assert.match((await (await scan(a, b))('review')).recordReason, /ISBN/)
  for (const [id, name] of [[a, 'A'], [b, 'B']]) await identify(f, id, 'pdf', pdfFixture(pages, name))
  await patch(b, { authors: [...edition.authors, 'Another Writer'] })
  await (await scan(a, b))('record-preview', undefined, 409)
  await patch(b, { authors: edition.authors })
  const plan = await (await scan(a, b))('record-preview')
  assert.deepEqual(plan.verification, { method: 'pdf-pages', pages: 3 })
  await combine(a, b)
})

test('PDF identifiers cannot override changed artwork, text layers, order, dimensions, missing or unreadable pages', pdf, async t => {
  const f = await library(t)
  const main = await uploadEdition(f, 'A.pdf', pdfFixture(pages))
  for (const [name, bytes] of [
    ['Art', pdfFixture([pages[0], pages[1].replace('0 0 1', '1 0 0'), pages[2]])],
    ['Text', pdfFixture([...pages.slice(0, 2), pages[2].replace('Index', 'Other')])],
    ['Order', pdfFixture(pages.toReversed())], ['Size', pdfFixture(pages, '', 220)],
    ['Missing', pdfFixture(pages.slice(0, 2))], ['Broken', Buffer.from('%PDF-1.5\nBroken\n%%EOF')],
  ]) {
    const copy = await uploadEdition(f, name + '.pdf', bytes)
    await (await f.scan(main, copy))('record-preview', undefined, 422)
  }
  assert.equal((await f.get(base + 'records')).total, 0)
})

test('oversized PDFs and missing comparison tools leave both records separate', pdf, async t => {
  const f = await library(t)
  const main = await uploadEdition(f, 'A.pdf', pdfFixture(['q Q']))
  const big = await uploadEdition(f, 'Big.pdf', pdfFixture(Array(2001).fill('q Q')))
  await (await f.scan(main, big))('record-preview', undefined, 413)
  const copy = await uploadEdition(f, 'B.pdf', pdfFixture(['q Q'], 'backup'))
  const review = await f.scan(main, copy)
  const plan = await review('record-preview')
  assert.deepEqual(plan.verification, { method: 'pdf-pages', pages: 1 })
  const timeout = AbortSignal.timeout
  const timer = t.mock.method(AbortSignal, 'timeout', ms => ms === 90000 ? AbortSignal.abort() : timeout(ms))
  await review('record-apply', plan.revision, 408)
  timer.mock.restore()
  const path = process.env.PATH
  try {
    process.env.PATH = f.media
    await review('record-apply', plan.revision, 503)
  } finally {
    process.env.PATH = path
  }
  assert.equal((await f.get(base + 'records')).total, 0)
})

test('scanned and managed PDFs must still match their originals when applying a preview', pdf, async t => {
  const f = await library(t, true)
  const path = join(f.media, 'Coast.pdf')
  const scanned = pdfFixture(pages, 'source')
  const managed = pdfFixture(pages, 'backup')
  await writeFile(path, scanned)
  await f.rescan(f.token)
  const [{ id }] = (await f.query(f.token)).items
  await f.patch(id, { title: edition.title, authors: edition.authors })
  await identify(f, id, 'pdf', scanned)
  const copy = await uploadEdition(f, 'Managed.pdf', managed)
  const review = await f.scan(id, copy)
  const plan = await review('record-preview')
  const object = join(f.data, 'books', 'objects', digest(managed))
  await writeFile(object, pdfFixture(pages, 'edited'))
  await review('record-apply', plan.revision, 412)
  await writeFile(object, managed)
  await writeFile(path, pdfFixture(pages, 'other'))
  await review('record-apply', plan.revision, 412)
  assert.equal((await f.get(base + 'records')).total, 0)
})

test('repacked comics must have the same image bytes in natural reading order', async t => {
  const f = await library(t)
  assert.ok((await f.get('enve')).features.includes('duplicate-comic-verification-v1'))
  const first = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN14AAAAASUVORK5CYII=', 'base64')
  const last = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const main = await uploadEdition(f, 'A.cbz', archive([['10.gif', last], ['2.png', first]]))
  for (const [name, image, end] of [['Reversed', last, first], ['Changed', first, first], ['Broken', first, 'not a page']]) {
    const id = await uploadEdition(f, name + '.cbz', archive([['1.png', image], ['2.gif', end]]))
    await (await f.scan(main, id))('record-preview', undefined, 422)
  }
  const bytes = archive([['art/a.png', first], ['art/b.gif', last], ['notes.txt', 'memo']])
  const copy = await uploadEdition(f, 'Copy.cbz', bytes)
  const review = await f.scan(main, copy)
  const plan = await review('record-preview')
  assert.deepEqual(plan.verification, { method: 'comic-images', pages: 2 })
  const item = await review('record-apply', plan.revision)
  const response = await fetch(f.url() + 'books/files/' + copy + '/download', { headers: { Authorization: 'Bearer ' + f.token } })
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  await f.undo(item)
  assert.equal((await f.get('books/' + copy)).recordMerge, undefined)
})

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

test('audio comparison accepts retagged copies and rejects different sound with identical timings and credits', audio, async t => {
  const { scan, get, upload, combine } = await library(t)
  const track = (comment, frequency) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi',
    '-i', 'sine=duration=1:frequency=' + frequency, '-metadata', 'title=Coastal Almanac', '-metadata', 'artist=Avery Lane',
    '-metadata', 'composer=Chris Hill', '-metadata', 'comment=' + comment, '-f', 'mp3', 'pipe:1'])
  const a = await upload('Book.mp3', track('Local', 220))
  const b = await upload('Backup.mp3', track('Backup', 220))
  const c = await upload('Rerecorded.mp3', track('Different', 330))
  await (await scan(a, c))('record-preview', undefined, 422)
  await combine(a, b)
  const { recordMerge, audioMetadata } = await get('books/' + b)
  assert.equal(recordMerge.mainId, a)
  assert.ok(audioMetadata.durationSeconds > 0)
  assert.equal((await get('books/' + c)).recordMerge, undefined)
})

test('combined copies stay in flat groups of ten and admins can undo from a clamped second page', async t => {
  const { upload, combine, scan, get, undo } = await library(t)
  const ids = []
  for (let i = 0; i < 13; i++) ids.push(await upload('Copy' + i + '.epub', annotated('copy' + i)))
  for (const id of ids.slice(1, 10)) await combine(ids[0], id)
  assert.equal((await get('books/' + ids[0])).recordMerge.items.length, 10)
  const over = await scan(ids[0], ids[10])
  assert.match((await over('review')).recordReason, /ten copies/)
  await over('record-preview', undefined, 409)
  await combine(ids[10], ids[11])
  await combine(ids[10], ids[12])
  const first = await get(base + 'records')
  assert.equal(first.total, 11)
  assert.equal(first.items.length, 10)
  const last = await get(base + 'records?page=20')
  assert.equal(last.page, 1)
  assert.deepEqual(last.items.map(entry => entry.copy.id), [ids[1]])
  await undo(last.items[0])
  assert.equal((await get(base + 'records?page=1')).page, 0)
  assert.equal((await get('books/' + ids[1])).recordMerge, undefined)
})
