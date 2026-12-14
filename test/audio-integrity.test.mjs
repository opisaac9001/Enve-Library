import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const incomplete = /incomplete|truncated/i
const encoders = {
  m4b: ['-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart'],
  wav: ['-ar', '8000', '-c:a', 'pcm_s16le'],
  mp3: ['-c:a', 'libmp3lame', '-b:a', '32k'],
}

async function sound(path, n) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=8', '-ac', '1',
    '-metadata', 'artist=Robin West', '-metadata', 'title=Wave ' + n, ...encoders[path.split('.').pop()], path])
  return readFile(path)
}

// Each cut keeps the header intact so only the payload length betrays the truncation.
function cut(name, bytes) {
  const format = name.split('.').pop()
  if (format === 'm4b') {
    assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'))
    return bytes.subarray(0, bytes.length >> 1)
  }
  if (format === 'wav') {
    assert.equal(bytes.toString('latin1', 8, 12), 'WAVE')
    return bytes.subarray(0, bytes.length >> 1)
  }
  const info = bytes.indexOf('Info')
  assert.ok(info > 0 && info < 4096)
  return bytes.subarray(0, bytes.length - Math.floor(bytes.length / 3))
}

async function truncated(path, n) {
  const original = await sound(path, n)
  const partial = cut(path, original)
  await writeFile(path, partial)
  return { path, original, partial }
}

function rows(data) {
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  try {
    return ['local_books', 'local_audio_tracks'].map(table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n)
  } finally {
    db.close()
  }
}

function player({ api, url }, token) {
  const manifest = book => api('audiobooks/' + book.id + '/manifest', { token })
  return {
    chapters: async book => (await manifest(book)).chapters.map(c => c.title),
    bytes: async book => Promise.all((await manifest(book)).assets.map(async asset => {
      const response = await fetch(url() + 'audiobooks/' + book.id + '/assets/' + asset.assetId + '/content',
        { headers: { Authorization: 'Bearer ' + token } })
      assert.equal(response.status, 200)
      return Buffer.from(await response.arrayBuffer())
    })),
  }
}

const restore = files => Promise.all(files.map(file => writeFile(file.path, file.original)))

test('a first folder scan holds truncated M4B, WAV and untagged MP3 tracks until a rescan finds them complete', audio, async t => {
  const env = await fixture(t)
  const { media } = env
  for (const name of ['Harbor', 'Signal', 'Tide']) await mkdir(join(media, name))
  await sound(join(media, 'Tide', '01.mp3'), 1)
  await sound(join(media, 'Tide', '02.mp3'), 2)
  const cuts = [
    await truncated(join(media, 'Tide', '03.mp3'), 3),
    await truncated(join(media, 'Harbor', 'Harbor.m4b'), 5),
    await truncated(join(media, 'Signal', 'Signal.wav'), 6),
  ]
  await sound(join(media, 'Elsewhere.mp3'), 4)
  await env.start({ username: 'admin', password, folders: env.folders })
  const token = await env.login('admin')
  const { chapters, bytes } = player(env, token)
  const books = async () => (await env.query(token)).items

  for (let n = 0; n < 2; n++) {
    const held = await env.rescan(token)
    assert.deepEqual([held.added, held.errors], [n ? 0 : 1, 3])
    assert.equal(held.issues.length, 3)
    for (const issue of held.issues) assert.match(issue.reason, incomplete)
    assert.deepEqual((await books()).map(b => b.title), ['Wave 4'])
    assert.equal(rows(env.data)[0], 1)
  }

  await restore(cuts)
  const ready = await env.rescan(token)
  assert.deepEqual([ready.added, ready.errors], [3, 0])
  const found = await books()
  assert.equal(found.length, 4)
  const titles = found.map(b => b.title)
  for (const title of ['Wave 4', 'Wave 5', 'Wave 6']) assert.ok(titles.includes(title))
  const tide = found.find(b => !['Wave 4', 'Wave 5', 'Wave 6'].includes(b.title))
  assert.deepEqual(await chapters(tide), ['Wave 1', 'Wave 2', 'Wave 3'])
  const tracks = await Promise.all(['01', '02', '03'].map(n => readFile(join(media, 'Tide', n + '.mp3'))))
  assert.deepEqual(await bytes(tide), tracks)
  assert.deepEqual(await bytes(found.find(b => b.title === 'Wave 5')), [cuts[1].original])
  assert.deepEqual(await bytes(found.find(b => b.title === 'Wave 6')), [cuts[2].original])
  const again = await env.rescan(token)
  assert.deepEqual([again.added, again.errors], [0, 0])
  assert.equal((await books()).length, 4)
})

test('BookDrop holds a multitrack folder with a truncated middle track and a cut M4B until both are complete', audio, async t => {
  const env = await fixture(t)
  const folder = join(env.media, 'Ocean')
  await mkdir(folder)
  await sound(join(folder, '01.mp3'), 1)
  const cuts = [
    await truncated(join(folder, '02.mp3'), 2),
    await truncated(join(env.media, 'Drift.m4b'), 7),
  ]
  await sound(join(folder, '03.mp3'), 3)
  const options = { bookdropFolders: [{ libraryId: 1, path: env.media }] }
  await env.start({ username: 'admin', password, ...options })
  const token = await env.login('admin')
  const { chapters, bytes } = player(env, token)
  const post = (path, body, status = 200) => env.api('enve/' + path, { token, method: 'POST', body, status })
  const queue = async (rescan = false) => {
    if (rescan) await post('bookdrop/rescan', { libraryId: 1 })
    for (let i = 0; i < 500; i++) {
      const value = await env.api('enve/bookdrop', { token })
      if (value.scan.state === 'completed') return value
      await delay(15)
    }
    assert.fail('BookDrop did not finish')
  }

  for (const rescan of [false, true]) {
    const held = await queue(rescan)
    assert.equal(held.total, 0)
    assert.equal(held.scan.issues.length, 2)
    for (const issue of held.scan.issues) assert.match(issue.reason, incomplete)
  }
  assert.deepEqual((await env.query(token)).items, [])
  assert.deepEqual(rows(env.data), [0, 0])

  await restore(cuts)
  const ready = await queue(true)
  assert.deepEqual([ready.scan.errors, ready.total], [0, 2])
  const group = ready.rows.find(row => row.trackCount)
  assert.equal(group.trackCount, 3)
  const single = ready.rows.find(row => row !== group)
  for (const row of [group, single]) {
    const request = { libraryId: 1, pathId: 1, fileIds: [row.id] }
    const { revision } = await post('bookdrop/preview', request)
    assert.equal((await post('bookdrop/import', { ...request, revision })).imported, 1)
  }
  const found = (await env.query(token)).items
  assert.equal(found.length, 2)
  const drift = found.find(b => b.title === 'Wave 7')
  const ocean = found.find(b => b !== drift)
  assert.deepEqual(await chapters(ocean), ['Wave 1', 'Wave 2', 'Wave 3'])
  const tracks = await Promise.all(['01', '02', '03'].map(n => readFile(join(folder, n + '.mp3'))))
  assert.deepEqual(await bytes(ocean), tracks)
  assert.deepEqual(await bytes(drift), [cuts[1].original])
})

test('managed uploads reject truncated single and multitrack audiobooks with incomplete_audio and accept the complete retry', audio, async t => {
  const env = await fixture(t)
  await env.start({ username: 'admin', password, folders: [] })
  const token = await env.login('admin')
  const { chapters, bytes } = player(env, token)
  const route = 'enve/uploads/audiobooks'
  const send = async (method, path, body, status) => {
    const response = await fetch(env.url() + path, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' }, body,
    })
    const payload = await response.json()
    assert.equal(response.status, status, JSON.stringify(payload))
    return payload
  }
  const single = (name, data, status) =>
    send('POST', 'enve/uploads?' + new URLSearchParams({ libraryId: 1, pathId: 1, filename: name }), data, status)
  const rejected = payload => {
    assert.equal(payload.code, 'incomplete_audio')
    assert.match(payload.message, incomplete)
  }
  const stray = async () => (await readdir(env.data, { recursive: true }))
    .filter(path => !path.startsWith('enve-uploads') && /\.(m4b|mp3|wav)$/i.test(path))
  const scratch = join(env.media, 'scratch')
  await mkdir(scratch)

  const harbor = await truncated(join(scratch, 'Harbor.m4b'), 5)
  rejected(await single('Harbor.m4b', harbor.partial, 422))
  assert.deepEqual((await env.query(token)).items, [])
  assert.deepEqual(rows(env.data), [0, 0])
  assert.deepEqual(await stray(), [])
  const { bookId } = await single('Harbor.m4b', harbor.original, 201)
  const [book] = (await env.query(token)).items
  assert.equal(book.id, bookId)
  assert.deepEqual(await bytes(book), [harbor.original])

  const files = [
    { name: '01.mp3', bytes: await sound(join(scratch, '01.mp3'), 1) },
    { name: '02.wav', ...await truncated(join(scratch, '02.wav'), 2) },
    { name: '03.mp3', ...await truncated(join(scratch, '03.mp3'), 3) },
  ].map(file => ({ name: file.name, partial: file.partial ?? file.bytes, original: file.original ?? file.bytes }))
  const manifest = key => ({ libraryId: 1, pathId: 1, title: 'Sea Glass',
    tracks: files.map((file, i) => ({ name: file.name, bytes: file[key].length, lastModified: i + 1 })) })
  const upload = async key => {
    const { id } = await env.api(route, { token, method: 'POST', body: manifest(key), status: 201 })
    for (const [index, file] of files.entries()) await send('PUT', route + '/' + id + '/tracks/' + index, file[key], 200)
    return id
  }
  const finish = (id, status) => env.api(route + '/' + id + '/finish', { token, method: 'POST', body: {}, status })

  const before = [rows(env.data), await stray()]
  const partial = await upload('partial')
  rejected(await finish(partial, 422))
  assert.deepEqual((await env.query(token)).items.map(b => b.id), [bookId])
  assert.deepEqual([rows(env.data), await stray()], before)
  await env.api(route + '/' + partial, { token, method: 'DELETE', status: 204 })

  const complete = await upload('original')
  const saved = await finish(complete, 201)
  assert.deepEqual(await env.api(route, { token }), [])
  const sea = (await env.query(token)).items.find(b => b.id === saved.bookId)
  assert.equal(sea.title, 'Sea Glass')
  assert.deepEqual(await chapters(sea), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(await bytes(sea), files.map(file => file.original))
  assert.deepEqual(await readdir(join(env.data, 'enve-uploads')), [])
})
