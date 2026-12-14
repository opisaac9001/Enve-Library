import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { archive as comicZip } from './epub-fixture.mjs'
import { rar as comicRar } from './rar-fixture.mjs'
import { archiveReader } from '../lib/comic-archive.mjs'
import { epub, managedEdition, password } from './standalone-fixture.mjs'
import { audio, options, setup } from './abs-fixture.mjs'

test('Audiobookshelf routes are opt-in and client tokens cannot open the native API', async t => {
  const { f, call, token, access, refreshToken } = await setup(t)
  assert.equal((await call('/status')).source, 'Enve Library')
  await call('/login', { body: { username: 'owner', password: 'invalid' }, status: 401 })
  await call('/login', { headers: { Origin: 'https://other.invalid' }, body: options, status: 403 })
  await f.api('auth/me', { token: access, status: 401 })
  await call('/api/me', { access: token, status: 401 })
  await call('/api/me?token=' + access, { status: 401 })
  const id = await managedEdition(f.url(), token, 'Harbor.epub', epub)
  const url = '/api/items/' + id + '/ebook?token=' + access
  const headers = { 'x-refresh-token': refreshToken }
  const { user } = await call('/auth/refresh', { method: 'POST', headers })
  await call('/auth/refresh', { method: 'POST', headers, status: 401 })
  await call('/api/me', { access, status: 401 })
  assert.deepEqual(await call(url, { raw: true }), epub)
  await call('/logout', { method: 'POST', access: user.accessToken })
  await call(url, { status: 401 })
  await f.stop()
  await f.start({})
  await call('/status', { status: 404 })
  assert.ok(!(await f.api('enve')).features.includes('audiobookshelf-clients-v1'))
})

test('client searches, batches and ebook downloads honor account grants', async t => {
  const { f, call, login, token, access } = await setup(t)
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1], permissions: { canDownload: false },
  } })
  const id = await managedEdition(f.url(), token, 'Visible.epub', epub)
  const secret = await managedEdition(f.url(), token, 'Private.epub', epub, next.id)
  const reader = (await login('reader')).accessToken
  const get = (path, status = 200) => call('/api/' + path, { access: reader, status })
  assert.deepEqual((await get('libraries')).libraries.map(l => l.id), ['1'])
  await get('libraries/' + next.id + '/items', 404)
  const page = await get('libraries/1/items?filter=ebooks&limit=1')
  assert.equal(page.total, 1)
  assert.equal(page.results[0].id, String(id))
  assert.deepEqual((await get('libraries/1/items?limit=1&page=1')).results, [])
  assert.equal((await get('libraries/1/search?q=avery')).book.length, 1)
  await get('libraries/1/items?limit=201', 400)
  await get('items/' + id + '/download', 403)
  await get('items/' + secret, 404)
  await call('/api/items/batch/get', { access: reader, body: { libraryItemIds: [id, secret] }, status: 403 })
  assert.deepEqual(await call('/api/items/' + id + '/download', { access, raw: true }), epub)
  await call('/api/me/progress/' + id, { access, method: 'PATCH', body: { progress: 0.5 }, status: 422 })
})

test('multi-track direct play uses native positions, handles retries and declines stale sessions', audio, async t => {
  const { call, folder, play, state, access, login, item } = await setup(t, 2)
  const first = await play()
  const second = await play()
  const root = '/api/session/' + first.id
  const track = first.audioTracks[1]
  const bytes = await call(track.contentUrl, { access, status: 206, headers: { Range: 'bytes=5-105' }, raw: true })
  assert.deepEqual(bytes, (await readFile(join(folder, '2.mp3'))).subarray(5, 106))
  await call(item + '/download', { access, status: 409 })
  await call(root, { access: (await login()).accessToken, status: 404 })
  const body = { currentTime: track.startOffset + 1.125, duration: first.duration, timeListened: 1 }
  for (let i = 0; i < 2; i++) await call(root + '/sync', { access, body })
  assert.equal((await call(root, { access })).timeListening, 1)
  const saved = await state()
  assert.equal(saved.positionMs, 1125)
  assert.equal(saved.assetId, track.ino)
  assert.equal(saved.revision, 1)
  await call('/api/session/' + second.id + '/sync', { access, body, status: 409 })
  await call('/api/session/' + second.id + '/close', { access, method: 'POST' })
  await call(root + '/close', { access, body })
  await call(root, { access, status: 404 })
  assert.equal((await play()).currentTime, body.currentTime)
})

test('offline listening preserves newer playback and resets, and records elapsed time once', audio, async t => {
  const { f, id, call, play, state, access } = await setup(t, 1)
  const live = await play()
  const now = Date.now()
  const row = { id: 'offline-1', libraryItemId: String(id), startedAt: now - 10000, updatedAt: now - 1000,
    currentTime: 2.25, timeListening: 2, duration: live.duration }
  const send = () => call('/api/session/local', { access, body: row })
  assert.equal((await send()).progressSynced, true)
  assert.equal((await state()).globalPositionMs, 2250)
  const path = '/api/me/progress/' + id
  await call(path, { access, method: 'PATCH', body: { currentTime: 3.875 } })
  await call(path, { access, method: 'PATCH', body: { currentTime: 'bad', isFinished: false }, status: 400 })
  const batch = await call('/api/session/local-all', { access, body: { sessions: [row, { ...row, userId: 'another' }] } })
  assert.deepEqual(batch.results.map(r => [r.success, r.progressSynced]), [[true, false], [false, false]])
  assert.equal((await state()).globalPositionMs, 3875)
  await call(path, { access, method: 'DELETE' })
  assert.equal((await send()).progressSynced, false)
  assert.equal((await call(path, { access })).currentTime, 0)
  const db = new DatabaseSync(join(f.data, 'native.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT sum(seconds) n FROM activity').get().n, 2)
  } finally {
    db.close()
  }
})

test('Audiobookshelf bookmarks share native audio marks and survive restart', audio, async t => {
  const { f, id, call, access, token } = await setup(t, 1)
  const path = '/api/me/item/' + id + '/bookmark'
  const body = { time: 2.125, title: 'Harbor' }
  await call(path, { access, body })
  await call(path, { access, method: 'PATCH', body: { ...body, title: 'Gulls' } })
  const [mark] = await f.api('audiobooks/' + id + '/bookmarks', { token })
  assert.equal(mark.positionMs, 2125)
  assert.equal(mark.title, 'Gulls')
  await f.stop()
  await f.start({ absClients: true, folders: f.folders })
  assert.equal((await call('/api/me', { access })).bookmarks[0].title, 'Gulls')
  await call(path + '/2.125', { access, method: 'DELETE' })
  assert.deepEqual((await call('/api/me/bookmarks/' + id, { access })).bookmarks, [])
})

async function playlists(t) {
  const s = await setup(t, 1)
  const { f, token } = s
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const a = String(await managedEdition(f.url(), token, 'Atlas.epub', epub))
  const b = String(s.id)
  const c = String(await managedEdition(f.url(), token, 'Cove.epub', epub, next.id))
  async function collection(owner, name, books) {
    const { id } = await f.api('collections', { token: owner, method: 'POST', body: { name }, status: 201 })
    for (const book of books) await f.api('collections/' + id + '/books/' + book, { token: owner, method: 'PUT', body: {} })
    return id
  }
  const coast = await collection(token, 'Coast', [b, c, a])
  const path = 'collections/' + coast + '/playlist'
  const { revision } = await f.api(path, { token })
  await f.api(path, { token, method: 'PUT', body: { action: 'repeat', revision, index: 0 } })
  await collection(token, 'Harbor', [a])
  await collection(token, 'Shore', [c])
  await collection(token, 'Empty', [])
  await collection(await f.login('reader'), 'Mine', [b])
  const readerAccess = (await s.login('reader')).accessToken
  return { ...s, next, a, b, c, readerAccess }
}

const entries = playlist => playlist.items.map(item => {
  assert.equal(item.libraryItem.id, item.libraryItemId)
  assert.equal(item.libraryItem.libraryId, playlist.libraryId)
  return item.libraryItemId
})

test('Audiobookshelf playlists slice owned collections per library with repeated entries in order', async t => {
  const { call, access, next, a, b, c } = await playlists(t)
  async function library(id, total) {
    const results = []
    for (let page = 0; page <= total; page++) {
      const body = await call('/api/libraries/' + id + '/playlists?limit=1&page=' + page, { access })
      assert.equal(body.total, total)
      assert.equal(body.limit, 1)
      assert.equal(body.page, page)
      assert.equal(body.results.length, page < total ? 1 : 0)
      results.push(...body.results)
    }
    for (const playlist of results) assert.equal(playlist.libraryId, String(id))
    return results
  }
  const first = await library(1, 2)
  const second = await library(next.id, 2)
  const sorted = list => list.map(p => entries(p).join()).sort()
  assert.deepEqual(sorted(first), [a, [b, b, a].join()].sort())
  assert.deepEqual(sorted(second), [c, c])
  const { playlists: all } = await call('/api/playlists', { access })
  assert.equal(new Set(all.map(p => p.id)).size, 4)
  assert.deepEqual(sorted(all), sorted([...first, ...second]))
  for (const playlist of all) {
    const detail = await call('/api/playlists/' + playlist.id, { access })
    assert.equal(detail.id, playlist.id)
    assert.equal(detail.libraryId, playlist.libraryId)
    assert.deepEqual(entries(detail), entries(playlist))
  }
})

test('Audiobookshelf playlists stay private to their owner and honor library grants', async t => {
  const { call, access, readerAccess, next, b } = await playlists(t)
  const own = (await call('/api/playlists', { access })).playlists
  const reader = (path, status = 200) => call(path, { access: readerAccess, status })
  const { playlists: mine } = await reader('/api/playlists')
  assert.equal(mine.length, 1)
  assert.deepEqual(entries(mine[0]), [b])
  assert.ok(!own.some(p => p.id === mine[0].id))
  const page = await reader('/api/libraries/1/playlists?limit=10&page=0')
  assert.equal(page.total, 1)
  assert.deepEqual(page.results.map(p => p.id), [mine[0].id])
  for (const playlist of own) await reader('/api/playlists/' + playlist.id, 404)
  await reader('/api/libraries/' + next.id + '/playlists?limit=1&page=0', 404)
  await call('/api/playlists', { status: 401 })
  await call('/api/libraries/1/playlists?limit=1&page=0', { status: 401 })
  await call('/api/playlists/' + own[0].id, { status: 401 })
})

const refs = ids => ids.map(libraryItemId => ({ libraryItemId }))

function writes({ f, call, access, token }) {
  const send = (path, { body, method = 'POST', status = 200, as = access } = {}) =>
    call('/api/playlists' + path, { access: as, method, body, status })
  async function native(name) {
    const shelf = (await f.api('collections', { token })).find(c => c.name === name)
    if (!shelf) return
    return (await f.api('collections/' + shelf.id + '/playlist', { token })).items.map(item => String(item.bookId))
  }
  return { send, native }
}

test('Audiobookshelf playlist writes edit native collections with repeated entries and survive restart', async t => {
  const s = await playlists(t)
  const { f, call, login, a, b } = s
  const { send, native } = writes(s)

  const empty = await send('', { body: { name: 'Tide', libraryId: '1' } })
  assert.equal(empty.name, 'Tide')
  assert.equal(empty.libraryId, '1')
  assert.deepEqual(empty.items, [])
  assert.deepEqual(await native('Tide'), [])
  const tide = '/' + empty.id
  assert.deepEqual(entries(await send(tide + '/batch/add', { body: { items: refs([b]) } })), [b])
  const added = await send(tide + '/item', { body: { libraryItemId: a } })
  assert.equal(added.id, empty.id)
  assert.deepEqual(entries(added), [b, a])
  assert.deepEqual(await native('Tide'), [b, a])
  assert.ok((await call('/api/libraries/1/playlists?limit=10&page=0', { access: s.access })).results.some(p => p.id === empty.id))
  assert.deepEqual(entries(await send(tide + '/batch/remove', { body: { items: refs([a]) } })), [b])
  const drained = await send(tide + '/item/' + b, { method: 'DELETE' })
  assert.equal(drained.id, empty.id)
  assert.deepEqual(drained.items, [])
  await send(tide, { method: 'GET', status: 404 })
  assert.ok(!(await send('', { method: 'GET' })).playlists.some(p => p.id === empty.id))

  const created = await send('', { body: { name: 'Gulls', description: 'Shore birds', libraryId: '1', items: refs([b, a, b]) } })
  assert.deepEqual(entries(created), [b, a, b])
  assert.deepEqual(await native('Gulls'), [b, a, b])
  const gulls = '/' + created.id
  for (const order of [[a, b], [a, a, b], [b, a, b, b]]) {
    await send(gulls, { method: 'PATCH', body: { items: refs(order) }, status: 400 })
  }
  const renamed = await send(gulls, { method: 'PATCH', body: { name: 'Terns', items: [] } })
  assert.equal(renamed.id, created.id)
  assert.equal(renamed.name, 'Terns')
  assert.deepEqual(entries(renamed), [b, a, b])
  assert.equal(await native('Gulls'), undefined)
  assert.deepEqual(entries(await send(gulls, { method: 'PATCH', body: { items: refs([a, b, b]) } })), [a, b, b])
  assert.deepEqual(await native('Terns'), [a, b, b])
  assert.deepEqual(entries(await send(gulls, { method: 'PATCH', body: { items: refs([b, a, b]) } })), [b, a, b])
  assert.deepEqual(entries(await send(gulls + '/item/' + b, { method: 'DELETE' })), [a, b])
  assert.deepEqual(await native('Terns'), [a, b])

  await f.stop()
  await f.start({ absClients: true, folders: f.folders })
  const fresh = (await login()).accessToken
  const kept = await send(gulls, { method: 'GET', as: fresh })
  assert.equal(kept.name, 'Terns')
  assert.equal(kept.description, 'Shore birds')
  assert.ok(kept.lastUpdate > created.lastUpdate)
  assert.deepEqual(entries(kept), [a, b])
  await send(tide, { method: 'GET', as: fresh, status: 404 })
  await send(gulls, { method: 'DELETE', as: fresh })
  await send(gulls, { method: 'GET', as: fresh, status: 404 })
  assert.equal(await native('Terns'), undefined)
})

test('Audiobookshelf playlist writes stay private, reject foreign members atomically and protect cross-library collections', async t => {
  const s = await playlists(t)
  const { call, access, readerAccess, next, a, b, c } = s
  const { send, native } = writes(s)
  const ids = Object.fromEntries((await send('', { method: 'GET' })).playlists.map(p => [p.name + ':' + p.libraryId, p.id]))
  const harbor = '/' + ids['Harbor:1']
  const coast = '/' + ids['Coast:1']
  const coastNext = '/' + ids['Coast:' + next.id]

  await send('', { body: { name: 'Nobody', libraryId: '1' }, as: null, status: 401 })
  await send(harbor, { method: 'PATCH', body: { name: 'Nobody' }, as: null, status: 401 })
  await send(harbor + '/item/' + a, { method: 'DELETE', as: null, status: 401 })
  const reader = (path, options) => send(path, { ...options, as: readerAccess, status: 404 })
  await reader(harbor, { method: 'PATCH', body: { name: 'Taken' } })
  await reader(harbor, { method: 'DELETE' })
  await reader(harbor + '/item', { body: { libraryItemId: b } })
  await reader(harbor + '/batch/add', { body: { items: refs([b]) } })
  await reader(harbor + '/batch/remove', { body: { items: refs([a]) } })
  await reader(harbor + '/item/' + a, { method: 'DELETE' })
  await reader('', { body: { name: 'Hidden', libraryId: String(next.id) } })
  await send('', { as: readerAccess, body: { name: 'Hidden', libraryId: '1', items: refs([b, c]) }, status: 400 })
  const mine = (await send('', { method: 'GET', as: readerAccess })).playlists
  assert.equal(mine.length, 1)
  assert.deepEqual(entries(mine[0]), [b])

  await send('', { body: { libraryId: '1' }, status: 400 })
  await send('', { body: { name: 'Loose' }, status: 400 })
  await send('', { body: { name: 'Mixed', libraryId: '1', items: refs([a, c]) }, status: 400 })
  await send('', { body: { name: 'Mixed', libraryId: '1', items: refs([a, '999999']) }, status: 400 })
  assert.equal(await native('Mixed'), undefined)
  await send(harbor + '/batch/add', { body: { items: refs([b, c]) }, status: 400 })
  await send(harbor + '/item', { body: { libraryItemId: c }, status: 400 })
  assert.deepEqual(entries(await send(harbor, { method: 'GET' })), [a])
  assert.deepEqual(await native('Harbor'), [a])

  const missing = '/1-999999'
  await send(missing, { method: 'GET', status: 404 })
  await send(missing, { method: 'PATCH', body: { name: 'Ghost' }, status: 404 })
  await send(missing, { method: 'DELETE', status: 404 })
  await send(missing + '/item', { body: { libraryItemId: a }, status: 404 })
  await send(missing + '/batch/add', { body: { items: refs([a]) }, status: 404 })
  await send(harbor + '/item/' + b, { method: 'DELETE', status: 404 })

  const before = await native('Coast')
  await send(coast, { method: 'PATCH', body: { name: 'Bay' }, status: 409 })
  await send(coast, { method: 'DELETE', status: 409 })
  await send(coastNext, { method: 'DELETE', status: 409 })
  assert.deepEqual(await native('Coast'), before)
  assert.equal(await native('Bay'), undefined)

  await send(coast, { method: 'PATCH', body: { items: refs([a, b]) }, status: 400 })
  const reordered = await send(coast, { method: 'PATCH', body: { items: refs([a, b, b]) } })
  assert.deepEqual(entries(reordered), [a, b, b])
  assert.deepEqual(entries(await send(coastNext, { method: 'GET' })), [c])
  const after = await native('Coast')
  assert.deepEqual(after.filter(id => id !== c), [a, b, b])
  assert.deepEqual(after, [a, b, c, b])
  assert.deepEqual(entries((await call('/api/playlists', { access: readerAccess })).playlists[0]), [b])
})

test('playlist drafts close on native edits and copied slices keep only their own entries', async t => {
  const s = await playlists(t)
  const { f, token, a, b, readerAccess } = s
  const { send, native } = writes(s)
  const draft = await send('', { body: { name: 'Dawn', libraryId: '1' } })
  const path = 'collections/' + draft.id.split('-')[1] + '/books/' + b
  for (const method of ['PUT', 'DELETE']) await f.api(path, { token, method, body: {} })
  await send('/' + draft.id, { method: 'GET', status: 404 })
  const coast = (await send('', { method: 'GET' })).playlists.find(p => p.name === 'Coast' && p.libraryId === '1')
  const copy = '/collection/' + coast.id
  await send(copy, { as: readerAccess, status: 404 })
  const result = await send(copy)
  assert.notEqual(result.id, coast.id)
  assert.deepEqual(entries(result), [b, b, a])
  assert.deepEqual(await native(result.name), [b, b, a])
  const target = '/' + result.id
  await send(target + '/item', { body: { libraryItemId: b }, status: 400 })
  await send(target + '/item', { body: { libraryItemId: b, episodeId: '1' }, status: 400 })
  await send(target, { method: 'PATCH', body: { name: 'kobo' }, status: 400 })
  await send(target, { method: 'PATCH', body: { name: 'harbor' }, status: 400 })
  const managed = 'collections/' + result.id.split('-')[1]
  const { revision } = await f.api(managed + '/playlist', { token })
  await send(target, { method: 'PATCH', body: { description: 'Early morning' } })
  await f.api(managed + '/playlist', { token, method: 'PUT', status: 409, body: { revision, action: 'remove', index: 1 } })
  const title = 'a'.repeat(88)
  await f.api(managed, { token, method: 'PATCH', body: { name: title + '🌅', public: true } })
  const privateCopy = await send('/collection/' + result.id)
  assert.equal(privateCopy.name, title + ' (playlist)')
  assert.deepEqual(entries(privateCopy), [b, b, a])
  assert.equal((await f.api('collections/' + privateCopy.id.split('-')[1], { token })).public, false)
  await send(target, { method: 'DELETE', status: 409 })
  await send(target + '/item/' + a, { method: 'DELETE', status: 409 })
  assert.deepEqual(await native(title + '🌅'), [b, b, a])
})

test('yearly audiobook stats respect UTC boundaries, duplicate uploads, credits and private finishes', audio, async t => {
  const { f, id, token, access, call, login, play } = await setup(t, 2)
  const report = (year, reader = access) => call('/api/me/stats/year/' + year, { access: reader })
  await f.api('books/' + id + '/metadata', { token, method: 'PATCH', body: {
    title: 'Crossing', authors: ['Hana Marsh'], narrators: ['Fern Lane'], genres: ['Adventure', 'Audiobook'],
  } })
  const { duration } = await play()
  const enter = (key, date, seconds) => {
    const startedAt = Date.parse(date)
    const body = { id: key, libraryItemId: String(id), startedAt, updatedAt: startedAt + seconds * 1000,
      timeListening: seconds, startTime: 0.125, currentTime: 2.375, duration }
    return call('/api/session/local', { access, body })
  }
  await enter('earlier', '2022-12-31T23:59:56Z', 3)
  await enter('first', '2023-01-01T00:00:00Z', 2)
  await enter('first', '2023-01-01T00:00:00Z', 2)
  await enter('late', '2023-12-31T23:59:56Z', 3)
  const year = await report(2023)
  assert.equal(year.totalListeningSessions, 2)
  assert.equal(year.totalListeningTime, 5)
  assert.equal(year.totalBookListeningTime, 5)
  assert.equal(year.totalPodcastListeningTime, 0)
  assert.equal(year.numBooksListened, 1)
  assert.deepEqual(year.topAuthors, [{ name: 'Hana Marsh', time: 5 }])
  assert.deepEqual(year.topGenres, [{ genre: 'Adventure', time: 5 }])
  assert.deepEqual(year.mostListenedNarrator, { name: 'Fern Lane', time: 5 })
  assert.deepEqual(year.mostListenedMonth, { month: 11, time: 3 })
  assert.equal(year.numBooksFinished, 0)
  assert.deepEqual(year.booksWithCovers, [])
  assert.equal((await report(2022)).totalListeningTime, 3)
  await call('/api/me/progress/' + id, { access, method: 'PATCH', body: { isFinished: true } })
  const now = new Date().getUTCFullYear()
  const finished = await report(now)
  assert.equal(finished.numBooksFinished, 1)
  assert.equal(finished.longestAudiobookFinished.title, 'Crossing')
  assert.equal(finished.longestAudiobookFinished.duration, Math.round(duration))
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = (await login('reader')).accessToken
  assert.equal((await report(2023, reader)).totalListeningTime, 0)
  assert.equal((await report(now, reader)).numBooksFinished, 0)
  await call('/api/me/stats/year/1999', { access, status: 400 })
  await call('/api/me/stats/year/2023', { status: 401 })
})

test('player shelves expose only the current ebook percentage and preserve native Readium positions', async t => {
  const { f, call, token, access } = await setup(t)
  const id = await managedEdition(f.url(), token, 'Headland.epub', epub)
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.45 } }
  const editedAt = new Date(Date.now() - 5000).toISOString()
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt, percentage: 45, text: { locator } },
  ] } })
  const key = '/api/me/progress/' + id
  const position = await call(key, { access })
  assert.equal(position.ebookProgress, 0.45)
  assert.equal(position.ebookLocation, null)
  assert.equal(position.currentTime, 0)
  assert.deepEqual((await call('/api/me', { access })).mediaProgress, [position])
  const current = await call('/api/me/items-in-progress', { access })
  assert.equal(current.libraryItems[0].id, String(id))
  assert.equal(current.libraryItems[0].progressLastUpdate, Date.parse(editedAt))
  assert.deepEqual(current.libraryItems[0].userMediaProgress, position)
  const shelves = await call('/api/libraries/1/personalized', { access })
  assert.ok(shelves.some(s => s.id === 'continue-reading' && s.entities[0].id === String(id)))
  assert.ok(!shelves.some(s => s.id === 'continue-listening'))
  await call(key, { access, method: 'PATCH', body: { ebookProgress: 0.8 }, status: 422 })
  await call(key, { access, method: 'DELETE', status: 404 })
  assert.deepEqual((await f.api('reading-progress?bookId=' + id, { token })).items[0].text.locator, locator)
  await f.api('reading-progress/' + fileId, { token, method: 'DELETE', status: 204 })
  await call(key, { access, status: 404 })
  assert.deepEqual((await call('/api/me/items-in-progress', { access })).libraryItems, [])
})

test('ebook progress patches keep only the fraction, decline stale edits and stay private', async t => {
  const { f, call, login, token, access } = await setup(t)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const id = await managedEdition(f.url(), token, 'Tideline.epub', epub)
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const key = '/api/me/progress/' + id
  const patch = (body, status = 200, reader = access) => call(key, { access: reader, method: 'PATCH', body, status })
  for (const ebookProgress of [-0.1, 1.5, '0.5', null]) await patch({ ebookProgress }, 422)
  await call(key, { access, status: 404 })
  const edited = Date.now() - 5000
  const saved = await patch({ ebookProgress: 0.25, ebookLocation: 'epubcfi(/6/4!/4/2/1:0)', lastUpdate: edited })
  assert.equal(saved.ebookProgress, 0.25)
  assert.equal(saved.ebookLocation, null)
  assert.equal(saved.currentTime, 0)
  assert.equal(saved.lastUpdate, edited)
  assert.deepEqual(await call(key, { access }), saved)
  await patch({ ebookProgress: 0.1, lastUpdate: edited - 1000 }, 409)
  assert.deepEqual(await call(key, { access }), saved)
  const [native] = (await f.api('reading-progress?bookId=' + id, { token })).items
  assert.equal(native.percentage, 25)
  assert.equal(native.text.locator, undefined)
  assert.deepEqual(native.narration, {})
  const shelves = await call('/api/libraries/1/personalized', { access })
  assert.ok(shelves.some(s => s.id === 'continue-reading' && s.entities[0].id === String(id)))
  assert.ok(!shelves.some(s => s.id === 'continue-listening'))
  const reader = (await login('reader')).accessToken
  await call(key, { access: reader, status: 404 })
  assert.ok(!(await call('/api/libraries/1/personalized', { access: reader })).some(s => s.id === 'continue-reading'))
  assert.deepEqual((await call('/api/me/items-in-progress', { access: reader })).libraryItems, [])
  assert.equal((await patch({ ebookProgress: 0.75 }, 200, reader)).ebookProgress, 0.75)
  assert.deepEqual(await call(key, { access }), saved)
  await f.api('reading-progress/' + fileId, { token, method: 'DELETE', status: 204 })
  await patch({ ebookProgress: 0.5, lastUpdate: Date.now() - 60000 }, 409)
  await call(key, { access, status: 404 })
  assert.equal((await call(key, { access: reader })).ebookProgress, 0.75)
  const resumed = await patch({ ebookProgress: 0.5 })
  assert.equal(resumed.ebookProgress, 0.5)
  assert.ok(resumed.lastUpdate > edited)
  await patch({ ebookProgress: 0.6, lastUpdate: resumed.lastUpdate - 1 }, 409)
  assert.deepEqual(await call(key, { access }), resumed)
})


test('ebook patches preserve exact PDF pages and reject mixed listening data', async t => {
  const { f, call, token, access } = await setup(t)
  const id = await managedEdition(f.url(), token, 'Tideline.pdf', Buffer.from('%PDF-1.5\n%%EOF'))
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const patch = (body, status = 200) => call('/api/me/progress/' + id, { access, method: 'PATCH', body, status })
  await patch({ ebookProgress: 0.3, currentTime: 70 }, 422)
  const saved = await patch({ ebookProgress: 0.3, ebookLocation: '13', lastUpdate: Date.now() - 5000 })
  assert.equal(saved.ebookProgress, 0.3)
  assert.equal(saved.ebookLocation, null)
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt: new Date().toISOString(), percentage: 50, text: { page: 20 } },
  ] } })
  await patch({ ebookProgress: 1 }, 422)
  assert.equal((await f.api('reading-progress?bookId=' + id, { token })).items[0].text.page, 20)
})

test('progress batches finish and unfinish audiobooks and ebooks with partial success and native locators intact', audio, async t => {
  const { f, id, call, token, access } = await setup(t, 1)
  const audioId = String(id)
  const plain = String(await managedEdition(f.url(), token, 'Tideline.pdf', Buffer.from('%PDF-1.5\n%%EOF')))
  const exact = String(await managedEdition(f.url(), token, 'Headland.epub', epub))
  const fileId = (await f.api('books/' + exact, { token })).files[0].id
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.45 } }
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt: new Date(Date.now() - 5000).toISOString(), percentage: 45, text: { locator } },
  ] } })
  const edited = Date.now() - 5000
  const seeded = await call('/api/me/progress/' + plain, { access, method: 'PATCH', body: { ebookProgress: 0.25, lastUpdate: edited } })
  const batch = (body, status = 200) => call('/api/me/progress/batch/update', { access, method: 'PATCH', body, status })
  const outcome = ({ results }) => results.map(r => [String(r.libraryItemId), r.success, r.success ? undefined : r.status])
  const get = item => call('/api/me/progress/' + item, { access })
  const nativeLocator = async () => (await f.api('reading-progress?bookId=' + exact, { token })).items[0].text.locator

  assert.deepEqual(outcome(await batch([
    { libraryItemId: audioId, isFinished: true },
    { libraryItemId: exact, isFinished: true },
    { libraryItemId: plain, ebookProgress: 1.5 },
    { libraryItemId: plain, ebookProgress: 0.1, lastUpdate: edited - 1000 },
  ])), [[audioId, true, undefined], [exact, true, undefined], [plain, false, 422], [plain, false, 409]])
  assert.equal((await get(audioId)).isFinished, true)
  assert.equal((await f.api('books/' + id, { token })).readStatus.status, 'read')
  assert.equal((await get(exact)).isFinished, true)
  assert.deepEqual(await get(plain), seeded)
  assert.deepEqual(await nativeLocator(), locator)

  assert.deepEqual(outcome(await batch([
    { libraryItemId: audioId, isFinished: false },
    { libraryItemId: exact, isFinished: false },
  ])), [[audioId, true, undefined], [exact, true, undefined]])
  const audioProgress = await get(audioId)
  assert.equal(audioProgress.isFinished, false)
  assert.equal(audioProgress.currentTime, 0)
  assert.equal((await f.api('books/' + id, { token })).readStatus.status, 'unread')
  assert.equal((await get(exact)).isFinished, false)
  assert.deepEqual(await nativeLocator(), locator)
  assert.deepEqual(await get(plain), seeded)
})

test('progress batches reject malformed and oversized requests and stay private to each account', async t => {
  const { f, call, login, token, access } = await setup(t)
  const next = await f.api('enve/admin/libraries', { token, method: 'POST', body: { name: 'Private' }, status: 201 })
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const id = String(await managedEdition(f.url(), token, 'Tideline.epub', epub))
  const secret = String(await managedEdition(f.url(), token, 'Private.epub', epub, next.id))
  const path = '/api/me/progress/batch/update'
  const batch = (body, status = 200, reader = access) => call(path, { access: reader, method: 'PATCH', body, status })
  await batch({ libraryItemId: id, isFinished: true }, 400)
  await batch({ items: [{ libraryItemId: id, isFinished: true }] }, 400)
  await batch([], 400)
  await batch(Array.from({ length: 201 }, () => ({ libraryItemId: id, isFinished: true })), 413)
  await call(path, { method: 'PATCH', body: [{ libraryItemId: id, isFinished: true }], status: 401 })
  await call('/api/me/progress/' + id, { access, status: 404 })

  const reader = (await login('reader')).accessToken
  await call('/api/me/progress/' + id, { access: reader, method: 'PATCH', body: { ebookProgress: 0.5 } })
  const { results } = await batch([
    { libraryItemId: id, isFinished: true },
    { libraryItemId: secret, isFinished: true },
  ], 200, reader)
  assert.deepEqual(results.map(r => [String(r.libraryItemId), r.success, r.success ? undefined : r.status]),
    [[id, true, undefined], [secret, false, 404]])
  assert.equal((await call('/api/me/progress/' + id, { access: reader })).isFinished, true)
  await call('/api/me/progress/' + id, { access, status: 404 })
  await call('/api/me/progress/' + secret, { access, status: 404 })
  assert.ok(!(await call('/api/me/progress', { access })).mediaProgress.some(entry => entry.libraryItemId === id))
})

test('ebook finish toggles set native read status without inventing a position', async t => {
  const { f, call, login, token, access } = await setup(t)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const id = await managedEdition(f.url(), token, 'Driftwood.epub', epub)
  const key = '/api/me/progress/' + id
  const patch = (body, status = 200, as = access) => call(key, { access: as, method: 'PATCH', body, status })
  const mine = entries => entries.filter(entry => entry.id === String(id))
  const listed = async (as = access) => mine((await call('/api/me', { access: as })).mediaProgress)
  const positions = async (as = token) => (await f.api('reading-progress?bookId=' + id, { token: as })).items
  await f.api('books/' + id + '/personal-rating', { token, method: 'PATCH', body: { rating: 4 }, status: 204 })
  await call(key, { access, status: 404 })

  const finishedAt = Date.now() - 5000
  const finished = await patch({ isFinished: true, lastUpdate: finishedAt })
  assert.equal(finished.id, String(id))
  assert.equal(finished.isFinished, true)
  assert.equal(finished.ebookProgress, 0)
  assert.equal(finished.ebookLocation, null)
  assert.equal(finished.currentTime, 0)
  assert.equal(finished.lastUpdate, finishedAt)
  assert.equal(finished.finishedAt, finishedAt)
  assert.deepEqual(await call(key, { access }), finished)
  assert.deepEqual(await listed(), [finished])
  assert.deepEqual(mine((await call('/api/me/progress', { access })).mediaProgress), [finished])
  assert.deepEqual((await call('/api/me/items-in-progress', { access })).libraryItems, [])
  assert.deepEqual((await positions())[0].text, {})
  let book = await f.api('books/' + id, { token })
  assert.equal(book.readStatus.status, 'read')
  assert.equal(book.readStatus.updatedAt, new Date(finishedAt).toISOString())
  assert.equal(book.rating, 4)

  await patch({ isFinished: false, lastUpdate: finishedAt - 1000 }, 409)
  assert.deepEqual(await call(key, { access }), finished)
  assert.equal((await f.api('books/' + id, { token })).readStatus.status, 'read')

  const reader = (await login('reader')).accessToken
  await call(key, { access: reader, status: 404 })
  assert.deepEqual(await listed(reader), [])

  await f.stop()
  await f.start({ ...options, folders: f.folders })
  const owner = (await login()).accessToken
  const nativeToken = await f.login('owner')
  assert.deepEqual(await call(key, { access: owner }), finished)
  assert.deepEqual(await listed(owner), [finished])

  const reopened = await patch({ isFinished: false }, 200, owner)
  assert.equal(reopened.isFinished, false)
  await call(key, { access: owner, status: 404 })
  assert.deepEqual(await listed(owner), [])
  assert.deepEqual((await positions(nativeToken))[0].text, {})
  book = await f.api('books/' + id, { token: nativeToken })
  assert.equal(book.readStatus.status, 'unread')
  assert.equal(book.rating, 4)

  await f.api('books/' + id + '/status', { token: nativeToken, method: 'PATCH', body: { status: 'reading' }, status: 204 })
  await patch({ isFinished: true, lastUpdate: finishedAt }, 409, owner)
  book = await f.api('books/' + id, { token: nativeToken })
  assert.equal(book.readStatus.status, 'reading')
  assert.equal(book.rating, 4)
  assert.deepEqual((await positions(nativeToken))[0].text, {})
})

test('ebook finish toggles keep exact Readium positions and return partial books to reading', async t => {
  const { f, call, token, access } = await setup(t)
  const id = await managedEdition(f.url(), token, 'Headland.epub', epub)
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.45 } }
  await f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt: new Date(Date.now() - 10000).toISOString(), percentage: 45, text: { locator } },
  ] } })
  await f.api('books/' + id + '/personal-rating', { token, method: 'PATCH', body: { rating: 3.5 }, status: 204 })
  const key = '/api/me/progress/' + id
  const patch = (body, status = 200) => call(key, { access, method: 'PATCH', body, status })
  const positions = async () => (await f.api('reading-progress?bookId=' + id, { token })).items
  const status = async () => (await f.api('books/' + id, { token })).readStatus.status
  const current = async () => (await call('/api/me/items-in-progress', { access })).libraryItems.map(item => item.id)
  const before = await positions()
  assert.deepEqual(before[0].text.locator, locator)

  const finished = await patch({ isFinished: true })
  assert.equal(finished.isFinished, true)
  assert.equal(finished.ebookProgress, 0.45)
  assert.equal(finished.ebookLocation, null)
  assert.equal(finished.currentTime, 0)
  assert.deepEqual(await call(key, { access }), finished)
  assert.deepEqual((await call('/api/me', { access })).mediaProgress.filter(entry => entry.id === String(id)), [finished])
  assert.deepEqual(await positions(), before)
  assert.equal(await status(), 'read')
  assert.deepEqual(await current(), [])

  const reading = await patch({ isFinished: false })
  assert.equal(reading.isFinished, false)
  assert.equal(reading.ebookProgress, 0.45)
  assert.equal(reading.finishedAt, null)
  assert.deepEqual(await call(key, { access }), reading)
  assert.deepEqual(await positions(), before)
  assert.equal(await status(), 'reading')
  assert.deepEqual(await current(), [String(id)])

  await patch({ isFinished: true, lastUpdate: Date.now() - 60000 }, 409)
  assert.deepEqual(await call(key, { access }), reading)
  assert.equal(await status(), 'reading')
  assert.deepEqual(await positions(), before)
  assert.equal((await f.api('books/' + id, { token })).rating, 3.5)
})

test('batch rows preserve order across invalid ids, unsupported episodes, stale edits and fresh progress', async t => {
  const { f, call, token, access } = await setup(t)
  assert.ok((await f.api('enve', { token })).features.includes('audiobookshelf-batch-progress-v1'))
  const id = await managedEdition(f.url(), token, 'Estuary.epub', epub)
  const item = String(id)
  const patch = body => call('/api/me/progress/batch/update', { access, method: 'PATCH', body })
  const now = Date.now() - 5000
  const { results } = await patch([
    null,
    { libraryItemId: '1e0', isFinished: true },
    { libraryItemId: id, episodeId: 'fiction', isFinished: true },
    { libraryItemId: item, ebookProgress: 1, lastUpdate: now },
    { libraryItemId: id, isFinished: false, lastUpdate: now - 1 },
    { libraryItemId: id, isFinished: false, lastUpdate: now + 1 },
  ])
  assert.deepEqual(results.map(row => row.success || row.status), [400, 400, 422, true, 409, true])
  const progress = await call('/api/me/progress/' + id, { access })
  assert.equal(progress.isFinished, false)
  assert.equal(progress.ebookProgress, 1)
  assert.equal(progress.lastUpdate, now + 1)
  assert.equal(progress.finishedAt, null)
  const shelf = await call('/api/libraries/1/personalized', { access })
  assert.ok(!shelf.some(row => row.id === 'read-again'))
  const stale = await patch([{ libraryItemId: id, ebookProgress: 0.8, lastUpdate: now + 1 }])
  assert.equal(stale.results[0].status, 409)
  const again = await patch([{ libraryItemId: item, ebookProgress: 0.2, lastUpdate: now + 2 }])
  assert.equal(again.results[0].success, true)
  assert.equal((await call('/api/me/progress/' + id, { access })).ebookProgress, 0.2)
})

const comicPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN14AAAAASUVORK5CYII=', 'base64')
const comicGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const comicInfo = '<ComicInfo><Title>Lantern Run</Title><Writer>Mara Quill</Writer></ComicInfo>'
const comicEntries = [['1.png', comicPng], ['2.gif', comicGif], ['3.png', comicPng], ['4.gif', comicGif], ['ComicInfo.xml', comicInfo]]

async function comicClient(t, name, bytes, format) {
  const s = await setup(t)
  const { f, call, token, access } = s
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1], permissions: { canDownload: false },
  } })
  const id = String(await managedEdition(f.url(), token, name, bytes))
  const text = String(await managedEdition(f.url(), token, 'Headland.epub', epub))
  const [file] = (await f.api('books/' + id, { token })).files
  assert.equal(file.format, format)
  const item = await call('/api/items/' + id, { access })
  assert.equal(item.id, id)
  assert.equal(item.libraryId, '1')
  assert.equal(item.media.ebookFormat, format)
  assert.equal(item.media.ebookFile.ebookFormat, format)
  assert.equal(item.media.ebookFile.ino, String(file.id))
  assert.equal(item.media.ebookFile.metadata.ext, '.' + format)
  assert.equal(item.media.ebookFile.metadata.size, bytes.length)
  assert.deepEqual(item.media.audioFiles, [])
  assert.deepEqual(item.libraryFiles.map(entry => [entry.ino, entry.fileType]), [[String(file.id), 'ebook']])
  assert.equal(item.media.metadata.title, 'Lantern Run')
  assert.equal(item.media.metadata.authorName, 'Mara Quill')
  const page = await call('/api/libraries/1/items?filter=ebooks&limit=10&page=0', { access })
  assert.equal(page.total, 2)
  assert.deepEqual(page.results.map(r => r.id).sort(), [id, text].sort())
  assert.equal(page.results.find(r => r.id === id).media.ebookFormat, format)
  assert.deepEqual(await call('/api/items/' + id + '/ebook', { access, raw: true }), bytes)
  assert.deepEqual(await call('/api/items/' + id + '/ebook/' + file.id, { access, raw: true }), bytes)
  assert.deepEqual(await call('/api/items/' + id + '/ebook?token=' + access, { raw: true }), bytes)
  await call('/api/items/' + id + '/ebook/' + (file.id + 1000), { access, status: 404 })
  const reader = (await s.login('reader')).accessToken
  assert.equal((await call('/api/items/' + id, { access: reader })).media.ebookFormat, format)
  await call('/api/items/' + id + '/ebook', { access: reader, status: 403 })
  await call('/api/items/' + id + '/ebook', { status: 401 })
  return { ...s, id, text, file, reader }
}

async function exactComicPage({ f, call, token, access, id, file, reader }) {
  const key = '/api/me/progress/' + id
  const patch = (body, status = 200, as = access) => call(key, { access: as, method: 'PATCH', body, status })
  await call(key, { access, status: 404 })
  const saved = await patch({ ebookLocation: 2, ebookProgress: 0.25 })
  assert.equal(saved.ebookLocation, '2')
  assert.equal(saved.ebookProgress, 0.25)
  assert.equal(saved.currentTime, 0)
  assert.equal(saved.isFinished, false)
  const current = await call(key, { access })
  assert.equal(current.ebookLocation, '2')
  assert.equal(current.ebookProgress, 0.25)
  assert.deepEqual(current, saved)
  const [native] = (await f.api('reading-progress?fileId=' + file.id, { token })).items
  assert.equal(native.text.page, 2)
  assert.equal(native.percentage, 25)
  await patch({ ebookLocation: 5, ebookProgress: 0.5 }, 422)
  await patch({ ebookLocation: 2, ebookProgress: 0.25, currentTime: 70 }, 422)
  assert.deepEqual(await call(key, { access }), saved)
  assert.equal((await f.api('reading-progress?fileId=' + file.id, { token })).items[0].text.page, 2)
  await call(key, { access: reader, status: 404 })
  await patch({ ebookLocation: '3', ebookProgress: 0.25 }, 422)
  await patch({ ebookProgress: 0.5 }, 422)
  await patch({ ebookLocation: '3', ebookProgress: 0.5, lastUpdate: saved.lastUpdate - 1 }, 409)
  const next = await patch({ ebookLocation: '3', ebookProgress: 0.5 })
  assert.equal(next.ebookLocation, '3')
  assert.equal((await f.api('reading-progress?fileId=' + file.id, { token })).items[0].text.page, 3)
  return next
}

test('CBZ comics join the ebook catalog with original downloads, exact pages, authors and playlists', async t => {
  const bytes = comicZip(comicEntries)
  const s = await comicClient(t, 'Lantern.cbz', bytes, 'cbz')
  const { call, access, reader, id, text } = s
  await exactComicPage(s)

  const { authors } = await call('/api/libraries/1/authors', { access })
  const mara = authors.find(author => author.name === 'Mara Quill')
  assert.ok(mara)
  const detail = await call('/api/authors/' + mara.id + '?include=items', { access })
  assert.deepEqual(detail.libraryItems.map(entry => entry.id), [id])
  assert.equal(detail.libraryItems[0].media.ebookFormat, 'cbz')
  assert.deepEqual((await call('/api/authors/' + mara.id + '?include=items', { access: reader })).libraryItems.map(entry => entry.id), [id])

  const created = await call('/api/playlists', { access, body: { name: 'Night shift', libraryId: '1', items: refs([id, text, id]) } })
  assert.deepEqual(entries(created), [id, text, id])
  const comicEntry = created.items.find(entry => entry.libraryItemId === id)
  assert.equal(comicEntry.libraryItem.media.ebookFormat, 'cbz')
  assert.deepEqual(entries(await call('/api/playlists/' + created.id, { access })), [id, text, id])
  await call('/api/playlists/' + created.id, { access: reader, status: 404 })
})

test('CBR comics stream original bytes and keep exact pages through restart', { skip: !archiveReader }, async t => {
  const bytes = comicRar(comicEntries)
  const s = await comicClient(t, 'Lantern.cbr', bytes, 'cbr')
  const { f, call, access, token, id, file } = s
  const saved = await exactComicPage(s)
  const { authors } = await call('/api/libraries/1/authors', { access })
  const mara = authors.find(author => author.name === 'Mara Quill')
  assert.deepEqual((await call('/api/authors/' + mara.id + '?include=items', { access })).libraryItems.map(entry => entry.id), [id])
  const created = await call('/api/playlists', { access, body: { name: 'Rain', libraryId: '1', items: refs([id]) } })
  assert.deepEqual(entries(created), [id])
  await f.stop()
  await f.start({ ...options, folders: f.folders })
  assert.deepEqual(await call('/api/me/progress/' + id, { access }), saved)
  assert.equal((await f.api('reading-progress?fileId=' + file.id, { token })).items[0].text.page, 3)
  assert.deepEqual(await call('/api/items/' + id + '/ebook', { access, raw: true }), bytes)
  assert.deepEqual(entries(await call('/api/playlists/' + created.id, { access })), [id])
})

async function hiddenEbook(t) {
  const s = await setup(t)
  const { f, call, token, access } = s
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const id = String(await managedEdition(f.url(), token, 'Headland.epub', epub))
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const locator = { href: 'OPS/Chapter%20One%2B.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.45 } }
  const write = (progression, ago) => f.api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', editedAt: new Date(Date.now() - ago).toISOString(), percentage: Math.round(progression * 100),
      text: { locator: { ...locator, locations: { progression } } } },
  ] } })
  await write(0.45, 10000)
  const key = '/api/me/progress/' + id
  const reader = (await s.login('reader')).accessToken
  await call(key, { access: reader, method: 'PATCH', body: { ebookProgress: 0.3, lastUpdate: Date.now() - 10000 } })
  const progress = (as = access) => call(key, { access: as })
  const reading = async (as = access) => (await call('/api/libraries/1/personalized', { access: as }))
    .some(row => row.id === 'continue-reading' && row.entities.some(entity => entity.id === id))
  const current = async (as = access) => (await call('/api/me/items-in-progress', { access: as })).libraryItems.find(item => item.id === id)
  const nativeLocator = async () => (await f.api('reading-progress?bookId=' + id, { token })).items[0].text.locator
  return { ...s, id, key, locator, write, reader, progress, reading, current, nativeLocator }
}

test('ebook hide via remove-from-continue-listening keeps native locators, stays private and clears on new text positions', async t => {
  const h = await hiddenEbook(t)
  const { call, access, reader, key, locator } = h
  assert.ok(await h.reading())
  await call(key + '/remove-from-continue-listening', { status: 401 })
  await call(key + '/remove-from-continue-listening', { access })
  const hidden = await h.progress()
  assert.equal(hidden.hideFromContinueListening, true)
  assert.equal(hidden.ebookProgress, 0.45)
  assert.equal(hidden.ebookLocation, null)
  assert.ok(!(await h.reading()))
  assert.equal((await h.current()).userMediaProgress.hideFromContinueListening, true)
  assert.deepEqual(await h.nativeLocator(), locator)
  assert.equal((await h.progress(reader)).hideFromContinueListening, false)
  assert.ok(await h.reading(reader))
  assert.equal((await h.current(reader)).userMediaProgress.hideFromContinueListening, false)

  await call(key, { access, method: 'PATCH', body: { hideFromContinueListening: 'false' }, status: 400 })
  assert.equal((await h.progress()).hideFromContinueListening, true)
  const restored = await call(key, { access, method: 'PATCH', body: { hideFromContinueListening: false } })
  assert.equal(restored.hideFromContinueListening, false)
  assert.equal(restored.ebookProgress, 0.45)
  assert.ok(await h.reading())
  assert.deepEqual(await h.nativeLocator(), locator)

  assert.equal((await call(key, { access, method: 'PATCH', body: { hideFromContinueListening: true } })).hideFromContinueListening, true)
  assert.ok(!(await h.reading()))
  await h.write(0.6, 0)
  const moved = await h.progress()
  assert.equal(moved.hideFromContinueListening, false)
  assert.equal(moved.ebookProgress, 0.6)
  assert.ok(await h.reading())
  assert.equal((await h.nativeLocator()).locations.progression, 0.6)
  assert.equal((await h.progress(reader)).ebookProgress, 0.3)
})

test('progress batches hide and restore ebooks per row and per account and unhide on new text positions', async t => {
  const h = await hiddenEbook(t)
  const { call, access, reader, key, id, locator } = h
  const batch = (body, as = access) => call('/api/me/progress/batch/update', { access: as, method: 'PATCH', body })
  const outcome = ({ results }) => results.map(row => row.success || row.status)
  assert.deepEqual(outcome(await batch([
    { libraryItemId: id, hideFromContinueListening: 'yes' },
    { libraryItemId: id, hideFromContinueListening: true },
  ])), [400, true])
  assert.equal((await h.progress()).hideFromContinueListening, true)
  assert.ok(!(await h.reading()))
  assert.equal((await h.current()).userMediaProgress.hideFromContinueListening, true)
  assert.deepEqual(await h.nativeLocator(), locator)
  assert.equal((await h.progress(reader)).hideFromContinueListening, false)
  assert.ok(await h.reading(reader))

  assert.deepEqual(outcome(await batch([{ libraryItemId: id, hideFromContinueListening: true }], reader)), [true])
  assert.ok(!(await h.reading(reader)))
  assert.deepEqual(outcome(await batch([{ libraryItemId: id, hideFromContinueListening: false }])), [true])
  assert.equal((await h.progress()).hideFromContinueListening, false)
  assert.ok(await h.reading())
  assert.equal((await h.progress(reader)).hideFromContinueListening, true)
  assert.equal((await h.current(reader)).userMediaProgress.hideFromContinueListening, true)
  assert.deepEqual(await h.nativeLocator(), locator)

  const moved = await call(key, { access: reader, method: 'PATCH', body: { ebookProgress: 0.5 } })
  assert.equal(moved.hideFromContinueListening, false)
  assert.equal(moved.ebookProgress, 0.5)
  assert.ok(await h.reading(reader))
  assert.equal((await h.progress()).ebookProgress, 0.45)
  assert.deepEqual(await h.nativeLocator(), locator)
})

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const sessionsOf = (call, access, query = '') => call('/api/me/sessions' + query, { access })
const currentSession = async (call, access) => (await sessionsOf(call, access)).sessions.find(s => s.current)

test('ABS session listing pages only the caller\'s sessions with bounded page sizes', async t => {
  const { f, call, login, token, access } = await setup(t)
  await call('/login', { body: { username: 'owner', password }, headers: { 'User-Agent': 'Enve Session Probe/1.0' } })
  await login()
  const all = await sessionsOf(call, access)
  assert.equal(all.total, 3)
  assert.equal(all.numPages, 1)
  assert.equal(all.page, 0)
  assert.equal(all.itemsPerPage, 10)
  assert.equal(all.sessions.length, 3)
  assert.equal(new Set(all.sessions.map(s => s.id)).size, 3)
  assert.equal(all.sessions.filter(s => s.current).length, 1)
  for (const session of all.sessions) {
    assert.deepEqual(Object.keys(session).sort(), ['createdAt', 'current', 'deviceInfo', 'id', 'ipAddress', 'updatedAt', 'userAgent'])
    assert.match(session.id, uuidPattern)
    assert.equal(typeof session.current, 'boolean')
    assert.equal(session.ipAddress, null)
    assert.ok(Number.isFinite(session.createdAt))
    assert.ok(session.updatedAt >= session.createdAt)
  }
  assert.ok(all.sessions.some(s => s.userAgent === 'Enve Session Probe/1.0'))

  const seen = []
  for (let page = 0; page < 3; page++) {
    const slice = await sessionsOf(call, access, '?itemsPerPage=1&page=' + page)
    assert.equal(slice.total, 3)
    assert.equal(slice.numPages, 3)
    assert.equal(slice.page, page)
    assert.equal(slice.itemsPerPage, 1)
    assert.equal(slice.sessions.length, 1)
    seen.push(slice.sessions[0].id)
  }
  assert.deepEqual(seen.sort(), all.sessions.map(s => s.id).sort())
  assert.deepEqual((await sessionsOf(call, access, '?itemsPerPage=1&page=3')).sessions, [])
  const widest = await sessionsOf(call, access, '?itemsPerPage=200&page=0')
  assert.equal(widest.itemsPerPage, 200)
  assert.equal(widest.sessions.length, 3)
  for (const query of ['?itemsPerPage=0', '?itemsPerPage=201', '?itemsPerPage=abc', '?itemsPerPage=1.5', '?page=-1', '?page=x']) {
    await call('/api/me/sessions' + query, { access, status: 400 })
  }
  await call('/api/me/sessions', { status: 401 })
  await call('/api/me/sessions', { access: token, status: 401 })
  await f.api('auth/me', { token })
})

test('refreshing an ABS session keeps its identity and revoking it ends the refreshed tokens', async t => {
  const { call, login, access, refreshToken } = await setup(t)
  const before = await sessionsOf(call, access)
  const current = before.sessions.find(s => s.current)
  const { user } = await call('/auth/refresh', { method: 'POST', headers: { 'x-refresh-token': refreshToken } })
  await call('/api/me/sessions', { access, status: 401 })
  const after = await sessionsOf(call, user.accessToken)
  assert.equal(after.total, before.total)
  const renewed = after.sessions.find(s => s.current)
  assert.equal(renewed.id, current.id)
  assert.equal(renewed.createdAt, current.createdAt)
  assert.ok(renewed.updatedAt >= current.updatedAt)

  await call('/api/me/sessions/invalid', { access: user.accessToken, method: 'DELETE', status: 400 })
  const second = await login()
  const listed = await sessionsOf(call, second.accessToken)
  assert.equal(listed.total, 2)
  assert.equal(listed.sessions.find(s => s.id === renewed.id).current, false)
  assert.equal((await call('/api/me/sessions/' + renewed.id, { access: second.accessToken, method: 'DELETE' })).success, true)
  await call('/api/me', { access: user.accessToken, status: 401 })
  await call('/auth/refresh', { method: 'POST', headers: { 'x-refresh-token': user.refreshToken }, status: 401 })
  const remaining = await sessionsOf(call, second.accessToken)
  assert.equal(remaining.total, 1)
  assert.equal(remaining.sessions[0].current, true)
})

test('ABS sessions stay private to each account', async t => {
  const { f, call, login, token, access } = await setup(t)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const reader = await login('reader')
  const readerNative = await f.login('reader')
  const mine = await sessionsOf(call, access)
  const theirs = await sessionsOf(call, reader.accessToken)
  assert.equal(mine.total, 1)
  assert.equal(theirs.total, 1)
  const ownerId = mine.sessions[0].id
  const readerId = theirs.sessions[0].id
  assert.notEqual(ownerId, readerId)
  assert.equal(theirs.sessions[0].current, true)

  await call('/api/me/sessions/' + ownerId, { access: reader.accessToken, method: 'DELETE', status: 404 })
  await call('/api/me/sessions/' + readerId, { access, method: 'DELETE', status: 404 })
  await call('/api/me', { access })
  await call('/api/me', { access: reader.accessToken })

  const extra = await login()
  const extraId = (await currentSession(call, extra.accessToken)).id
  assert.ok(!(await sessionsOf(call, reader.accessToken)).sessions.some(s => s.id === extraId))
  await call('/api/me/sessions/' + extraId, { access: reader.accessToken, method: 'DELETE', status: 404 })
  await call('/api/me', { access: extra.accessToken })
  assert.equal((await call('/api/me/sessions/' + extraId, { access, method: 'DELETE' })).success, true)
  await call('/api/me', { access: extra.accessToken, status: 401 })

  const after = await sessionsOf(call, reader.accessToken)
  assert.equal(after.total, 1)
  assert.equal(after.sessions[0].id, readerId)
  await call('/api/me', { access: reader.accessToken })
  await f.api('auth/me', { token: readerNative })
  await f.api('auth/me', { token })
})

test('revoking an ABS session closes its playback streams and keeps the caller\'s stream', audio, async t => {
  const { call, login, access, item } = await setup(t, 1)
  const other = await login()
  const range = { Range: 'bytes=0-15' }
  const live = await call(item + '/play', { access: other.accessToken, body: {} })
  const track = live.audioTracks[0]
  await call(track.contentUrl, { access: other.accessToken, status: 206, headers: range, raw: true })
  const own = await call(item + '/play', { access, body: {} })
  const ownTrack = own.audioTracks[0]
  const id = (await currentSession(call, other.accessToken)).id

  await call('/api/me/sessions/' + id, { access, method: 'DELETE' })
  await call(track.contentUrl, { access: other.accessToken, status: 401, headers: range, raw: true })
  const join = track.contentUrl.includes('?') ? '&' : '?'
  await call(track.contentUrl + join + 'token=' + other.accessToken, { status: 401, headers: range, raw: true })
  const body = { currentTime: 1, duration: live.duration, timeListened: 1 }
  await call('/api/session/' + live.id + '/sync', { access: other.accessToken, body, status: 401 })
  await call('/api/session/' + live.id, { access, status: 404 })

  assert.equal((await call('/api/session/' + own.id, { access })).id, own.id)
  await call(ownTrack.contentUrl, { access, status: 206, headers: range, raw: true })
  await call('/api/session/' + own.id + '/sync', { access, body: { ...body, duration: own.duration } })
})

test('older player logins survive an upgrade and can be signed out from the native account', async t => {
  const { f, call, token, login, access, refreshToken } = await setup(t)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  const other = await f.login('reader')
  const reader = await login('reader')
  await f.stop()
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  try {
    db.exec(`DROP INDEX abs_session_public_id;
      ALTER TABLE abs_sessions DROP COLUMN publicId;
      ALTER TABLE abs_sessions DROP COLUMN createdAt;
      ALTER TABLE abs_sessions DROP COLUMN userAgent`)
  } finally {
    db.close()
  }
  await f.start({ absClients: true })
  const path = 'enve/player-sessions'
  const list = await f.api(path, { token })
  assert.equal(list.total, 1)
  const [entry] = list.sessions
  assert.equal(entry.createdAt, null)
  assert.equal(entry.current, false)
  assert.equal(entry.id, (await currentSession(call, access)).id)
  assert.equal((await f.api('auth/me', { token })).canManagePlayerSessions, true)
  await f.api(path + '/' + entry.id, { token: other, method: 'DELETE', status: 404 })
  await f.api(path, { token: access, status: 401 })
  await call('/api/me', { access })
  await f.api(path + '/' + entry.id, { token, method: 'DELETE' })
  await call('/api/me', { access, status: 401 })
  await call('/auth/refresh', { method: 'POST', headers: { 'x-refresh-token': refreshToken }, status: 401 })
  await call('/api/me', { access: reader.accessToken })
  assert.equal((await f.api(path, { token })).total, 0)
})

test('ebook visibility follows position changes, preserves same-position saves and survives restart', async t => {
  const { f, call, access, token } = await setup(t)
  const id = await managedEdition(f.url(), token, 'Atlas.epub', epub)
  const fileId = (await f.api('books/' + id, { token })).files[0].id
  const key = '/api/me/progress/' + id
  const start = Date.now() - 10000
  const patch = (body, status = 200) => call(key, { access, method: 'PATCH', body, status })
  const first = await patch({ ebookProgress: 0.2, hideFromContinueListening: true, lastUpdate: start })
  assert.equal(first.hideFromContinueListening, true)
  await patch({ ebookProgress: 0.6, hideFromContinueListening: false, lastUpdate: start - 1 }, 409)
  const repeated = await patch({ ebookProgress: 0.2, lastUpdate: start + 1 })
  assert.equal(repeated.hideFromContinueListening, true)
  await f.stop()
  await f.start({ absClients: true })
  assert.deepEqual(await call(key, { access }), repeated)
  await f.api('reading-progress/' + fileId, { token, method: 'DELETE', status: 204 })
  await call(key, { access, status: 404 })
  await new Promise(resolve => setTimeout(resolve, 2))
  const next = await patch({ ebookProgress: 0.2 })
  assert.equal(next.hideFromContinueListening, false)
})
