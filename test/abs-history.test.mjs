import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { portableAudiobookshelf } from '../lib/audiobookshelf-source.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const options = { username: 'owner', password, absClients: true }
const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const now = new Date()
const at = (daysAgo, hour = 12) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, hour)
const dateOf = time => new Date(time).toISOString().slice(0, 10)
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.001, actual + ' is not ' + expected)
const seconds = page => page.sessions.map(s => s.timeListening)

async function setup(t, secondTrack = false) {
  const f = await fixture(t)
  for (const [title, frequency] of [['Harbor', 300], ['Lantern', 600]]) {
    await mkdir(join(f.media, title))
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=6:frequency=' + frequency,
      '-metadata', 'album=' + title, '-metadata', 'artist=Mara Quill', join(f.media, title, '1.mp3')])
  }
  if (secondTrack) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=6:frequency=800',
    '-metadata', 'album=Harbor', '-metadata', 'artist=Mara Quill', join(f.media, 'Harbor', '2.mp3')])
  await f.start({ ...options, folders: f.folders })
  const owner = await f.login('owner')
  await f.rescan(owner)
  const books = Object.fromEntries((await f.query(owner)).items.map(item => [item.title, String(item.id)]))
  const hidden = await f.api('enve/admin/libraries', { token: owner, method: 'POST', body: { name: 'Private' }, status: 201 })
  const secret = String(await managedEdition(f.url(), owner, 'Private.epub', epub, hidden.id))
  const reader = await f.api('enve/admin/accounts', { token: owner, method: 'POST', status: 201, body: {
    username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1],
  } })
  async function call(path, { access, body, method = body ? 'POST' : 'GET', status = 200 } = {}) {
    const res = await fetch(new URL(path, f.url()), {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json',
        ...(access && { Authorization: 'Bearer ' + access }) },
    })
    assert.equal(res.status, status, path + ' returned ' + res.status + ' instead of ' + status)
    return res.json()
  }
  const login = async username => (await call('/login', { body: { username, password } })).user.accessToken
  return { f, call, login, books, hidden, secret, reader }
}

test('Audiobookshelf listening history pages positive listening newest first with totals and metadata', audio, async t => {
  const { f, call, login, books, hidden, secret, reader } = await setup(t)
  const { Harbor: harbor, Lantern: lantern } = books
  const access = await login('reader')
  const native = await f.login('reader')
  const duration = (await call('/api/items/' + harbor, { access })).media.duration
  const offline = (id, book, startedAt, timeListening, startTime, currentTime) => ({
    id, libraryItemId: book, startedAt, updatedAt: startedAt + 60000, timeListening, duration, startTime, currentTime,
  })
  const send = (row, as = access) => call('/api/session/local', { access: as, body: row })
  const harborRows = []
  for (let k = 11; k >= 1; k--) {
    const row = offline('harbor-' + k, harbor, at(k), 10 + k, k * 0.125, k * 0.25)
    harborRows[k] = row
    await send(row)
  }
  await send(offline('lantern-2', lantern, at(2, 13), 7, 0.5, 1.75))
  await send(offline('short', harbor, at(3, 13), 0.5, 0, 0.5))
  await send(harborRows[1])
  await send(harborRows[1])
  await call('/api/session/local-all', { access, body: { sessions: [harborRows[1], harborRows[1]] } })
  await send(offline('harbor-1', harbor, at(1, 13), 50, 0, 1), await login('owner'))

  const fileOf = async id => (await f.api('books/' + id, { token: native })).files[0].id
  const log = async (book, sessionId, sessionType, durationSeconds, startedAt) =>
    f.api('books/files/' + await fileOf(book) + '/sessions', { token: native, method: 'POST', status: 204, body: {
      sessionId, source: 'web', sessionType, durationSeconds,
      startedAt: new Date(startedAt).toISOString(), endedAt: new Date(startedAt + 600000).toISOString(),
    } })
  await log(lantern, 'web-listen', 'listen', 30, at(4, 14))
  await log(harbor, 'web-zero', 'listen', 0, at(6, 13))
  await log(harbor, 'web-read', 'read', 300, at(7, 13))

  await call('/api/me/progress/' + harbor, { access, method: 'PATCH', body: { currentTime: 1.5 } })
  const live = await call('/api/items/' + harbor + '/play', { access, body: {} })
  const root = '/api/session/' + live.id
  await call(root + '/sync', { access, body: { currentTime: 3.5, duration: live.duration, timeListened: 2 } })
  await call(root + '/close', { access, method: 'POST' })

  const list = (query = '', as = access) => call('/api/me/listening-sessions' + query, { access: as })
  const order = [2, 11, 7, 12, 13, 30, 14, 15, 16, 17, 18, 19, 20, 21]
  const first = await list()
  assert.equal(first.total, 14)
  assert.equal(first.numPages, 2)
  assert.equal(first.page, 0)
  assert.equal(first.itemsPerPage, 10)
  assert.deepEqual(seconds(first), order.slice(0, 10))
  const second = await list('?page=1')
  assert.equal(second.page, 1)
  assert.deepEqual(seconds(second), order.slice(10))
  assert.deepEqual(seconds(await list('?itemsPerPage=5&page=2')), order.slice(10))
  assert.deepEqual((await list('?itemsPerPage=1&page=99')).sessions, [])
  const all = await list('?itemsPerPage=200&page=0')
  assert.equal(all.itemsPerPage, 200)
  assert.equal(all.numPages, 1)
  assert.deepEqual(seconds(all), order)
  assert.equal(new Set(all.sessions.map(s => s.id)).size, 14)
  all.sessions.forEach((s, i) => {
    assert.equal(typeof s.id, 'string')
    assert.ok(s.timeListening > 0)
    assert.equal(s.mediaType, 'book')
    assert.equal(s.libraryId, '1')
    if (i) assert.ok(s.startedAt < all.sessions[i - 1].startedAt)
  })
  for (const query of ['?itemsPerPage=0', '?itemsPerPage=201', '?itemsPerPage=1.5', '?itemsPerPage=x', '?page=-1', '?page=x']) {
    await call('/api/me/listening-sessions' + query, { access, status: 400 })
  }

  const [current, latest] = all.sessions
  assert.equal(current.libraryItemId, harbor)
  near(current.startTime, 1.5)
  near(current.currentTime, 3.5)
  near(current.duration, duration)
  assert.equal(current.mediaMetadata.title, 'Harbor')
  assert.equal(current.mediaMetadata.authorName, 'Mara Quill')
  assert.equal(current.displayTitle, 'Harbor')
  assert.equal(current.displayAuthor, 'Mara Quill')
  assert.equal(latest.libraryItemId, harbor)
  assert.equal(latest.startedAt, at(1))
  assert.equal(latest.date, dateOf(at(1)))
  near(latest.startTime, 0.125)
  near(latest.currentTime, 0.25)

  const item = (id, query = '', as = access, status = 200) =>
    call('/api/me/item/listening-sessions/' + id + query, { access: as, status })
  const harborPage = await item(harbor)
  assert.equal(harborPage.total, 12)
  assert.equal(harborPage.numPages, 2)
  assert.equal(harborPage.itemsPerPage, 10)
  assert.deepEqual(seconds(harborPage), [2, 11, 12, 13, 14, 15, 16, 17, 18, 19])
  assert.deepEqual(seconds(await item(harbor, '?itemsPerPage=1&page=1')), [11])
  for (const k of [3, 9]) {
    const s = (await item(harbor, '?itemsPerPage=200')).sessions.find(row => row.startedAt === at(k))
    near(s.startTime, k * 0.125)
    near(s.currentTime, k * 0.25)
    assert.equal(s.timeListening, 10 + k)
  }
  const lanternPage = await item(lantern)
  assert.equal(lanternPage.total, 2)
  assert.deepEqual(seconds(lanternPage), [7, 30])
  const [lanternSession] = lanternPage.sessions
  assert.equal(lanternSession.libraryItemId, lantern)
  assert.equal(lanternSession.displayTitle, 'Lantern')
  assert.equal(lanternSession.mediaMetadata.title, 'Lantern')
  assert.equal(lanternSession.displayAuthor, 'Mara Quill')
  near(lanternSession.startTime, 0.5)
  near(lanternSession.currentTime, 1.75)
  await item(harbor, '?itemsPerPage=201', access, 400)
  await item(secret, '', access, 404)
  await item('999999', '', access, 404)

  const stats = await call('/api/me/listening-stats', { access })
  assert.equal(stats.totalTime, 215)
  assert.deepEqual(Object.keys(stats.items).sort(), [harbor, lantern].sort())
  assert.equal(stats.items[harbor].timeListening, 178)
  assert.equal(stats.items[harbor].mediaMetadata.title, 'Harbor')
  assert.equal(stats.items[lantern].timeListening, 37)
  assert.equal(stats.items[lantern].mediaMetadata.authorName, 'Mara Quill')
  const days = { [dateOf(at(1))]: 11, [dateOf(at(2))]: 19, [dateOf(at(3))]: 13, [dateOf(at(4))]: 44 }
  for (let k = 5; k <= 11; k++) days[dateOf(at(k))] = 10 + k
  days[current.date] = (days[current.date] ?? 0) + 2
  assert.deepEqual(stats.days, days)
  assert.equal(Object.values(stats.dayOfWeek).reduce((a, b) => a + b, 0), 215)
  assert.equal(stats.today, 2)
  assert.deepEqual(stats.recentSessions.map(s => s.id), first.sessions.map(s => s.id))

  const ownerAccess = await login('owner')
  const mine = await list('', ownerAccess)
  assert.equal(mine.total, 1)
  assert.deepEqual(seconds(mine), [50])
  assert.ok(!all.sessions.some(s => s.id === mine.sessions[0].id))
  assert.equal((await call('/api/me/listening-stats', { access: ownerAccess })).totalTime, 50)

  await f.stop()
  await f.start({ absClients: true, folders: f.folders })
  assert.deepEqual((await list('?itemsPerPage=200')).sessions.map(s => s.id), all.sessions.map(s => s.id))
  assert.deepEqual(await call('/api/me/listening-stats', { access }), stats)

  await f.api('enve/admin/accounts/' + reader.id, { token: await f.login('owner'), method: 'PATCH',
    body: { revision: reader.revision, libraryIds: [hidden.id] } })
  const revoked = await login('reader')
  const empty = await list('', revoked)
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.sessions, [])
  const none = await call('/api/me/listening-stats', { access: revoked })
  assert.equal(none.totalTime, 0)
  assert.deepEqual(none.items, {})
  assert.deepEqual(none.days, {})
  assert.deepEqual(none.recentSessions, [])
  await item(harbor, '', revoked, 404)
  await item(lantern, '', revoked, 404)
})

test('Audiobookshelf listening history requires a client token', audio, async t => {
  const { f, call, books } = await setup(t)
  const native = await f.login('owner')
  for (const path of ['/api/me/listening-sessions', '/api/me/listening-stats',
    '/api/me/item/listening-sessions/' + books.Harbor]) {
    await call(path, { status: 401 })
    await call(path, { access: native, status: 401 })
  }
})

test('imported listening sessions appear once in player history and disappear on migration undo', audio, async t => {
  const { f, call, login, books } = await setup(t)
  const token = await f.login('reader')
  const access = await login('reader')
  const migrate = (path, body) => f.api('enve/catalog-import/' + path, { token, method: 'POST', body })
  const sessions = [{ sessionType: 'listen', format: 'audiobook', source: 'Audiobookshelf',
    startedAt: '2022-03-01T08:00:00Z', endedAt: '2022-03-01T08:00:04Z', durationSeconds: 3,
    endProgress: 75, progressDelta: 50 }]
  const document = { schema: 'enve-catalog-v1', books: [
    { id: 123, title: 'Harbor', authors: ['Mara Quill'], formats: ['mp3'], sessions },
  ] }
  const { plan } = await migrate('preview', { libraryId: 1, document })
  const request = { plan, choices: [{ row: 0, bookId: +books.Harbor }] }
  const result = await migrate('apply', request)
  assert.equal(result.counts.sessions, 1)
  assert.deepEqual(await migrate('apply', request), result)
  const list = () => call('/api/me/listening-sessions', { access })
  const page = await list()
  assert.equal(page.total, 1)
  const [entry] = page.sessions
  assert.equal(entry.timeListening, 3)
  near(entry.startTime, entry.duration / 4)
  near(entry.currentTime, entry.duration * 0.75)
  assert.equal((await call('/api/me/listening-stats', { access })).totalTime, 3)
  await migrate(result.run + '/undo', {})
  assert.equal((await list()).total, 0)
  assert.equal((await call('/api/me/listening-stats', { access })).totalTime, 0)
})

test('imported multi-track sessions retain exact source offsets across repeated previews and undo', audio, async t => {
  const { f, call, login, books } = await setup(t, true)
  const token = await f.login('reader')
  const access = await login('reader')
  const bookId = Number(books.Harbor)
  const manifest = await f.api('audiobooks/' + bookId + '/manifest', { token })
  assert.equal(manifest.assets.length, 2)
  const createdAt = at(2)
  const tracks = [1, 2].map(index => ({ index, duration: 6, metadata: { ext: '.mp3', size: 1024 } }))
  const row = { id: 'book', itemId: 'item', title: 'Harbor', audioFiles: JSON.stringify(tracks) }
  const session = { createdAt, updatedAt: createdAt + 2000, timeListening: 2, duration: 12, startTime: 5.25, currentTime: 7.125 }
  const { document } = portableAudiobookshelf({ rows: [row], authors: new Map([['book', [{ name: 'Mara Quill' }]]]),
    series: new Map(), memberships: new Map(), username: 'reader', sessions: new Map([['book', [session]]]),
    bookmarks: new Map(), progress: new Map() })
  const post = (action, body) => f.api('enve/catalog-import/' + action, { token, method: 'POST', body })
  async function apply() {
    const { plan } = await post('preview', { libraryId: 1, document })
    return post('apply', { plan, choices: [{ row: 0, bookId }] })
  }
  const first = await apply()
  assert.equal(first.counts.sessions, 1)
  assert.equal((await apply()).counts.sessions, 0)
  const history = () => call('/api/me/listening-sessions', { access })
  const result = await history()
  assert.equal(result.total, 1)
  const [saved] = result.sessions
  assert.equal(saved.startTime, session.startTime)
  assert.equal(saved.currentTime, session.currentTime)
  assert.equal(saved.duration, session.duration)
  assert.equal(saved.timeListening, session.timeListening)
  await post(first.run + '/undo', {})
  assert.equal((await history()).total, 0)
})
