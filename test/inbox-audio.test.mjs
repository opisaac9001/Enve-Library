import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

function sound(path, n, tags = []) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=1',
    ...['album=Sea Glass', 'artist=Robin West', 'title=Wave ' + n, 'composer=Reader ' + n, ...tags].flatMap(t => ['-metadata', t]), path])
}

async function inbox(t, arrange) {
  const env = await fixture(t)
  const { media, start, login, api } = env
  const folder = join(media, 'Ocean')
  await mkdir(folder)
  await arrange(folder)
  const options = { bookdropFolders: [{ libraryId: 1, path: media }] }
  await start({ username: 'admin', password, ...options })
  const token = await login('admin')
  const post = (path, body, status = 200) => api('enve/' + path, { token, method: 'POST', body, status })
  const queue = async (rescan = false) => {
    if (rescan) await post('bookdrop/rescan', { libraryId: 1 })
    for (let i = 0; i < 500; i++) {
      const value = await api('enve/bookdrop', { token })
      if (value.scan.state === 'completed') return value
      assert.equal(value.scan.state, 'running')
      await delay(15)
    }
    assert.fail('BookDrop did not finish')
  }
  const review = async id => {
    const request = { libraryId: 1, pathId: 1, fileIds: [id] }
    const { revision, items } = await post('bookdrop/preview', request)
    return { request: { ...request, revision }, item: items[0] }
  }
  return { ...env, options, token, folder, post, queue, review }
}

test('BookDrop imports a mixed-format disc set atomically with original audio, chapter order and library moves', audio, async t => {
  const files = []
  const { start, stop, api, media, url, query, options, token, queue, review, post, data } = await inbox(t, async folder => {
    for (const disc of ['Disc 2', 'Disc 1']) await mkdir(join(folder, disc))
    files.push(join(folder, 'Disc 1', '01.mp3'), join(folder, 'Disc 1', '02.flac'), join(folder, 'Disc 2', '01.mp3'))
    files.forEach((path, i) => sound(path, i + 1))
  })
  const originals = await Promise.all(files.map(path => readFile(path)))
  assert.ok((await api('enve')).features.includes('bookdrop-audiobooks-v1'))
  const result = await queue()
  assert.equal(result.scan.visited, 3)
  assert.equal(result.scan.errors, 0)
  assert.equal(result.total, 1)
  const [row] = result.rows
  assert.equal(row.trackCount, 3)
  assert.equal(row.title, 'Sea Glass')
  assert.equal(row.fileSize, originals.reduce((n, file) => n + file.length, 0))
  const { item, request } = await review(row.id)
  assert.deepEqual(item.tracks, [
    { fileName: '01.mp3', disc: 1, track: 1 },
    { fileName: '02.flac', disc: 1, track: 2 },
    { fileName: '01.mp3', disc: 2, track: 1 },
  ])
  assert.ok(!JSON.stringify(item).includes('Disc 1/'))
  const edits = [{ id: row.id, metadata: { title: 'Sea Glass (Unabridged)', tags: ['Waves'] } }]
  assert.equal((await post('bookdrop/import', { ...request, edits })).imported, 1)
  assert.equal((await queue(true)).total, 0)
  assert.deepEqual(await Promise.all(files.map(path => readFile(path))), originals)
  const [book] = (await query(token)).items
  assert.equal(book.title, 'Sea Glass (Unabridged)')
  assert.deepEqual(book.narrators, ['Reader 1', 'Reader 2', 'Reader 3'])
  assert.deepEqual(book.tags, ['Waves'])
  const narrators = await api('enve/contributors?role=narrator&bookId=' + book.id, { token })
  assert.deepEqual(narrators.items.map(person => person.name), book.narrators)
  assert.ok(narrators.items.every(person => person.example.id === book.id && person.example.format === 'AUDIOBOOK'))
  const path = 'audiobooks/' + book.id
  const manifest = () => api(path + '/manifest', { token })
  const { assets, chapters, revision } = await manifest()
  assert.deepEqual(assets.map(a => a.format), ['mp3', 'flac', 'mp3'])
  assert.deepEqual(chapters.map(c => c.title), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(chapters.map(c => c.startMs), assets.map(a => a.startMs))
  await stop()
  await rm(media, { recursive: true })
  const filingDirectory = join(data, '..', 'Organized')
  await mkdir(filingDirectory)
  await start({ ...options, filingDirectory })
  const filing = { bookIds: [book.id], naming: 'title' }
  const plan = await post('admin/filing/preview', filing)
  const names = plan.items[0].files.map(file => file.name)
  assert.deepEqual(names.map(name => name.slice(-7)), ['001.mp3', '02.flac', '003.mp3'])
  await writeFile(join(filingDirectory, names[0]), originals[0])
  await post('admin/filing/apply', { ...filing, revision: plan.revision }, 409)
  const retry = await post('admin/filing/preview', filing)
  assert.equal(retry.requiredBytes, originals[1].length + originals[2].length)
  const filed = await post('admin/filing/apply', { ...filing, revision: retry.revision })
  assert.deepEqual(filed.items[0].files.map(file => file.status), ['present', 'copied', 'copied'])
  assert.deepEqual(await Promise.all(names.map(name => readFile(join(filingDirectory, name)))), originals)
  assert.equal((await manifest()).revision, revision)
  const asset = (i, extra = {}) => fetch(url() + path + '/assets/' + assets[i].assetId + '/content',
    { headers: { Authorization: 'Bearer ' + token, ...extra } })
  for (const [index, original] of originals.entries()) {
    const response = await asset(index)
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original)
  }
  const target = await post('admin/libraries', { name: 'Archive' }, 201)
  const move = { bookIds: [book.id], libraryId: target.id, folderId: target.id }
  const preview = await post('file-moves/preview', move)
  assert.equal(preview.items[0].fileCount, 3)
  assert.equal((await post('file-moves/apply', { ...move, revision: preview.revision })).items[0].status, 'moved')
  const response = await asset(1, { Range: 'bytes=27-75' })
  assert.equal(response.status, 206)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), originals[1].subarray(27, 76))
  assert.equal((await readdir(join(data, 'books', 'objects'))).length, 3)
})

test('a changed track or new directory entry invalidates review and duplicates keep edited metadata', audio, async t => {
  const { token, post, queue, folder, review, query } = await inbox(t, async folder => {
    sound(join(folder, '1.mp3'), 1)
    sound(join(folder, '2.mp3'), 2)
  })
  const old = await review((await queue()).rows[0].id)
  await writeFile(join(folder, 'info.txt'), 'Updated')
  await post('bookdrop/import', old.request, 409)
  const next = await review((await queue(true)).rows[0].id)
  await writeFile(join(folder, '2.mp3'), 'Partial')
  await post('bookdrop/import', next.request, 409)
  assert.equal((await query(token)).total, 0)
  assert.equal((await queue(true)).total, 0)
  await rm(join(folder, '2.mp3'))
  sound(join(folder, '2.mp3'), 2)
  const { request } = await review((await queue(true)).rows[0].id)
  await post('bookdrop/import', { ...request, edits: [{ id: request.fileIds[0], metadata: { title: 'Keep me' } }] })
  await rename(folder, folder + ' copy')
  const duplicate = await review((await queue(true)).rows[0].id)
  assert.equal((await post('bookdrop/import', duplicate.request)).duplicates, 1)
  assert.equal((await queue()).total, 0)
  const books = await query(token)
  assert.equal(books.total, 1)
  assert.equal(books.items[0].title, 'Keep me')
})

test('a shortened set stays out of the queue across partial rescans and requires a fresh review after the track changes', audio, async t => {
  const { queue, folder, options, start, stop, review, post } = await inbox(t, async folder => {
    for (let i = 1; i <= 3; i++) sound(join(folder, i + '.mp3'), i)
  })
  const complete = await queue()
  const { request } = await review(complete.rows[0].id)
  const last = join(folder, '3.mp3')
  await rename(last, last + '.part')
  for (let n = 0; n < 2; n++) {
    const partial = await queue(true)
    assert.equal(partial.total, 0)
    assert.match(partial.scan.issues[0].reason, /Missing audiobook/)
  }
  await stop()
  await start(options)
  assert.equal((await queue()).total, 0)
  await rename(last + '.part', last)
  const restored = await queue(true)
  assert.equal(restored.rows[0].trackCount, 3)
  assert.notEqual(restored.rows[0].id, complete.rows[0].id)
  await post('bookdrop/import', request, 409)
  const fresh = await review(restored.rows[0].id)
  assert.equal((await post('bookdrop/import', fresh.request)).imported, 1)
})

test('gaps, missing discs and track totals prevent incomplete first imports without blocking unrelated files', audio, async t => {
  const { queue, folder } = await inbox(t, async folder => {
    await mkdir(join(folder, 'Parts'))
    await mkdir(join(folder, 'Tagged'))
    await mkdir(join(folder, 'Single'))
    await mkdir(join(folder, 'Discs', 'Disc 1'), { recursive: true })
    await mkdir(join(folder, 'Discs', 'Disc 2'))
    sound(join(folder, 'Parts', '1.mp3'), 1)
    sound(join(folder, 'Parts', '3.mp3'), 3)
    sound(join(folder, 'Tagged', '1.mp3'), 1, ['track=1/3'])
    sound(join(folder, 'Tagged', '2.mp3'), 2, ['track=2/3'])
    sound(join(folder, 'Single', '1.mp3'), 1, ['track=1/2'])
    sound(join(folder, 'Discs', 'Disc 1', '1.mp3'), 1)
    await writeFile(join(folder, 'Map.pdf'), '%PDF-1.7')
  })
  const pending = await queue()
  assert.equal(pending.scan.errors, 4)
  assert.deepEqual(pending.rows.map(row => row.fileName), ['Map.pdf'])
  sound(join(folder, 'Parts', '2.mp3'), 2)
  const updated = await queue(true)
  assert.equal(updated.scan.errors, 3)
  assert.equal(updated.rows.find(row => row.fileName === 'Parts.mp3').trackCount, 3)
})

test('a scan waits for declared totals and missing numbers but still serves separate unnumbered books', audio, async t => {
  const { media, start, folders, login, rescan, query } = await fixture(t)
  const album = join(media, 'Numbered')
  const tags = join(media, 'Tagged')
  const loose = join(media, 'Loose')
  for (const path of [album, tags, loose]) await mkdir(path)
  sound(join(album, '1.mp3'), 1)
  sound(join(album, '3.mp3'), 3)
  sound(join(tags, '1.mp3'), 4, ['track=1/2'])
  sound(join(loose, 'One.mp3'), 5)
  sound(join(loose, 'Two.mp3'), 6)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const partial = await rescan(token)
  assert.deepEqual([partial.added, partial.errors], [2, 2])
  assert.deepEqual(partial.issues.map(i => i.name).sort(), ['1.mp3', 'Numbered'])
  sound(join(album, '2.mp3'), 2)
  sound(join(tags, '2.mp3'), 7, ['track=2/2'])
  const ready = await rescan(token)
  assert.deepEqual([ready.matched, ready.added, ready.errors], [2, 2, 0])
  assert.equal((await query(token)).total, 4)
})

test('a naming conflict keeps every track pending and removes the staged upload', audio, async t => {
  const { queue, review, post, data, query, token } = await inbox(t, async folder => {
    sound(join(folder, '..', 'Ocean.mp3'), 1)
    sound(join(folder, '01.mp3'), 2)
    sound(join(folder, '02.mp3'), 3)
  })
  const { rows } = await queue()
  const single = rows.find(row => !row.trackCount)
  const group = rows.find(row => row.trackCount)
  await post('bookdrop/import', (await review(single.id)).request)
  const staged = await review(group.id)
  const result = await post('bookdrop/import', staged.request)
  assert.equal(result.failed, 1)
  assert.equal((await query(token)).total, 1)
  assert.deepEqual((await queue(true)).rows, [group])
  assert.equal((await readdir(join(data, 'books', 'objects'))).length, 1)
  assert.deepEqual(await readdir(join(data, 'enve-uploads')), [])
})

test('grouped M4A storage keeps embedded chapters on the book timeline and reports its format', audio, async t => {
  const { token, queue, post, review, api, query } = await inbox(t, async folder => {
    const metadata = join(folder, 'chapters.txt')
    await writeFile(metadata, [';FFMETADATA1', '[CHAPTER]', 'TIMEBASE=1/1000', 'START=0', 'END=500', 'title=Morning',
      '[CHAPTER]', 'TIMEBASE=1/1000', 'START=500', 'END=1000', 'title=Evening', ''].join('\n'))
    for (const i of [1, 2]) {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + i * 100 + ':duration=1',
        '-f', 'ffmetadata', '-i', metadata, '-map_chapters', '1', '-c:a', 'aac', join(folder, i + '.m4a')])
    }
  })
  const { rows } = await queue()
  const { request } = await review(rows[0].id)
  assert.equal((await post('bookdrop/import', request)).imported, 1)
  const [book] = (await query(token)).items
  assert.equal(book.files[0].format, 'm4a')
  const { assets, chapters } = await api('audiobooks/' + book.id + '/manifest', { token })
  assert.deepEqual(chapters.map(c => c.title), ['Morning', 'Evening', 'Morning', 'Evening'])
  assert.deepEqual(chapters.map(c => c.startMs), [0, 500, assets[1].startMs, assets[1].startMs + 500])
})

test('an ambiguous folder stays separately selectable and requires explicit whole-book order', audio, async t => {
  const { api, token, queue, post, query, folder, start, stop, options, url } = await inbox(t, async dir => {
    sound(join(dir, 'Closing.mp3'), 3)
    sound(join(dir, 'Opening.flac'), 1)
    sound(join(dir, 'Middle.mp3'), 2)
  })
  assert.ok((await api('enve')).features.includes('bookdrop-track-order-v1'))
  const { rows, total } = await queue()
  assert.equal(total, 3)
  const { audioGroup, id } = rows[0]
  assert.equal(audioGroup.count, 3)
  assert.equal(audioGroup.name, 'Ocean')
  assert.ok(rows.every(file => file.audioGroup.id === audioGroup.id && !file.trackCount))
  const request = { libraryId: 1, pathId: 1, fileIds: [id], groupId: audioGroup.id }
  const { items, revision } = await post('bookdrop/preview', request)
  assert.equal(items.length, 1)
  assert.equal(items[0].requiresOrder, true)
  assert.equal(items[0].canReorder, true)
  assert.equal(items[0].metadata.title, 'Ocean')
  assert.deepEqual(items[0].tracks.map(track => track.fileName), ['Closing.mp3', 'Middle.mp3', 'Opening.flac'])
  assert.ok(items[0].tracks.every(track => track.track === null))
  assert.ok(!JSON.stringify(items).includes(folder))
  const order = [2, 1, 0]
  const apply = { ...request, revision, orders: [{ id, order }] }
  await post('bookdrop/import', { ...request, revision }, 400)
  await post('bookdrop/preview', { ...request, fileIds: rows.map(file => file.id) }, 400)
  await post('bookdrop/preview', { ...request, groupId: 'a'.repeat(64) }, 409)
  for (const bad of [[0, 1], [0, 0, 2], [0, 2, 3], [-1, 1, 2], [0, '1', 2], [0, 1.2, 2], [0, null, 2]]) {
    await post('bookdrop/import', { ...apply, orders: [{ id, order: bad }] }, 400)
  }
  await post('bookdrop/import', { ...apply, orders: [{ id: rows[1].id, order }] }, 400)
  await post('bookdrop/import', { ...apply, orders: [{ id, order }, { id, order }] }, 400)
  assert.equal((await query(token)).total, 0)
  assert.equal((await queue()).total, 3)
  const edits = [{ id, metadata: { title: 'The Ocean', authors: ['A. Writer'] } }]
  assert.equal((await post('bookdrop/import', { ...apply, edits })).imported, 1)
  assert.equal((await queue()).total, 0)
  await post('bookdrop/import', apply, 409)
  await stop()
  await start(options)
  assert.equal((await queue()).total, 0)
  const books = await query(token)
  assert.equal(books.total, 1)
  const [book] = books.items
  assert.equal(book.title, 'The Ocean')
  assert.deepEqual(book.authors, ['A. Writer'])
  assert.equal(book.files[0].format, 'flac')
  const { assets, chapters } = await api('audiobooks/' + book.id + '/manifest', { token })
  assert.deepEqual(chapters.map(c => c.title), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(assets.map(a => a.format), ['flac', 'mp3', 'mp3'])
  const first = await fetch(url() + 'audiobooks/' + book.id + '/assets/' + assets[0].assetId + '/content',
    { headers: { Authorization: 'Bearer ' + token } })
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), await readFile(join(folder, 'Opening.flac')))
})

test('a manual folder review covers all pages but cannot span unrelated folders or survive individual imports', audio, async t => {
  const { api, token, queue, review, post, query } = await inbox(t, async folder => {
    const other = join(folder, '..', 'Sun')
    await mkdir(other)
    const sample = join(folder, 'Bird.mp3')
    sound(sample, 1)
    const bytes = await readFile(sample)
    for (let i = 1; i <= 31; i++) await writeFile(join(folder, 'Cloud' + i + '.mp3'), bytes)
    sound(join(other, 'East.mp3'), 2)
    sound(join(other, 'West.mp3'), 3)
  })
  const page = await queue()
  assert.equal(page.total, 34)
  const second = await api('enve/bookdrop?page=1', { token })
  const entry = second.rows.find(row => row.audioGroup.name === 'Ocean')
  const other = second.rows.find(row => row.audioGroup.name === 'Sun')
  const request = { libraryId: 1, pathId: 1, fileIds: [entry.id], groupId: entry.audioGroup.id, page: 1 }
  await post('bookdrop/preview', { ...request, page: 0 }, 409)
  await post('bookdrop/preview', { ...request, fileIds: [other.id] }, 409)
  const { items, revision } = await post('bookdrop/preview', request)
  assert.equal(items[0].tracks.length, 32)
  assert.equal(items[0].tracks[2].fileName, 'Cloud2.mp3')
  assert.equal(items[0].tracks.at(-1).fileName, 'Cloud31.mp3')
  const one = await review(page.rows[0].id)
  assert.equal(one.item.tracks, undefined)
  await post('bookdrop/import', { ...one.request, orders: [{ id: one.item.id, order: [0] }] }, 400)
  assert.equal((await post('bookdrop/import', one.request)).imported, 1)
  const order = items[0].tracks.map((_, i) => i)
  await post('bookdrop/import', { ...request, revision, orders: [{ id: entry.id, order }] }, 409)
  const remaining = await queue(true)
  assert.equal(remaining.total, 33)
  assert.ok(remaining.rows.every(row => row.audioGroup === undefined))
  assert.equal((await query(token)).total, 1)
})

test('numbered groups allow an alternate order with a reviewed revision and duplicate recognition', audio, async t => {
  const { token, api, queue, folder, review, post, query } = await inbox(t, async dir => {
    sound(join(dir, '1.mp3'), 1)
    sound(join(dir, '2.mp3'), 2)
  })
  async function reversed(rescan) {
    const { id } = (await queue(rescan)).rows[0]
    const { request, item } = await review(id)
    assert.equal(item.canReorder, true)
    assert.equal(item.requiresOrder, false)
    return post('bookdrop/import', { ...request, orders: [{ id, order: [1, 0] }] })
  }
  assert.equal((await reversed(false)).imported, 1)
  const [book] = (await query(token)).items
  const manifest = await api('audiobooks/' + book.id + '/manifest', { token })
  assert.deepEqual(manifest.chapters.map(c => c.title), ['Wave 2', 'Wave 1'])
  await rename(folder, folder + ' duplicate')
  assert.equal((await reversed(true)).duplicates, 1)
  assert.equal((await query(token)).total, 1)
})

test('unreadable files and changed track totals disable combining without hiding other recordings', audio, async t => {
  const { queue, folder, review } = await inbox(t, async dir => {
    await writeFile(join(dir, 'Bad.mp3'), 'broken')
    sound(join(dir, 'First.mp3'), 1, ['track=1/3'])
    sound(join(dir, 'Last.mp3'), 3)
  })
  const broken = await queue()
  assert.equal(broken.scan.errors, 1)
  assert.deepEqual(broken.rows.map(r => r.fileName), ['First.mp3', 'Last.mp3'])
  assert.ok(broken.rows.every(r => !r.audioGroup))
  assert.equal((await review(broken.rows[0].id)).item.metadata.totals, undefined)
  await rm(join(folder, 'Bad.mp3'))
  const partial = await queue(true)
  assert.equal(partial.scan.errors, 1)
  assert.deepEqual(partial.rows.map(r => r.fileName), ['Last.mp3'])
  sound(join(folder, 'Middle.mp3'), 2)
  const complete = await queue(true)
  assert.equal(complete.scan.errors, 0)
  assert.ok(complete.rows.every(r => r.audioGroup.count === 3))
})

test('a manual order binds hidden tracks and library access, then imports all pages together', audio, async t => {
  const { api, token, queue, post, query, login, folder } = await inbox(t, async dir => {
    const path = join(dir, 'Recording1.mp3')
    sound(path, 1)
    const bytes = await readFile(path)
    for (let i = 2; i <= 31; i++) await writeFile(join(dir, 'Recording' + i + '.mp3'), bytes)
    await writeFile(join(dir, '..', 'Unrelated.pdf'), '%PDF-1.7')
  })
  const prepare = async rescan => {
    const { rows } = await queue(rescan)
    const { id, audioGroup } = rows[0]
    const request = { libraryId: 1, pathId: 1, fileIds: [id], groupId: audioGroup.id }
    const { revision, items } = await post('bookdrop/preview', request)
    assert.equal(items[0].tracks.length, 31)
    const order = items[0].tracks.map((_, i) => i).reverse()
    return { request, apply: { ...request, revision, orders: [{ id, order }] } }
  }
  const { request, apply } = await prepare(false)
  await post('admin/libraries', { name: 'West' }, 201)
  await post('admin/accounts', {
    username: 'helper', name: 'Library helper', email: 'helper@example.invalid', password, libraryIds: [2],
    permissions: { canAccessBookdrop: true, canUpload: true },
  }, 201)
  const helper = await login('helper')
  for (const [action, body] of [['preview', request], ['import', apply]]) {
    await api('enve/bookdrop/' + action, { token: helper, method: 'POST', body, status: 403 })
  }
  const hidden = (await api('enve/bookdrop?page=1', { token })).rows.find(r => r.audioGroup)
  assert.ok(hidden)
  await writeFile(join(folder, hidden.fileName), Buffer.alloc(4))
  await post('bookdrop/import', apply, 409)
  assert.equal((await query(token)).total, 0)
  await rm(join(folder, hidden.fileName))
  sound(join(folder, hidden.fileName), 2)
  const fresh = await prepare(true)
  assert.notEqual(fresh.request.groupId, request.groupId)
  await post('bookdrop/import', apply, 409)
  assert.equal((await post('bookdrop/import', fresh.apply)).imported, 1)
  assert.deepEqual((await queue(true)).rows.map(r => r.fileName), ['Unrelated.pdf'])
  const books = await query(token)
  assert.equal(books.total, 1)
  const manifest = await api('audiobooks/' + books.items[0].id + '/manifest', { token })
  assert.equal(manifest.assets.length, 31)
  assert.equal(manifest.chapters.filter(c => c.title === 'Wave 2').length, 1)
})
