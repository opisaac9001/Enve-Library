import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fixture, password } from './standalone-fixture.mjs'

const route = 'enve/uploads/audiobooks'
const options = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

async function setup(t, scan = false) {
  const lab = await fixture(t)
  await lab.start({ username: 'admin', password, folders: scan ? lab.folders : [] })
  const admin = await lab.login('admin')
  const post = (path, body, status = 200, token = admin) => lab.api(path, { token, method: 'POST', body, status })
  const put = async (id, index, data, status = 200, token = admin) => {
    const response = await fetch(lab.url() + route + '/' + id + '/tracks/' + index, {
      method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body: data,
    })
    const payload = await response.json()
    assert.equal(response.status, status, JSON.stringify(payload))
    return payload
  }
  const pending = (token = admin) => lab.api(route, { token })
  const finish = (id, status = 201, token) => post(route + '/' + id + '/finish', {}, status, token)
  const cancel = (id, status = 204, token = admin) => lab.api(route + '/' + id, { method: 'DELETE', status, token })
  return { ...lab, admin, post, put, pending, finish, cancel }
}

function album(files) {
  return { libraryId: 1, pathId: 1, title: 'Sea Glass',
    tracks: files.map((file, i) => ({ name: i === 1 ? '02.flac' : '01.mp3', bytes: file.length, lastModified: i + 1 })) }
}

test('a reviewed audiobook resumes in order, preserves mixed formats and commits one book', options, async t => {
  const { media, post, put, api, query, url, start, stop, admin, finish, pending, data } = await setup(t)
  const features = (await api('enve')).features
  assert.ok(features.includes('audiobook-upload-v1'))
  const [library] = await api('enve/uploads/destinations', { token: admin })
  assert.equal(library.audiobookUpload.maxTracks, 500)
  assert.ok(library.audiobookUpload.formats.includes('flac'))
  assert.ok(!library.audiobookUpload.formats.includes('epub'))
  const files = []
  for (const i of [3, 2, 1]) {
    const path = join(media, i + (i === 2 ? '.flac' : '.mp3'))
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + i * 120 + ':duration=1',
      '-metadata', 'album=Untitled', '-metadata', 'title=Wave ' + i, '-metadata', 'composer=Reader ' + i, path])
    files.push(await readFile(path))
  }
  const body = album(files)
  const { id } = await post(route, body, 201)
  await put(id, 2, files[2])
  await put(id, 0, files[0])
  await put(id, 0, files[0])
  await put(id, 0, Buffer.alloc(files[0].length), 409)
  await finish(id, 409)
  assert.equal((await query(admin)).items.length, 0)
  await stop()
  await start({})
  const resumed = await post(route, body, 201)
  assert.equal(resumed.id, id)
  assert.deepEqual(resumed.uploaded, [0, 2])
  assert.equal((await pending())[0].completed, 2)
  assert.deepEqual(await api(route + '/' + id, { token: admin }), body)
  await put(id, 1, files[1])
  const { bookId } = await finish(id)
  assert.deepEqual(await pending(), [])
  assert.equal((await readdir(join(data, 'enve-uploads'))).length, 0)
  const { items } = await query(admin)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, bookId)
  assert.equal(items[0].title, 'Sea Glass')
  assert.deepEqual(items[0].narrators, ['Reader 3', 'Reader 2', 'Reader 1'])
  const path = 'audiobooks/' + bookId
  const { assets, chapters } = await api(path + '/manifest', { token: admin })
  assert.deepEqual(assets.map(item => item.format), ['mp3', 'flac', 'mp3'])
  assert.deepEqual(chapters.map(item => item.title), ['Wave 3', 'Wave 2', 'Wave 1'])
  assert.deepEqual(chapters.map(item => item.startMs), assets.map(item => item.startMs))
  for (const [index, asset] of assets.entries()) {
    const response = await fetch(url() + path + '/assets/' + asset.assetId + '/content',
      { headers: { Authorization: 'Bearer ' + admin } })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files[index])
  }
  const repeated = await post(route, body, 201)
  for (const [index, file] of files.entries()) await put(repeated.id, index, file)
  assert.equal((await finish(repeated.id)).bookId, bookId)
  assert.equal((await query(admin)).items.length, 1)
})

test('track uploads reject invalid manifests and isolate private files across accounts and permission changes', async t => {
  const { post, put, api, admin, login, cancel, finish, pending } = await setup(t)
  const files = [Buffer.from('one'), Buffer.from('two')]
  const body = album(files)
  const [first, second] = body.tracks
  for (const change of [{ title: '../outside' }, { tracks: [first] }, { tracks: Array(501).fill(first) },
    { tracks: [first, null] }, { tracks: [{ ...first, bytes: 0 }, second] },
    { tracks: [first, { ...second, name: 'disc/track.mp3' }] }])
    await post(route, { ...body, ...change }, 400)
  await post(route, { ...body, tracks: [{ ...first, bytes: 8 * 1024 ** 3 }, second] }, 413)
  await post(route, { ...body, tracks: [first, { ...second, name: 'issue.cbr' }] }, 415)
  const reader = await post('enve/admin/accounts', { username: 'guest', password, email: 'guest@example.invalid',
    permissions: { canUpload: true }, libraryIds: [1] }, 201)
  const token = await login('guest')
  const { id } = await post(route, body, 201, token)
  await put(id, 0, files[0], 404)
  await finish(id, 404)
  await cancel(id, 404)
  await api(route + '/' + id, { token: admin, status: 404 })
  assert.deepEqual(await pending(), [])
  await put(id, 2, files[0], 400, token)
  await put(id, 0, Buffer.from('longer'), 400, token)
  await put(id, 0, files[0], 200, token)
  await api('enve/admin/accounts/' + reader.id, { token: admin, method: 'PATCH',
    body: { revision: reader.revision, permissions: { canUpload: false } } })
  await put(id, 1, files[1], 403, token)
  await finish(id, 403, token)
  await api(route + '/' + id, { token, status: 403 })
  await cancel(id, 204, token)
  await cancel(id, 404, token)
})

test('tampered, unreadable or expired tracks cannot leave a partial book behind', options, async t => {
  const { data, post, put, finish, cancel, query, admin, pending } = await setup(t)
  const files = [Buffer.from('one'), Buffer.from('two')]
  const { id } = await post(route, album(files), 201)
  await put(id, 0, files[0])
  await put(id, 1, files[1])
  await finish(id, 422)
  await writeFile(join(data, 'enve-uploads', 'album-' + id, '1'), 'new')
  await finish(id, 409)
  assert.deepEqual((await query(admin)).items, [])
  await cancel(id)
  const next = await post(route, album(files), 201)
  await put(next.id, 0, files[0])
  const db = new DatabaseSync(join(data, 'native.sqlite'))
  try {
    db.prepare('UPDATE audio_uploads SET expires=0 WHERE id=?').run(next.id)
  } finally {
    db.close()
  }
  await finish(next.id, 404)
  assert.deepEqual(await pending(), [])
  const fresh = await post(route, album(files), 201)
  assert.notEqual(fresh.id, next.id)
  assert.deepEqual(fresh.uploaded, [])
  assert.deepEqual(await readdir(join(data, 'enve-uploads')), [])
})

test('uploading a scanned album keeps its identity and streams every track from managed storage', options, async t => {
  const { media, post, put, api, query, url, admin, rescan, finish } = await setup(t, true)
  const folder = join(media, 'Sea Glass')
  await mkdir(folder)
  const files = []
  for (const index of [1, 2]) {
    const path = join(folder, index === 1 ? '01.mp3' : '02.flac')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + index * 110 + ':duration=1', path])
    files.push(await readFile(path))
  }
  await rescan(admin)
  const { items } = await query(admin)
  assert.equal(items.length, 1)
  const { id } = await post(route, album(files), 201)
  for (const [index, file] of files.entries()) await put(id, index, file)
  const { bookId } = await finish(id)
  assert.equal(bookId, items[0].id)
  await rm(folder, { recursive: true })
  const path = 'audiobooks/' + bookId
  const { assets } = await api(path + '/manifest', { token: admin })
  assert.equal(assets.length, 2)
  for (const [index, asset] of assets.entries()) {
    const response = await fetch(url() + path + '/assets/' + asset.assetId + '/content',
      { headers: { Authorization: 'Bearer ' + admin } })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files[index])
  }
})

