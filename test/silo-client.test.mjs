import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setup } from './silo-client.test-helper.mjs'
import { epub, password, managedEdition, coverImage } from './standalone-fixture.mjs'

test('Silo sessions rotate, stay isolated from native and ABS tokens and require the current profile', async t => {
  const { f, token, session, request, get } = await setup(t)
  assert.ok((await f.api('enve')).features.includes('silo-catalog-v2'))
  const body = { username: 'owner', password }
  await request('auth/login', { body, headers: { Origin: 'https://other.invalid' }, status: 403 })
  await request('auth/login', { body: { ...body, password: 'incorrect' }, status: 401 })
  const headers = { Authorization: 'Bearer ' + session.access_token }
  assert.equal((await request('profiles', { headers })).items[0].id, session.user.id)
  await request('user/libraries', { headers, status: 403 })
  await get('catalog', { headers: { 'X-Profile-Id': '2' }, status: 403 })
  await request('profiles?token=' + session.access_token, { status: 401 })
  await request('profiles', { headers: { Authorization: 'Bearer ' + token }, status: 401 })
  await f.api('auth/me', { token: session.access_token, status: 401 })
  await get('/api/me', { status: 401 })
  const abs = await request('/login', { body })
  await request('profiles', { headers: { Authorization: 'Bearer ' + abs.user.accessToken }, status: 401 })
  const refresh = { refresh_token: session.refresh_token }
  const renewed = await request('auth/refresh', { body: refresh })
  await request('auth/refresh', { body: refresh, status: 401 })
  await get('profiles', { status: 401 })
  await request('auth/logout', { session: renewed, method: 'POST' })
  await request('profiles', { session: renewed, status: 401 })
  await request('auth/refresh', { body: { refresh_token: renewed.refresh_token }, status: 401 })
  await f.stop()
  await f.start({})
  await request('auth/login', { body, status: 404 })
  assert.ok(!(await f.api('enve')).features.includes('silo-catalog-v2'))
})

test('Silo filters, signed-in paging and ebook ranges respect library and download grants', async t => {
  const { f, token, get, login } = await setup(t)
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1], permissions: { canDownload: false },
  } })
  const id = await managedEdition(f.url(), token, 'Harbor.epub', epub)
  const other = await managedEdition(f.url(), token, 'Dunes.pdf', Buffer.from('%PDF-1.5\n%%EOF'))
  const hidden = await managedEdition(f.url(), token, 'Hidden.epub', epub, next.id)
  const session = await login('reader')
  const read = (path, status = 200) => get(path, { session, status })
  assert.deepEqual((await read('user/libraries')).items.map(row => row.id), ['ebooks-1'])
  const path = 'catalog?library_id=ebooks-1&type=ebook&limit=1&sort=-added_at'
  const first = await read(path)
  assert.equal(first.total, 2)
  assert.ok(first.page.has_more)
  const cursor = first.page.next_cursor
  const second = await read(path + '&cursor=' + cursor)
  assert.equal(second.page.has_more, false)
  assert.deepEqual(new Set([...first.items, ...second.items].map(row => row.content_id)), new Set(['ebook:' + id, 'ebook:' + other]))
  await read(path + '&q=avery&cursor=' + cursor, 400)
  await read('catalog?library_id=ebooks-' + next.id, 404)
  await read('catalog/items/ebook:' + hidden, 404)
  await read('catalog/filters?library_id=ebooks-' + next.id, 404)
  assert.equal((await read('catalog?q=averY')).total, 1)
  assert.ok((await read('catalog/search/capabilities')).facet_value_search)
  assert.ok((await read('catalog/filters?library_id=ebooks-1')).authors.includes('Avery Lane'))
  assert.deepEqual((await read('catalog/filters/search?facet=author&q=lane')).values, [{ value: 'Avery Lane', count: 1 }])
  const body = { library_id: 'ebooks-1', sort: 'title', groups: [{ match: 'any', rules: [{ field: 'author', op: 'is', value: 'Avery Lane' }] }] }
  assert.equal((await get('catalog/query', { session, body })).items[0].content_id, 'ebook:' + id)
  const detail = await read('catalog/items/ebook%3A' + id)
  assert.equal(detail.ebook.authors[0].name, 'Avery Lane')
  const file = detail.versions[0].file_id
  const url = 'direct-download?file_id=' + file
  const inline = 'ebooks/ebook:' + id + '/files/' + file + '/read'
  await read(url, 403)
  await read(inline, 403)
  await get(inline.replace(':' + id, ':' + other), { status: 404 })
  await get(url + '0', { status: 404 })
  const head = await get(url, { method: 'HEAD', raw: true })
  assert.equal(Number(head.headers.get('content-length')), epub.length)
  const response = await get(url, { headers: { Range: 'bytes=7-', 'If-Range': head.headers.get('etag') }, raw: true, status: 206 })
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), epub.subarray(7))
  assert.deepEqual(Buffer.from(await (await get(inline, { raw: true })).arrayBuffer()), epub)
})

test('Silo returns multipart audiobook metadata, contributor groups and distinct track ranges', {
  skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0),
}, async t => {
  const { f, get, token, request, session } = await setup(t)
  const folder = join(f.media, 'Harbor')
  await mkdir(folder)
  for (const n of [1, 2]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=3:frequency=' + n * 300,
    '-metadata', 'album=Harbor', '-metadata', 'artist=Avery Lane', join(folder, n + '.mp3')])
  await f.rescan(token)
  const id = (await f.query(token)).items[0].id
  const revision = (await f.api('books/' + id, { token })).coverArt.revision
  const update = await fetch(f.url() + 'books/' + id + '/cover', { method: 'PUT',
    headers: { Authorization: 'Bearer ' + token, 'If-Match': '"' + revision + '"' }, body: coverImage('teal') })
  assert.equal(update.status, 200)
  const page = await get('catalog?library_id=audiobooks-1&type=audiobook')
  assert.equal(page.total, 1)
  const detail = await get('catalog/items/' + page.items[0].content_id)
  const poster = page.items[0].poster_url
  assert.equal((await request(poster, { raw: true })).headers.get('content-type'), 'image/jpeg')
  await request(poster + 'x', { status: 401 })
  await request(poster.replace('/poster?', '?'), { status: 401 })
  assert.equal(detail.versions.length, 2)
  assert.equal(detail.playback_variants[0].part_count, 2)
  assert.ok(detail.audiobook.total_duration_seconds >= 6)
  const groups = await get('catalog/audiobook-groups?library_id=audiobooks-1&group_by=author&sort=name')
  assert.equal(groups.items[0].name, 'Avery Lane')
  for (const [index, part] of detail.versions.entries()) {
    const response = await get('direct-download?file_id=' + part.file_id, { status: 206, raw: true, headers: { Range: 'bytes=100-999' } })
    const original = await readFile(join(folder, (index + 1) + '.mp3'))
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original.subarray(100, 1000))
  }
  const extra = await request('auth/login', { body: { username: 'owner', password } })
  const firstPage = await get('auth/sessions?limit=1')
  const nativeFirst = (await f.api('enve/player-sessions?itemsPerPage=1', { token })).sessions[0].id
  assert.equal(nativeFirst, firstPage.items[0].id)
  assert.equal(firstPage.current_session.current, true)
  assert.equal(firstPage.items[0].current, false)
  const renewed = await request('auth/refresh', { body: { refresh_token: session.refresh_token } })
  assert.equal((await f.api('enve/player-sessions?itemsPerPage=1', { token })).sessions[0].id, nativeFirst)
  const nextPage = 'auth/sessions?limit=1&cursor=' + firstPage.page.next_cursor
  await request(nextPage, { session: extra, status: 400 })
  const url = new URL(poster, f.url())
  assert.equal(url.searchParams.get('s'), firstPage.current_session.id)
  url.searchParams.set('until', String(Date.now() + 1e8))
  await request(url.pathname + url.search, { status: 401 })
  await f.stop()
  await f.start({ siloClients: true, folders: f.folders }, undefined, { coverEncoder: 'ffmpeg' })
  assert.equal((await request(nextPage, { session: renewed })).items[0].id, firstPage.current_session.id)
  assert.equal((await request(poster, { raw: true })).headers.get('content-type'), 'image/jpeg')
  await request('auth/logout', { session: renewed, method: 'POST' })
  await request(poster, { status: 401 })
})

test('Silo session capabilities and listing need no profile and page newest first with user-bound cursors', async t => {
  const { f, token, session, request, login } = await setup(t)
  const auth = s => ({ Authorization: 'Bearer ' + s.access_token })
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const iso = value => assert.equal(new Date(value).toISOString(), value)
  assert.deepEqual(await request('auth/sessions/capabilities', { headers: auth(session) }),
    { state: 'available', available: true, last_seen: true, admin_management: false })
  const device = { 'X-Silo-Device-Name': 'Kitchen iPad', 'X-Silo-Device-Id': 'device-1', 'X-Silo-Device-Platform': 'ios' }
  await login('owner')
  const named = await request('auth/login', { body: { username: 'owner', password }, headers: device })
  const all = await request('auth/sessions', { headers: auth(named) })
  assert.equal(all.items.length, 3)
  assert.equal(all.page.has_more, false)
  assert.deepEqual(all.current_session, all.items.find(row => row.current))
  assert.equal(all.items.filter(row => row.current).length, 1)
  const times = all.items.map(row => Date.parse(row.created_at))
  assert.deepEqual(times, [...times].sort((a, b) => b - a))
  for (const row of all.items) {
    assert.match(row.id, uuid)
    for (const key of ['created_at', 'expires_at']) iso(row[key])
    assert.equal(row.ip_address, '')
    assert.equal(typeof row.device_name, 'string')
  }
  const current = all.items.find(row => row.current)
  iso(current.last_seen_at)
  assert.equal(current.device_name, 'Kitchen iPad')
  assert.equal(current.device_id, 'device-1')
  assert.equal(current.device_platform, 'ios')
  const seen = []
  let cursor
  do {
    const page = await request('auth/sessions?limit=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { headers: auth(named) })
    assert.equal(page.items.length, 1)
    seen.push(page.items[0].id)
    cursor = page.page.has_more ? page.page.next_cursor : undefined
    if (page.page.has_more) assert.equal(typeof cursor, 'string')
  } while (cursor)
  assert.deepEqual(seen, all.items.map(row => row.id))
  for (const limit of [0, 201, 'x']) await request('auth/sessions?limit=' + limit, { headers: auth(named), status: 422 })
  assert.equal((await request('auth/sessions?limit=200', { headers: auth(named) })).items.length, 3)
  await request('auth/sessions?cursor=invalid', { headers: auth(named), status: 400 })
  await request('auth/sessions', { status: 401 })
  await request('auth/sessions', { headers: { Authorization: 'Bearer ' + token }, status: 401 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = await login('reader')
  const first = await request('auth/sessions?limit=1', { headers: auth(named) })
  await request('auth/sessions?limit=1&cursor=' + encodeURIComponent(first.page.next_cursor), { headers: auth(reader), status: 400 })
  const theirs = await request('auth/sessions', { headers: auth(reader) })
  assert.equal(theirs.items.length, 1)
  assert.ok(!all.items.some(row => row.id === theirs.items[0].id))
})

test('Silo session revocation is owner scoped, ends refresh and leaves native sign-in alone', async t => {
  const { f, token, session, request, login } = await setup(t)
  const auth = s => ({ Authorization: 'Bearer ' + s.access_token })
  const list = async s => request('auth/sessions', { headers: auth(s) })
  const other = await login('owner')
  const otherId = (await list(other)).current_session.id
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = await login('reader')
  const readerId = (await list(reader)).current_session.id
  await request('auth/sessions/' + readerId, { method: 'DELETE', headers: auth(session), status: 404 })
  await request('auth/sessions/' + otherId, { method: 'DELETE', headers: auth(reader), status: 404 })
  await request('auth/sessions/00000000-0000-4000-8000-000000000000', { method: 'DELETE', headers: auth(session), status: 404 })
  await request('auth/sessions/' + otherId, { method: 'DELETE', status: 401 })
  assert.equal((await list(reader)).items.length, 1)
  await request('auth/sessions/' + otherId, { method: 'DELETE', headers: auth(session), status: 204 })
  await request('auth/sessions/' + otherId, { method: 'DELETE', headers: auth(session), status: 404 })
  await request('auth/sessions', { headers: auth(other), status: 401 })
  await request('auth/refresh', { body: { refresh_token: other.refresh_token }, status: 401 })
  assert.ok(!(await list(session)).items.some(row => row.id === otherId))
  const renewed = await request('auth/refresh', { body: { refresh_token: session.refresh_token } })
  const after = await list(renewed)
  assert.equal(after.items.length, 1)
  assert.equal(after.items[0].current, true)
  assert.equal(after.current_session.id, after.items[0].id)
  await request('auth/sessions/' + after.current_session.id, { method: 'DELETE', headers: auth(renewed), status: 204 })
  await request('auth/sessions', { headers: auth(renewed), status: 401 })
  await request('auth/refresh', { body: { refresh_token: renewed.refresh_token }, status: 401 })
  await f.api('auth/me', { token })
  const native = await f.login('owner')
  await f.api('auth/me', { token: native })
  assert.equal((await list(reader)).items.length, 1)
})

test('Native player sessions list Silo and Audiobookshelf sessions by public id and revoke Silo sessions', async t => {
  const { f, token, session, request } = await setup(t)
  const auth = s => ({ Authorization: 'Bearer ' + s.access_token })
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const abs = await request('/login', { body: { username: 'owner', password } })
  const silo = (await request('auth/sessions', { headers: auth(session) })).current_session.id
  const rows = (await f.api('enve/player-sessions', { token })).sessions
  assert.deepEqual(new Set(rows.map(row => row.protocol)), new Set(['silo', 'audiobookshelf']))
  for (const row of rows) assert.match(row.id, uuid)
  assert.ok(rows.some(row => row.protocol === 'silo' && row.id === silo))
  const absHeaders = { Authorization: 'Bearer ' + abs.user.accessToken }
  const mine = await request('/api/me/sessions', { headers: absHeaders })
  assert.equal(mine.total, 1)
  assert.equal(mine.sessions[0].id, rows.find(row => row.protocol === 'audiobookshelf').id)
  await request('/api/me/sessions/' + silo, { headers: absHeaders, method: 'DELETE', status: 404 })
  await request('auth/sessions/' + mine.sessions[0].id, { headers: auth(session), method: 'DELETE', status: 404 })
  await f.api('enve/player-sessions/' + silo, { token, method: 'DELETE' })
  await request('auth/sessions', { headers: auth(session), status: 401 })
  await request('auth/refresh', { body: { refresh_token: session.refresh_token }, status: 401 })
  const remaining = (await f.api('enve/player-sessions', { token })).sessions
  assert.ok(!remaining.some(row => row.id === silo))
  assert.ok(remaining.some(row => row.protocol === 'audiobookshelf'))
  await f.api('auth/me', { token })
})

test('Silo discovery and session upgrades work without Audiobookshelf enabled', async t => {
  const { f, token, request, session } = await setup(t, true)
  const { routes } = await f.api('enve/endpoints')
  assert.ok(routes.GET.includes('enve/player-sessions'))
  assert.ok(routes.DELETE.includes('enve/player-sessions/{sessionId}'))
  const discovery = await request('auth/providers')
  assert.equal(discovery.password_login, true)
  assert.deepEqual(discovery.items.map(item => [item.id, item.mode, item.default]), [['local', 'credentials', true]])
  assert.equal((await request('auth/oauth/capabilities')).native, false)
  await request('auth/login', { body: { username: 'owner', password, provider: 'unknown' }, status: 400 })
  const named = await request('auth/login', { headers: { 'X-Silo-Device-Name': 'Living room' },
    body: { username: 'owner', password, provider: 'local' } })
  const before = (await request('auth/sessions', { session: named })).current_session
  const renewed = await request('auth/refresh', { body: { refresh_token: named.refresh_token } })
  assert.deepEqual((await request('auth/sessions', { session: renewed })).current_session, before)
  await f.stop()
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec('DROP INDEX silo_session_public_id; DROP INDEX silo_session_order')
    for (const column of ['publicId', 'createdAt', 'userAgent', 'deviceId', 'devicePlatform', 'lastSeenAt', 'linkKey'])
      db.exec('ALTER TABLE silo_sessions DROP COLUMN ' + column)
  } finally {
    db.close()
  }
  await f.start({ siloClients: true })
  const active = await request('auth/sessions', { session })
  assert.equal(active.items.length, 2)
  assert.equal(active.current_session.device_name, '')
  assert.equal((await f.api('auth/me', { token })).canManagePlayerSessions, true)
  const native = await f.api('enve/player-sessions', { token })
  assert.deepEqual(native.sessions.map(s => s.protocol), ['silo', 'silo'])
  await f.api('enve/player-sessions/' + active.current_session.id, { token, method: 'DELETE' })
  await request('auth/sessions', { session, status: 401 })
  assert.equal((await request('auth/sessions', { session: renewed })).items.length, 1)
})
