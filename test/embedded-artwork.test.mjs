import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openPromise } from 'yauzl'
import { inspectEpub } from '../lib/local-epub.mjs'
import { inspectComic } from '../lib/local-comic.mjs'
import { archive } from './epub-fixture.mjs'
import { coverImage, fixture, managedEdition, password } from './standalone-fixture.mjs'

const chapter = '<html><body><p>The sea.</p></body></html>'
const page = coverImage('teal')
function edition(version, metadata = '', items = '', files = []) {
  return archive([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
    ['OPS/book.opf', '<opf:package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="' + version +
      '"><opf:metadata><dc:title>Harbor</dc:title><dc:language>en</dc:language>' + metadata +
      '</opf:metadata><opf:manifest><opf:item id="enve-cover" href="chapter.xhtml" media-type="application/xhtml+xml"/>' +
      items + '</opf:manifest><opf:spine><opf:itemref idref="enve-cover"/></opf:spine></opf:package>'],
    ['OPS/chapter.xhtml', chapter], ...files,
  ])
}

async function entries(path) {
  const zip = await openPromise(path, { lazyEntries: true, autoClose: false })
  const result = new Map()
  try {
    for await (const entry of zip.eachEntry()) {
      const stream = await zip.openReadStreamPromise(entry)
      result.set(entry.fileName, Buffer.concat(await stream.toArray()))
    }
    return result
  } finally {
    zip.close()
  }
}

async function setup(t) {
  const env = await fixture(t)
  await env.start({ username: 'admin', password }, undefined, { coverEncoder: 'ffmpeg' })
  const token = await env.login('admin')
  const headers = { Authorization: 'Bearer ' + token }
  const api = (path, method = 'GET', body, status = 200) => env.api(path, { token, method, body, status })
  assert.ok((await api('enve')).features.includes('embedded-cover-v1'))
  async function upload(name, bytes, libraryId) {
    const id = await managedEdition(env.url(), token, name, bytes, libraryId)
    const path = 'books/' + id
    const file = (await api(path)).files[0]
    const review = () => api(path + '/embedded-metadata')
    const write = (revision, fields, status) => api(path + '/embedded-metadata', 'POST',
      fields ? { action: 'write', revision, fields } : { action: 'restore', revision }, status)
    async function cover(color) {
      const { coverArt } = await api(path)
      const res = await fetch(env.url() + path + '/cover', {
        method: 'PUT', headers: { ...headers, 'If-Match': '"' + coverArt.revision + '"' }, body: coverImage(color),
      })
      assert.equal(res.status, 200)
    }
    async function download() {
      const response = await fetch(env.url() + 'books/files/' + file.id + '/download', { headers })
      assert.equal(response.status, 200)
      return Buffer.from(await response.arrayBuffer())
    }
    return { file, review, write, cover, download, path, saved: join(env.media, name) }
  }
  return { api, upload }
}

test('new EPUB 2 and 3 cover references keep the spine, locator and chapter bytes intact', async t => {
  const { api, upload } = await setup(t)
  for (const version of ['2.0', '3.0']) {
    const bytes = edition(version, '', '', [['OPS/ENVE-COVER-1.JPG', page]])
    const book = await upload('Harbor' + version + '.epub', bytes)
    const locator = { href: 'OPS/chapter.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.5 } }
    await api('reading-progress', 'PUT', { writes: [{ kind: 'text', fileId: book.file.id,
      text: { locator }, percentage: 50, editedAt: new Date().toISOString() }] })
    await book.cover('blue')
    await api(book.path + '/metadata', 'PATCH', { title: 'The Bay' })
    const review = await book.review()
    assert.equal(review.changes[0].added, true)
    assert.equal(review.changes[0].beforeImage, undefined)
    await book.write(review.revision, ['cover', 'title'])
    assert.deepEqual((await book.review()).changes, [])
    await writeFile(book.saved, await book.download())
    const data = await entries(book.saved)
    const { info, metadata } = await inspectEpub(book.saved)
    assert.equal(metadata.title, 'The Bay')
    assert.equal(info.coverPath, 'OPS/enve-cover-2.jpg')
    assert.equal(info.spine.length, 1)
    assert.equal(info.spine[0].href, locator.href)
    assert.equal(data.get(locator.href).toString(), chapter)
    assert.equal(data.get(info.coverPath).readUInt16BE(), 0xffd8)
    assert.deepEqual(data.get('OPS/ENVE-COVER-1.JPG'), page)
    const xml = data.get('OPS/book.opf').toString()
    assert.match(xml, /<opf:meta name="cover" content="enve-cover-2"/)
    assert.equal(xml.includes('properties="cover-image"'), version === '3.0')
    assert.deepEqual((await api('reading-progress?fileId=' + book.file.id)).items[0].text.locator, locator)
    await book.write((await book.review()).revision)
    assert.deepEqual(await book.download(), bytes)
  }
})

test('EPUB artwork needs explicit selection and a fresh cover revision and stays with one edition', async t => {
  const { api, upload } = await setup(t)
  const bytes = edition('3.0', '<opf:meta name="cover" content="art"/>',
    '<opf:item id="art" href="my%20cover.png" properties="cover-image" media-type="image/png"/>', [['OPS/my cover.png', page]])
  const book = await upload('Bay.epub', bytes)
  const library = await api('enve/admin/libraries', 'POST', { name: 'Backup' }, 201)
  const copy = await upload('Bay.epub', bytes, library.id)
  await api(book.path + '/metadata', 'PATCH', { publisher: 'West' })
  await book.cover('blue')
  const initial = await book.review()
  assert.match(initial.changes[0].beforeImage, /^data:image\/jpeg;base64,/)
  await book.cover('red')
  await book.write(initial.revision, ['cover'], 409)
  await book.write((await book.review()).revision, ['publisher'])
  await writeFile(book.saved, await book.download())
  const before = await entries(book.saved)
  assert.deepEqual(before.get('OPS/my cover.png'), page)
  const review = await book.review()
  assert.notEqual(review.changes[0].afterImage, initial.changes[0].afterImage)
  await book.write(review.revision, ['cover'])
  await writeFile(book.saved, await book.download())
  const after = await entries(book.saved)
  const image = after.get('OPS/my cover.png')
  assert.notDeepEqual(image, page)
  assert.deepEqual(image.subarray(0, 8), page.subarray(0, 8))
  assert.deepEqual(after.get('OPS/book.opf'), before.get('OPS/book.opf'))
  assert.deepEqual(await copy.download(), bytes)
  assert.deepEqual((await book.review()).changes, [])
  await book.write((await book.review()).revision)
  assert.deepEqual(await book.download(), bytes)
})

test('comic artwork replaces only the marked page and removes stale dimensions', async t => {
  const { api, upload } = await setup(t)
  const xml = '<ComicInfo><Title>Sky</Title><Manga>YesAndRightToLeft</Manga><Pages>' +
    '<Page Image="0" ImageWidth="720"/><Page Image="1" Type="FrontCover" ImageWidth="720" ImageSize="400" ImageHeight="1000" Bookmark="Art"/></Pages></ComicInfo>'
  const bytes = archive([['10.png', page], ['__MACOSX/10.png', page], ['2.png', page], ['ComicInfo.xml', xml]])
  const book = await upload('Sky.cbz', bytes)
  await api(book.path + '/bookmarks', 'POST', { bookFileId: book.file.id, title: 'Return', page: 1 })
  await book.cover('red')
  const review = await book.review()
  assert.equal(review.changes[0].page, 2)
  assert.equal(review.changes[0].fallback, false)
  await book.write(review.revision, ['cover'])
  await writeFile(book.saved, await book.download())
  const data = await entries(book.saved)
  assert.deepEqual(data.get('2.png'), page)
  assert.deepEqual(data.get('__MACOSX/10.png'), page)
  assert.notDeepEqual(data.get('10.png'), page)
  const updated = data.get('ComicInfo.xml').toString()
  assert.match(updated, /Image="0" ImageWidth="720"/)
  assert.match(updated, /Bookmark="Art"/)
  assert.doesNotMatch(updated, /ImageHeight|ImageSize/)
  assert.equal((await api(book.path + '/bookmarks'))[0].page, 1)
  const { info } = await inspectComic(book.saved, 'cbz')
  assert.equal(info.direction, 'rtl')
  assert.equal(info.coverPage, 2)
  assert.equal(info.count, 2)
  assert.deepEqual((await book.review()).changes, [])
  await book.write((await book.review()).revision)
  assert.deepEqual(await book.download(), bytes)
})

test('comic page one fallback stays explicit and adds no metadata document', async t => {
  const { upload } = await setup(t)
  const bytes = archive([['2.png', page], ['1.png', page]])
  const book = await upload('Ocean.cbz', bytes)
  await book.cover('orange')
  const preview = await book.review()
  const art = preview.changes.find(c => c.key === 'cover')
  assert.ok(art.fallback && art.beforeImage)
  assert.equal(art.page, 1)
  await book.write(preview.revision, ['cover'])
  await writeFile(book.saved, await book.download())
  const data = await entries(book.saved)
  assert.deepEqual([...data.keys()], ['2.png', '1.png'])
  assert.deepEqual(data.get('2.png'), page)
  assert.notDeepEqual(data.get('1.png'), page)
})

test('unsafe covers have no writable change and leave the original bytes alone', async t => {
  const { upload } = await setup(t)
  const comic = tags => archive([['1.png', page], ['2.png', page],
    ['ComicInfo.xml', '<ComicInfo><Title>Sea</Title><Pages>' + tags + '</Pages></ComicInfo>']])
  const cover = '<opf:item id="art" href="cover.png" properties="cover-image" media-type="image/png"/>'
  for (const [name, bytes] of [
    ['Conflict.epub', edition('3.0', '<opf:meta name="cover" content="other"/>', cover, [['OPS/cover.png', page]])],
    ['Signed.epub', edition('3.0', '', '', [['META-INF/signatures.xml', '<signatures/>']])],
    ['Invalid.epub', edition('2.0', '<opf:meta name="cover" content="ghost"/>')],
    ['Mismatch.epub', edition('3.0', '', cover.replace('image/png', 'image/jpeg'), [['OPS/cover.png', page]])],
    ['Spread.cbz', comic('<Page Image="0" DoublePage="true"/>')],
    ['Missing.cbz', comic('<Page Image="4" Type="FrontCover"/>')],
    ['Duplicate.cbz', comic('<Page Image="0" Type="FrontCover"/><Page Image="1" Type="FrontCover"/>')],
  ]) {
    const book = await upload(name, bytes)
    await book.cover('blue')
    const preview = await book.review()
    assert.ok(preview.coverNotice, name)
    assert.ok(!preview.changes.some(c => c.key === 'cover'))
    await book.write(preview.revision, ['cover'], 400)
    assert.deepEqual(await book.download(), bytes)
  }
})
