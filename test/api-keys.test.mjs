import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { rar } from './rar-fixture.mjs'
import { archiveReader } from '../lib/comic-archive.mjs'
import { apiKeys } from '../lib/api-keys.mjs'
import { digest } from '../lib/common.mjs'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'

const base = 'enve/api-keys'
const inspect = 'auth/api-key'
async function setup(t) {
  const env = await fixture(t)
  await env.start({ username: 'owner', password })
  const admin = await env.login('owner')
  const { id: second } = await env.api('enve/admin/libraries', { token: admin, method: 'POST', body: { name: 'Other' }, status: 201 })
  const create = (values = {}, token = admin, status = 201) => env.api(base, { token, method: 'POST', status,
    body: { label: 'Bookshelf', password, libraryId: 1, days: 30, download: false, ...values } })
  const change = (key, method, data, status = 200, token = admin) => env.api(base + '/' + key.id + (method === 'POST' ? '/rotate' : ''),
    { token, method, status, body: data && { revision: key.revision, ...data } })
  return { ...env, admin, second, create, change }
}

test('API keys scope every catalog view and withhold account, reader and write access even for an administrator', async t => {
  const { create, admin, second, api, query, url } = await setup(t)
  const id = await managedEdition(url(), admin, 'Sea.epub', epub)
  const outside = await managedEdition(url(), admin, 'Hills.epub', epub, second)
  for (const [book, tag] of [[id, 'Sea'], [outside, 'Hills']]) {
    await api('books/' + book + '/metadata', { token: admin, method: 'PATCH', body: { tags: [tag], seriesName: tag, seriesNumber: 1 } })
  }
  await api('books/' + id + '/personal-rating', { token: admin, method: 'PATCH', body: { rating: 3 }, status: 204 })
  assert.equal((await api('auth/me', { token: admin })).canCreateApiKeys, true)
  const { features } = await api('enve')
  assert.ok(features.includes('scoped-api-keys-v1'))
  const { token, key } = await create()
  assert.equal(key.lastUsed, null)
  assert.deepEqual(await api(inspect, { token }), { libraryId: 1, download: false, expires: key.expires })
  assert.deepEqual((await api('libraries', { token })).map(l => l.id), [1])
  const books = await query(token)
  assert.deepEqual(books.items.map(b => b.id), [id])
  for (const row of [books.items[0], await api('books/' + id, { token })]) {
    for (const field of ['rating', 'readStatus', 'metadataLocks', 'readingProgress', 'shelves', 'coverArt'])
      assert.equal(row[field], undefined)
  }
  assert.equal((await api('books/' + id, { token: admin })).rating, 3)
  assert.deepEqual((await api('books/search?q=Coast', { token })).map(b => b.id), [id])
  assert.equal((await api('search?q=Coast', { token })).books.total, 1)
  assert.deepEqual((await api('books/tags', { token })).items, [{ name: 'Sea', bookCount: 1 }])
  assert.deepEqual((await api('books/facets/series', { token })).items.map(b => b.name), ['Sea'])
  assert.deepEqual((await api('books/series', { token })).items.map(b => b.name), ['Sea'])
  assert.equal((await api('libraries/1/books', { token, method: 'POST', body: {} })).total, 1)
  await api('libraries/' + second + '/books', { token, method: 'POST', body: {}, status: 404 })
  await api('books/' + outside, { token, status: 404 })
  await api('books/' + outside + '/cover', { token, status: 404 })
  await api('books/tags?collection=1', { token, status: 403 })
  await api('books/query', { token, method: 'POST', body: { shelf: 1 }, status: 400 })
  for (const path of [base, 'auth/me', 'reading-progress', 'smart-scopes', 'collections', 'clubs', 'enve/admin/accounts',
    'enve/updates', 'books/' + id + '/bookmarks', 'books/files/' + id + '/download', 'books/' + id + '/files/' + id + '/epub']) {
    await api(path, { token, status: 403 })
  }
  for (const [method, path] of [['POST', base], ['PATCH', 'books/' + id + '/metadata'], ['POST', 'enve/uploads'],
    ['DELETE', base + '/' + key.id], ['POST', 'auth/logout'], ['PUT', 'reading-progress']])
    await api(path, { token, method, status: 403, body: {} })
  const session = await fetch(url() + 'auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password, clientKind: 'browser' }) })
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const headers = { Cookie: cookie, Authorization: 'Bearer ' + token }
  assert.equal((await fetch(url() + base, { headers })).status, 403)
  assert.equal((await fetch(url() + 'libraries', { headers: { ...headers, 'X-Enve-Account-Id': '99' } })).status, 401)
  assert.equal((await fetch(url() + 'libraries?key=' + token)).status, 401)
})

test('one-time credentials survive restart, support pause and rotation, and expire independently of sessions', async t => {
  const { create, change, login, api, admin, data, stop, start } = await setup(t)
  await create({ password: 'wrong' }, admin, 403)
  for (const fields of [{ label: '' }, { days: 0 }, { days: 366 }, { days: 1.5 }, { download: 'true' }, { owner: 2 }]) await create(fields, admin, 400)
  const { key, token } = await create({ download: true })
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  assert.equal(db.prepare('SELECT secret FROM local_api_keys').get().secret, digest(token))
  const post = (path, values, status) => api(path, { method: 'POST', body: values, status, token: admin })
  await post('auth/refresh', { refreshToken: token }, 401)
  await stop()
  await start()
  await api('libraries', { token })
  const view = await api(base, { token: admin })
  assert.ok(view.items[0].lastUsed >= key.created)
  assert.equal(view.items[0].secret, undefined)
  assert.ok(!JSON.stringify(view).includes(token))
  await post('enve/admin/accounts', { username: 'helper', password, email: 'helper@example.invalid',
    libraryIds: [1], permissions: { canCreateApiKeys: true } }, 201)
  const helper = await login('helper')
  assert.equal((await api(base, { token: helper })).items.length, 0)
  await change(key, 'PATCH', { paused: true }, 404, helper)
  await change(key, 'DELETE', undefined, 204, helper)
  const paused = await change(key, 'PATCH', { paused: true })
  await api('libraries', { token, status: 401 })
  await change(key, 'PATCH', { paused: false }, 409)
  await change(key, 'POST', { password, days: 7 }, 409)
  await change(paused, 'POST', { password: 'wrong', days: 7 }, 403)
  const rotated = await change(paused, 'POST', { password, days: 7 })
  assert.ok(rotated.key.paused && rotated.key.download && rotated.key.id === key.id)
  assert.notEqual(rotated.token, token)
  await api(inspect, { token: rotated.token, status: 401 })
  await change(rotated.key, 'PATCH', { paused: false })
  await api(inspect, { token, status: 401 })
  await api(inspect, { token: rotated.token })
  db.prepare('UPDATE local_api_keys SET expires=1 WHERE id=?').run(key.id)
  await api(inspect, { token: rotated.token, status: 401 })
  assert.equal((await api(base, { token: admin })).items.length, 0)
  const next = await create()
  await change(next.key, 'DELETE', undefined, 204)
  await api(inspect, { token: next.token, status: 401 })
})

test('removing a grant permanently revokes affected keys, including after permission restoration and password resets', async t => {
  const { create, api, admin, second, login, url } = await setup(t)
  let person = await api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1] } })
  const reader = await login('reader')
  const update = async fields => {
    person = await api('enve/admin/accounts/' + person.id, { method: 'PATCH', token: admin, body: { revision: person.revision, ...fields } })
  }
  await api(base, { token: reader, status: 403 })
  await create({}, reader, 403)
  await update({ permissions: { canCreateApiKeys: true } })
  await create({ libraryId: second }, reader, 403)
  await create({ download: true }, reader, 403)
  const browse = await create({}, reader)
  await update({ permissions: { canDownload: true } })
  const { token } = await create({ download: true }, reader)
  const id = await managedEdition(url(), admin, 'Sea.epub', epub)
  const other = await managedEdition(url(), admin, 'Other.epub', epub, second)
  const headers = { Authorization: 'Bearer ' + token, Range: 'bytes=0-7' }
  const result = await fetch(url() + 'books/files/' + id + '/download', { headers })
  assert.equal(result.status, 206)
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), epub.subarray(0, 8))
  assert.equal((await fetch(url() + 'books/' + id + '/files/' + id + '/content', { method: 'HEAD', headers })).status, 206)
  await api('books/files/' + other + '/download', { token, status: 404 })
  await update({ permissions: { canDownload: false } })
  await update({ permissions: { canDownload: true } })
  await api(inspect, { token, status: 401 })
  await api(inspect, { token: browse.token })
  await update({ libraryIds: [second] })
  await update({ libraryIds: [1] })
  await api(inspect, { token: browse.token, status: 401 })
  const again = await create({}, reader)
  await update({ permissions: { canCreateApiKeys: false } })
  await update({ permissions: { canCreateApiKeys: true } })
  await api(inspect, { token: again.token, status: 401 })
  const last = await create({}, reader)
  await api('enve/admin/accounts/' + person.id + '/password', { token: admin, method: 'POST', body: { password } })
  await api(inspect, { token: last.token, status: 401 })
})

test('audio assets require download access and playback state stays private', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async t => {
  const { create, api, admin, url } = await setup(t)
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1', '-f', 'mp3', 'pipe:1'])
  const id = await managedEdition(url(), admin, 'Tone.mp3', bytes)
  const route = 'audiobooks/' + id
  const { token } = await create()
  const media = await api(route + '/manifest', { token })
  const asset = route + '/assets/' + media.assets[0].assetId + '/content'
  await api(route + '/playback-state', { token, status: 403 })
  await api(asset, { token, status: 403 })
  const full = await create({ download: true })
  const stream = await fetch(url() + asset, { headers: { Authorization: 'Bearer ' + full.token } })
  assert.equal(stream.status, 200)
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()), bytes)
})

test('changing the local password revokes active and paused keys', async t => {
  const { create, change, admin, api } = await setup(t)
  const first = await create()
  const second = await create()
  await change(second.key, 'PATCH', { paused: true })
  await api('auth/password', { method: 'POST', token: admin, status: 204,
    body: { currentPassword: password, newPassword: password + '-updated' } })
  for (const { token } of [first, second]) await api(inspect, { token, status: 401 })
})

test('paused keys count toward the per-account limit and revocation frees a slot', async t => {
  const { admin, api, create, change } = await setup(t)
  const first = await create({ download: undefined })
  assert.equal(first.key.download, false)
  await change(first.key, 'PATCH', { paused: true })
  const { maxKeys } = await api(base, { token: admin })
  assert.equal(maxKeys, 16)
  for (let i = 1; i < maxKeys; i++) await create({ label: 'Client ' + i })
  await create({}, admin, 409)
  await change(first.key, 'DELETE', undefined, 204)
  await create()
  assert.equal((await api(base, { token: admin })).items.length, maxKeys)
})

test('session withdrawal during password confirmation prevents both creation and rotation', async t => {
  const { api, create, admin, data } = await setup(t)
  const first = await create()
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  t.after(() => db.close())
  const client = { user: (await api('auth/me', { token: admin })).id, username: 'owner' }
  let checked = false
  const manager = apiKeys(db, {
    get: () => ({ permissions: { canCreateApiKeys: true }, assignedLibraries: [{ id: 1 }] }),
    async authenticate() { checked = true },
  })
  const signedOut = () => {
    assert.equal(checked, true)
    throw new Error('Session ended')
  }
  const body = { password, days: 15 }
  await assert.rejects(manager.manage(client, 'POST', undefined, false,
    { ...body, libraryId: 1, label: 'Another' }, signedOut), /Session ended/)
  checked = false
  await assert.rejects(manager.manage(client, 'POST', first.key.id, true,
    { ...body, revision: first.key.revision }, signedOut), /Session ended/)
  assert.deepEqual((await api(base, { token: admin })).items, [first.key])
  await api(inspect, { token: first.token })
})

test('CBR credits and covers are searchable, while versioned pages require download access', { skip: !archiveReader }, async t => {
  const { url, admin, api, create, query, second } = await setup(t)
  const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const comic = number => rar([['1.gif', image], ['ComicInfo.xml',
    '<ComicInfo><Series>Harbor</Series><Number>' + number + '</Number><Penciller>Em Lee</Penciller></ComicInfo>']])
  const original = comic(1)
  const id = await managedEdition(url(), admin, 'Port.cbr', original)
  const outside = await managedEdition(url(), admin, 'Island.cbr', comic(2), second)
  const { token } = await create()
  const available = await query(token, { format: 'CBX', facets: { penciller: 'Em Lee' } })
  assert.equal(available.total, 1)
  const [file] = available.items[0].files
  assert.equal(file.format, 'cbr')
  assert.deepEqual((await api('books/facets/penciller', { token })).items, [{ name: 'Em Lee', bookCount: 1 }])
  const bytes = async (path, bearer) => {
    const response = await fetch(url() + path, { headers: { Authorization: 'Bearer ' + bearer } })
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer())
  }
  assert.deepEqual(await bytes('books/' + id + '/cover', token), image)
  const pages = 'books/' + id + '/files/' + file.id + '/pages'
  const first = pages + '/' + file.version + '/1'
  await api(pages, { token, status: 403 })
  await api(first, { token, status: 403 })
  const { token: reader } = await create({ download: true })
  const manifest = await api(pages, { token: reader })
  assert.equal(manifest.count, 1)
  assert.deepEqual(manifest.issues, { seriesName: 'Harbor', number: 1 })
  assert.deepEqual(await bytes(first, reader), image)
  assert.deepEqual(await bytes('books/files/' + file.id + '/download', reader), original)
  await api(pages + '/' + '0'.repeat(64) + '/1', { token: reader, status: 412 })
  await api('books/' + outside + '/files/' + outside + '/pages', { token: reader, status: 404 })
})
