import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { rar } from './rar-fixture.mjs'
import { archive } from './epub-fixture.mjs'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'
import { archiveReader, withArchive } from '../lib/comic-archive.mjs'
import { comicFingerprint } from '../lib/local-comic.mjs'
import { comicPages, resumePage } from '../web/paged-reader.js'
import { sourcesFor } from '../lib/metadata-sources.mjs'

test('paged readers resume a fraction without overriding exact pages', () => {
  assert.equal(resumePage(undefined, 8), 1)
  assert.equal(resumePage({ percentage: 37.5 }, 8), 4)
  assert.equal(resumePage({ percentage: 100 }, 8), 8)
  assert.equal(resumePage({ percentage: 50, page: 2 }, 8), 2)
  assert.equal(resumePage({ percentage: 100 }, 1), 1)
})

const first = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN14AAAAASUVORK5CYII=', 'base64')
const second = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const info = '<ComicInfo><Title>In the Fog</Title><Series>The Watch</Series><Number>2.5</Number><Count>8</Count>' +
  '<Year>2024</Year><Month>10</Month><Day>5</Day><Writer>Lee Hart, Sam Cole</Writer><Genre>Mystery, Drama</Genre>' +
  '<Publisher>Beacon</Publisher><Tags>Fog, Coastal</Tags><Summary><![CDATA[At the lighthouse.]]></Summary>' +
  '<Manga>YesAndRightToLeft</Manga><Pages><Page Image="1" Type="FrontCover"/></Pages></ComicInfo>'
const comic = archive([['__MACOSX/image.jpg', 'noise'], ['.hidden.png', 'noise'], ['pages/10.png', first],
  ['pages/2.GIF', second], ['pages/1.png', first], ['ComicInfo.xml', info], ['story.html', 'notes']])

function read(url, token, path, headers) {
  return fetch(url() + path, { headers: { Authorization: 'Bearer ' + token, ...headers } })
}

test('CBZ upload, natural page order, ComicInfo cover, bookmarks and page resume work without an upstream server', async t => {
  const { start, stop, login, api, url, query } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const get = path => api(path, { token })
  assert.ok((await api('enve')).features.includes('cbz-reader-v1'))
  const [library] = await get('enve/uploads/destinations')
  assert.ok(library.formats.includes('cbz'))
  for (const key of ['cbr', 'cb7']) assert.equal(library.formats.includes(key), archiveReader)
  const id = await managedEdition(url(), token, 'Fog.CBZ', comic)
  assert.equal(await managedEdition(url(), token, 'Fog again.cbz', comic), id)
  const book = await get('books/' + id)
  assert.equal(book.title, 'In the Fog')
  assert.equal(book.seriesName, 'The Watch')
  assert.equal(book.seriesIndex, 2.5)
  assert.equal(book.seriesTotal, 8)
  assert.equal(book.publishedYear, 2024)
  assert.equal(book.description, 'At the lighthouse.')
  assert.deepEqual(book.authors.map(author => author.name), ['Lee Hart', 'Sam Cole'])
  assert.deepEqual(book.genres, ['Mystery', 'Drama'])
  assert.equal(book.pageCount, 3)
  assert.ok(book.hasCover)
  assert.equal((await query(token, { tags: ['Coastal'], format: 'CBX' })).items[0].id, id)
  const [file] = book.files
  assert.equal(file.format, 'cbz')
  const root = 'books/' + id
  const base = root + '/files/' + file.id + '/pages'
  const snapshot = await get(base)
  assert.deepEqual(snapshot, { kind: 'CBX', count: 3, version: file.version, direction: 'rtl',
    issues: { seriesName: 'The Watch', number: 2.5 } })
  const pages = base + '/' + file.version + '/'
  for (const [path, expected] of [[root + '/cover', second], [pages + 1, first], [pages + 2, second], [pages + 3, first]]) {
    const page = await read(url, token, path)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('content-type'), expected === first ? 'image/png' : 'image/gif')
    assert.deepEqual(Buffer.from(await page.arrayBuffer()), expected)
  }
  await api(base + '/' + 'a'.repeat(64) + '/1', { token, status: 412 })
  await api(pages + 4, { token, status: 404 })
  const download = await read(url, token, 'books/files/' + file.id + '/download', { Range: 'bytes=0-127' })
  assert.equal(download.status, 206)
  assert.equal(download.headers.get('content-type'), 'application/vnd.comicbook+zip')
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), comic.subarray(0, 128))
  const write = (page, status = 200) => api('reading-progress', { token, method: 'PUT', status, body: { writes: [{
    kind: 'text', fileId: file.id, text: { page }, percentage: 50, editedAt: new Date().toISOString(),
  }] } })
  await write(2)
  await write(4, 400)
  const marks = root + '/bookmarks'
  const bookmark = (page, status = 200) => api(marks, { token, status, method: 'POST', body: {
    bookFileId: file.id, title: 'Look again', page,
  } })
  await bookmark(1)
  await bookmark(3, 400)
  await stop()
  await start()
  assert.equal((await get('reading-progress?fileId=' + file.id)).items[0].text.page, 2)
  assert.equal((await get(marks))[0].page, 1)
})

test('read-only comic pages enforce library grants, download grants and media stamps even for cached indexes', async t => {
  const { start, login, api, media, url, rescan, folders, query } = await fixture(t)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const source = join(media, 'Harbor.cbz')
  await writeFile(source, archive([['page1.png', first], ['ComicInfo.xml', '<invalid>']]))
  await rescan(token)
  const [book] = (await query(token)).items
  assert.equal(book.title, 'Harbor')
  const other = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  const reader = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
  } })
  const session = await login('reader')
  const [file] = book.files
  const root = 'books/' + book.id
  const pages = root + '/files/' + file.id + '/pages'
  const page = pages + '/' + file.version + '/1'
  await api(root, { token: session })
  assert.equal((await api(pages, { token: session })).direction, 'ltr')
  assert.equal((await read(url, session, page)).status, 200)
  assert.equal((await read(url, session, root + '/files/' + file.id + '/content')).status, 403)
  await api('enve/admin/accounts/' + reader.id, { token, method: 'PATCH', body: { revision: reader.revision, libraryIds: [other.id] } })
  for (const path of [pages, page, root + '/cover']) assert.equal((await read(url, session, path)).status, 404)
  await writeFile(source, comic)
  assert.equal((await read(url, token, page)).status, 412)
  assert.deepEqual(await readFile(source), comic)
})

test('BookDrop reads comic metadata and copies the reviewed issue to managed storage', async t => {
  const { start, login, api, media, query, url } = await fixture(t)
  const source = join(media, 'Watch.cbz')
  await writeFile(source, comic)
  await start({ username: 'admin', password, bookdropFolder: media })
  const token = await login('admin')
  let queue
  for (let i = 0; i < 150; i++) {
    queue = await api('enve/bookdrop', { token })
    if (queue.scan.state !== 'running') break
    await delay(10)
  }
  assert.equal(queue.total, 1)
  assert.equal(queue.rows[0].title, 'In the Fog')
  const request = { libraryId: 1, pathId: 1, fileIds: [queue.rows[0].id] }
  const post = (action, body) => api('enve/bookdrop/' + action, { token, method: 'POST', body })
  const { revision, items } = await post('preview', request)
  assert.equal(items[0].metadata.seriesNumber, 2.5)
  assert.equal((await post('import', { ...request, revision })).imported, 1)
  assert.deepEqual(await readFile(source), comic)
  await unlink(source)
  const [book] = (await query(token)).items
  assert.equal(book.pageCount, 3)
  assert.deepEqual(Buffer.from(await (await read(url, token, 'books/' + book.id + '/cover')).arrayBuffer()), second)
})

test('unsupported archives, duplicate entries, missing images and invalid page data are refused', async t => {
  const { start, login, url, query } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  for (const [name, data, status] of [
    ['issue.cbr', comic, archiveReader ? 422 : 415], ['issue.cb7', comic, archiveReader ? 422 : 415], ['empty.cbz', archive([['note.txt', 'no images']]), 422],
    ['broken.cbz', 'no archive', 422], ['repeated.cbz', archive([['one.png', first], ['one.png', first]]), 422],
    ['paths.cbz', archive([['../image.png', first]]), 422], ['bad.cbz', archive([['page.jpg', '<html/>']]), 422],
  ]) {
    const result = await fetch(url() + 'enve/uploads?libraryId=1&pathId=1&filename=' + name, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body: data,
    })
    assert.equal(result.status, status, name)
  }
  assert.equal((await query(token)).total, 0)
})

test('comic metadata lookups exclude audio and Google Books providers', () => {
  const ids = ['OpenLibrary', 'AppleBooks', 'Audible', 'GoogleBooks', 'plugin-local']
  const settings = { enabledFields: { title: true }, fieldOrder: { title: ids } }
  const providers = ids.map(id => ({ id, active: true }))
  assert.deepEqual(sourcesFor(settings, providers, false, 'CBX').map(p => p.id), ['AppleBooks', 'plugin-local'])
})

test('issue navigation stays in the same library and volume, handles gaps and offers duplicate editions', async t => {
  const { start, login, url, api } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const alternate = await api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Archive' }, status: 201 })
  const issue = (title, number, volume = 2025, library = 1) => managedEdition(url(), token, title + '.cbz', archive([
    ['page.png', first], ['ComicInfo.xml', '<ComicInfo><Series>Beacon</Series><Volume>' + volume +
      '</Volume><Number>' + number + '</Number><Title>' + title + '</Title></ComicInfo>'],
  ]), library)
  const one = await issue('First', 1)
  const two = await issue('Second', 2)
  const four = await issue('Fourth', 4)
  const variant = await issue('Fourth variant', 4)
  await issue('Earlier run', 3, 2020)
  await issue('Archive issue', 3, 2025, alternate.id)
  const links = async id => {
    const { files } = await api('books/' + id, { token })
    return (await api('books/' + id + '/files/' + files[0].id + '/pages', { token })).issues
  }
  const { previous, next } = await links(two)
  assert.deepEqual(previous.items.map(item => item.bookId), [one])
  assert.equal(previous.gap, false)
  assert.equal(next.gap, true)
  assert.equal(next.number, 4)
  assert.deepEqual(next.items.map(item => item.bookId), [four, variant])
  assert.equal((await links(four)).next, undefined)
  const special = await issue('Special', 2.5)
  assert.equal((await links(two)).next.items[0].bookId, special)
  assert.equal((await links(special)).previous.items[0].bookId, two)
  const { revision } = await api('books/series/volumes?series=Beacon', { token })
  await api('books/series/assign?series=Beacon', { token, method: 'POST',
    body: { revision, bookIds: [special, variant], label: 'Special editions' } })
  assert.deepEqual((await links(two)).next.items.map(item => item.bookId), [four])
  assert.equal((await links(special)).previous, undefined)
  assert.equal((await links(variant)).previous.items[0].bookId, special)
})

test('a corrupted interior page fails its checksum without blocking other pages', async t => {
  const { start, login, api, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYzLjI0LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAEAAQDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCtAR06f//Z', 'base64')
  const webp = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoEAAQAAgA0JaACdLoB+AADsAD+72SX/u837eb9vN/w0f/PTNeYP6aAAAA=', 'base64')
  const bytes = archive([['1.jpeg', jpeg], ['2.png', first], ['3.webp', webp]])
  bytes[bytes.indexOf(first) + 30] ^= 1
  const id = await managedEdition(url(), token, 'Signal.cbz', bytes)
  const { files: [file] } = await api('books/' + id, { token })
  const pages = 'books/' + id + '/files/' + file.id + '/pages/' + file.version + '/'
  assert.equal((await read(url, token, pages + 1)).headers.get('content-type'), 'image/jpeg')
  await api(pages + 2, { token, status: 422 })
  const last = await read(url, token, pages + 3)
  assert.equal(last.headers.get('content-type'), 'image/webp')
  assert.deepEqual(Buffer.from(await last.arrayBuffer()), webp)
})

test('two-page mode keeps the cover alone and selects the correct pair from either page', () => {
  assert.deepEqual(comicPages(1, 5, true), [1])
  assert.deepEqual(comicPages(2, 5, true), [2, 3])
  assert.deepEqual(comicPages(3, 5, true), [2, 3])
  assert.deepEqual(comicPages(4, 4, true), [4])
  assert.deepEqual(comicPages(5, 5, true), [4, 5])
  assert.deepEqual(comicPages(3, 5, false), [3])
})

// Solid LZMA2 with ComicInfo, é2.png and é10.gif, then the same set with encrypted headers.
const solid = Buffer.from('N3q8ryccAARcs5/KLAEAAAAAAAAiAAAAAAAAAHnWWpDgANkAr10AHhDJ5tNy/07OoaACEw0ps/war2BRIS9XC4TBPNM3nI81ich02KcOBhRc3YeoqF5Et7I3FQmurb2FgExcX2sLGkIS08PASGN0RYJ1f8PZac81voR63mFHhcJk3+Pu9p6ImisiKdnnAxVprAo2wShEqwOBkF398ruxG0cshyqjn0PHSCMY5psdtCwJbRCKEwpb3CgMFdlrxPOmv3eCvsYl0QyKlv95BaGqESc7+XdEAAAAAIEzB64P1TDfctck0/6zcBiBQB4+j0j674PuYINc8+vjN+E6Y/GGzTSINwwC4gWfo79pCQ4MxZS78Du7W5b7PNCLBHUk95JdnTgYO0lbO6YJmvwHoKTKgIZqVAVEXmTR/+nHwHI78lTaEV+cdWxgp8kjToAXBoC3AQl1AAcLAQABIwMBAQVdABAAAAyAjgoBIviy9gAA', 'base64')
const locked = Buffer.from('N3q8ryccAAS76UIOUAEAAAAAAAA/AAAAAAAAAFLSga1SDG+KplglAohURPAOocNX1VLwi2OTvvn0yvJRPZWmvjgRqrjo6WEaw9vuwZ8J9LmBbX0qb+inDCckgCh/ZFEnktBf0eDI9Blrwe6YoR9wiZpbl+PfVh6bFXr4W7FBFZ7fIpVlC47d+wFgUCSRgoR3DcJzgcF1GiDcF2TEKnUz6myBj/qT1zxtY0K1rIxHeQHAnY7f7UvslZfNLv3RKZijqb3i2IAA9kK/Eq8zJWkIBbFmHIU/0HUmir46khPHY7qyWe92kfvOZCOnOVHj3315HYll8Z+Im3aDw4CetHW+tBTxKcHtBAKfcuP19RCB3YHYk1UZEGmKnYXrCy6nc5ai30zySLdR6adB2Mx5KqA7PPecPgsZR8sL6s6iZw2BfG/fbVY3zy/gfjccI0fJDf2BdxZCakVt9x8EBoa6WqW8yddxK6IZJLyJ3nuuxX0jm2gXBoDAAQmAkAAHCwEAAiQG8QcBElMPLAmTQtqIyVDOVA83c1yC0iMDAQEFXQAQAAABAAyAioCeCgEG0E5BAAA=', 'base64')
const winter = rar([['pages/10.png', first], ['__MACOSX/noise.png', 'ignored'], ['pages/2.gif', second],
  ['ComicInfo.xml', '<ComicInfo><Title>Winter</Title><Series>Seasons</Series><Number>2</Number></ComicInfo>']])

test('CBR and solid CB7 keep exact bytes for OPDS and downloads and share the browser reader', { skip: !archiveReader }, async t => {
  const { start, login, url, api, media, folders, query, rescan } = await fixture(t)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const get = path => api(path, { token })
  const { features } = await api('enve')
  assert.ok(features.includes('cbr-reader-v1') && features.includes('cb7-reader-v1'))
  const path = join(media, 'Moon.CB7')
  await writeFile(path, solid)
  await rescan(token)
  const id = await managedEdition(url(), token, 'winter.CBR', winter)
  const { items } = await query(token, { format: 'CBX' })
  assert.equal(items.length, 2)
  const key = await api('enve/opds-keys', { token, method: 'POST', body: { label: 'Shelf', password } })
  const headers = { Authorization: 'Basic ' + Buffer.from(key.username + ':' + key.password).toString('base64') }
  const feed = await (await fetch(url() + 'opds', { headers })).text()
  for (const [ext, bytes, mime, pages] of [
    ['cb7', solid, 'application/x-cb7', [first, second]],
    ['cbr', winter, 'application/vnd.comicbook-rar', [second, first]],
  ]) {
    const book = items.find(b => b.files[0].format === ext)
    assert.equal(book.title, ext === 'cbr' ? 'Winter' : 'Moon')
    assert.equal(book.pageCount, 2)
    const file = book.files[0]
    const base = 'books/' + book.id + '/files/' + file.id
    const manifest = await get(base + '/pages')
    assert.equal(manifest.direction, ext === 'cb7' ? 'rtl' : 'ltr')
    if (ext === 'cb7') assert.equal(manifest.issues.next.items[0].bookId, id)
    assert.ok(feed.includes('type="' + mime + '"'))
    for (const result of [await fetch(url() + 'opds/' + base, { headers }),
      await read(url, token, 'books/files/' + file.id + '/download')]) {
      assert.equal(result.status, 200)
      assert.equal(result.headers.get('content-type'), mime)
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes)
    }
    const root = base + '/pages/' + manifest.version + '/'
    await Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const response = await read(url, token, root + (index % 2 + 1))
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), pages[index % 2])
    }))
    if (ext === 'cb7') {
      assert.deepEqual(await readFile(path), solid)
      await writeFile(path, winter)
      assert.equal((await read(url, token, root + '1')).status, 412)
    }
  }
})

test('unreadable, encrypted, duplicate, misplaced or mismatched comic archives stay out of the library', { skip: !archiveReader }, async t => {
  const { start, login, url, query } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const damaged = Buffer.from(winter)
  damaged[damaged.indexOf(second) + 15] ^= 1
  for (const [name, bytes] of [
    ['locked.cb7', locked], ['short.cb7', solid.subarray(0, 85)], ['wrong.cbr', solid], ['wrong.cb7', winter],
    ['wrong.cbz', winter], ['damaged.cbr', damaged], ['outside.cbr', rar([['../cover.png', first]])],
    ['duplicate.cbr', rar([['cover.png', first], ['cover.png', second]])],
  ]) {
    const result = await fetch(url() + 'enve/uploads?libraryId=1&pathId=1&filename=' + name, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body: bytes,
    })
    assert.equal(result.status, 422, name)
  }
  assert.equal((await query(token)).total, 0)
})

test('archive queue limits concurrency, releases cancelled waits and can read again', { skip: !archiveReader }, async t => {
  const { media } = await fixture(t)
  const path = join(media, 'moon.cb7')
  await writeFile(path, solid)
  const hold = Promise.withResolvers()
  const working = () => withArchive(path, 'cb7', undefined, () => hold.promise)
  const slots = [working(), working()]
  const controllers = Array.from({ length: 32 }, () => new AbortController())
  const queued = controllers.map(c => assert.rejects(withArchive(path, 'cb7', c.signal, () => assert.fail()), { name: 'AbortError' }))
  try {
    await assert.rejects(working(), { status: 503 })
    for (const c of controllers) c.abort()
    await Promise.all(queued)
  } finally {
    hold.resolve()
    await Promise.all(slots)
  }
  const controller = new AbortController()
  await assert.rejects(withArchive(path, 'cb7', controller.signal, async entries => {
    const reading = entries.next()
    controller.abort()
    await reading
  }), { name: 'AbortError' })
  await withArchive(path, 'cb7', undefined, async entries => {
    assert.equal((await entries.next()).value.fileName, 'ComicInfo.xml')
  })
})

test('BookDrop reads and imports a mixed RAR and 7z set without changing either source', { skip: !archiveReader }, async t => {
  const { start, login, api, media, query } = await fixture(t)
  const files = [['Winter.cbr', winter], ['Moon.cb7', solid]]
  for (const [name, bytes] of files) await writeFile(join(media, name), bytes)
  await start({ username: 'admin', password, bookdropFolder: media })
  const token = await login('admin')
  let queue
  for (let i = 0; i < 200; i++) {
    queue = await api('enve/bookdrop', { token })
    if (queue.scan.state !== 'running') break
    await delay(10)
  }
  assert.deepEqual(queue.rows.map(item => item.title).sort(), ['Moon', 'Winter'])
  const selection = { libraryId: 1, pathId: 1, fileIds: queue.rows.map(r => r.id) }
  const { revision } = await api('enve/bookdrop/preview', { token, method: 'POST', body: selection })
  const result = await api('enve/bookdrop/import', { token, method: 'POST', body: { ...selection, revision } })
  assert.equal(result.imported, 2)
  for (const [name, bytes] of files) {
    assert.deepEqual(await readFile(join(media, name)), bytes)
    await unlink(join(media, name))
  }
  const { items } = await query(token, { format: 'CBX' })
  assert.deepEqual(items.map(item => item.files[0].format).sort(), ['cb7', 'cbr'])
  for (const item of items) assert.equal((await api('books/' + item.id, { token })).pageCount, 2)
})

test('solid CB7 and stored CBR compare in reader order across skipped archive entries', { skip: !archiveReader }, async t => {
  const { media } = await fixture(t)
  for (const [ext, bytes, a, b] of [['cb7', solid, first, second], ['cbr', winter, second, first]]) {
    const path = join(media, 'issue.' + ext)
    const zip = join(media, 'issue.cbz')
    await writeFile(path, bytes)
    await writeFile(zip, archive([['01.png', a], ['02.gif', b]]))
    const signal = AbortSignal.timeout(10000)
    const expected = await comicFingerprint(zip, 'cbz', signal, () => {})
    let count = 0
    assert.deepEqual(await comicFingerprint(path, ext, signal, () => { count++ }), expected)
    assert.equal(count, 2)
  }
})
