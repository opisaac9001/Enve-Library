import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, password } from './standalone-fixture.mjs'

const audio = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const numeric = new Intl.Collator('en', { numeric: true })

function sound(path, n, extra = []) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + n * 150 + ':duration=1',
    ...['artist=Robin West', 'title=Wave ' + n, ...extra].flatMap(t => ['-metadata', t]), path])
}

const tags = (album, track, ...more) => ['album=' + album, 'track=' + track, ...more]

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
  return { ...env, ...player(env, token), token, books, scan: () => env.rescan(token) }
}

async function inbox(t, arrange) {
  const env = await fixture(t)
  const folder = join(env.media, 'Ocean')
  await mkdir(folder)
  await arrange(folder)
  const options = { bookdropFolders: [{ libraryId: 1, path: env.media }] }
  await env.start({ username: 'admin', password, ...options })
  const token = await env.login('admin')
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
  return { ...env, ...player(env, token), options, token, folder, post, queue, review }
}

test('unnumbered tracks with one album and complete tags scan as one book across restarts and missing tracks', audio, async t => {
  const { media, scan, books, chapters, bytes, stop, start, folders } = await scanned(t, async media => {
    await mkdir(join(media, 'Harbor'))
    sound(join(media, 'Harbor', 'Opening.mp3'), 1, tags('Harbor Lights', '1/3'))
    sound(join(media, 'Harbor', 'Middle.mp3'), 2, tags(' HARBOR lights', '2/3'))
    sound(join(media, 'Harbor', 'Closing.mp3'), 3, tags('harbor lights', '3/3'))
  })
  const paths = ['Opening', 'Middle', 'Closing'].map(name => join(media, 'Harbor', name + '.mp3'))
  const originals = await Promise.all(paths.map(path => readFile(path)))
  const first = await scan()
  assert.deepEqual([first.added, first.errors], [1, 0])
  const [book] = await books()
  assert.equal(book.title, 'Harbor Lights')
  assert.deepEqual(await chapters(book), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(await bytes(book), originals)
  const hidden = join(media, 'Harbor', '.Closing.mp3')
  await rename(paths[2], hidden)
  for (const restart of [false, true]) {
    if (restart) {
      await stop()
      await start({ folders })
    }
    const held = await scan()
    assert.deepEqual([held.added, held.missing, held.errors], [0, 0, 1])
    assert.match(held.issues[0].reason, /Missing/)
    assert.deepEqual((await books()).map(b => b.id), [book.id])
  }
  await rename(hidden, paths[2])
  for (let n = 0; n < 2; n++) {
    const restored = await scan()
    assert.deepEqual([restored.matched, restored.added, restored.errors], [1, 0, 0])
  }
  assert.deepEqual((await books()).map(b => b.id), [book.id])
  assert.deepEqual(await bytes(book), originals)
})

test('tag gaps, short track totals and missing or skipped discs hold a folder until a rescan finds the rest', audio, async t => {
  const { media, scan, books, chapters } = await scanned(t, async media => {
    for (const name of ['Gap', 'Short', 'Discs', 'Skipped']) await mkdir(join(media, name))
    sound(join(media, 'Gap', 'Ebb.mp3'), 1, tags('Gap Tide', '1'))
    sound(join(media, 'Gap', 'Flow.mp3'), 3, tags('Gap Tide', '3'))
    sound(join(media, 'Short', 'Ebb.mp3'), 1, tags('Short Tide', '1/3'))
    sound(join(media, 'Short', 'Flow.mp3'), 2, tags('Short Tide', '2/3'))
    sound(join(media, 'Discs', 'Ebb.mp3'), 1, tags('Disc Tide', '1/2', 'disc=1/2'))
    sound(join(media, 'Discs', 'Flow.mp3'), 2, tags('Disc Tide', '2/2', 'disc=1/2'))
    sound(join(media, 'Skipped', 'Ebb.mp3'), 1, tags('Skipped Tide', '1', 'disc=1'))
    sound(join(media, 'Skipped', 'Flow.mp3'), 3, tags('Skipped Tide', '1', 'disc=3'))
  })
  const held = await scan()
  assert.deepEqual([held.added, held.errors], [0, 4])
  assert.equal((await books()).length, 0)
  sound(join(media, 'Gap', 'Wane.mp3'), 2, tags('Gap Tide', '2'))
  sound(join(media, 'Short', 'Wane.mp3'), 3, tags('Short Tide', '3/3'))
  sound(join(media, 'Discs', 'Wane.mp3'), 3, tags('Disc Tide', '1/1', 'disc=2/2'))
  sound(join(media, 'Skipped', 'Wane.mp3'), 2, tags('Skipped Tide', '1', 'disc=2'))
  const ready = await scan()
  assert.deepEqual([ready.added, ready.errors], [4, 0])
  const found = await books()
  assert.deepEqual(found.map(b => b.title).sort(), ['Disc Tide', 'Gap Tide', 'Short Tide', 'Skipped Tide'])
  for (const book of found) assert.deepEqual(await chapters(book), ['Wave 1', 'Wave 2', 'Wave 3'])
})

test('mixed or absent albums, other authors, lone 1/1 tracks, disc conflicts, M4B and root files stay separate', audio, async t => {
  const { scan, books } = await scanned(t, async media => {
    for (const name of ['Mixed', 'Blank', 'Authors', 'Singles', 'Volumes', 'Conflict/Disc 1', 'Conflict/Disc 2'])
      await mkdir(join(media, name), { recursive: true })
    sound(join(media, 'Mixed', 'Ebb.mp3'), 1, tags('Reef', '1'))
    sound(join(media, 'Mixed', 'Flow.mp3'), 2, tags('Shoal', '2'))
    sound(join(media, 'Blank', 'Ebb.mp3'), 3, ['track=1'])
    sound(join(media, 'Blank', 'Flow.mp3'), 4, ['track=2'])
    sound(join(media, 'Authors', 'Ebb.mp3'), 5, tags('Lagoon', '1'))
    sound(join(media, 'Authors', 'Flow.mp3'), 6, tags('Lagoon', '2', 'artist=Dana Moss'))
    sound(join(media, 'Singles', 'Ebb.mp3'), 7, tags('Atoll', '1/1'))
    sound(join(media, 'Singles', 'Flow.mp3'), 8, tags('Atoll', '1/1'))
    sound(join(media, 'Volumes', 'Ebb.m4b'), 9, tags('Cove', '1'))
    sound(join(media, 'Volumes', 'Flow.m4b'), 10, tags('Cove', '2'))
    sound(join(media, 'Conflict', 'Disc 1', 'Ebb.mp3'), 11, tags('Bay', '1', 'disc=2'))
    sound(join(media, 'Conflict', 'Disc 2', 'Flow.mp3'), 12, tags('Bay', '1', 'disc=1'))
    sound(join(media, 'Ebb.mp3'), 13, tags('Sound', '1'))
    sound(join(media, 'Flow.mp3'), 14, tags('Sound', '2'))
  })
  const result = await scan()
  assert.deepEqual([result.added, result.errors], [14, 0])
  const titles = (await books()).map(b => b.title).sort(numeric.compare)
  assert.deepEqual(titles, Array.from({ length: 14 }, (_, i) => 'Wave ' + (i + 1)))
})

test('clear filename numbers keep precedence and gaps while tag numbers continue across discs', audio, async t => {
  const { scan, books, chapters } = await scanned(t, async media => {
    for (const name of ['Numbered', 'Gapped', 'Continuous']) await mkdir(join(media, name))
    sound(join(media, 'Numbered', '01 Dusk.mp3'), 1, tags('Ledger', '2/2'))
    sound(join(media, 'Numbered', '02 Dawn.mp3'), 2, tags('Ledger', '1/2'))
    sound(join(media, 'Gapped', '01.mp3'), 1, tags('Margin', '1/2'))
    sound(join(media, 'Gapped', '03.mp3'), 2, tags('Margin', '2/2'))
    sound(join(media, 'Continuous', 'Ebb.mp3'), 1, tags('Current', '1/3', 'disc=1/2'))
    sound(join(media, 'Continuous', 'Wane.mp3'), 2, tags('Current', '2/3', 'disc=1/2'))
    sound(join(media, 'Continuous', 'Flow.mp3'), 3, tags('Current', '3/3', 'disc=2/2'))
  })
  const result = await scan()
  assert.deepEqual([result.added, result.errors], [2, 1])
  assert.deepEqual(result.issues.map(i => i.name), ['Gapped'])
  const found = Object.fromEntries((await books()).map(b => [b.title, b]))
  assert.deepEqual(Object.keys(found).sort(), ['Current', 'Ledger'])
  assert.deepEqual(await chapters(found.Ledger), ['Wave 1', 'Wave 2'])
  assert.deepEqual(await chapters(found.Current), ['Wave 1', 'Wave 2', 'Wave 3'])
})

test('BookDrop groups unnumbered tracks by per-disc tags, previews tag order and imports the original bytes', audio, async t => {
  const { queue, review, post, query, token, chapters, bytes, folder, stop, start, options } = await inbox(t, async dir => {
    sound(join(dir, 'Lantern.mp3'), 1, tags('Sea Glass', '1/2', 'disc=1/2'))
    sound(join(dir, 'Harbor.mp3'), 2, tags('SEA GLASS', '2/2', 'disc=1/2'))
    sound(join(dir, 'Anchor.mp3'), 3, tags('Sea Glass', '1/1', 'disc=2/2'))
  })
  const names = ['Lantern.mp3', 'Harbor.mp3', 'Anchor.mp3']
  const originals = await Promise.all(names.map(name => readFile(join(folder, name))))
  const pending = await queue()
  assert.deepEqual([pending.scan.errors, pending.total], [0, 1])
  const [row] = pending.rows
  assert.deepEqual([row.trackCount, row.title, row.audioGroup], [3, 'Sea Glass', undefined])
  const { item, request } = await review(row.id)
  assert.equal(item.requiresOrder, false)
  assert.deepEqual(item.tracks.map(({ fileName, disc }) => ({ fileName, disc })),
    [{ fileName: names[0], disc: 1 }, { fileName: names[1], disc: 1 }, { fileName: names[2], disc: 2 }])
  assert.equal((await post('bookdrop/import', request)).imported, 1)
  await stop()
  await start(options)
  assert.equal((await queue()).total, 0)
  const [book] = (await query(token)).items
  assert.equal(book.title, 'Sea Glass')
  assert.deepEqual(await chapters(book), ['Wave 1', 'Wave 2', 'Wave 3'])
  assert.deepEqual(await bytes(book), originals)
  assert.deepEqual(await Promise.all(names.map(name => readFile(join(folder, name)))), originals)
})

test('BookDrop holds a tagged set missing a declared track across restarts and leaves mixed albums for manual order', audio, async t => {
  const { queue, review, post, folder, stop, start, options } = await inbox(t, async dir => {
    sound(join(dir, 'Noon.mp3'), 2, tags('Tidewater', '2/3'))
    sound(join(dir, 'Dawn.mp3'), 1, tags('Tidewater', '1/3'))
    sound(join(dir, 'Dusk.mp3'), 3, tags('Tidewater', '3/3'))
    await rename(join(dir, 'Dusk.mp3'), join(dir, 'Dusk.mp3.part'))
    const mixed = join(dir, '..', 'Mixed')
    await mkdir(mixed)
    sound(join(mixed, 'Kelp.mp3'), 4, tags('Reef', '1'))
    sound(join(mixed, 'Shell.mp3'), 5, tags('Shoal', '2'))
  })
  let held
  for (const restart of [false, true]) {
    if (restart) {
      await stop()
      await start(options)
    }
    held = await queue()
    assert.equal(held.total, 2)
    assert.ok(held.rows.every(row => row.audioGroup?.name === 'Mixed' && row.audioGroup.count === 2 && !row.trackCount))
    assert.match(held.scan.issues[0].reason, /Missing/)
  }
  const [manual] = held.rows
  const request = { libraryId: 1, pathId: 1, fileIds: [manual.id], groupId: manual.audioGroup.id }
  assert.equal((await post('bookdrop/preview', request)).items[0].requiresOrder, true)
  await rename(join(folder, 'Dusk.mp3.part'), join(folder, 'Dusk.mp3'))
  const ready = await queue(true)
  assert.equal(ready.scan.errors, 0)
  const group = ready.rows.find(row => row.trackCount)
  assert.deepEqual([group.trackCount, group.title], [3, 'Tidewater'])
  const { item } = await review(group.id)
  assert.equal(item.requiresOrder, false)
  assert.deepEqual(item.tracks.map(track => track.fileName), ['Dawn.mp3', 'Noon.mp3', 'Dusk.mp3'])
})

test('unfinished downloads hold first imports without totals in both scan paths', audio, async t => {
  async function arrange(folder) {
    sound(join(folder, '01.mp3'), 1)
    sound(join(folder, '02.mp3'), 2)
    sound(join(folder, '03.mp3'), 3)
    await rename(join(folder, '03.mp3'), join(folder, '03.mp3.!qB'))
  }
  const finish = folder => rename(join(folder, '03.mp3.!qB'), join(folder, '03.mp3'))
  const drop = await inbox(t, arrange)
  const pending = await drop.queue()
  assert.equal(pending.total, 0)
  assert.match(pending.scan.issues[0].reason, /pending download/)
  await finish(drop.folder)
  assert.equal((await drop.queue(true)).rows[0].trackCount, 3)

  const local = await scanned(t, async root => {
    await mkdir(join(root, 'Island'))
    await arrange(join(root, 'Island'))
    sound(join(root, 'Elsewhere.mp3'), 4)
  })
  const first = await local.scan()
  assert.deepEqual([first.added, first.errors], [1, 1])
  assert.equal((await local.books())[0].title, 'Wave 4')
  await finish(join(local.media, 'Island'))
  assert.equal((await local.scan()).added, 1)
  assert.equal((await local.books()).length, 2)
})

test('adding a tagged sibling preserves a previously indexed standalone recording', audio, async t => {
  const { scan, books, media } = await scanned(t, async root => {
    await mkdir(join(root, 'Shore'))
    sound(join(root, 'Shore', 'Dawn.mp3'), 1, tags('Shore', '1'))
  })
  await scan()
  const [original] = await books()
  sound(join(media, 'Shore', 'Dusk.mp3'), 2, tags('Shore', '2'))
  const next = await scan()
  assert.deepEqual([next.added, next.missing, next.errors], [1, 0, 0])
  const found = await books()
  assert.equal(found.length, 2)
  assert.equal(found.find(book => book.title === 'Wave 1').id, original.id)
})

test('a tagged album with a temporarily untagged replacement does not split on rescan', audio, async t => {
  const { scan, books, media } = await scanned(t, async root => {
    await mkdir(join(root, 'Shore'))
    sound(join(root, 'Shore', 'Dawn.mp3'), 1, tags('Shore', '1'))
    sound(join(root, 'Shore', 'Dusk.mp3'), 2, tags('Shore', '2'))
  })
  await scan()
  const [original] = await books()
  const path = join(media, 'Shore', 'Dusk.mp3')
  await rename(path, path + '.old')
  sound(path, 3)
  const held = await scan()
  assert.deepEqual([held.added, held.missing, held.errors], [0, 0, 1])
  await rename(path + '.old', path)
  assert.equal((await scan()).matched, 1)
  assert.deepEqual((await books()).map(book => book.id), [original.id])
})
