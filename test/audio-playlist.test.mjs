import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }

function sound(path, n, album, track) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=1',
    ...['artist=Robin West', 'title=Wave ' + n, 'album=' + album, 'track=' + track].flatMap(t => ['-metadata', t]), path])
}

const playlist = (path, entries, eol = '\n') =>
  writeFile(path, ['#EXTM3U', ...entries.flatMap(entry => ['#EXTINF:1,' + entry, entry]), ''].join(eol), 'utf8')

function rows(data) {
  const db = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  try {
    const catalog = db.prepare('SELECT count(*) n FROM local_books').get()
    const scanned = db.prepare('SELECT coalesce(sum(json_array_length(files)),0) n FROM local_sources').get()
    const managed = db.prepare('SELECT count(*) n FROM local_audio_tracks').get()
    return [catalog.n, scanned.n + managed.n]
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

async function scanned(t, arrange) {
  const env = await fixture(t)
  await arrange(env.media)
  await env.start({ username: 'admin', password, folders: env.folders })
  const token = await env.login('admin')
  const books = async () => (await env.query(token)).items
  const titled = async () => Object.fromEntries((await books()).map(b => [b.title, b]))
  return { ...env, ...player(env, token), token, books, titled, scan: () => env.rescan(token) }
}

const read = paths => Promise.all(paths.map(path => readFile(path)))

test('folder playlists order ordinary, disc-folder and M4B tracks over filenames and tags, and stay stable on rescan', audio, async t => {
  const layout = {
    Ledger: ['03 Dusk.mp3', '01 Dawn.mp3', '02 Noon.mp3'],
    Voyage: ['Disc 1/Harbor.mp3', 'Disc 1/Café.mp3', 'Disc 2/Anchor.mp3'],
    Cove: ['Wane.m4b', 'Ebb.m4b', 'Flow.m4b'],
  }
  const { media, data, scan, titled, chapters, bytes } = await scanned(t, async media => {
    for (const dir of ['Ledger', 'Voyage/Disc 1', 'Voyage/Disc 2', 'Cove']) await mkdir(join(media, dir), { recursive: true })
    sound(join(media, 'Ledger', '01 Dawn.mp3'), 1, 'Ledger', '1/3')
    sound(join(media, 'Ledger', '02 Noon.mp3'), 2, 'Ledger', '2/3')
    sound(join(media, 'Ledger', '03 Dusk.mp3'), 3, 'Ledger', '3/3')
    sound(join(media, 'Voyage', 'Disc 1', 'Café.mp3'), 4, 'Voyage', '1/2')
    sound(join(media, 'Voyage', 'Disc 1', 'Harbor.mp3'), 5, 'Voyage', '2/2')
    sound(join(media, 'Voyage', 'Disc 2', 'Anchor.mp3'), 6, 'Voyage', '1/1')
    sound(join(media, 'Cove', 'Ebb.m4b'), 7, 'Cove', '1')
    sound(join(media, 'Cove', 'Flow.m4b'), 8, 'Cove', '2')
    sound(join(media, 'Cove', 'Wane.m4b'), 9, 'Cove', '3')
    await playlist(join(media, 'Ledger', 'Ledger.m3u8'), layout.Ledger)
    await playlist(join(media, 'Voyage', 'order.m3u'), layout.Voyage, '\r\n')
    await playlist(join(media, 'Cove', 'Cove.m3u'), layout.Cove)
  })
  const expected = { Ledger: ['Wave 3', 'Wave 1', 'Wave 2'], Voyage: ['Wave 5', 'Wave 4', 'Wave 6'], Cove: ['Wave 9', 'Wave 7', 'Wave 8'] }
  const originals = Object.fromEntries(await Promise.all(Object.entries(layout).map(async ([name, entries]) =>
    [name, await read(entries.map(entry => join(media, name, ...entry.split('/'))))])))

  const first = await scan()
  assert.deepEqual([first.added, first.errors], [3, 0])
  const found = await titled()
  assert.deepEqual(Object.keys(found).sort(), ['Cove', 'Ledger', 'Voyage'])
  for (const name of Object.keys(layout)) {
    assert.deepEqual(await chapters(found[name]), expected[name], name)
    assert.deepEqual(await bytes(found[name]), originals[name], name)
  }
  assert.deepEqual(rows(data), [3, 9])

  const list = join(media, 'Cove', 'Cove.m3u')
  await playlist(list, [...layout.Cove, 'Missing.m4b'])
  const incomplete = await scan()
  assert.equal(incomplete.errors, 1)
  assert.equal((await titled()).Cove.id, found.Cove.id)
  assert.deepEqual(await bytes(found.Cove), originals.Cove)
  await playlist(list, layout.Cove)
  const again = await scan()
  assert.deepEqual([again.matched, again.added, again.missing, again.errors], [3, 0, 0, 0])
  const after = await titled()
  for (const name of Object.keys(layout)) {
    assert.equal(after[name].id, found[name].id)
    assert.deepEqual(await chapters(after[name]), expected[name], name)
  }
})

test('a playlist at the library root does not group root files into one book', audio, async t => {
  const { scan, books } = await scanned(t, async media => {
    sound(join(media, 'Ebb.mp3'), 1, 'Sound', '1')
    sound(join(media, 'Flow.mp3'), 2, 'Sound', '2')
    await playlist(join(media, 'Sound.m3u8'), ['Flow.mp3', 'Ebb.mp3'])
  })
  assert.equal((await scan()).added, 2)
  assert.deepEqual((await books()).map(b => b.title).sort(), ['Wave 1', 'Wave 2'])
})

test('malformed, duplicate, ambiguous, partial, unsafe and incomplete playlists hold the folder until fixed', audio, async t => {
  const held = ['Malformed', 'Duplicate', 'Ambiguous', 'Unlisted', 'Absolute', 'Remote', 'Traversal', 'Missing']
  const { media, data, scan, books, titled, chapters, bytes } = await scanned(t, async media => {
    for (const name of held) {
      await mkdir(join(media, name))
      sound(join(media, name, '01.mp3'), 1, name, '1')
      sound(join(media, name, '02.mp3'), 2, name, '2')
    }
    const dir = name => join(media, name)
    await writeFile(join(dir('Malformed'), 'list.m3u8'), Buffer.from('﻿02.mp3\r\n01.mp3\r\n', 'utf16le'))
    await playlist(join(dir('Duplicate'), 'list.m3u8'), ['02.mp3', '01.mp3', '02.mp3'])
    await playlist(join(dir('Ambiguous'), 'one.m3u'), ['02.mp3', '01.mp3'])
    await playlist(join(dir('Ambiguous'), 'two.m3u8'), ['02.mp3', '01.mp3'])
    await playlist(join(dir('Unlisted'), 'list.m3u'), ['02.mp3'])
    await playlist(join(dir('Absolute'), 'list.m3u'), [join(dir('Absolute'), '02.mp3'), '01.mp3'])
    await playlist(join(dir('Remote'), 'list.m3u'), ['https://example.com/02.mp3', '01.mp3'])
    await playlist(join(dir('Traversal'), 'list.m3u'), ['../Traversal/02.mp3', '01.mp3'])
    await playlist(join(dir('Missing'), 'list.m3u'), ['02.mp3', '01.mp3', '03.mp3'])
  })

  for (let n = 0; n < 2; n++) {
    const result = await scan()
    assert.deepEqual([result.added, result.errors], [0, held.length])
    assert.deepEqual(result.issues.map(issue => issue.name).sort(), [...held].sort())
    assert.match(result.issues.find(issue => issue.name === 'Missing').reason, /playlist/i)
    assert.deepEqual(await books(), [])
    assert.deepEqual(rows(data), [0, 0])
  }

  for (const name of held.filter(name => name !== 'Ambiguous' && name !== 'Missing')) {
    const file = name === 'Malformed' || name === 'Duplicate' ? 'list.m3u8' : 'list.m3u'
    await playlist(join(media, name, file), ['02.mp3', '01.mp3'])
  }
  await rm(join(media, 'Ambiguous', 'one.m3u'))
  sound(join(media, 'Missing', '03.mp3'), 3, 'Missing', '3')

  const fixed = await scan()
  assert.deepEqual([fixed.added, fixed.errors], [held.length, 0])
  const found = await titled()
  assert.deepEqual(Object.keys(found).sort(), [...held].sort())
  for (const name of held) {
    const order = name === 'Missing' ? ['02', '01', '03'] : ['02', '01']
    assert.deepEqual(await chapters(found[name]), order.map(n => 'Wave ' + Number(n)), name)
    assert.deepEqual(await bytes(found[name]), await read(order.map(n => join(media, name, n + '.mp3'))), name)
  }
  assert.deepEqual(rows(data), [held.length, held.length * 2 + 1])
})

test('BookDrop holds an incomplete playlist, rejects an import previewed before the playlist changed and imports after a rescan', audio, async t => {
  const env = await fixture(t)
  const folder = join(env.media, 'Ocean')
  await mkdir(join(folder, 'Disc 1'), { recursive: true })
  sound(join(folder, 'Disc 1', 'Lantern.mp3'), 1, 'Sea Glass', '1/2')
  sound(join(folder, 'Disc 1', 'Harbor.mp3'), 2, 'Sea Glass', '2/2')
  const list = join(folder, 'Sea Glass.m3u8')
  await playlist(list, ['Disc 1/Harbor.mp3', 'Disc 1/Lantern.mp3', 'Disc 2/Anchor.mp3'])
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
  const review = async id => {
    const request = { libraryId: 1, pathId: 1, fileIds: [id] }
    const { revision, items } = await post('bookdrop/preview', request)
    return { request: { ...request, revision }, item: items[0] }
  }

  for (const rescan of [false, true]) {
    const pending = await queue(rescan)
    assert.equal(pending.total, 0)
    assert.equal(pending.scan.errors, 1)
    assert.match(pending.scan.issues[0].reason, /playlist/i)
  }
  assert.deepEqual(rows(env.data), [0, 0])

  await mkdir(join(folder, 'Disc 2'))
  sound(join(folder, 'Disc 2', 'Anchor.mp3'), 3, 'Sea Glass', '1/1')
  const ready = await queue(true)
  assert.deepEqual([ready.scan.errors, ready.total], [0, 1])
  const [row] = ready.rows
  assert.deepEqual([row.trackCount, row.title], [3, 'Sea Glass'])
  const stale = await review(row.id)
  assert.equal(stale.item.requiresOrder, false)
  assert.deepEqual(stale.item.tracks.map(track => track.fileName), ['Harbor.mp3', 'Lantern.mp3', 'Anchor.mp3'])

  await playlist(list, ['Disc 1/Lantern.mp3', 'Disc 1/Harbor.mp3', 'Disc 2/Anchor.mp3'])
  await post('bookdrop/import', stale.request, 409)
  assert.deepEqual((await env.query(token)).items, [])
  assert.deepEqual(rows(env.data), [0, 0])

  const names = ['Disc 1/Lantern.mp3', 'Disc 1/Harbor.mp3', 'Disc 2/Anchor.mp3'].map(name => join(folder, ...name.split('/')))
  const originals = await read(names)
  const refreshed = await queue(true)
  assert.deepEqual([refreshed.scan.errors, refreshed.total], [0, 1])
  const current = await review(refreshed.rows[0].id)
  assert.equal(current.item.requiresOrder, false)
  assert.deepEqual(current.item.tracks.map(track => track.fileName), ['Lantern.mp3', 'Harbor.mp3', 'Anchor.mp3'])
  assert.equal((await post('bookdrop/import', current.request)).imported, 1)

  const [book] = (await env.query(token)).items
  assert.equal(book.title, 'Sea Glass')
  assert.deepEqual(await chapters(book), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(await bytes(book), originals)
  assert.deepEqual(await read(names), originals)
  assert.equal((await queue()).total, 0)
})

test('a playlist duration catches a clean frame-boundary cut and rechecks a cached edition', audio, async t => {
  const { media, scan, books } = await scanned(t, async root => {
    const folder = join(root, 'Short')
    await mkdir(folder)
    const file = join(folder, 'start.mp3')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=10',
      '-b:a', '128k', '-write_xing', '0', file])
    const bytes = await readFile(file)
    const { packets } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pos', '-of', 'json', file]))
    await writeFile(file, bytes.subarray(0, Number(packets[Math.floor(packets.length / 2)].pos)))
    await writeFile(join(folder, 'order.m3u'), '#EXTINF:10,Opening\nstart.mp3')
  })
  const result = await scan()
  assert.equal(result.errors, 1)
  assert.match(result.issues[0].reason, /playlist duration/)
  assert.equal((await books()).length, 0)
  const list = join(media, 'Short', 'order.m3u')
  await writeFile(list, '#EXTINF:5.4,Opening\nstart.mp3')
  assert.equal((await scan()).added, 1)
  await writeFile(list, '#EXTINF:10,Opening\nstart.mp3')
  assert.equal((await scan()).errors, 1)
  assert.equal((await books()).length, 1)
})
