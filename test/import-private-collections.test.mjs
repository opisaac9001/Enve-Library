import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, managedEdition, epub, password } from './standalone-fixture.mjs'

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const admin = await f.login('admin')
  const bookId = await managedEdition(f.url(), admin, 'Harbor.epub', epub)
  await f.api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1] } })
  const reader = await f.login('reader')
  const document = { schema: 'enve-catalog-v1', books: [{ title: 'Coastal Almanac', formats: ['epub'], authors: ['Avery Lane'],
    collections: [{ id: 1, name: 'Beach' }, { id: 2, name: 'Trip' }] }] }
  const post = (action, body, status = 200, token = reader) =>
    f.api('enve/catalog-import/' + action, { token, method: 'POST', body, status })
  const list = (token = reader) => f.api('collections', { token })
  const preview = await post('preview', { libraryId: 1, document })
  assert.equal(preview.canCreateCollections, true)
  const body = { plan: preview.plan, choices: [{ row: 0, bookId }],
    collectionMappings: [{ sourceId: 1, createName: 'Beach' }, { sourceId: 2, createName: 'Trip' }] }
  return { ...f, admin, reader, body, post, list, document }
}

test('a standalone reader creates private lists once and undo preserves a later edit', async t => {
  const f = await setup(t)
  assert.deepEqual(await f.list(), [])
  await f.post('apply', f.body, 404, f.admin)
  const result = await f.post('apply', f.body)
  assert.equal(result.counts.createdCollections, 2)
  assert.equal(result.counts.collectionMemberships, 2)
  assert.equal(result.counts.books, 1)
  assert.deepEqual(await f.post('apply', f.body), result)
  assert.deepEqual(await f.list(f.admin), [])
  const lists = await f.list()
  assert.equal(lists.length, 2)
  assert.ok(lists.every(row => row.isOwner && !row.public && row.bookCount === 1))
  const id = lists.find(row => row.name === 'Beach').id
  for (const name of ['Edited', 'Beach'])
    await f.api('collections/' + id, { method: 'PATCH', token: f.reader, body: { name } })
  await f.stop()
  await f.start({})
  assert.deepEqual(await f.post(result.run + '/undo', {}), { restored: 1, skipped: 1 })
  assert.deepEqual((await f.list()).map(row => [row.name, row.bookCount]), [['Beach', 1]])
})

test('new list conflicts roll back the entire import and allow a corrected retry', async t => {
  const f = await setup(t)
  const mapping = f.body.collectionMappings[1]
  for (const createName of [' ', 'kObO', 'BEACH', 'a'.repeat(101)]) {
    mapping.createName = createName
    await f.post('apply', f.body, 400)
    assert.deepEqual(await f.list(), [])
  }
  mapping.createName = 'Day Trip'
  await f.api('collections', { token: f.reader, method: 'POST', status: 201, body: { name: 'Day Trip' } })
  await f.post('apply', f.body, 400)
  assert.deepEqual((await f.list()).map(row => row.name), ['Day Trip'])
  mapping.createName = 'New trip'
  const result = await f.post('apply', f.body)
  assert.equal(result.counts.createdCollections, 2)
  assert.deepEqual(await f.post(result.run + '/undo', {}), { restored: 2, skipped: 0 })
  assert.deepEqual((await f.list()).map(row => row.name), ['Day Trip'])
})

test('new and existing destinations in one run undo independently without deleting an existing list', async t => {
  const f = await setup(t)
  const existing = await f.api('collections', { token: f.reader, method: 'POST', status: 201, body: { name: 'Original' } })
  const preview = await f.post('preview', { libraryId: 1, document: f.document })
  f.body.plan = preview.plan
  f.body.collectionMappings[1] = { sourceId: 2, destinationId: existing.id }
  const result = await f.post('apply', f.body)
  assert.equal(result.counts.createdCollections, 1)
  assert.equal(result.counts.collectionMemberships, 2)
  assert.equal((await f.list()).length, 2)
  assert.deepEqual(await f.post(result.run + '/undo', {}), { restored: 2, skipped: 0 })
  assert.deepEqual((await f.list()).map(row => [row.id, row.bookCount]), [[existing.id, 0]])
})
