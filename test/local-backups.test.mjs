import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { digest } from '../lib/common.mjs'
import { localBackups } from '../lib/local-backups.mjs'
import { createSnapshot, recoverSnapshot } from '../lib/backup-files.mjs'
import { fixture, password, managedEdition, epub } from './standalone-fixture.mjs'

const base = 'enve/admin/backups'

async function setup(t, configured = true, adapters = {}) {
  const env = await fixture(t)
  const backupDirectory = join(env.media, 'backups')
  await mkdir(backupDirectory)
  const options = { username: 'admin', password, backupDirectory: configured ? backupDirectory : undefined }
  await env.start({ ...options, ...adapters })
  const token = await env.login('admin')
  const request = (path = '', method = 'GET', body, status = 200, account = token) =>
    env.api(base + path, { token: account, method, body, status })
  async function finish(expected = 'completed') {
    for (let n = 0; n < 500; n++) {
      const state = await request()
      if (state.job?.state !== 'running') {
        assert.equal(state.job?.state, expected, JSON.stringify(state.job))
        return state
      }
      await delay(20)
    }
    assert.fail('Backup did not finish')
  }
  return { ...env, request, finish, token, options, backupDirectory }
}

test('standalone snapshots preserve private library state and original managed files without reactivating sessions', async t => {
  const { api, token, request, finish, media, url, backupDirectory } = await setup(t, true, { absClients: true, siloClients: true })
  for (const path of ['/login', '/api/v2/auth/login']) {
    const response = await fetch(new URL(path, url()), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password }),
    })
    assert.equal(response.status, 200)
    const session = await response.json()
    if (path === '/api/v2/auth/login') {
      const snapshot = await fetch(new URL('/api/v2/sync/progress/snapshots', url()), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token,
          'X-Profile-Id': session.user.id }, body: JSON.stringify({ request_id: crypto.randomUUID() }),
      })
      assert.equal(snapshot.status, 201)
      await snapshot.body.cancel()
    }
  }
  assert.equal((await api('enve/player-sessions', { token })).total, 2)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const book = await api('books/' + id, { token })
  const fileId = book.files[0].id
  const locator = { href: 'OPS/Chapter One+.xhtml', type: 'application/xhtml+xml',
    locations: { progression: 0.5 }, text: { highlight: 'harbor' } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { fileId, kind: 'text', text: { locator }, percentage: 50, editedAt: new Date().toISOString() },
  ] } })
  const club = await api('clubs', { token, method: 'POST', body: { name: 'Tide tables' } })
  await api('clubs/' + club.id + '/invite', { token, method: 'POST', body: {} })
  await api('enve/opds-keys', { token, method: 'POST', body: { label: 'Tablet', password } })
  await api('enve/delivery/providers', { token, method: 'POST', body: {
    name: 'Books', username: 'example@example.invalid', host: 'mail.example.invalid', port: 587, password,
  } })
  await api('enve/api-keys', { token, method: 'POST', status: 201,
    body: { label: 'Export', password, libraryId: 1, download: false, days: 30 } })
  assert.ok((await api('enve')).features.includes('server-backups-v1'))
  const { routes } = await api('enve/endpoints')
  assert.ok(routes.GET.includes(base) && routes.POST.includes(base) && routes.PUT.includes(base + '/schedule'))
  const start = await request('', 'POST', {})
  assert.equal(start.job.state, 'running')
  const { items: [snapshot] } = await finish()
  assert.equal(snapshot.files, 1)
  assert.equal(snapshot.books, 1)
  assert.equal(snapshot.external, 0)
  assert.ok(snapshot.verified)
  const path = join(backupDirectory, snapshot.id)
  assert.deepEqual((await readdir(path)).sort(), ['books', 'library-native.sqlite', 'snapshot.json'])
  const target = join(media, 'recovered')
  execFileSync(process.execPath, ['tools/backup.mjs', 'verify', path])
  execFileSync(process.execPath, ['tools/backup.mjs', 'restore', path, target])
  await assert.rejects(recoverSnapshot(path, target), { code: 'EEXIST' })
  assert.deepEqual(await readFile(join(target, 'books', 'objects', digest(epub))), epub)
  const db = new DatabaseSync(join(target, 'library-native.sqlite'), { readOnly: true })
  try {
    for (const table of ['sessions', 'silo_sessions', 'silo_identity', 'silo_generations', 'silo_snapshot_pages', 'silo_snapshots', 'abs_sessions', 'abs_stream_tokens', 'device_keys', 'local_api_keys', 'local_mail_providers', 'local_snapshots', 'local_backup_settings'])
      assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0)
    assert.equal(db.prepare('SELECT name FROM clubs').get().name, 'Tide tables')
    assert.equal(db.prepare('SELECT invite FROM clubs').get().invite, null)
    assert.deepEqual(JSON.parse(db.prepare('SELECT data FROM progress').get().data).text.locator, locator)
  } finally {
    db.close()
  }
  await request('/' + snapshot.id + '/verify', 'POST', {})
  assert.ok((await finish()).items[0].verified)
  assert.equal((await api('books/' + id, { token })).id, id)
})

test('backup actions require configured storage and current administrator access', async t => {
  const { api, request, login, token } = await setup(t, false)
  assert.equal((await request()).configured, false)
  await request('', 'POST', {}, 409)
  await api(base, { status: 401 })
  await api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', name: 'Reader', email: 'reader@example.invalid', password, libraryIds: [1] } })
  const reader = await login('reader')
  await request('', 'GET', undefined, 403, reader)
  await request('', 'POST', {}, 403, reader)
  await request('/schedule', 'PUT', {}, 403, reader)
})

test('damaged media and database backups fail closed and preserve a separate healthy snapshot', async t => {
  const { token, url, request, finish, backupDirectory, media, data } = await setup(t)
  await managedEdition(url(), token, 'Coast.epub', epub)
  const paths = []
  for (let i = 0; i < 2; i++) {
    await request('', 'POST', {})
    const { items: [latest] } = await finish()
    paths.push(join(backupDirectory, latest.id))
  }
  const object = join('books', 'objects', digest(epub))
  const invalid = Buffer.from(epub)
  invalid[10] ^= 1
  await writeFile(join(paths[1], object), invalid)
  const target = join(media, 'recovered')
  await assert.rejects(recoverSnapshot(paths[1], target))
  assert.ok(!(await readdir(media)).includes('recovered'))
  const { items: [snapshot] } = await request()
  await request('/' + snapshot.id + '/verify', 'POST', {})
  assert.equal((await finish('failed')).items[0].verified, null)
  await recoverSnapshot(paths[0], target)
  await writeFile(join(paths[0], 'library-native.sqlite'), 'broken')
  await assert.rejects(recoverSnapshot(paths[0]))
  await rename(join(data, object), join(media, 'original'))
  await symlink(join(media, 'original'), join(data, object))
  await request('', 'POST', {})
  assert.equal((await finish('failed')).items.length, 2)
  assert.equal((await readdir(backupDirectory)).length, 2)
})

test('overdue backups run once and only prune scheduled copies after a successful replacement', async t => {
  const { request, token, options, backupDirectory, url, finish, data, start, stop } = await setup(t)
  await managedEdition(url(), token, 'Coast.epub', epub)
  const { schedule } = await request()
  assert.equal(schedule.enabled, false)
  const body = { revision: schedule.revision, enabled: true, hour: 4, keep: 1 }
  await request('/schedule', 'PUT', { ...body, keep: 0 }, 400)
  await request('/schedule', 'PUT', { ...body, hour: 24 }, 400)
  const saved = await request('/schedule', 'PUT', body)
  assert.equal(new Date(saved.schedule.next).getUTCHours(), 4)
  await request('/schedule', 'PUT', body, 409)
  await request('', 'POST', {})
  const { items: [manual] } = await finish()
  async function restart(disabled = false) {
    await stop()
    const db = new DatabaseSync(join(data, 'native.sqlite'))
    try {
      db.exec("UPDATE local_backup_settings SET settings=json_set(settings,'$.next','2001-01-01T00:00:00.000Z')")
      if (disabled) db.exec('UPDATE local_backup_settings SET owner=9876')
    } finally {
      db.close()
    }
    await start(options)
  }
  await restart()
  const { items, schedule: advanced } = await finish()
  assert.equal(items.length, 2)
  assert.equal(items[0].source, 'scheduled')
  assert.ok(Date.parse(advanced.next) > Date.now())
  const media = join(data, 'books', 'objects', digest(epub))
  await rename(media, media + '.missing')
  await restart()
  assert.deepEqual((await finish('failed')).items, items)
  await rename(media + '.missing', media)
  await restart()
  const renewed = (await finish()).items
  assert.equal(renewed.length, 2)
  assert.notEqual(renewed[0].id, items[0].id)
  assert.deepEqual(renewed[1], manual)
  assert.deepEqual((await readdir(backupDirectory)).sort(), [manual.id, renewed[0].id].sort())
  await writeFile(join(backupDirectory, renewed[0].id, 'unexpected'), 'leave this')
  await restart()
  const held = await finish()
  assert.equal(held.items.length, 3)
  assert.match(held.job.message, /kept for review/)
  await writeFile(join(backupDirectory, held.items[0].id, 'library-native.sqlite'), 'damaged')
  await request('/' + held.items[0].id + '/verify', 'POST', {})
  assert.equal((await finish('failed')).items[0].verified, null)
  await restart()
  const after = await finish()
  assert.equal(after.items.length, 4)
  assert.equal(after.items[1].verified, null)
  await restart()
  const pruned = await finish()
  assert.equal(pruned.items.length, 4)
  assert.ok(pruned.items.some(item => item.id === manual.id))
  assert.ok(!pruned.items.some(item => item.id === after.items[0].id))
  assert.equal(await readFile(join(backupDirectory, renewed[0].id, 'unexpected'), 'utf8'), 'leave this')
  await restart(true)
  const state = await request()
  assert.equal(state.schedule.enabled, false)
  assert.deepEqual(state.items, pruned.items)
})

test('cancellation between managed files discards the staged snapshot before another stream opens', async t => {
  const { url, token, data, backupDirectory } = await setup(t)
  await managedEdition(url(), token, 'First.epub', epub)
  await managedEdition(url(), token, 'Second.pdf', Buffer.from('%PDF-1.5\ncoast\n%%EOF'))
  const controller = new AbortController()
  const files = []
  await assert.rejects(createSnapshot({
    root: await realpath(backupDirectory), data: await realpath(data), source: join(data, 'native.sqlite'),
    id: '11111111-1111-1111-1111-111111111111', kind: 'manual', created: new Date().toISOString(),
    signal: controller.signal, progress: state => {
      files.push(state.files)
      controller.abort()
    },
  }), { name: 'AbortError' })
  assert.deepEqual(files, [1])
  assert.deepEqual(await readdir(backupDirectory), [])
})

test('cancel is specific to the active job and a cancelled backup is never published', async t => {
  const { request, finish, backupDirectory } = await setup(t)
  const { job } = await request('', 'POST', {})
  await request('', 'POST', {}, 409)
  await request('/00000000-0000-0000-0000-000000000000/cancel', 'POST', {}, 409)
  await request('/' + job.id + '/cancel', 'POST', {})
  assert.deepEqual((await finish('cancelled')).items, [])
  assert.deepEqual(await readdir(backupDirectory), [])
  await request('', 'POST', {})
  assert.equal((await finish()).items.length, 1)
})

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

test('multi-track BookDrop originals are copied and scanned media stays outside the snapshot', audio, async t => {
  const { media, start, api, login, rescan } = await fixture(t)
  const backupDirectory = join(media, 'backup')
  const bookdropFolder = join(media, 'inbox')
  const folder = join(bookdropFolder, 'Voyage')
  const scanned = join(media, 'read-only')
  await mkdir(folder, { recursive: true })
  await mkdir(backupDirectory)
  await mkdir(scanned)
  await writeFile(join(scanned, 'Shore.epub'), epub)
  const tracks = []
  for (const n of [1, 2]) {
    const path = join(folder, '0' + n + '.mp3')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 200 + ':duration=1', path])
    tracks.push(await readFile(path))
  }
  await start({ username: 'admin', password, backupDirectory, bookdropFolder, folders: [{ libraryId: 1, path: scanned }] })
  const token = await login('admin')
  await rescan(token)
  const post = (path, body) => api(path, { method: 'POST', token, body })
  let row
  for (let i = 0; i < 200 && !row; i++) {
    const inbox = await api('enve/bookdrop', { token })
    if (inbox.scan.state === 'completed') row = inbox.rows[0]
    if (!row) await delay(20)
  }
  assert.equal(row.trackCount, 2)
  const selection = { libraryId: 1, pathId: 1, fileIds: [row.id] }
  const { revision } = await post('enve/bookdrop/preview', selection)
  assert.equal((await post('enve/bookdrop/import', { ...selection, revision })).imported, 1)
  await post(base, {})
  let status
  for (let i = 0; i < 200; i++) {
    status = await api(base, { token })
    if (status.job.state !== 'running') break
    await delay(20)
  }
  assert.equal(status.job.state, 'completed')
  const [item] = status.items
  assert.equal(item.books, 2)
  assert.equal(item.external, 1)
  assert.equal(item.files, 2)
  const target = join(media, 'restored')
  await recoverSnapshot(join(backupDirectory, item.id), target)
  for (const bytes of tracks)
    assert.deepEqual(await readFile(join(target, 'books', 'objects', digest(bytes))), bytes)
  assert.deepEqual(await readFile(join(scanned, 'Shore.epub')), epub)
})

test('restart cleans only the interrupted copy and leaves unrelated partial folders untouched', async t => {
  const { data, start, stop, options, request, backupDirectory } = await setup(t)
  await stop()
  const id = '020dad0d-9efe-4ec3-8901-b340798af380'
  const partial = join(backupDirectory, '.' + id + '.partial')
  await mkdir(partial)
  await writeFile(join(partial, 'library-native.sqlite'), 'partial')
  await mkdir(join(backupDirectory, '.other.partial'))
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  try {
    const job = { id, state: 'running', action: 'create', files: 0, bytes: 0, started: new Date().toISOString() }
    db.prepare('INSERT INTO local_backup_status VALUES(?,?)').run(digest(await realpath(backupDirectory)), JSON.stringify(job))
  } finally {
    db.close()
  }
  await start(options)
  assert.match((await request()).job.message, /Interrupted/)
  for (let i = 0; i < 100 && (await readdir(backupDirectory)).length > 1; i++) await delay(20)
  assert.deepEqual(await readdir(backupDirectory), ['.other.partial'])
})

test('backup placement must be separate from data, scanner mounts and inboxes', async t => {
  const { data, media } = await fixture(t)
  const db = new DatabaseSync(join(data, 'placement.sqlite'))
  try {
    for (const backupDirectory of [data, join(data, 'snapshots'), media, join(media, 'private')])
      assert.throws(() => localBackups(db, data, { backupDirectory, folders: [{ libraryId: 1, path: media }] }), /separate/)
    assert.throws(() => localBackups(db, data, { backupDirectory: media, bookdropFolder: media }), /separate/)
    assert.throws(() => localBackups(db, data, { backupDirectory: media, mediaRoots: [{ name: 'Books', path: media }] }), /separate/)
  } finally {
    db.close()
  }
})

test('snapshots preserve both the active archive and the first managed original after metadata writes', async t => {
  const { api, token, request, finish, url, media, backupDirectory } = await setup(t)
  const id = await managedEdition(url(), token, 'Coast.epub', epub)
  const root = 'books/' + id
  await api(root + '/metadata', { token, method: 'PATCH', body: { title: 'The Coast' } })
  const path = root + '/embedded-metadata'
  const { revision } = await api(path, { token })
  await api(path, { token, method: 'POST', body: { revision, action: 'write', fields: ['title'] } })
  await request('', 'POST', {})
  const { items: [snapshot] } = await finish()
  assert.equal(snapshot.files, 2)
  const target = join(media, 'recovered')
  await recoverSnapshot(join(backupDirectory, snapshot.id), target)
  const db = new DatabaseSync(join(target, 'library-native.sqlite'), { readOnly: true })
  try {
    const file = db.prepare('SELECT hash FROM local_books WHERE id=?').get(id)
    const original = db.prepare('SELECT hash FROM local_file_originals WHERE book=?').get(id)
    assert.notEqual(file.hash, original.hash)
    const objects = join(target, 'books', 'objects')
    assert.deepEqual(await readFile(join(objects, original.hash)), epub)
    assert.equal(digest(await readFile(join(objects, file.hash))), file.hash)
  } finally {
    db.close()
  }
})
