import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setup } from './silo-client.test-helper.mjs'
import { epub, password, managedEdition } from './standalone-fixture.mjs'

async function shelves(t) {
  const s = await setup(t)
  const { f, token } = s
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const a = 'ebook:' + await managedEdition(f.url(), token, 'Atlas.epub', epub)
  const b = 'ebook:' + await managedEdition(f.url(), token, 'Dunes.pdf', Buffer.from('%PDF-1.5\n%%EOF'))
  const c = 'ebook:' + await managedEdition(f.url(), token, 'Cove.epub', epub, next.id)
  const v2 = f.url().replace('/v1/', '/v2/')
  const send = (session, path, method = 'GET', body) => fetch(new URL(path, v2), {
    method, body: body && JSON.stringify(body), headers: {
      'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token, 'X-Profile-Id': session.user.id,
    },
  })
  const ok = async (...args) => {
    const response = await send(...args)
    await response.body?.cancel()
    assert.equal(response.status, 200, args[1])
  }
  const fails = async (...args) => {
    const response = await send(...args)
    await response.body?.cancel()
    assert.ok([400, 403, 404, 409].includes(response.status), args[1] + ' returned ' + response.status)
  }
  return { ...s, next, a, b, c, ok, fails }
}

const ids = page => page.items.map(row => row.media_item_id ?? row.content_id)

test('Silo manual collections keep ordered membership, contains flags and playlist-ordered catalog pages', async t => {
  const { f, token, session, get, ok, fails, a, b, c } = await shelves(t)
  const created = await get('collections', { body: { name: 'Coast', description: 'Shore reads' }, status: 201 })
  const id = created.id
  assert.match(id, /^\d+$/)
  assert.equal(created.name, 'Coast')
  assert.equal(created.description, 'Shore reads')
  assert.equal(created.collection_type, 'manual')
  assert.equal(created.is_shared, false)
  assert.ok((await f.api('collections', { token })).some(shelf => String(shelf.id) === id && shelf.name === 'Coast'))

  const put = (ref, position) => get('collections/' + id + '/items/' + ref, { method: 'PUT', body: { position }, status: 204 })
  await put(a, 0)
  await put(b, 0)
  await put(c, 99)
  const first = await get('collections/' + id + '/items?limit=2')
  assert.deepEqual(ids(first), [b, a])
  assert.ok(first.items.every(row => row.collection_id === id && row.title && row.added_at))
  assert.ok(first.page.has_more)
  const rest = await get('collections/' + id + '/items?limit=2&cursor=' + encodeURIComponent(first.page.next_cursor))
  assert.deepEqual(ids(rest), [c])
  assert.equal(rest.page.has_more, false)
  const positions = [...first.items, ...rest.items].map(row => row.position)
  assert.ok(positions[0] < positions[1] && positions[1] < positions[2])
  assert.equal((await get('collections/' + id)).item_count, 3)

  const order = 'collections/' + id + '/items/order'
  await ok(session, order, 'PUT', { ordered_ids: [c, b, a] })
  assert.deepEqual((await get(order)).ordered_ids, [c, b, a])
  await fails(session, order, 'PUT', { ordered_ids: [c, b] })
  await fails(session, order, 'PUT', { ordered_ids: [c, b, a, a] })
  assert.deepEqual((await get(order)).ordered_ids, [c, b, a])
  await get('collections/' + id + '/items/' + b, { method: 'DELETE', status: 204 })
  assert.deepEqual((await get(order)).ordered_ids, [c, a])

  const dawn = (await get('collections', { body: { name: 'Dawn' }, status: 201 })).id
  const flags = (await get('collections?contains_item=' + a)).items
  assert.equal(flags.find(row => row.id === id).contains, true)
  assert.equal(flags.find(row => row.id === dawn).contains, false)
  await ok(session, 'collections/order', 'PUT', { ordered_ids: [dawn, id] })
  assert.deepEqual((await get('collections/order')).ordered_ids, [dawn, id])
  assert.deepEqual((await get('collections')).items.map(row => row.id), [dawn, id])

  const playlist = 'collections/' + id + '/playlist'
  const { revision } = await f.api(playlist, { token })
  await f.api(playlist, { token, method: 'PUT', body: { action: 'repeat', revision, index: 1 } })
  const catalog = 'catalog?source=user_collection&collection_id=' + id + '&limit=1'
  const one = await get(catalog)
  assert.deepEqual(ids(one), [c])
  assert.ok(one.page.has_more)
  const two = await get(catalog + '&cursor=' + encodeURIComponent(one.page.next_cursor))
  assert.deepEqual(ids(two), [a])
  assert.equal(two.page.has_more, false)
  assert.equal(two.items[0].title, 'Coastal Almanac')
  const filtered = await get(catalog + '&library_id=ebooks-1')
  assert.deepEqual(ids(filtered), [a])
  assert.equal(filtered.page.has_more, false)

  await ok(session, 'collections/' + id, 'PATCH', { name: 'Bay', description: 'Calm water' })
  const renamed = await get('collections/' + id)
  assert.equal(renamed.name, 'Bay')
  assert.equal(renamed.description, 'Calm water')
  await get('collections/' + dawn, { method: 'DELETE', status: 204 })
  await get('collections/' + dawn, { status: 404 })
  assert.deepEqual((await get('collections')).items.map(row => row.id), [id])
})

test('Silo collections stay personal, expose admin-shared shelves read-only per library and honor library grants', async t => {
  const { f, token, session, get, login, ok, fails, next, a, b, c } = await shelves(t)
  const hidden = (await get('collections', { body: { name: 'Private' }, status: 201 })).id
  await get('collections', { body: { name: 'Harbor', is_shared: true }, status: 403 })
  const shared = await get('collections', { body: { name: 'Harbor' }, status: 201 })
  for (const ref of [c, a]) await get('collections/' + shared.id + '/items/' + ref, { method: 'PUT', body: { position: 0 }, status: 204 })
  await f.api('collections/' + shared.id, { token, method: 'PATCH', body: { public: true } })
  const own = (await get('collections')).items
  assert.deepEqual(new Set(own.map(row => row.id)), new Set([hidden, shared.id]))
  assert.equal(own.find(row => row.id === shared.id).is_shared, true)

  const reader = await login('reader')
  const read = (path, options) => get(path, { session: reader, ...options })
  assert.deepEqual((await read('collections')).items, [])
  await read('collections/' + hidden, { status: 404 })
  await read('collections/' + hidden + '/items', { status: 404 })
  await read('collections/' + hidden + '/items/order', { status: 404 })
  const library = (await read('library/ebooks-1/collections')).collections
  assert.deepEqual(library.map(row => row.id), ['ebooks-1-' + shared.id])
  assert.equal(library[0].title, 'Harbor')
  assert.equal(library[0].library_id, 'ebooks-1')
  const server = await read('collections/server')
  assert.equal(server.libraries.length, 1)
  assert.equal(server.libraries[0].collections[0].item_count, 1)
  assert.equal(server.libraries[0].collections[0].id, library[0].id)
  const page = await read('library/ebooks-1/collections/' + library[0].id + '/items')
  assert.deepEqual(ids(page), [a])
  await read('library/ebooks-1/collections/' + hidden + '/items', { status: 404 })
  await fails(reader, 'library/ebooks-' + next.id + '/collections')
  await fails(reader, 'collections/' + shared.id + '/items/' + b, 'PUT', { position: 0 })
  await fails(reader, 'collections/' + shared.id, 'PATCH', { name: 'Taken' })
  await fails(reader, 'collections/' + shared.id, 'DELETE')
  await fails(reader, 'collections/' + hidden + '/items/' + b, 'PUT', { position: 0 })
  await fails(reader, 'collections/order', 'PUT', { ordered_ids: [hidden, shared.id] })
  assert.equal((await get('collections/' + shared.id)).name, 'Harbor')
  assert.deepEqual((await get('collections/' + shared.id + '/items/order')).ordered_ids, [a, c])

  await fails(reader, 'collections', 'POST', { name: 'Loud', is_shared: true })
  const mine = (await read('collections', { body: { name: 'Mine' }, status: 201 })).id
  assert.equal((await read('collections/' + mine)).is_shared, false)
  await fails(reader, 'collections/' + mine, 'PATCH', { is_shared: true })
  assert.deepEqual((await read('library/ebooks-1/collections')).collections.map(row => row.id), ['ebooks-1-' + shared.id])
  await fails(reader, 'collections/' + mine + '/items/' + c, 'PUT', { position: 0 })
  await read('collections/' + mine + '/items/' + b, { method: 'PUT', body: { position: 0 }, status: 204 })
  assert.deepEqual(ids(await read('collections/' + mine + '/items')), [b])
  await fails(reader, 'catalog?source=user_collection&collection_id=' + mine + '&library_id=ebooks-' + next.id)
  assert.deepEqual((await read('collections?contains_item=' + b)).items.map(row => [row.id, row.contains]), [[mine, true]])
  await ok(reader, 'collections/' + mine + '/items/order', 'PUT', { ordered_ids: [b] })

  await get('collections/' + mine, { status: 404 })
  await fails(session, 'collections/' + mine, 'DELETE')
  await read('collections/' + mine, { method: 'DELETE', status: 204 })
  await read('collections/' + mine, { status: 404 })
})

test('Silo collection order survives restarts, filters formats and keeps native repeated entries', {
  skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0),
}, async t => {
  const { f, get, login, token, a, b } = await shelves(t)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=3', join(f.media, 'Signal.mp3')])
  await f.rescan(token)
  const audio = (await get('catalog?type=audiobook')).items[0].content_id
  const { id } = await get('collections', { body: { name: 'Weekend', include_in_server_collections: true }, status: 201 })
  const path = 'collections/' + id
  const playlist = path + '/playlist'
  const browse = 'catalog?source=user_collection&collection_id=' + id
  for (const ref of [a, audio, b]) await get(path + '/items/' + encodeURIComponent(ref),
    { method: 'PUT', body: { position: 99 }, status: 204 })
  const reader = await login('reader')
  assert.deepEqual((await get('library/ebooks-1/user-collections', { session: reader })).items, [])
  assert.deepEqual((await get('library/ebooks-1/collections', { session: reader })).collections, [])
  assert.equal((await get('library/ebooks-1/user-collections')).items[0].item_count, 2)
  assert.equal((await get('library/audiobooks-1/user-collections')).items[0].item_count, 1)
  const initial = await get(browse + '&limit=1')
  const revision = (await f.api(playlist, { token })).revision
  await f.api(playlist, { token, method: 'PUT', body: { action: 'repeat', revision, index: 1 } })
  await get(browse + '&cursor=' + initial.page.next_cursor, { status: 400 })
  await get(path + '/items/order', { method: 'PUT', body: { ordered_ids: [b, a, audio] } })
  assert.deepEqual(ids(await get(browse)), [b, a, audio])
  const native = await f.api(playlist, { token })
  assert.deepEqual(native.items.map(item => item.bookId), [b, a, audio, audio].map(ref => +ref.split(':')[1]))
  assert.deepEqual(ids(await get(browse + '&library_id=audiobooks-1')), [audio])
  assert.deepEqual(ids(await get(browse + '&library_id=ebooks-1')), [b, a])
  await f.stop()
  await f.start({ siloClients: true, folders: f.folders })
  const session = await login('owner')
  assert.deepEqual(ids(await get(path + '/items', { session })), [b, a, audio])
  await get(path, { session, method: 'PATCH', body: { include_in_server_collections: false } })
  assert.deepEqual((await get('library/ebooks-1/user-collections', { session })).items, [])
  assert.deepEqual(ids(await get(browse, { session })), [b, a, audio])
})

test('Silo cannot remove hidden members or delete a collection after losing a library grant', async t => {
  const { f, token, get, login, next, a, c } = await shelves(t)
  const owner = await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'member', password, email: 'member@example.invalid', libraryIds: [1, next.id],
  } })
  const account = 'enve/admin/accounts/' + owner.id
  const before = await login('member')
  const { id } = await get('collections', { session: before, body: { name: 'Weeknight' }, status: 201 })
  const path = 'collections/' + id
  for (const ref of [a, c]) await get(path + '/items/' + ref, { session: before, method: 'PUT', body: { position: 0 }, status: 204 })
  const limited = await f.api(account, { method: 'PATCH', token, body: { revision: owner.revision, libraryIds: [1] } })
  const session = await login('member')
  assert.deepEqual(ids(await get(path + '/items', { session })), [a])
  assert.equal((await get(path, { session })).item_count, 1)
  await get(path + '/items/order', { method: 'PUT', session, body: { ordered_ids: [a] }, status: 409 })
  await get(path + '/items/' + a, { method: 'DELETE', session, status: 409 })
  await get(path, { method: 'DELETE', session, status: 409 })
  await f.api(account, { method: 'PATCH', token, body: { revision: limited.revision, libraryIds: [1, next.id] } })
  assert.deepEqual(ids(await get(path + '/items', { session: await login('member') })), [c, a])
})

test('Silo exposes private native smart shelves as read-only, paged smart collections', async t => {
  const { f, token, session, get, login, ok, fails, a, b, c } = await shelves(t)
  const native = 'smart-scopes'
  const shelf = await f.api(native, { token, method: 'POST', body: { name: 'Epubs', rules: { format: 'EPUB' } } })
  const other = await f.api(native, { token, method: 'POST', body: { name: 'Papers', rules: { format: 'PDF' } } })
  const id = 'smart-' + shelf.id
  const second = 'smart-' + other.id
  const path = 'collections/' + id

  const manual = await get('collections', { body: { name: 'Manual' }, status: 201 })
  assert.deepEqual((await get('collections/order')).ordered_ids, [id, second, manual.id])
  const ordered_ids = [second, manual.id, id]
  await ok(session, 'collections/order', 'PUT', { ordered_ids })
  await fails(session, 'collections/order', 'PUT', { ordered_ids: [manual.id, second, second] })
  const listed = (await get('collections')).items
  assert.deepEqual(listed.map(row => row.id), ordered_ids)
  const entry = listed.find(row => row.id === id)
  assert.equal(entry.name, 'Epubs')
  assert.equal(entry.collection_type, 'smart')
  assert.equal(entry.is_shared, false)
  assert.ok(listed.some(row => row.id === second))
  assert.equal((await get(path)).item_count, 2)

  const first = await get(path + '/items?limit=1')
  assert.equal(first.items.length, 1)
  assert.ok(first.items.every(row => row.collection_id === id && row.title))
  assert.ok(first.page.has_more)
  const rest = await get(path + '/items?limit=1&cursor=' + encodeURIComponent(first.page.next_cursor))
  assert.equal(rest.page.has_more, false)
  assert.deepEqual(new Set([...ids(first), ...ids(rest)]), new Set([a, c]))

  const flags = (await get('collections?contains_item=' + a)).items
  assert.equal(flags.find(row => row.id === id).contains, true)
  assert.equal(flags.find(row => row.id === second).contains, false)
  assert.equal((await get('collections?contains_item=' + b)).items.find(row => row.id === second).contains, true)

  const catalog = 'catalog?source=user_collection&collection_id=' + id
  assert.deepEqual(new Set(ids(await get(catalog))), new Set([a, c]))
  assert.deepEqual(ids(await get(catalog + '&library_id=ebooks-1')), [a])
  const paged = await get(catalog + '&limit=1')
  assert.ok(paged.page.has_more)

  const reader = await login('reader')
  assert.ok(!(await get('collections', { session: reader })).items.some(row => String(row.id).startsWith('smart-')))
  await get(path, { session: reader, status: 404 })
  await get(path + '/items', { session: reader, status: 404 })
  await fails(reader, catalog)
  await get('collections?contains_item=' + a, { session: reader }).then(page =>
    assert.ok(page.items.every(row => !String(row.id).startsWith('smart-'))))

  await fails(session, path + '/items/' + b, 'PUT', { position: 0 })
  await fails(session, path + '/items/' + a, 'DELETE')
  await fails(session, path + '/items/order', 'PUT', { ordered_ids: [c, a] })
  await fails(session, path, 'PATCH', { name: 'Renamed' })
  await fails(session, path, 'DELETE')
  assert.equal((await get(path)).name, 'Epubs')
  assert.equal((await get(path)).item_count, 2)

  await f.api(native + '/' + shelf.id, { token, method: 'PATCH', body: { revision: shelf.revision, rules: { format: 'PDF' } } })
  await get(path + '/items?limit=1&cursor=' + encodeURIComponent(first.page.next_cursor), { status: 400 })
  await get(catalog + '&cursor=' + encodeURIComponent(paged.page.next_cursor), { status: 400 })
  assert.deepEqual(ids(await get(path + '/items')), [b])
  assert.equal((await get('collections?contains_item=' + a)).items.find(row => row.id === id).contains, false)

  await f.api(native + '/' + shelf.id, { token, method: 'DELETE', status: 204 })
  await get(path, { status: 404 })
  await get(path + '/items', { status: 404 })
  assert.ok(!(await get('collections')).items.some(row => row.id === id))
  await ok(session, 'collections/' + second)
})

test('Smart collection membership follows custom fields and current library access', async t => {
  const { f, token, get, login, next, a, c } = await shelves(t)
  const member = await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'member', password, email: 'member@example.invalid', libraryIds: [1, next.id],
  } })
  const auth = await f.login('member')
  const set = (ref, value, revision = 0) => f.api('books/' + ref.split(':')[1] + '/custom-fields', {
    token, method: 'PUT', body: { revision, fields: [{ name: 'Café', value }] },
  })
  const rules = { format: 'EPUB', customField: { name: 'CAFÉ', value: 'north', match: 'contains' } }
  const shelf = await f.api('smart-scopes', { token: auth, method: 'POST', body: { name: 'North', rules } })
  const path = 'collections/smart-' + shelf.id
  const catalog = 'catalog?source=user_collection&collection_id=smart-' + shelf.id
  const before = await login('member')
  assert.equal((await get(path, { session: before })).item_count, 0)
  await set(a, 'North Coast')
  await set(c, 'Northern')
  const page = await get(catalog + '&limit=1', { session: before })
  assert.equal(page.total, 2)
  await f.api('enve/admin/accounts/' + member.id, { method: 'PATCH', token,
    body: { revision: member.revision, libraryIds: [1] } })
  const session = await login('member')
  await get(catalog + '&cursor=' + page.page.next_cursor, { session, status: 400 })
  assert.deepEqual(ids(await get(catalog, { session })), [a])
  assert.equal((await get(path, { session })).item_count, 1)
  assert.deepEqual((await get(path + '/items/order', { session })).ordered_ids, [a])
  await set(a, 'South', 1)
  assert.deepEqual(ids(await get(path + '/items', { session })), [])
  assert.equal((await get(catalog, { session })).total, 0)
})

const title = (op, value) => ({ field: 'title', op, value })
const definition = (groups, extra) => ({
  library_ids: ['ebooks-1'], media_scope: 'ebook', match: 'all', groups, sort: { field: 'title', order: 'asc' }, ...extra,
})
const almanac = extra => definition([{ match: 'all', rules: [title('contains', 'Almanac')] }], extra)

function smartTools({ f, token, get }) {
  const preview = (query_definition, limit = 20, options) =>
    get('collections/preview', { body: { query_definition, limit }, ...options })
  const nativeId = id => id.replace(/^smart-/, '')
  const native = id => f.api('smart-scopes/' + nativeId(id), { token })
  const nativeMembers = async id => new Set((await f.api('smart-scopes/' + nativeId(id) + '/books/query',
    { token, method: 'POST', body: {} })).items.map(book => 'ebook:' + book.id))
  return { preview, native, nativeMembers }
}

test('Silo smart collections preview, create, edit and delete rule shelves shared with native smart scopes', async t => {
  const s = await shelves(t)
  const { f, token, session, get, ok, next, a, b, c } = s
  const { preview, native, nativeMembers } = smartTools(s)
  const own = await preview(almanac())
  assert.deepEqual(ids(own), [a])
  assert.equal(own.total, 1)
  assert.ok(own.items.every(row => row.title === 'Coastal Almanac'))

  const wide = almanac({ library_ids: ['ebooks-1', 'ebooks-' + next.id] })
  const across = await preview(wide)
  assert.deepEqual(new Set(ids(across)), new Set([a, c]))
  assert.equal(across.total, 2)

  const created = await get('collections', { status: 201, body: {
    name: 'Almanacs', description: 'Both shores', collection_type: 'smart', query_definition: wide,
  } })
  assert.match(created.id, /^smart-\d+$/)
  assert.equal(created.collection_type, 'smart')
  assert.equal(created.name, 'Almanacs')
  assert.equal(created.description, 'Both shores')
  const path = 'collections/' + created.id
  const fetched = await get(path)
  assert.deepEqual(fetched.query_definition, wide)
  assert.equal(fetched.item_count, 2)
  const listed = (await get('collections')).items.find(row => row.id === created.id)
  assert.equal(listed.collection_type, 'smart')
  assert.equal(listed.name, 'Almanacs')

  const shelf = await native(created.id)
  assert.equal(shelf.name, 'Almanacs')
  assert.deepEqual(shelf.rules.queryDefinition, wide)
  const members = new Set(ids(await get(path + '/items')))
  assert.deepEqual(members, new Set([a, c]))
  assert.deepEqual(await nativeMembers(created.id), members)

  const dunes = definition([{ match: 'all', rules: [title('contains', 'Dunes')] }])
  await ok(session, path, 'PATCH', { name: 'Dry reads', description: 'Sand', query_definition: dunes })
  const edited = await get(path)
  assert.equal(edited.name, 'Dry reads')
  assert.equal(edited.description, 'Sand')
  assert.deepEqual(edited.query_definition, dunes)
  assert.equal(edited.item_count, 1)
  assert.deepEqual(ids(await get(path + '/items')), [b])
  const renamed = await native(created.id)
  assert.equal(renamed.name, 'Dry reads')
  assert.deepEqual(renamed.rules.queryDefinition, dunes)
  assert.deepEqual(await nativeMembers(created.id), new Set([b]))

  await ok(session, path, 'PATCH', { name: 'Dunes' })
  assert.deepEqual((await get(path)).query_definition, dunes)
  assert.equal((await native(created.id)).name, 'Dunes')

  await get(path, { method: 'DELETE', status: 204 })
  await get(path, { status: 404 })
  await get(path + '/items', { status: 404 })
  await f.api('smart-scopes/' + created.id.slice('smart-'.length), { token, status: 404 })
  assert.ok(!(await get('collections')).items.some(row => row.id === created.id))
})

test('Silo smart query definitions sort by title, honor limits and combine groups with any and all', async t => {
  const s = await shelves(t)
  const { get, a, b } = s
  const { preview } = smartTools(s)
  const either = [{ match: 'any', rules: [title('contains', 'Almanac'), title('contains', 'Dunes')] }]
  const sorted = await preview(definition(either))
  assert.deepEqual(ids(sorted), [a, b])
  assert.equal(sorted.total, 2)
  const first = await preview(definition(either), 1)
  assert.deepEqual(ids(first), [a])
  assert.equal(first.total, 2)
  assert.deepEqual(ids(await preview(definition(either, { sort: { field: 'title', order: 'desc' } }))), [b, a])

  const split = [
    { match: 'all', rules: [title('contains', 'Almanac')] },
    { match: 'all', rules: [title('contains', 'Dunes')] },
  ]
  assert.deepEqual(ids(await preview(definition(split, { match: 'any' }))), [a, b])
  const none = await preview(definition(split, { match: 'all' }))
  assert.deepEqual(none.items, [])
  assert.equal(none.total, 0)
  assert.deepEqual(ids(await preview(definition([{ match: 'all',
    rules: [title('contains', 'Coastal'), title('contains', 'Almanac')] }]))), [a])
  assert.equal((await preview(definition([{ match: 'all',
    rules: [title('contains', 'Coastal'), title('contains', 'Dunes')] }]))).total, 0)
  assert.deepEqual(ids(await preview(definition([{ match: 'any',
    rules: [title('contains', 'Coastal'), title('contains', 'Nowhere')] }]))), [a])

  const query_definition = definition(either, { sort: { field: 'title', order: 'desc' } })
  const { id } = await get('collections', { status: 201,
    body: { name: 'Backwards', collection_type: 'smart', query_definition } })
  const path = 'collections/' + id
  const page = await get(path + '/items?limit=1')
  assert.deepEqual(ids(page), [b])
  assert.ok(page.page.has_more)
  const rest = await get(path + '/items?limit=1&cursor=' + encodeURIComponent(page.page.next_cursor))
  assert.deepEqual(ids(rest), [a])
  assert.equal(rest.page.has_more, false)
  assert.deepEqual((await get(path + '/items/order')).ordered_ids, [b, a])
  const limited = { ...query_definition, limit: 1 }
  assert.equal((await preview(limited)).total, 1)
  await get(path, { method: 'PATCH', body: { query_definition: limited, revision: 1 } })
  await get(path, { method: 'PATCH', body: { name: 'Old', revision: 1 }, status: 409 })
  assert.deepEqual(ids(await get('catalog?source=user_collection&collection_id=' + id)), [b])
  assert.deepEqual(await smartTools(s).nativeMembers(id), new Set([b]))
})

test('Silo smart collections update live and reject invalid rules and hidden libraries', async t => {
  const s = await shelves(t)
  const { f, token, session, get, login, ok, fails, next, a, b } = s
  const { preview, nativeMembers } = smartTools(s)
  const reader = await login('reader')
  const hidden = almanac({ library_ids: ['ebooks-' + next.id] })
  const mixed = almanac({ library_ids: ['ebooks-1', 'ebooks-' + next.id] })
  for (const query_definition of [hidden, mixed]) {
    await fails(reader, 'collections/preview', 'POST', { query_definition, limit: 20 })
    await fails(reader, 'collections', 'POST', { name: 'Peek', collection_type: 'smart', query_definition })
  }
  assert.deepEqual(ids(await preview(almanac(), 20, { session: reader })), [a])
  const mine = await get('collections', { session: reader, status: 201,
    body: { name: 'Mine', collection_type: 'smart', query_definition: almanac() } })
  const minePath = 'collections/' + mine.id
  await fails(reader, minePath, 'PATCH', { query_definition: mixed })
  assert.deepEqual((await get(minePath, { session: reader })).query_definition, almanac())

  const { id } = await get('collections', { status: 201,
    body: { name: 'Almanacs', collection_type: 'smart', query_definition: almanac() } })
  const path = 'collections/' + id
  assert.deepEqual(ids(await get(path + '/items')), [a])
  const d = 'ebook:' + await managedEdition(f.url(), token, 'City Almanac.pdf', Buffer.from('%PDF-1.5\n%city\n%%EOF'))
  const live = await preview(almanac())
  assert.equal(live.total, 2)
  assert.deepEqual(new Set(ids(live)), new Set([a, d]))
  assert.deepEqual(new Set(ids(await get(path + '/items'))), new Set([a, d]))
  assert.equal((await get(path)).item_count, 2)
  assert.deepEqual(await nativeMembers(id), new Set([a, d]))
  assert.deepEqual(new Set(ids(await get(minePath + '/items', { session: reader }))), new Set([a, d]))
  assert.equal((await get('collections?contains_item=' + d)).items.find(row => row.id === id).contains, true)
  assert.equal((await get('collections?contains_item=' + b)).items.find(row => row.id === id).contains, false)

  const rules = rules => definition([{ match: 'all', rules }])
  const invalid = [
    rules([{ field: 'nonsense', op: 'contains', value: 'Almanac' }]),
    rules([{ field: 'title', op: 'explodes', value: 'Almanac' }]),
    rules([{ field: 'title', op: 'contains' }]),
    { ...almanac(), groups: 'title' },
    definition([{ match: 'some', rules: [title('contains', 'Almanac')] }]),
    almanac({ match: 'some' }),
    almanac({ library_ids: 'ebooks-1' }),
    almanac({ library_ids: ['ebooks-999'] }),
    almanac({ media_scope: 'spaceship' }),
    almanac({ sort: { field: 'nonsense', order: 'asc' } }),
    almanac({ sort: { field: 'title', order: 'sideways' } }),
    'Almanac',
  ]
  for (const query_definition of invalid) {
    await fails(session, 'collections/preview', 'POST', { query_definition, limit: 20 })
    await fails(session, 'collections', 'POST', { name: 'Broken', collection_type: 'smart', query_definition })
    await fails(session, path, 'PATCH', { query_definition })
  }
  await fails(session, 'collections', 'POST', { name: 'Empty', collection_type: 'smart' })
  for (const limit of [0, 101]) await fails(session, 'collections/preview', 'POST', { query_definition: almanac(), limit })
  await fails(session, 'collections/preview', 'POST', { limit: 20 })
  await fails(reader, path, 'PATCH', { query_definition: almanac() })
  await ok(session, path)
  assert.deepEqual((await get(path)).query_definition, almanac())
  assert.deepEqual((await get('collections')).items.map(row => row.id), [id])
  assert.deepEqual((await get('collections', { session: reader })).items.map(row => row.id), [mine.id])
})

test('Native advanced shelves track private reading status after disabling compatibility routes', async t => {
  const { f, token, get, login, a } = await shelves(t)
  const query_definition = definition([{ match: 'all', rules: [{ field: 'watched', op: 'is', value: true }] }])
  const body = { name: 'Finished', collection_type: 'smart', query_definition }
  const saved = await get('collections', { status: 201, body })
  const reader = await login('reader')
  const theirs = await get('collections', { status: 201, body, session: reader })
  assert.equal(saved.item_count, 0)
  await f.api('books/' + a.split(':')[1] + '/status', { token, method: 'PATCH', status: 204, body: { status: 'read' } })
  assert.deepEqual(ids(await get('collections/' + saved.id + '/items')), [a])
  assert.deepEqual(ids(await get('collections/' + theirs.id + '/items', { session: reader })), [])
  await f.stop()
  await f.start({ folders: f.folders })
  const owner = await f.login('owner')
  const route = 'smart-scopes/' + saved.id.slice(6)
  const page = () => f.api(route + '/books/query', { token: owner, method: 'POST', body: { groupEditions: true } })
  assert.equal((await page()).total, 1)
  await f.api(route, { method: 'PATCH', token: owner, body: { revision: 1, rules: { queryDefinition: almanac() } } })
  assert.equal((await page()).total, 1)
  await f.api('books/' + a.split(':')[1] + '/status', { token: owner, method: 'PATCH', status: 204, body: { status: 'unread' } })
  assert.equal((await page()).total, 1)
})
