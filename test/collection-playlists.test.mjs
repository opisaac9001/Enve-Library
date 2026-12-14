import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fixture, managedEdition, epub, password } from './standalone-fixture.mjs'

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const token = await f.login('admin')
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-metadata', 'title=Seashells', '-metadata', 'artist=Avery Lane', '-f', 'mp3', 'pipe:1'])
  const a = await managedEdition(f.url(), token, 'Seashells.mp3', audio)
  const b = await managedEdition(f.url(), token, 'Almanac.epub', epub)
  const request = (path, body, status = 200) => f.api(path, { method: 'POST', body, status, token })
  const reading = (path, body, status) => request('enve/catalog-import/' + path, body, status)
  const document = { schema: 'enve-catalog-v1', books: [
    { title: 'Coastal Almanac', authors: ['Avery Lane'], formats: ['epub'], collections: [{ id: 7, name: 'Coast', positions: [2] }] },
    { title: 'Seashells', authors: ['Avery Lane'], formats: ['mp3'], collections: [{ id: 7, name: 'Coast', positions: [1, 3] }] },
  ] }
  const { plan } = await reading('preview', { libraryId: 1, document })
  const result = await reading('apply', { plan, choices: [{ row: 0, bookId: b }, { row: 1, bookId: a }],
    collectionMappings: [{ sourceId: 7, createName: 'Coast' }] })
  const [collection] = await f.api('collections', { token })
  assert.equal(collection.bookCount, 2)
  const path = 'collections/' + collection.id + '/playlist'
  const read = (page = 0) => f.api(path + '?page=' + page, { token })
  const edit = (revision, action, index, to, status = 200) =>
    f.api(path, { token, method: 'PUT', status, body: { revision, action, index, to } })
  return { ...f, a, b, token, collection, path, read, edit, request, document, reading, result }
}

test('playlist import, playback order and repeated entries survive restart and JSON export', async t => {
  const f = await setup(t)
  const { a, b, token, path } = f
  const original = await f.read()
  assert.deepEqual(original.items.map(i => [i.bookId, i.nextAudio]), [[a, 2], [b, 2], [a, null]])
  await f.stop()
  await f.start({})
  assert.deepEqual(await f.read(), original)
  const body = { source: { kind: 'all' }, format: 'json', includeContext: true }
  const { revision } = await f.request('enve/catalog-export/preview', body)
  const output = await f.request('enve/catalog-export/download', { ...body, revision })
  assert.deepEqual(output.books.find(row => row.title === 'Seashells').collections[0].positions, [1, 3])
  await f.request('enve/admin/accounts', { username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1] }, 201)
  const reader = await f.login('sam')
  await f.api(path, { token: reader, status: 404 })
  await f.api(path, { token: reader, method: 'PUT', status: 404, body: { action: 'remove', revision: original.revision, index: 1 } })
  assert.deepEqual(await f.read(), original)
  await f.reading(f.result.run + '/undo', {})
  await f.api(path, { token, status: 404 })
})

test('editing occurrences checks revisions, preserves membership until the last entry and protects later edits from undo', async t => {
  const f = await setup(t)
  const { a, b, token } = f
  const initial = await f.read()
  const moved = await f.edit(initial.revision, 'move', 2, 0)
  assert.deepEqual(moved.items.map(row => row.bookId), [a, a, b])
  await f.edit(initial.revision, 'remove', 1, undefined, 409)
  let list = await f.edit(moved.revision, 'remove', 0)
  assert.deepEqual(list.items.map(row => row.bookId), [a, b])
  list = await f.edit(list.revision, 'remove', 0)
  assert.equal((await f.api('collections', { token }))[0].bookCount, 1)
  await f.api('collections/' + f.collection.id + '/books/' + a, { method: 'PUT', body: {}, token })
  list = await f.read()
  assert.deepEqual(list.items.map(row => row.bookId), [b, a])
  for (let i = 1; i < 25; i++) list = await f.edit(list.revision, 'repeat', i)
  assert.equal(list.page, 1)
  assert.equal(list.items[0].index, 25)
  assert.equal((await f.read()).items.at(-1).nextAudio, 25)
  assert.equal((await f.reading(f.result.run + '/undo', {})).skipped, 2)
  assert.equal((await f.read()).total, 26)
  f.document.books[1].collections[0].positions = [2]
  await f.reading('preview', { libraryId: 1, document: f.document }, 400)
})

test('losing library access hides unavailable playlist entries and blocks edits until access returns', async t => {
  const f = await setup(t)
  const { token } = f
  const other = await f.request('enve/admin/libraries', { name: 'Second' }, 201)
  const second = await managedEdition(f.url(), token, 'Remote.epub', epub, other.id)
  const person = await f.request('enve/admin/accounts', {
    username: 'sam', password, email: 'sam@example.invalid', libraryIds: [1, other.id],
  }, 201)
  const reader = await f.login('sam')
  const shelf = await f.api('collections', { token: reader, method: 'POST', status: 201, body: { name: 'Shared device' } })
  const base = 'collections/' + shelf.id
  for (const id of [second, f.a]) {
    await f.api(base + '/books/' + id, { method: 'PUT', token: reader, body: {} })
  }
  const before = await f.api(base + '/playlist', { token: reader })
  assert.deepEqual(before.items.map(row => row.bookId), [second, f.a])
  const account = 'enve/admin/accounts/' + person.id
  const updated = await f.api(account, { token, method: 'PATCH', body: { revision: person.revision, libraryIds: [1] } })
  const current = await f.login('sam')
  const after = await f.api(base + '/playlist', { token: current })
  assert.equal(after.editable, false)
  assert.equal(after.total, 1)
  assert.deepEqual(after.items.map(row => [row.bookId, row.index]), [[f.a, 0]])
  await f.api(base + '/playlist', { method: 'PUT', token: current, status: 409,
    body: { action: 'remove', index: 0, revision: after.revision } })
  await f.api(account, { token, method: 'PATCH', body: { revision: updated.revision, libraryIds: [1, other.id] } })
  assert.deepEqual(await f.api(base + '/playlist', { token: await f.login('sam') }), before)
})
