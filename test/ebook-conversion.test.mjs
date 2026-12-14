import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { convertEbook } from '../lib/ebook-conversion.mjs'
import { legacyKindle } from '../lib/kindle-markup.mjs'
import { fixture, managedEdition, palmBook, password } from './standalone-fixture.mjs'

const story = Buffer.from(`<FictionBook><description><title-info><book-title>Wetlands</book-title>
<author><first-name>Mira</first-name><last-name>Hall</last-name></author><lang>en</lang></title-info></description>
<body><section><title><p>The Marsh</p></title><p>Reeds.</p></section>
<section><title><p>Winter</p></title><p>Ice.</p></section></body></FictionBook>`)

function download(f, token, id, suffix = '', headers = {}) {
  return fetch(f.url() + 'books/files/' + id + '/download' + suffix, {
    headers: { Authorization: 'Bearer ' + token, ...headers },
  })
}

test('Kindle imports serve stable EPUBs and separate, permission-checked originals', async t => {
  const f = await fixture(t)
  await f.start({ username: 'owner', password })
  const token = await f.login('owner')
  const [dest] = await f.api('enve/uploads/destinations', { token })
  assert.deepEqual(dest.conversion.formats, ['mobi', 'azw', 'azw3', 'fb2'])
  assert.equal(dest.conversion.maxBytes, 64 * 1024 ** 2)
  assert.ok((await f.api('enve')).features.includes('ebook-conversion-v1'))
  const input = palmBook('Tidal Flats')
  const upload = name => managedEdition(f.url(), token, name, input)
  const id = await upload('Coast.MOBI')
  const detail = () => f.api('books/' + id, { token })
  const book = await detail()
  assert.equal(book.title, 'Tidal Flats')
  const [file] = book.files
  assert.equal(file.format, 'epub')
  assert.equal(file.filename, 'Coast (MOBI).epub')
  assert.equal(file.sourceFormat, 'mobi')
  assert.equal(file.sourceFilename, 'Coast.MOBI')
  const root = 'books/' + id + '/files/' + file.id
  const manifest = await f.api(root + '/epub', { token })
  const chapter = await fetch(f.url() + root + '/epub/' + manifest.version + '/' + manifest.readingOrder[0].href,
    { headers: { Authorization: 'Bearer ' + token } })
  assert.match(await chapter.text(), /A summer night/)
  const epub = await download(f, token, file.id)
  assert.match(epub.headers.get('content-type'), /application\/epub\+zip/)
  assert.equal(Buffer.from(await epub.arrayBuffer()).toString('ascii', 0, 2), 'PK')
  const original = await download(f, token, file.id, '?original=true')
  assert.equal(original.headers.get('content-type'), 'application/x-mobipocket-ebook')
  assert.match(original.headers.get('content-disposition'), /Coast.MOBI/)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), input)
  assert.equal(await upload('Renamed.azw'), id)
  assert.equal(await upload('Renamed.azw3'), id)
  await f.stop()
  await f.start()
  assert.deepEqual((await detail()).files, book.files)
  const slice = await download(f, token, id, '?original=true', { Range: 'bytes=60-67' })
  assert.equal(slice.status, 206)
  assert.equal(await slice.text(), 'TEXtREAd')
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1], permissions: { canDownload: false } } })
  const reader = await f.login('reader')
  assert.equal((await download(f, reader, id, '?original=true')).status, 403)
  assert.equal((await download(f, token, id, '?original=false')).status, 400)
})

test('encrypted, corrupt and oversized conversions never publish a book', async t => {
  const f = await fixture(t)
  await f.start({ username: 'owner', password })
  const token = await f.login('owner')
  const put = (filename, body) => fetch(f.url() + 'enve/uploads?libraryId=1&pathId=1&filename=' + filename, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body,
  })
  for (const [name, body] of [['Locked.azw', palmBook('Protected', 1)], ['Broken.mobi', story], ['Broken.fb2', palmBook('Invalid')]]) {
    const result = await put(name, body)
    assert.equal(result.status, 422)
    if (name === 'Locked.azw') assert.match((await result.json()).message, /encrypt|DRM/i)
  }
  await assert.rejects(convertEbook('unused', 'mobi', 64 * 1024 ** 2 + 1), { status: 413 })
  assert.equal((await f.query(token)).total, 0)
})

test('read-only FictionBook indexing preserves source identity across renames and managed promotion', async t => {
  const f = await fixture(t)
  const path = join(f.media, 'Wetlands.fb2')
  const moved = join(f.media, 'Reeds.fb2')
  await writeFile(path, story)
  await writeFile(join(f.media, 'Locked.azw3'), palmBook('Locked', 1))
  await f.start({ username: 'owner', password, folders: f.folders })
  const token = await f.login('owner')
  const scan = await f.rescan(token)
  assert.equal(scan.added, 1)
  assert.equal(scan.errors, 1)
  assert.match(JSON.stringify(scan.issues), /encrypted/i)
  const first = (await f.query(token)).items[0]
  assert.equal(first.title, 'Wetlands')
  const [file] = first.files
  assert.equal(file.sourceFormat, 'fb2')
  const get = async suffix => Buffer.from(await (await download(f, token, file.id, suffix)).arrayBuffer())
  const publication = await get('')
  assert.equal(publication.toString('ascii', 0, 2), 'PK')
  assert.deepEqual(await get('?original=true'), story)
  const manifest = await f.api('books/' + first.id + '/files/' + file.id + '/epub', { token })
  assert.equal(manifest.readingOrder.length, 2)
  assert.match(JSON.stringify(manifest.toc), /Winter/)
  await rename(path, moved)
  assert.equal((await download(f, token, file.id)).status, 404)
  assert.equal((await f.rescan(token)).matched, 1)
  assert.deepEqual((await f.query(token)).items[0].files, first.files)
  assert.equal(await managedEdition(f.url(), token, 'Moved.fb2', story), first.id)
  assert.deepEqual(await readFile(moved), story)
  await unlink(moved)
  await f.rescan(token)
  assert.deepEqual(await get(''), publication)
  assert.deepEqual(await get('?original=true'), story)
})

test('BookDrop reviews converted titles and imports the original with the reading copy', async t => {
  const f = await fixture(t)
  await writeFile(join(f.media, 'Incoming.fb2'), story)
  await f.start({ username: 'owner', password, bookdropFolder: f.media })
  const token = await f.login('owner')
  let queue
  for (let i = 0; i < 200; i++) {
    queue = await f.api('enve/bookdrop', { token })
    if (queue.scan.state !== 'running') break
    await delay(15)
  }
  assert.equal(queue.rows[0].title, 'Wetlands')
  const request = { libraryId: 1, pathId: 1, fileIds: [queue.rows[0].id], pattern: 'series-number-title' }
  const post = (action, body) => f.api('enve/bookdrop/' + action, { token, method: 'POST', body })
  const { revision } = await post('preview', request)
  await post('import', { ...request, revision })
  const [item] = (await f.query(token)).items
  assert.equal(item.files[0].sourceFormat, 'fb2')
  const source = await download(f, token, item.files[0].id, '?original=true')
  assert.deepEqual(Buffer.from(await source.arrayBuffer()), story)
})

test('MOBI page breaks preserve the reading order, images, footnotes and contents targets', () => {
  const files = legacyKindle([
    { name: 'OEBPS/part00000.html', data: Buffer.from(
      '<html><body><p id="first">Tide &amp; wind<br><a href="#note">Note</a></p><mbp:pagebreak/>' +
      '<a name="note" href="#first">Back</a><img src="resource00002.jpg" onerror="bad()">' +
      '<script>bad()</script><a href="javascript:bad()">unsafe</a></body></html>') },
    { name: 'OEBPS/content.opf', data: Buffer.from('<manifest></manifest><spine><itemref idref="part00000"/></spine>') },
    { name: 'OEBPS/resource00003.ncx', data: Buffer.from('<content src="part00000.html#note"/>') },
  ])
  const content = name => files.find(file => file.name === 'OEBPS/' + name).data.toString()
  assert.match(content('part00000.html'), /Tide &amp; wind<br\/><a href="section1.html#note"/)
  assert.match(content('section1.html'), /id="note" href="part00000.html#first"/)
  assert.match(content('section1.html'), /<img src="resource00002.jpg" alt=""\/>/)
  assert.doesNotMatch(content('section1.html'), /bad\(|script|onerror/)
  assert.match(content('content.opf'), /<itemref idref="part00000"\/><itemref idref="section1"\/>/)
  assert.match(content('resource00003.ncx'), /src="section1.html#note"/)
})
