import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { koboShelves } from '../lib/kobo-shelves.mjs'
import { digest } from '../lib/common.mjs'

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE device_keys(id INTEGER PRIMARY KEY, secret TEXT, kind TEXT, expires INTEGER)')
  for (const key of ['one', 'two'])
    db.prepare("INSERT INTO device_keys(secret,kind,expires) VALUES(?,'kobo',?)").run(digest(key), Date.now() + 60000)
  const shelves = [
    { userId: 1, id: 4, name: 'Kobo' }, { userId: 1, id: 5, name: 'Spring' },
    { userId: 2, id: 6, name: 'Shared' }, { userId: 1, id: 7, name: 'Summer' },
  ]
  const books = new Map([
    [4, new Set([8])], [5, new Set([8, 9, 11])], [7, new Set([9, 10])], ['EPUB', new Set([8, 10, 12])],
  ])
  const client = {
    user: 1, permitted: true, writes: [],
    async get(path) {
      if (path === 'users/me') return { id: this.user, permissions: { canSyncKobo: this.permitted } }
      assert.equal(path, 'shelves')
      return shelves
    },
    async post(path, body) {
      assert.equal(path, 'books/shelves')
      const add = body.shelvesToAssign.length > 0
      assert.deepEqual(add ? body.shelvesToAssign : body.shelvesToUnassign, [4])
      this.writes.push(body)
      const target = books.get(4)
      for (const id of body.bookIds) {
        if (add) target.add(id)
        else target.delete(id)
      }
      if (this.fail) throw new Error('response lost')
      return body.bookIds.map((id) => ({ id, shelves: add ? [{ id: 4 }] : [] }))
    },
  }
  const catalog = {
    async page(_, { shelf, format, pagination: { size, page } }) {
      const ids = [...books.get(shelf ?? format)]
      const items = ids.slice(size * page, size * (page + 1)).map((id) => ({
        id, files: [{ role: 'primary', kind: id === 11 ? 'AUDIOBOOK' : 'EPUB' }],
      }))
      return { items, total: ids.length }
    },
  }
  const scope = { id: 2, name: 'Digital', revision: 1, rules: { format: 'EPUB' } }
  const scopes = {
    list: ({ user }) => user === 1 ? [scope] : [],
    get: () => ({ ...scope }),
    revision: () => scope.revision,
  }
  const service = koboShelves(db, catalog, scopes)
  return { ...service, client, books, scope, catalog, target: books.get(4) }
}

test('Kobo sources are private, permission checked, and reject stale or foreign choices', async (t) => {
  const { client, configure, prepare } = setup(t)
  assert.equal(await prepare(client), null)
  const initial = await configure(client)
  assert.deepEqual(initial.collections.map((item) => item.id), [5, 7])
  assert.deepEqual(initial.smartScopes.map((item) => item.id), [2])
  const body = { revision: 0, collections: [5], smartScopes: [2] }
  await assert.rejects(configure(client, { ...body, collections: [6] }), { status: 404 })
  await assert.rejects(configure(client, { ...body, smartScopes: [12] }), { status: 404 })
  await assert.rejects(configure(client, { ...body, collections: [5, 5] }), { status: 400 })
  const saved = await configure(client, body)
  assert.equal(saved.revision, 1)
  assert.equal(saved.collections[0].selected, true)
  await assert.rejects(configure(client, body), { status: 409 })
  assert.equal((await configure({ ...client, user: 2 })).revision, 0)
  client.permitted = false
  await assert.rejects(configure(client), { status: 403 })
})

test('overlapping selections share titles and preserve manually added Kobo books when cleared', async (t) => {
  const { client, configure, prepare, render, books, target } = setup(t)
  await configure(client, { revision: 0, collections: [5, 7], smartScopes: [2] })
  const [tags] = await Promise.all([prepare(client), prepare(client)])
  assert.equal(client.writes.length, 1)
  assert.deepEqual(target, new Set([8, 9, 10, 12]))
  assert.deepEqual(tags.find((e) => e.ChangedTag.Tag.Name === 'Spring').ChangedTag.Tag.Items.map((i) => i.RevisionId), ['8', '9'])
  render('one', [], tags, null, 'first', true)
  await configure(client, { revision: 1, collections: [7], smartScopes: [] })
  const updated = await prepare(client)
  assert.deepEqual(target, new Set([8, 9, 10]))
  const upstream = [
    { ChangedTag: { Tag: { Id: 'BL-S-7' } } }, { ChangedTag: { Tag: { Id: 'BL-S-99' } } },
    { ChangedTag: { Tag: { Id: 'store' } } }, { NewEntitlement: {} },
  ]
  const first = render('two', upstream, updated, null, 'middle', false)
  assert.deepEqual(first.flatMap((entry) => entry.ChangedTag?.Tag.Id ?? []), ['store'])
  const page = render('two', upstream, updated, 'middle', 'last', true)
  assert.deepEqual(page.flatMap((entry) => entry.ChangedTag?.Tag.Id ?? []), ['store', 'BL-S-7'])
  assert.ok(page.some((row) => row.DeletedTag?.Tag.Id === 'BL-S-99'))
  assert.ok(page.some((row) => row.NewEntitlement))
  const delta = render('one', [], updated, 'first', 'second', true)
  assert.ok(delta.some((row) => row.DeletedTag?.Tag.Id === 'ENVE-S-2'))
  assert.ok(delta.every((row) => row.DeletedTag))
  books.get(7).clear()
  await prepare(client)
  assert.deepEqual(target, new Set([8]))
})

test('Kobo retries missed shelf updates and stops repeating acknowledged changes across pages', async (t) => {
  const { client, configure, prepare, render, books } = setup(t)
  await configure(client, { revision: 0, collections: [5], smartScopes: [] })
  const initial = await prepare(client)
  assert.equal(render('one', [], initial, null, 'a', true).length, 1)
  assert.equal(render('one', [], initial, null, 'b', true).length, 1)
  assert.deepEqual(render('one', [], initial, 'b', 'c', false), [])
  assert.deepEqual(render('one', [], initial, 'c', 'd', true), [])
  books.get(5).delete(9)
  const edited = await prepare(client)
  assert.equal(render('one', [], edited, 'd', 'e', true)[0].ChangedTag.Tag.Items.length, 1)
  assert.equal(render('two', [], edited, 'e', 'f', true).length, 1)
  await configure(client, { revision: 1, collections: [], smartScopes: [] })
  const cleared = await prepare(client)
  assert.equal(render('one', [], cleared, 'e', 'g', true)[0].DeletedTag.Tag.Id, 'BL-S-5')
  assert.equal(render('one', [], cleared, 'e', 'h', true)[0].DeletedTag.Tag.Id, 'BL-S-5')
  assert.deepEqual(render('one', [], cleared, 'h', 'i', true), [])
  assert.equal(render('two', [], cleared, 'f', 'j', true)[0].DeletedTag.Tag.Id, 'BL-S-5')
})

test('Kobo discards a stale selection when a smart shelf changes during paging or an update', async (t) => {
  const { client, configure, prepare, scope, catalog, target } = setup(t)
  await configure(client, { revision: 0, collections: [], smartScopes: [2] })
  const read = catalog.page
  catalog.page = async (...args) => {
    const result = await read(...args)
    if (args[1].format) scope.revision++
    return result
  }
  await assert.rejects(prepare(client), { status: 409 })
  assert.equal(client.writes.length, 0)
  catalog.page = read
  const post = client.post
  client.post = async (...args) => {
    const result = await post.call(client, ...args)
    scope.revision++
    scope.rules = { shelf: 7 }
    return result
  }
  await assert.rejects(prepare(client), { status: 409 })
  assert.deepEqual(target, new Set([8, 10, 12]))
  client.post = post
  const tags = await prepare(client)
  assert.deepEqual(target, new Set([8, 9, 10]))
  assert.deepEqual(tags[0].ChangedTag.Tag.Items.map(item => item.RevisionId), ['9', '10'])
})

test('Kobo membership is retried in bounded batches after an interrupted response', async (t) => {
  const { client, configure, prepare, books, target } = setup(t)
  books.set(5, new Set(Array.from({ length: 125 }, (_, i) => i + 100)))
  await configure(client, { revision: 0, collections: [5], smartScopes: [] })
  client.fail = true
  await assert.rejects(prepare(client), /response lost/)
  client.fail = false
  await prepare(client)
  assert.equal(target.size, 126)
  assert.deepEqual(client.writes.map((row) => row.bookIds.length), [50, 50, 25])
  await configure(client, { revision: 1, collections: [], smartScopes: [] })
  await prepare(client)
  assert.deepEqual(target, new Set([8]))
})
