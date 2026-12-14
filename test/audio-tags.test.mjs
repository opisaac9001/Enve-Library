import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { audioTagging } from '../lib/audio-tags.mjs'
import { digest } from '../lib/common.mjs'
import { audioInfo, recordingFingerprint } from '../lib/local-audio.mjs'
import { coverImage, fixture, managedEdition, password } from './standalone-fixture.mjs'

const requirements = { skip: !audioTagging && 'Python 3 with Mutagen required' }

function track(file, index = 1) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=3:frequency=' + (300 + index * 100),
    '-metadata', 'title=Part ' + index, '-metadata', 'artist=Original ' + index, '-metadata', 'track=' + index,
    ...(file.endsWith('.ogg') ? ['-c:a', 'flac'] : []), file])
  return readFile(file)
}

async function setup(t) {
  const env = await fixture(t)
  const backupDirectory = join(env.media, 'backups')
  await mkdir(backupDirectory)
  const start = () => env.start({ username: 'admin', password, backupDirectory }, undefined, { coverEncoder: 'ffmpeg' })
  await start()
  const token = await env.login('admin')
  const request = (path, method = 'GET', body, status = 200) => env.api(path, { token, method, body, status })
  const headers = { Authorization: 'Bearer ' + token }
  async function cover(id, color) {
    const revision = (await request('books/' + id)).coverArt.revision
    const response = await fetch(env.url() + 'books/' + id + '/cover', { method: 'PUT', body: coverImage(color),
      headers: { ...headers, 'If-Match': '"' + revision + '"' } })
    assert.equal(response.status, 200)
  }
  async function content(book, asset) {
    const res = await fetch(env.url() + 'audiobooks/' + book + '/assets/' + asset.assetId + '/content', { headers })
    assert.equal(res.status, 200)
    return Buffer.from(await res.arrayBuffer())
  }
  return { ...env, token, start, request, cover, content, headers, backupDirectory }
}

test('audio tag review binds artwork and text to a specific edition and preserves listening state', requirements, async t => {
  const f = await setup(t)
  const source = join(f.media, 'Coast.m4b')
  const bytes = await track(source)
  const id = await managedEdition(f.url(), f.token, 'Coast.m4b', bytes)
  const book = 'books/' + id
  const path = book + '/embedded-metadata'
  const audio = 'audiobooks/' + id + '/'
  const get = f.request
  assert.ok((await get('enve')).features.includes('audio-tags-v1'))
  const detail = await get(book)
  assert.ok(detail.canEmbedMetadata)
  const before = await get(audio + 'manifest')
  const url = f.url() + audio + 'assets/' + before.assets[0].assetId + '/content'
  const first = await fetch(url, { headers: { ...f.headers, Range: 'bytes=0-511' } })
  assert.equal(first.status, 206)
  const etag = first.headers.get('etag')
  assert.ok(etag)
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes.subarray(0, 512))
  assert.ok((await get('enve')).features.includes('audio-chapter-write-v1'))
  const initial = await get(path)
  assert.ok(!initial.changes.some(c => c.key === 'chapters'))
  const chapters = [{ title: 'A new chapter', startMs: 0 }, { title: 'Two', startMs: 1500 }]
  const edited = await get(audio + 'chapters', 'PUT', { chapterRevision: before.chapterRevision, chapters })
  const position = await get(audio + 'playback-state', 'PUT', {
    assetId: before.assets[0].assetId, positionMs: 1280, baseRevision: 0, manifestRevision: before.revision,
    operationId: crypto.randomUUID(), capturedAt: new Date().toISOString(),
  })
  await get(audio + 'bookmarks', 'POST', { clientId: 'player', title: 'Here', positionMs: 1111 })
  const bookmarks = await get(audio + 'bookmarks')
  await get(book + '/metadata', 'PATCH', { title: 'Shallows • 海', tags: ['Travel', 'Water'], publisher: 'Beach', narrators: ['First Voice', 'Second Voice'] })
  const write = (revision, fields, status = 200) => get(path, 'POST', { action: 'write', fields, revision }, status)
  await write(initial.revision, ['title'], 409)
  const preview = await get(path)
  assert.deepEqual(preview.changes.find(c => c.key === 'chapters').after[0].chapters, chapters)
  assert.equal(preview.audio.trackCount, 1)
  assert.equal(preview.changes.find(c => c.key === 'title').before, 'Part 1')
  await f.cover(id, 'red')
  await write(preview.revision, ['title'], 409)
  const review = await get(path)
  assert.match(review.changes.find(c => c.key === 'cover').afterImage, /^data:image\/jpeg;base64,/)
  await write(review.revision, ['title', 'title'], 400)
  await write(review.revision, ['title', 'unknown'], 400)
  await get('enve/admin/accounts', 'POST', { username: 'editor', email: 'editor@example.invalid', password,
    permissions: { canEditMetadata: true }, libraryIds: [1] }, 201)
  const editor = await f.login('editor')
  await f.api(path, { token: editor, status: 403 })
  await f.api(path, { token: editor, method: 'POST', body: { action: 'write', revision: review.revision, fields: ['title'] }, status: 403 })
  assert.equal((await write(review.revision, ['title', 'tags', 'cover'])).status, 'written')
  const after = await get(audio + 'manifest')
  assert.equal(after.revision, before.revision)
  assert.equal(after.chapterRevision, edited.chapterRevision)
  assert.deepEqual(after.chapters, chapters)
  assert.deepEqual(await get(audio + 'playback-state'), position)
  assert.deepEqual(await get(audio + 'bookmarks'), bookmarks)
  assert.equal((await get(book)).files[0].version, detail.files[0].version)
  const changed = await f.content(id, before.assets[0])
  const resume = await fetch(url, { headers: { ...f.headers, Range: 'bytes=512-', 'If-Range': etag } })
  assert.equal(resume.status, 200)
  assert.notEqual(resume.headers.get('etag'), etag)
  assert.deepEqual(Buffer.from(await resume.arrayBuffer()), changed)
  assert.equal(changed.length, after.assets[0].sizeBytes)
  assert.notDeepEqual(changed, bytes)
  const target = join(f.media, 'Changed.m4b')
  await writeFile(target, changed)
  assert.equal(await recordingFingerprint(source), await recordingFingerprint(target))
  const info = await audioInfo(target)
  assert.deepEqual(info.info.chapters, [])
  assert.equal(info.metadata.title, 'Shallows • 海')
  assert.ok(info.cover)
  const remaining = await get(path)
  assert.ok(remaining.canRestore)
  assert.ok(remaining.changes.some(c => c.key === 'publisher'))
  assert.ok(!remaining.changes.some(c => ['title', 'tags', 'cover'].includes(c.key)))
  await f.cover(id, 'blue')
  const again = await get(path)
  assert.ok(again.changes.find(c => c.key === 'cover').beforeImage)
  await write(again.revision, again.changes.map(c => c.key))
  assert.deepEqual((await get(path)).changes, [])
  await writeFile(target, await f.content(id, before.assets[0]))
  assert.deepEqual((await audioInfo(target)).metadata.narrator, ['First Voice', 'Second Voice'])
  await get(path, 'POST', { action: 'restore', revision: (await get(path)).revision })
  assert.deepEqual(await f.content(id, before.assets[0]), bytes)
  assert.deepEqual(await get(audio + 'manifest'), edited)
  assert.equal((await get(book)).title, 'Shallows • 海')
})

test('mixed audio edits commit together, keep track titles and restore the exact set after restart', requirements, async t => {
  const f = await setup(t)
  const base = 'enve/uploads/audiobooks'
  const names = ['01.mp3', '02.m4a', '03.flac', '04.wav', '05.ogg', '06.opus']
  const files = await Promise.all(names.map((name, i) => track(join(f.media, name), i + 1)))
  const { id: upload } = await f.request(base, 'POST', { title: 'Sea Glass', libraryId: 1, pathId: 1,
    tracks: names.map((name, i) => ({ name, bytes: files[i].length, lastModified: i })) }, 201)
  for (const [i, file] of files.entries()) {
    const response = await fetch(f.url() + base + '/' + upload + '/tracks/' + i,
      { method: 'PUT', headers: { ...f.headers, 'Content-Type': 'application/octet-stream' }, body: file })
    assert.equal(response.status, 200)
  }
  const { bookId } = await f.request(base + '/' + upload + '/finish', 'POST', {}, 201)
  const path = 'books/' + bookId + '/embedded-metadata'
  const manifest = () => f.request('audiobooks/' + bookId + '/manifest')
  const before = await manifest()
  const chapters = [
    { title: 'Intro', startMs: 0 }, { title: 'A crossing', startMs: 1123 },
    { title: '海 #1; = \\ Tide', startMs: before.assets[1].startMs + 12 },
    { title: 'The shore', startMs: before.assets[2].startMs },
  ]
  const edited = await f.request('audiobooks/' + bookId + '/chapters', 'PUT', { chapterRevision: before.chapterRevision, chapters })
  await f.cover(bookId, 'teal')
  const review = await f.request(path)
  assert.equal(review.audio.trackCount, files.length)
  assert.ok(!review.changes.some(c => c.key === 'title'))
  assert.ok(review.changes.find(c => c.key === 'authors').mixed)
  const changes = review.changes.find(c => c.key === 'chapters')
  assert.deepEqual(changes.after.map(c => c.filename), names)
  assert.deepEqual(changes.after[0].chapters, chapters.slice(0, 2))
  assert.deepEqual(changes.after[1].chapters, [{ title: 'A crossing', startMs: 0 }, { title: chapters[2].title, startMs: 12 }])
  for (const entry of changes.after.slice(2)) assert.deepEqual(entry.chapters, [{ title: 'The shore', startMs: 0 }])
  const write = { action: 'write', revision: review.revision, fields: ['album', 'authors', 'cover', 'chapters'] }
  const object = join(f.data, 'books', 'objects', digest(files.at(-1)))
  await writeFile(object, Buffer.from('broken'))
  await f.request(path, 'POST', write, 409)
  await writeFile(object, files.at(-1))
  assert.deepEqual(await f.content(bookId, before.assets[0]), files[0])
  await f.request(path, 'POST', write)
  const after = await manifest()
  assert.equal(before.revision, after.revision)
  assert.deepEqual(after.chapters, chapters)
  assert.ok(!(await f.request(path)).changes.some(c => c.key === 'chapters'))
  for (const [i, asset] of after.assets.entries()) {
    const bytes = await f.content(bookId, asset)
    assert.equal(bytes.length, asset.sizeBytes)
    const target = join(f.media, 'out' + names[i])
    await writeFile(target, bytes)
    const info = await audioInfo(target)
    assert.deepEqual(info.info.chapters, changes.after[i].chapters.map(c => ({ title: c.title, startTimeMs: c.startMs })))
    assert.equal(info.album, 'Sea Glass')
    assert.equal(info.metadata.title, 'Part ' + (i + 1))
    assert.ok(info.cover, names[i])
  }
  const backups = 'enve/admin/backups'
  await f.request(backups, 'POST', {})
  for (let i = 0; i < 300 && (await f.request(backups)).job?.state === 'running'; i++) await delay(20)
  const result = await f.request(backups)
  assert.equal(result.job.state, 'completed')
  assert.equal(result.items[0].files, 2 * files.length)
  await f.stop()
  await f.start()
  const restore = await f.request(path)
  assert.ok(restore.canRestore)
  await f.request(path, 'POST', { action: 'restore', revision: restore.revision })
  for (const [i, asset] of before.assets.entries()) assert.deepEqual(await f.content(bookId, asset), files[i])
  assert.deepEqual(await manifest(), edited)
  const restored = await f.request(path)
  assert.ok(!restored.canRestore)
  await f.request(path, 'POST', { ...write, fields: ['album'], revision: restored.revision })
  assert.ok((await f.request(path)).canRestore)
  assert.ok(!(await readdir(join(f.data, 'books'))).some(name => name.startsWith('.embed-')))
})

test('long chapter lists survive an ID3 table split and a subsequent replacement', requirements, async t => {
  const f = await setup(t)
  const bytes = await track(join(f.media, 'Long.mp3'))
  const id = await managedEdition(f.url(), f.token, 'Long.mp3', bytes)
  const path = 'books/' + id + '/embedded-metadata'
  const audio = 'audiobooks/' + id + '/'
  const chapters = Array.from({ length: 270 }, (_, i) => ({ title: 'Marker ' + i, startMs: i * 9 }))
  chapters[0].title = 'Opening credits before the first scene'
  for (const list of [chapters, chapters.slice(0, 2)]) {
    const { chapterRevision } = await f.request(audio + 'manifest')
    await f.request(audio + 'chapters', 'PUT', { chapterRevision, chapters: list })
    const review = await f.request(path)
    const change = review.changes.find(c => c.key === 'chapters')
    assert.equal(change.before[0].chapters.length, list === chapters ? 0 : chapters.length)
    await f.request(path, 'POST', { action: 'write', revision: review.revision, fields: ['chapters'] })
    assert.ok(!(await f.request(path)).changes.some(c => c.key === 'chapters'))
  }
})

test('MP4 chapter writes keep long UTF-8 titles and decline extra audio streams', requirements, async t => {
  const f = await setup(t)
  const source = join(f.media, 'Narration.m4b')
  const mono = await track(source)
  const dual = join(f.media, 'Dual.m4b')
  execFileSync('ffmpeg', ['-v', 'error', '-i', source, '-map', '0:a', '-map', '0:a', '-c', 'copy', dual])
  for (const multiple of [true, false]) {
    const data = multiple ? await readFile(dual) : mono
    const id = await managedEdition(f.url(), f.token, multiple ? 'Dual.m4b' : 'Narration.m4b', data)
    const path = 'books/' + id + '/embedded-metadata'
    const audio = 'audiobooks/' + id + '/'
    const { chapterRevision, assets } = await f.request(audio + 'manifest')
    const chapters = [{ title: '海'.repeat(100), startMs: 0 }, { title: 'After', startMs: 2017 }]
    await f.request(audio + 'chapters', 'PUT', { chapterRevision, chapters })
    const review = await f.request(path)
    assert.equal(review.changes.some(c => c.key === 'chapters'), !multiple)
    assert.equal(Boolean(review.audio.chapterNotice), multiple)
    await f.request(path, 'POST', { action: 'write', revision: review.revision, fields: ['chapters'] }, multiple ? 400 : 200)
    if (multiple) assert.deepEqual(await f.content(id, assets[0]), data)
    else assert.ok(!(await f.request(path)).changes.some(c => c.key === 'chapters'))
  }
})
