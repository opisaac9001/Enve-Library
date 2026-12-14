import test from 'node:test'
import assert from 'node:assert/strict'
import { epub, managedEdition, password } from './standalone-fixture.mjs'
import { setup } from './silo-client.test-helper.mjs'

const pdf = name => Buffer.from('%PDF-1.5\n' + name + '\n%%EOF')
const ago = ms => new Date(Date.now() - ms).toISOString()
const locator = progression => ({ href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression } })
const sameTime = (actual, expected) => assert.equal(Date.parse(actual), Date.parse(expected))

async function reading(t) {
  const s = await setup(t)
  const { f, token, get } = s
  const edition = async (name, bytes, library) => {
    const id = await managedEdition(f.url(), token, name, bytes, library)
    const fileId = (await f.api('books/' + id, { token })).files[0].id
    const siloFile = (await get('catalog/items/ebook:' + id)).versions[0].file_id
    return { id, fileId, siloFile, path: 'ebooks/ebook:' + id + '/progress' }
  }
  const native = async (book, as = token) => (await f.api('reading-progress?fileId=' + book.fileId, { token: as })).items[0]
  const write = (book, entry, as = token) => f.api('reading-progress', { token: as, method: 'PUT', body: { writes: [{ fileId: book.fileId, ...entry }] } })
  const read = (book, options) => get(book.path, options)
  const save = (book, body, options) => get(book.path, { method: 'PUT', ...options, body: { file_id: book.siloFile, ...body } })
  return { ...s, edition, native, write, read, save }
}

test('Silo ebook progress shares exact Readium locators and fractions with native reading progress', async t => {
  const { edition, native, write, read, save, get } = await reading(t)
  const book = await edition('Harbor.epub', epub)
  assert.deepEqual(await read(book), { progress: null })

  const first = locator(0.45)
  const nativeAt = ago(60000)
  await write(book, { kind: 'text', editedAt: nativeAt, percentage: 45, text: { locator: first } })
  const shared = (await read(book)).progress
  assert.deepEqual(JSON.parse(shared.location), (await native(book)).text.locator)
  assert.deepEqual(JSON.parse(shared.location), first)
  assert.equal(shared.file_id, book.siloFile)
  assert.equal(shared.progress, 0.45)
  sameTime(shared.updated_at, nativeAt)

  const second = locator(0.6)
  const siloAt = ago(40000)
  const saved = await save(book, { location: JSON.stringify(second), progress: 0.6, updated_at: siloAt })
  assert.deepEqual(JSON.parse(saved.progress.location), second)
  assert.equal(saved.progress.progress, 0.6)
  sameTime(saved.progress.updated_at, siloAt)
  assert.deepEqual(saved, await read(book))
  const after = await native(book)
  assert.deepEqual(after.text.locator, second)
  assert.equal(after.text.percentage, 60)
  sameTime(after.text.updatedAt, siloAt)

  const same = await save(book, { location: 'fraction:0.600000', progress: 0.6, updated_at: ago(30000) })
  assert.deepEqual(JSON.parse(same.progress.location), second)
  const fractionAt = ago(20000)
  const fraction = await save(book, { location: 'fraction:0.350000', progress: 0.35, updated_at: fractionAt })
  assert.equal(fraction.progress.location, 'fraction:0.350000')
  assert.equal(fraction.progress.progress, 0.35)
  const fractional = await native(book)
  assert.equal(fractional.text.locator, undefined)
  assert.deepEqual(fractional.text.lastLocator.locator, second)
  assert.equal(fractional.text.percentage, 35)
  assert.equal(fractional.percentage, 35)
  sameTime(fractional.text.updatedAt, fractionAt)

  await save(book, { location: JSON.stringify(locator(0.9)), progress: 0.9, updated_at: ago(50000) })
  assert.deepEqual(await read(book), fraction)
  assert.equal((await native(book)).text.percentage, 35)

  const third = locator(0.7)
  const latest = ago(10000)
  await write(book, { kind: 'text', editedAt: latest, percentage: 70, text: { locator: third } })
  const back = (await read(book)).progress
  assert.deepEqual(JSON.parse(back.location), third)
  assert.equal(back.progress, 0.7)
  sameTime(back.updated_at, latest)
  const catalog = await get('catalog?library_id=ebooks-1')
  assert.equal(catalog.items[0].sort_metrics.progress_ratio, 0.7)
  assert.equal(catalog.items[0].user_state.played, false)
})

test('Silo ebook progress leaves narration positions independent', async t => {
  const { edition, native, write, read, save } = await reading(t)
  const book = await edition('Narrated.epub', epub)
  await write(book, { kind: 'narration', editedAt: ago(60000), percentage: 20, narration: { seconds: 12.5 } })
  assert.deepEqual(await read(book), { progress: null })

  const position = locator(0.5)
  await save(book, { location: JSON.stringify(position), progress: 0.5, updated_at: ago(30000) })
  const both = await native(book)
  assert.deepEqual(both.text.locator, position)
  assert.equal(both.text.percentage, 50)
  assert.equal(both.narration.seconds, 12.5)
  assert.equal(both.narration.percentage, 20)

  await write(book, { kind: 'narration', editedAt: ago(10000), percentage: 80, narration: { seconds: 300 } })
  const text = (await read(book)).progress
  assert.deepEqual(JSON.parse(text.location), position)
  assert.equal(text.progress, 0.5)

  await save(book, { location: 'fraction:0.550000', progress: 0.55, updated_at: ago(5000) })
  const latest = await native(book)
  assert.equal(latest.narration.seconds, 300)
  assert.equal(latest.narration.percentage, 80)
  assert.ok(Math.abs(latest.text.percentage - 55) < 1e-9)
})

test('Silo ebook progress ignores offline writes captured before a native reset', async t => {
  const { f, token, edition, native, read, save } = await reading(t)
  const book = await edition('Reset.epub', epub)
  const offline = ago(30000)
  await save(book, { location: JSON.stringify(locator(0.3)), progress: 0.3, updated_at: ago(60000) })
  await f.api('reading-progress/' + book.fileId, { token, method: 'DELETE', status: 204 })
  assert.deepEqual(await read(book), { progress: null })

  const stale = await save(book, { location: JSON.stringify(locator(0.8)), progress: 0.8, updated_at: offline })
  assert.deepEqual(stale, await read(book))
  assert.deepEqual(await read(book), { progress: null })
  const cleared = await native(book)
  assert.equal(cleared.percentage, 0)
  assert.deepEqual(cleared.text, {})

  const fresh = new Date(Date.now() + 1).toISOString()
  const resumed = await save(book, { location: 'fraction:0.100000', progress: 0.1, updated_at: fresh })
  assert.equal(resumed.progress.location, 'fraction:0.100000')
  assert.equal((await native(book)).text.percentage, 10)
})

test('Silo ebook progress rejects CFI, mismatched files and other formats', async t => {
  const { edition, native, read, save } = await reading(t)
  const book = await edition('Strict.epub', epub)
  const other = await edition('Other.pdf', pdf('Other'))
  const at = ago(10000)
  await save(book, { location: 'epubcfi(/6/4!/4/2/1:0)', progress: 0.2, updated_at: at }, { status: 422 })
  await save(book, { location: 'page:3', progress: 0.2, updated_at: at }, { status: 422 })
  await save(book, { location: 'fraction:0.2', progress: 0.2, updated_at: at, file_id: other.siloFile }, { status: 409 })
  await save(book, { location: 'fraction:0.2', progress: 0.2, updated_at: at, file_id: book.siloFile + 'x' }, { status: 409 })
  await save(book, { location: JSON.stringify({ ...locator(0.2), href: '../escape.xhtml' }), progress: 0.2, updated_at: at }, { status: 400 })
  assert.deepEqual(await read(book), { progress: null })
  assert.deepEqual(await read(other), { progress: null })
  assert.deepEqual((await native(book)).text, {})
})

test('Silo ebook progress keeps account scope and denies inaccessible items', async t => {
  const { f, token, get, login, request, edition, native, read, save } = await reading(t)
  const hidden = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const book = await edition('Shared.epub', epub)
  const secret = await edition('Private.epub', epub, hidden.id)
  const reader = await login('reader')
  const readerToken = await f.login('reader')

  const owner = await save(book, { location: JSON.stringify(locator(0.4)), progress: 0.4, updated_at: ago(30000) })
  assert.deepEqual(await read(book, { session: reader }), { progress: null })
  await save(book, { location: 'fraction:0.900000', progress: 0.9, updated_at: ago(10000) }, { session: reader })
  assert.equal((await read(book, { session: reader })).progress.location, 'fraction:0.900000')
  assert.deepEqual(await read(book), owner)
  assert.equal((await native(book, readerToken)).text.percentage, 90)
  assert.deepEqual((await native(book)).text.locator, locator(0.4))

  await read(secret, { session: reader, status: 404 })
  await save(secret, { location: 'fraction:0.5', progress: 0.5, updated_at: ago(5000) }, { session: reader, status: 404 })
  assert.deepEqual(await read(secret), { progress: null })
  await get('ebooks/ebook:999999/progress', { status: 404 })
  await request(book.path, { status: 401 })
  await request(book.path, { method: 'PUT', body: { location: 'fraction:0.5', file_id: book.siloFile, progress: 0.5, updated_at: ago(5000) }, status: 401 })
})

test('Silo PDF progress round-trips one-based pages with native reading progress', async t => {
  const { get, edition, native, write, read, save } = await reading(t)
  const book = await edition('Charts.pdf', pdf('Charts'))
  const saved = await save(book, { location: 'page:5', progress: 0.5, updated_at: ago(30000) })
  assert.equal(saved.progress.location, 'page:5')
  assert.equal(saved.progress.progress, 0.5)
  assert.equal(saved.progress.file_id, book.siloFile)
  const stored = await native(book)
  assert.equal(stored.text.page, 5)
  assert.equal(stored.text.percentage, 50)

  await write(book, { kind: 'text', editedAt: ago(10000), percentage: 70, text: { page: 7 } })
  const back = (await read(book)).progress
  assert.equal(back.location, 'page:7')
  assert.equal(back.progress, 0.7)

  for (const location of ['page:0', 'page:1.5', JSON.stringify(locator(0.5)), 'epubcfi(/6/2!/4/2/1:0)'])
    await save(book, { location, progress: 0.8, updated_at: ago(5000) }, { status: 422 })
  assert.equal((await native(book)).text.page, 7)
  await get('ebooks/audiobook:' + book.id + '/progress', { status: 404 })
})
