import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { koboDelivery } from '../lib/kobo-delivery.mjs'
import { koboConversion } from '../lib/kobo-conversion.mjs'
import { indexKepub } from '../lib/kepub.mjs'
import { archive } from './epub-fixture.mjs'

const book = { id: 8, files: [{ id: 17, kind: 'EPUB', role: 'primary', version: 'one' }] }
const source = archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
  ['book.opf', '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="one" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'],
  ['chapter.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Clouds gathered.</p></body></html>'],
])
const opts = { mode: 'kepub', hyphenate: true, limitMiB: 1 }
function converter() {
  const download = koboConversion()
  const client = {
    user: 1, get: async () => ({ metadata: {} }), request: async () => new Response(source),
  }
  const read = (prefs = opts, range, tag) => download(client, book, book.files[0], prefs, range, new AbortController().signal, tag)
  return { read, client }
}

test('KEPUB conversion produces real spans, honors hyphenation and serves exact ranges', async () => {
  const { read } = converter()
  const first = await read()
  assert.match(first.headers.get('content-disposition'), /kepub\.epub/)
  const bytes = Buffer.from(await first.arrayBuffer())
  const chapters = await indexKepub(bytes)
  assert.ok(chapters.some(c => c.href === 'chapter.xhtml' && c.spans.length))
  const second = await read({ ...opts, hyphenate: false })
  assert.notEqual(second.headers.get('etag'), first.headers.get('etag'))
  const range = await read(opts, 'bytes=5-13')
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 5-13/' + bytes.length)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(5, 14))
  assert.deepEqual(Buffer.from(await (await read(opts, 'bytes=-16')).arrayBuffer()), bytes.subarray(-16))
  assert.equal((await read(opts, 'bytes=1000000-')).status, 416)
  assert.equal((await read(opts, 'bytes=3-', '"older"')).status, 200)
  assert.equal((await read(opts, 'bytes=3-', first.headers.get('etag'))).status, 206)
})

test('original, fixed layout, oversize and failed conversions keep original bytes and recheck access', async () => {
  const { read, client } = converter()
  const unchanged = async (original, prefs) => {
    client.request = async () => new Response(original)
    const result = await read(prefs)
    assert.doesNotMatch(result.headers.get('content-disposition'), /kepub/)
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), original)
  }
  await unchanged(source, { ...opts, mode: 'epub' })
  await unchanged(Buffer.from('unconvertible'))
  assert.equal((await read(opts, 'bytes=1-')).status, 200)
  await unchanged(archive([['image.jpg', Buffer.alloc(1048577)]]))
  client.get = async () => ({ metadata: { 'rendition:layout': 'pre-paginated' } })
  await unchanged(source)
  client.get = async () => ({ metadata: {} })
  await read()
  client.request = async () => new Response(null, { status: 403 })
  assert.equal((await read()).status, 403)
})

const metadata = async id => [{
  EntitlementId: String(id), CrossRevisionId: String(id), RevisionId: String(id),
  DownloadUrls: [{ Url: 'https://example.org/books/' + id, Format: 'EPUB3', Size: 333 }],
}]
function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE device_keys(id INTEGER PRIMARY KEY,user INTEGER,kind TEXT,expires INTEGER);
    CREATE TABLE kobo_deliveries(device INTEGER,book INTEGER,version TEXT,PRIMARY KEY(device,book));
    INSERT INTO device_keys VALUES (1,1,'kobo',9999999999999),(2,1,'kobo',9999999999999),(3,2,'kobo',9999999999999);
    INSERT INTO kobo_deliveries VALUES (2,1,'plain-b'),(3,1,'plain-a');
  `)
  for (let id = 1; id <= 12; id++) db.prepare("INSERT INTO kobo_deliveries VALUES(1,?,'v')").run(id)
  const client = { user: 1, get: async () => ({ id: 1, permissions: { canSyncKobo: true } }) }
  const catalog = { koboBooks: async (_, ids) => new Map(ids.filter(id => id !== 11).map(id => [id, book])) }
  catalog.batch = catalog.koboBooks
  const service = koboDelivery(db, catalog)
  const page = async (device, cursor, next, changes = [], last = true) => {
    const more = await service.updatePage(client, device, changes, cursor, next, last, metadata)
    return { more, changes }
  }
  return { client, db, service, page }
}

test('Kobo delivery preferences enforce revision and account boundaries', async t => {
  const { service, client } = setup(t)
  const defaults = { mode: 'server', hyphenate: false, limitMiB: 24, revision: 0 }
  assert.deepEqual(await service.configure(client), { ...defaults, copies: 13 })
  for (const change of [{ mode: 'pdf' }, { limitMiB: 0 }, { limitMiB: 1.5 }, { limitMiB: 101 }, { hyphenate: 'true' }, { user: 2 }])
    await assert.rejects(service.configure(client, { ...defaults, ...change }), { status: 400 })
  assert.deepEqual(await service.configure(client, { ...opts, revision: 0 }), { ...opts, revision: 1, copies: 13 })
  assert.deepEqual(await service.configure(client, { ...opts, revision: 1 }), { ...opts, revision: 1, copies: 13 })
  await assert.rejects(service.configure(client, defaults), { status: 409 })
  assert.deepEqual(service.preferences(2), defaults)
  await assert.rejects(service.configure({ ...client, user: 2 }), { status: 401 })
  await assert.rejects(service.configure({ ...client, get: async () => ({ id: 1 }) }), { status: 403 })
})

test('delivery offers page per device, replay until acknowledged and skip unavailable books and duplicates', async t => {
  const { client, service, page, db } = setup(t)
  await service.configure(client, { revision: 0, ...opts })
  const first = await page(1, 'prior', 'first')
  assert.equal(first.more, true)
  assert.equal(first.changes.length, 10)
  const url = first.changes[0].ChangedProductMetadata.BookMetadata.DownloadUrls[0]
  assert.equal(url.Format, 'KEPUB')
  assert.match(url.Url, /delivery=1/)
  const retried = await page(1, 'prior', 'retry')
  assert.equal(retried.changes.length, 10)
  assert.deepEqual(await page(1, 'retry', 'mid', [], false), { more: false, changes: [] })
  const second = await page(1, 'mid', 'last')
  assert.equal(second.more, false)
  assert.deepEqual(second.changes.map(c => c.ChangedProductMetadata.BookMetadata.EntitlementId), ['12'])
  assert.deepEqual((await page(1, 'last', 'next')).changes, [])
  assert.equal(db.prepare('SELECT COUNT(*) n FROM kobo_redelivery WHERE device=3').get().n, 0)
  const [entry] = await metadata(1)
  const merged = await page(2, null, 'done', [{ NewEntitlement: { BookMetadata: entry } }])
  assert.equal(merged.changes.length, 1)
  assert.equal(entry.DownloadUrls[0].Format, 'KEPUB')
  assert.equal((await page(2, 'done', 'another')).changes.length, 0)
  service.retryPlain(1)
  assert.equal((await page(1, null, 'n')).changes.length, 0)
  assert.equal((await page(2, null, 'm')).changes.length, 1)
})

test('a failed metadata lookup waits for another sync without holding up other titles', async t => {
  const { client, service, db } = setup(t)
  await service.configure(client, { revision: 0, ...opts })
  const changes = []
  await service.updatePage(client, 1, changes, null, 'one', true, async id => {
    if (id === 1) throw new Error('unavailable')
    return metadata(id)
  })
  assert.equal(changes.length, 9)
  const row = db.prepare('SELECT cursor,retryAt FROM kobo_redelivery WHERE device=1 AND book=1').get()
  assert.equal(row.cursor, null)
  assert.ok(row.retryAt > Date.now())
  db.exec('UPDATE kobo_redelivery SET retryAt=0')
  const retry = []
  await service.updatePage(client, 1, retry, 'one', 'two', true, metadata)
  assert.deepEqual(retry.map(item => item.ChangedProductMetadata.BookMetadata.EntitlementId), ['1', '12'])
})

test('raising and lowering the conversion limit selects the affected format', async t => {
  const { db, client, service, page } = setup(t)
  await service.configure(client, { revision: 0, ...opts })
  db.exec('DELETE FROM kobo_redelivery')
  await service.configure(client, { ...opts, revision: 1, limitMiB: 2 })
  assert.equal((await page(1, null, 'one')).changes.length, 0)
  assert.equal((await page(2, null, 'two')).changes.length, 1)
  await page(2, 'two', 'three')
  await service.configure(client, { ...opts, revision: 2, limitMiB: 1 })
  assert.equal((await page(2, null, 'four')).changes.length, 0)
  const changes = []
  await service.updatePage(client, 1, changes, null, 'five', true, async id => {
    const [entry] = await metadata(id)
    if (id === 5) entry.DownloadUrls[0].Size = 2 * 1024 * 1024
    return [entry]
  })
  assert.deepEqual(changes.map(item => item.ChangedProductMetadata.BookMetadata.EntitlementId), ['5'])
})

test('the initial catalog link identifies the delivery revision and setting changes skip unavailable metadata', async t => {
  const { client, service, page } = setup(t)
  const [entry] = await metadata(1)
  await page(1, null, 'initial', [{ NewEntitlement: { BookMetadata: entry } }])
  assert.match(entry.DownloadUrls[0].Url, /delivery=0/)
  await service.configure(client, { ...opts, revision: 0 })
  const [hidden] = await metadata(11)
  await page(1, null, 'next', [{ ChangedProductMetadata: { BookMetadata: hidden } }], false)
  assert.equal(hidden.DownloadUrls[0].Format, 'EPUB3')
})

test('metadata leaves fixed layout untouched and respects the conversion cutoff', t => {
  const { service } = setup(t)
  const meta = { DownloadUrls: [
    { Format: 'EPUB3FL', Size: 10 }, { Format: 'KEPUB', Size: 1048577 }, { Format: 'EPUB3', Size: 1048576 },
  ] }
  service.format(meta, opts)
  assert.deepEqual(meta.DownloadUrls.map(x => x.Format), ['EPUB3FL', 'EPUB3', 'KEPUB'])
})

