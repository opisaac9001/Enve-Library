import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { inspectEpub, epubEntry } from '../lib/local-epub.mjs'
import { inspectComic } from '../lib/local-comic.mjs'
import { archiveReader } from '../lib/comic-archive.mjs'
import { replaceEmbeddedFields } from '../lib/embedded-fields.mjs'
import { rar } from './rar-fixture.mjs'
import { archive } from './epub-fixture.mjs'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'

const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')

async function setup(t) {
  const env = await fixture(t)
  await env.start({ username: 'admin', password, folders: env.folders })
  const token = await env.login('admin')
  const request = (path, method = 'GET', body, status = 200) => env.api(path, { token, method, body, status })
  async function download(id) {
    const response = await fetch(env.url() + 'books/files/' + id + '/download', { headers: { Authorization: 'Bearer ' + token } })
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer())
  }
  return { ...env, token, request, download }
}

test('a managed EPUB keeps its reading identity, shared source, chapter bytes and first original across writes', async t => {
  const { request, download, url, token, media, stop, start } = await setup(t)
  assert.ok((await request('enve')).features.includes('embedded-metadata-v1'))
  const { routes } = await request('enve/endpoints')
  for (const method of ['GET', 'POST']) assert.ok(routes[method].includes('books/{bookId}/embedded-metadata'))
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const library = await request('enve/admin/libraries', 'POST', { name: 'Archive' }, 201)
  const copy = await managedEdition(url(), token, 'Coast.epub', epub, library.id)
  const root = 'books/' + id
  const path = root + '/embedded-metadata'
  const book = await request(root)
  assert.equal(book.canEmbedMetadata, true)
  const [file] = book.files
  const locator = { href: 'OPS/Chapter One+.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.5 } }
  await request('reading-progress', 'PUT', { writes: [{ kind: 'text', fileId: file.id,
    text: { locator }, percentage: 50, editedAt: new Date().toISOString() }] })
  const resume = validator => fetch(url() + 'books/files/' + file.id + '/download', {
    headers: { Authorization: 'Bearer ' + token, Range: 'bytes=35-', ...validator && { 'If-Range': validator } },
  })
  const part = await resume()
  assert.equal(part.status, 206)
  const etag = part.headers.get('etag')
  assert.ok(etag)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), epub.subarray(35))
  const title = 'Wind & Water • 潮'
  const description = randomBytes(3000).toString('hex')
  await request(root + '/metadata', 'PATCH', { title, description, publisher: 'Enve Press' })
  const review = await request(path)
  assert.equal(review.canRestore, false)
  assert.equal(review.changes.find(item => item.key === 'title').before, 'Coastal Almanac')
  const write = { action: 'write', fields: ['title', 'description'], revision: review.revision }
  await request(path, 'POST', { ...write, fields: ['title', 'title'] }, 400)
  await request(path, 'POST', { ...write, fields: ['identifier'] }, 400)
  assert.equal((await request(path, 'POST', write)).status, 'written')
  await request(path, 'POST', write, 409)
  const twin = await request('books/' + copy)
  assert.deepEqual(await download(twin.files[0].id), epub)
  assert.equal(await managedEdition(url(), token, 'Again.epub', epub), id)
  const saved = join(media, 'written.epub')
  const bytes = await download(id)
  const restart = await resume(etag)
  assert.equal(restart.status, 200)
  assert.deepEqual(Buffer.from(await restart.arrayBuffer()), bytes)
  const partial = await resume(restart.headers.get('etag'))
  assert.equal(partial.status, 206)
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(35))
  await writeFile(saved, bytes)
  assert.equal(bytes.readUInt16LE(8), 0)
  assert.equal(bytes.readUInt16LE(28), 0)
  assert.equal(bytes.subarray(30, 58).toString(), 'mimetypeapplication/epub+zip')
  const { metadata } = await inspectEpub(saved)
  assert.equal(metadata.title, title)
  assert.equal(metadata.description, description)
  assert.equal(metadata.publisher, null)
  const html = await (await epubEntry(saved, locator.href)).text()
  assert.ok(epub.includes(Buffer.from(html)))
  const next = await request(path)
  assert.equal(next.canRestore, true)
  assert.deepEqual(next.changes.map(item => item.key), ['publisher'])
  await request(path, 'POST', { action: 'write', fields: ['publisher'], revision: next.revision })
  await stop()
  await start()
  const updated = (await request(root)).files[0]
  assert.equal(updated.version, file.version)
  assert.notEqual(updated.sizeKiB, file.sizeKiB)
  assert.deepEqual((await request('reading-progress?fileId=' + file.id)).items[0].text.locator, locator)
  const clean = await request(path)
  assert.deepEqual(clean.changes, [])
  await request(path, 'POST', { action: 'restore', revision: clean.revision })
  assert.deepEqual(await download(id), epub)
  assert.equal((await request(root)).title, title)
  assert.equal((await request(path)).canRestore, false)
})

test('ComicInfo updates preserve ordering, page bookmarks, credits, cover and manga direction', async t => {
  const { request, download, url, token, media } = await setup(t)
  const xml = '<ComicInfo><Title>Sky</Title><Manga>YesAndRightToLeft</Manga><Pages>' +
    '<Page Image="1" Type="FrontCover"/></Pages><Penciller>Lee</Penciller></ComicInfo>'
  const comic = archive([['10.gif', image], ['1.gif', image], ['pages/ComicInfo.xml', xml]])
  const id = await managedEdition(url(), token, 'Sky.cbz', comic)
  const root = 'books/' + id
  const path = root + '/embedded-metadata'
  const [file] = (await request(root)).files
  await request(root + '/bookmarks', 'POST', { bookFileId: file.id, title: 'Return', page: 1 })
  await request(root + '/metadata', 'PATCH', { tags: ['Stars', 'Light'], inkers: ['A & B'], seriesNumber: 2.5,
    description: randomBytes(2000).toString('hex') })
  const review = await request(path)
  await request(path, 'POST', { action: 'write', revision: review.revision, fields: review.changes.map(field => field.key) })
  const saved = join(media, 'written.cbz')
  await writeFile(saved, await download(id))
  const { info, metadata } = await inspectComic(saved, 'cbz')
  assert.equal(info.direction, 'rtl')
  assert.equal(info.coverPage, 2)
  assert.deepEqual(metadata.pencillers, ['Lee'])
  assert.deepEqual(metadata.inkers, ['A & B'])
  assert.deepEqual(metadata.tags, ['Stars', 'Light'])
  assert.equal(metadata.seriesNumber, 2.5)
  assert.equal((await request(root + '/bookmarks'))[0].page, 1)
  assert.equal((await request(root)).files[0].version, file.version)
})

test('EPUB title and author replacements retain unrelated refinements and remove obsolete sort keys', () => {
  const before = '<package><metadata><dc:title id="t">🚢 Wind</dc:title><meta refines="#t" property="title-type">main</meta>' +
    '<dc:creator id="a" opf:file-as="Lane, Lee">Lee Lane</dc:creator><meta refines="#a" property="role">aut</meta>' +
    '<meta refines="#a" property="file-as">Lane, Lee</meta><dc:creator opf:role="ill">Kai Chen</dc:creator>' +
    '<dc:identifier>urn:uuid:kept</dc:identifier></metadata></package>'
  const after = replaceEmbeddedFields(Buffer.from(before), 'epub', [
    { key: 'authors', after: ['A. & B.'] }, { key: 'title', after: 'Under <Sail>' },
  ]).toString()
  assert.match(after, /Under &lt;Sail&gt;/)
  assert.match(after, /A\. &amp; B\./)
  assert.doesNotMatch(after, /file-as|Lane/)
  for (const fragment of ['property="role">aut', 'opf:role="ill">Kai Chen', 'urn:uuid:kept', 'title-type">main'])
    assert.ok(after.includes(fragment))
})

test('file review is limited to administrators and excludes scans and CBR originals', async t => {
  const { request, api, login, media, token, rescan, query, url, download } = await setup(t)
  const filename = join(media, 'Scanned.epub')
  await writeFile(filename, epub)
  await rescan(token)
  const [scan] = (await query(token)).items
  const path = 'books/' + scan.id
  assert.equal((await request(path)).canEmbedMetadata, undefined)
  await request(path + '/embedded-metadata', 'GET', undefined, 409)
  assert.deepEqual(await readFile(filename), epub)
  const id = await managedEdition(url(), token, 'Sky.cbz', archive([['1.gif', image]]))
  const root = 'books/' + id
  await request('enve/admin/accounts', 'POST', {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
  }, 201)
  const reader = await login('reader')
  assert.equal((await api(root, { token: reader })).canEmbedMetadata, undefined)
  const review = await request(root + '/embedded-metadata')
  const body = { action: 'write', fields: ['title'], revision: review.revision }
  await api(root + '/embedded-metadata', { token: reader, status: 403 })
  await api(root + '/embedded-metadata', { token: reader, method: 'POST', body, status: 403 })
  await request(root + '/metadata', 'PATCH', { title: 'After review' })
  await request(root + '/embedded-metadata', 'POST', body, 409)
  const latest = await request(root + '/embedded-metadata')
  await request(root + '/embedded-metadata', 'POST', { ...body, revision: latest.revision })
  assert.deepEqual((await request(root + '/embedded-metadata')).changes, [])
  if (archiveReader) {
    const bytes = rar([['page.gif', image]])
    const issue = await managedEdition(url(), token, 'Watch.cbr', bytes)
    const book = await request('books/' + issue)
    assert.equal(book.canEmbedMetadata, undefined)
    await request('books/' + issue + '/metadata', 'PATCH', { title: 'New title' })
    await request('books/' + issue + '/embedded-metadata', 'POST', body, 415)
    assert.deepEqual(await download(book.files[0].id), bytes)
  }
})

test('damaged entries, signed archives and unparseable XML never replace a managed file', async t => {
  const { request, token, url, download } = await setup(t)
  const bad = archive([['1.gif', image], ['2.gif', image]])
  bad[bad.lastIndexOf(image) + 10] ^= 1
  for (const [index, bytes] of [bad, archive([['1.gif', image], ['META-INF/signatures.xml', '<signatures/>']]),
    archive([['1.gif', image], ['ComicInfo.xml', '<missing>']])].entries()) {
    const id = await managedEdition(url(), token, 'Damaged' + index + '.cbz', bytes)
    const root = 'books/' + id
    const file = (await request(root)).files[0]
    const path = root + '/embedded-metadata'
    const { revision } = await request(path)
    await request(path, 'POST', { action: 'write', fields: ['title'], revision }, 422)
    assert.equal((await request(path)).canRestore, false)
    assert.deepEqual(await download(file.id), bytes)
  }
})

test('author writeback cannot silently rename a second EPUB credit', () => {
  for (const attribution of [
    '<dc:creator id="a" opf:role="aut">Ray</dc:creator><meta refines="#a" property="role">ill</meta>',
    '<dc:contributor opf:role="aut">Ray</dc:contributor>',
  ]) {
    const xml = Buffer.from('<package><metadata>' + attribution + '</metadata></package>')
    assert.throws(() => replaceEmbeddedFields(xml, 'epub', [{ key: 'authors', after: ['Mae'] }]), { status: 422 })
    assert.ok(replaceEmbeddedFields(xml, 'epub', [{ key: 'title', after: 'New' }]).toString().includes(attribution))
  }
})
