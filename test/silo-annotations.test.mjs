import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './silo-client.test-helper.mjs'
import { epub, password, managedEdition } from './standalone-fixture.mjs'

const href = 'OPS/Chapter%20One%2B.xhtml'
const type = 'application/xhtml+xml'
const passage = (highlight, progression) => ({
  href, type, locations: { progression, cssSelector: 'p' }, text: { before: 'The ', highlight, after: ' opens' },
})
const place = progression => ({ href, type, locations: { progression, totalProgression: progression } })

async function book(t) {
  const context = await setup(t)
  const { f, token, get } = context
  const id = await managedEdition(f.url(), token, 'Harbor.epub', epub)
  const fileId = (await f.query(token)).items.find(row => row.id === id).files[0].id
  const siloFile = (await get('catalog/items/ebook:' + id)).versions[0].file_id
  const path = 'ebooks/ebook:' + id + '/annotations'
  const list = (query = '', options) => get(path + query, options)
  const create = (body, options) => get(path, { body, status: 201, ...options })
  const item = annotationId => path + '/' + encodeURIComponent(annotationId)
  const native = kind => f.api('books/' + id + '/' + kind, { token })
  const highlight = (annotationId, text, progression, extra) => ({
    id: annotationId, kind: 'highlight', location: JSON.stringify(passage(text, progression)), selected_text: text,
    style: 'highlight', color: '#F5921A', metadata: { enve_file_id: siloFile }, ...extra,
  })
  return { ...context, id, fileId, siloFile, path, list, create, item, native, highlight }
}

async function attempt({ f, session }, path, { method = 'POST', body, headers } = {}) {
  const response = await fetch(new URL(path, f.url().replace('/v1/', '/v2/')), {
    method, body: JSON.stringify(body), headers: {
      'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token, 'X-Profile-Id': session.user.id, ...headers,
    },
  })
  await response.body?.cancel()
  return response.status
}

const invalid = status => assert.ok([400, 422].includes(status), 'expected a validation error, got ' + status)
const iso = value => assert.equal(new Date(value).toISOString(), value)

test('Silo highlights, notes and bookmarks keep exact Readium locators and share native marks', async t => {
  const context = await book(t)
  const { f, token, id, fileId, siloFile, path, list, create, get, native, highlight } = context
  const mark = highlight('silo-highlight-1', 'harbor', 0.25, {
    metadata: { enve_file_id: siloFile, enve_chapter_title: 'One', enve_local_id: 'local-1' },
  })
  const created = await create(mark)
  assert.equal(created.id, mark.id)
  assert.equal(created.content_id, 'ebook:' + id)
  assert.equal(created.kind, 'highlight')
  assert.equal(created.selected_text, 'harbor')
  assert.equal(created.style, 'highlight')
  assert.equal(created.color, '#F5921A')
  assert.deepEqual(JSON.parse(created.location), passage('harbor', 0.25))
  assert.equal(created.metadata.enve_file_id, siloFile)
  assert.equal(created.metadata.enve_chapter_title, 'One')
  assert.equal(created.metadata.enve_local_id, 'local-1')
  assert.ok(typeof created.etag === 'string' && created.etag)
  iso(created.created_at)
  iso(created.updated_at)
  assert.deepEqual(await get(path, { body: mark }), created)

  const note = await create(highlight('silo-note-1', 'dawn', 0.3, {
    kind: 'note', note: 'Sunrise over the water', style: 'underline', color: '#ABCDEF',
  }))
  assert.equal(note.kind, 'note')
  assert.equal(note.note, 'Sunrise over the water')
  assert.deepEqual(JSON.parse(note.location), passage('dawn', 0.3))
  const bookmark = await create({
    id: 'silo-bookmark-1', kind: 'bookmark', location: JSON.stringify(place(0.6)), metadata: { enve_file_id: siloFile },
  })
  assert.equal(bookmark.kind, 'bookmark')
  assert.deepEqual(JSON.parse(bookmark.location), place(0.6))

  const annotations = await native('annotations')
  const harbor = annotations.find(row => row.text === 'harbor')
  assert.deepEqual(harbor.locator, passage('harbor', 0.25))
  assert.equal(harbor.bookFileId, fileId)
  assert.equal(harbor.style, 'highlight')
  assert.equal(harbor.color, '#F5921A')
  const dawn = annotations.find(row => row.text === 'dawn')
  assert.equal(dawn.note, 'Sunrise over the water')
  assert.deepEqual(dawn.locator, passage('dawn', 0.3))
  assert.deepEqual((await native('bookmarks')).map(row => row.locator), [place(0.6)])

  const nativeLocator = { href, type, locations: { progression: 0.4 }, text: { highlight: 'opens' } }
  await f.api('books/' + id + '/annotations', { token, method: 'POST', body: {
    bookFileId: fileId, text: 'opens', style: 'highlight', color: '#F5921A', locator: nativeLocator,
  } })
  await f.api('books/' + id + '/bookmarks', { token, method: 'POST', body: { bookFileId: fileId, title: 'Native mark', locator: place(0.8) } })
  const { items, page } = await list('?limit=50')
  assert.equal(items.length, 5)
  assert.equal(page.has_more, false)
  const opens = items.find(row => row.selected_text === 'opens')
  assert.equal(opens.kind, 'highlight')
  assert.deepEqual(JSON.parse(opens.location), nativeLocator)
  const marked = items.filter(row => row.kind === 'bookmark').map(row => JSON.parse(row.location))
  assert.deepEqual(new Set(marked.map(row => row.locations.progression)), new Set([0.6, 0.8]))
  for (const row of items) {
    assert.equal(row.content_id, 'ebook:' + id)
    assert.doesNotMatch(row.location, /epubcfi/i)
    assert.ok(Object.values(row.metadata).every(value => typeof value === 'string'), JSON.stringify(row.metadata))
    assert.equal(row.metadata.enve_file_id, siloFile)
  }

  invalid(await attempt(context, path, { body: { ...mark, id: 'cfi', location: 'epubcfi(/6/2!/4/2/1:4)' } }))
  invalid(await attempt(context, path, { body: { ...mark, id: 'pdf-page', location: 'page:2' } }))
  invalid(await attempt(context, path, { body: { ...mark, id: 'bad-meta', metadata: { enve_chapter_title: 4 } } }))
  invalid(await attempt(context, path, { body: { ...mark, id: 'bad-kind', kind: 'drawing' } }))
  invalid(await attempt(context, path, { body: { ...mark, id: 'bad-json', location: '{"href":' } }))
  assert.equal((await list('?limit=50')).items.length, 5)
})

test('Silo annotation pages are bounded and private to the acting profile', async t => {
  const context = await book(t)
  const { f, token, path, list, create, get, login, item, highlight } = context
  for (const [n, text] of ['harbor', 'opens', 'dawn'].entries()) await create(highlight('page-' + n, text, 0.1 + n / 10))
  const first = await list('?limit=2')
  assert.equal(first.items.length, 2)
  assert.ok(first.page.has_more)
  assert.ok(typeof first.page.next_cursor === 'string' && first.page.next_cursor)
  const second = await list('?limit=2&cursor=' + encodeURIComponent(first.page.next_cursor))
  assert.equal(second.items.length, 1)
  assert.equal(second.page.has_more, false)
  assert.deepEqual(new Set([...first.items, ...second.items].map(row => row.id)), new Set(['page-0', 'page-1', 'page-2']))
  for (const query of ['?limit=0', '?limit=201', '?cursor=not-a-cursor'])
    invalid(await attempt(context, path + query, { method: 'GET' }))

  const hidden = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  const secret = await managedEdition(f.url(), token, 'Hidden.epub', epub, hidden.id)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1], permissions: { canDownload: false },
  } })
  const reader = await login('reader')
  assert.deepEqual((await list('', { session: reader })).items, [])
  const owned = first.items[0]
  await get(item(owned.id), { session: reader, method: 'PATCH', body: { note: 'Not mine' }, headers: { 'If-Match': owned.etag }, status: 404 })
  await get(item(owned.id), { session: reader, method: 'DELETE', headers: { 'If-Match': owned.etag }, status: 404, raw: true })
  await list('', { session: reader, headers: { 'X-Profile-Id': context.session.user.id }, status: 403 })
  await get('ebooks/ebook:' + secret + '/annotations', { session: reader, status: 404 })
  const mine = await create(highlight(owned.id, 'harbor', 0.9, { note: 'Reader copy', kind: 'note' }), { session: reader })
  assert.equal(mine.note, 'Reader copy')
  assert.deepEqual((await list('', { session: reader })).items.map(row => row.id), [owned.id])
  const unchanged = (await list('?limit=50')).items.find(row => row.id === owned.id)
  assert.deepEqual(unchanged, owned)
  assert.equal((await f.api('books/' + context.id + '/annotations', { token })).length, 3)
})

test('Silo If-Match guards edits after native changes and deletes move highlights to the shared trash', async t => {
  const context = await book(t)
  const { f, token, id, path, list, create, get, item, native, highlight } = context
  const body = highlight('guarded', 'harbor', 0.25, { kind: 'note', note: 'First' })
  const created = await create(body)
  const other = await create(highlight('other', 'dawn', 0.3))
  const patched = await get(item(created.id), { method: 'PATCH', body: { note: 'Second' }, headers: { 'If-Match': created.etag } })
  assert.equal(patched.note, 'Second')
  assert.notEqual(patched.etag, created.etag)
  assert.equal(patched.created_at, created.created_at)
  assert.ok(Date.parse(patched.updated_at) > Date.parse(created.updated_at))
  assert.equal(patched.location, created.location)
  assert.equal(patched.selected_text, created.selected_text)
  assert.deepEqual((await list()).items.map(row => row.id), ['guarded', 'other'])
  await get(item(created.id), { method: 'PATCH', body: { note: 'Third' }, headers: { 'If-Match': created.etag }, status: 412 })

  const row = (await native('annotations')).find(mark => mark.text === 'harbor')
  assert.equal(row.note, 'Second')
  await f.api('books/' + id + '/annotations/' + row.id, { token, method: 'PATCH', body: { note: 'Native edit', expectedUpdatedAt: row.updatedAt } })
  await get(item(created.id), { method: 'PATCH', body: { note: 'Lost' }, headers: { 'If-Match': patched.etag }, status: 412 })
  await get(item(created.id), { method: 'DELETE', headers: { 'If-Match': patched.etag }, status: 412, raw: true })
  const current = (await list()).items.find(mark => mark.id === created.id)
  assert.equal(current.note, 'Native edit')
  assert.notEqual(current.etag, patched.etag)
  assert.deepEqual(JSON.parse(current.location), passage('harbor', 0.25))

  await get(item(created.id), { method: 'DELETE', headers: { 'If-Match': current.etag }, status: 204, raw: true })
  assert.deepEqual((await list()).items.map(mark => mark.id), ['other'])
  assert.deepEqual((await native('annotations')).map(mark => mark.text), ['dawn'])
  const trashed = async () => (await f.api('annotations?status=trashed', { token })).items
  const binned = (await trashed()).find(mark => mark.text === 'harbor')
  assert.ok(binned.deletedAt)
  assert.equal(binned.note, 'Native edit')
  await get(item(created.id), { method: 'PATCH', body: { note: 'Gone' }, headers: { 'If-Match': current.etag }, status: 404 })
  await get(item(created.id), { method: 'DELETE', headers: { 'If-Match': current.etag }, status: 404, raw: true })
  assert.equal(await attempt(context, path, { body }), 409)
  assert.deepEqual((await list()).items.map(mark => mark.id), ['other'])
  assert.deepEqual((await native('annotations')).map(mark => mark.text), ['dawn'])
  assert.equal((await trashed()).filter(mark => mark.text === 'harbor').length, 1)

  const nativeOther = (await native('annotations')).find(mark => mark.text === 'dawn')
  await f.api('books/' + id + '/annotations/' + nativeOther.id, { token, method: 'DELETE', status: 204 })
  assert.deepEqual((await list()).items, [])
  await get(item(other.id), { method: 'DELETE', headers: { 'If-Match': other.etag }, status: 404, raw: true })
  await f.api('annotations/' + nativeOther.id + '/restore', { token, method: 'POST' })
  const restored = (await list()).items
  assert.deepEqual(restored.map(mark => mark.id), ['other'])
  assert.deepEqual(JSON.parse(restored[0].location), passage('dawn', 0.3))

  const bookmark = await create({ id: 'kept-place', kind: 'bookmark', location: JSON.stringify(place(0.5)), metadata: {} })
  const [saved] = await native('bookmarks')
  await f.api('books/' + id + '/bookmarks/' + saved.id, { token, method: 'DELETE', status: 204 })
  assert.ok(!(await list()).items.some(mark => mark.id === bookmark.id))
  await get(item(bookmark.id), { method: 'PATCH', body: { note: 'Gone' }, headers: { 'If-Match': bookmark.etag }, status: 404 })
})

test('Silo PDF bookmarks use one-based pages over native zero-based pages', async t => {
  const context = await book(t)
  const { f, token, get } = context
  const id = await managedEdition(f.url(), token, 'Dunes.pdf', Buffer.from('%PDF-1.5\n%%EOF'))
  const fileId = (await f.query(token)).items.find(row => row.id === id).files[0].id
  const siloFile = (await get('catalog/items/ebook:' + id)).versions[0].file_id
  const path = 'ebooks/ebook:' + id + '/annotations'
  const metadata = { enve_file_id: siloFile }
  const mark = await get(path, { body: { id: 'pdf-five', kind: 'bookmark', location: 'page:5', metadata }, status: 201 })
  assert.equal(mark.location, 'page:5')
  const native = () => f.api('books/' + id + '/bookmarks', { token })
  assert.deepEqual((await native()).map(row => row.page), [4])
  await f.api('books/' + id + '/bookmarks', { token, method: 'POST', body: { bookFileId: fileId, title: 'Cover', page: 0 } })
  const { items } = await get(path)
  assert.deepEqual(new Set(items.map(row => row.location)), new Set(['page:5', 'page:1']))
  for (const location of ['page:0', 'page:-1', 'page:1.5', 'epubcfi(/6/2!/4)', JSON.stringify(place(0.5))])
    invalid(await attempt(context, path, { body: { id: 'invalid-pdf', kind: 'bookmark', location, metadata } }))
  assert.equal((await native()).length, 2)
})

test('Silo fraction bookmarks retain the supplied position and protect edition and retry identity', async t => {
  const { create, list, native, id, f, token, get, item, siloFile } = await book(t)
  const body = { id: 'reader-1', kind: 'bookmark', selected_text: 'Lighthouse', location: 'fraction:0.375000',
    style: 'bookmark', color: '#facc15', metadata: { enve_local_id: 'reader-1', enve_file_id: siloFile } }
  const first = await create(body)
  assert.equal(first.location, body.location)
  const [saved] = await native('bookmarks')
  assert.equal(saved.locator.locations.totalProgression, 0.375)
  assert.equal(saved.title, 'Lighthouse')
  await create({ ...body, metadata: { enve_local_id: 'changed' } }, { status: 409 })
  await create({ ...body, id: 'reader-2', metadata: { enve_file_id: 'previous-edition' } }, { status: 409 })
  await f.api('books/' + id + '/bookmarks/' + saved.id, { token, method: 'PATCH', body: { title: 'Moved' } })
  const current = (await list()).items[0]
  assert.equal(current.selected_text, 'Moved')
  assert.equal(current.location, body.location)
  await get(item(first.id), { method: 'DELETE', headers: { 'If-Match': first.etag }, status: 412 })
  await get(item(first.id), { method: 'DELETE', headers: { 'If-Match': current.etag }, status: 204 })
  await create(body, { status: 409 })
  assert.deepEqual(await native('bookmarks'), [])
})
