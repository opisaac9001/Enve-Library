import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { fixture, password } from './standalone-fixture.mjs'
import { excludedSource, ignoredDirectory, ignoredName } from '../lib/scan-exclusions.mjs'

const audioTools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0)
const privileged = process.getuid?.() === 0

function book(title) {
  return archive([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
    ['OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>' + title + '</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'],
    ['OPS/one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + title + '</title></head><body><p>' + title + '</p></body></html>'],
  ])
}

async function place(path, bytes) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, bytes)
}

function track(path, album, title, hz) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':duration=1',
    '-metadata', 'artist=Alex Reed', '-metadata', 'album=' + album, '-metadata', 'title=' + title, path])
}

test('exclusion helpers honor only regular markers and NAS folders without reading or changing them', async t => {
  const root = await mkdtemp(join(tmpdir(), 'enve-exclusions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const name of ['Hidden/Deep', 'Hidden Too', 'Linked', 'Folder', 'Plain', 'Locked', 'Shelf/#recycle', '@eaDir']) {
    await mkdir(join(root, name), { recursive: true })
  }
  await writeFile(join(root, '.ignore'), '')
  await writeFile(join(root, 'Hidden', '.ignore'), 'not read')
  await chmod(join(root, 'Hidden', '.ignore'), 0)
  await symlink(join(root, '.ignore'), join(root, 'Linked', '.ignore'))
  await mkdir(join(root, 'Folder', '.ignore'))
  const before = await stat(join(root, 'Hidden', '.ignore'))

  assert.equal(ignoredName('@eaDir'), true)
  assert.equal(ignoredName('#recycle'), true)
  for (const name of ['eaDir', '@eaDir2', 'recycle', 'Recycle Bin']) assert.equal(ignoredName(name), false)

  assert.equal(await ignoredDirectory(join(root, 'Hidden')), true)
  for (const name of ['Hidden/Deep', 'Hidden Too', 'Linked', 'Folder', 'Plain']) {
    assert.equal(await ignoredDirectory(join(root, name)), false, name)
  }

  assert.equal(await excludedSource(root, 'Root.epub'), false)
  assert.equal(await excludedSource(root, join('Plain', 'Book.epub')), false)
  assert.equal(await excludedSource(root, join('Hidden', 'Deep', 'Book.epub')), true)
  assert.equal(await excludedSource(root, join('Hidden Too', 'Book.epub')), false)
  assert.equal(await excludedSource(root, join('@eaDir', 'Book.epub')), true)
  assert.equal(await excludedSource(root, join('Shelf', '#recycle', 'Book.epub')), true)

  const after = await stat(join(root, 'Hidden', '.ignore'))
  assert.deepEqual([after.mode, after.mtimeMs, after.size], [before.mode, before.mtimeMs, before.size])

  if (!privileged) {
    await chmod(join(root, 'Locked'), 0)
    try {
      await assert.rejects(ignoredDirectory(join(root, 'Locked')), { code: 'EACCES' })
    } finally {
      await chmod(join(root, 'Locked'), 0o755)
    }
  }
})

test('in-place scans skip excluded EPUB folders and restore the same book when the marker is removed', async t => {
  const { start, login, api, query, media, folders, rescan } = await fixture(t)
  const secret = book('Secret Harbor')
  await writeFile(join(media, '.ignore'), '')
  await place(join(media, 'Kept.epub'), book('Kept Shore'))
  await place(join(media, 'Shelf', 'Hidden', 'Deep', 'Secret.epub'), secret)
  await writeFile(join(media, 'Shelf', 'Hidden', '.ignore'), '')
  await place(join(media, 'Shelf', 'Hidden Too', 'Sibling.epub'), book('Sibling Cove'))
  await place(join(media, '@eaDir', 'Thumb.epub'), book('Thumb Index'))
  await place(join(media, 'Shelf', '#recycle', 'Trash.epub'), book('Trash Bay'))
  await place(join(media, 'Later', 'Later.epub'), book('Later Tide'))
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const titles = async () => (await query(token)).items.map(item => item.title)

  const first = await rescan(token)
  assert.equal(first.state, 'completed')
  assert.equal(first.excludedFolders, 3)
  const visible = await titles()
  for (const title of ['Kept Shore', 'Sibling Cove', 'Later Tide']) assert.ok(visible.includes(title), title)
  for (const title of ['Secret Harbor', 'Thumb Index', 'Trash Bay']) assert.ok(!visible.includes(title), title)

  const later = (await query(token, { query: 'Later Tide' })).items[0]
  const locator = { href: 'OPS/one.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.25 } }
  await api('reading-progress', { token, method: 'PUT', body: { writes: [
    { kind: 'text', editedAt: new Date().toISOString(), fileId: later.files[0].id, percentage: 25, text: { locator } },
  ] } })
  await api('books/' + later.id + '/metadata', { token, method: 'PATCH', body: { tags: ['Harbor'] } })

  await writeFile(join(media, 'Later', '.ignore'), '')
  const excluded = await rescan(token)
  assert.equal(excluded.state, 'completed')
  assert.ok(!(await titles()).includes('Later Tide'))
  assert.ok((await titles()).includes('Kept Shore'))
  await api('books/' + later.id, { token, status: 404 })
  const report = JSON.stringify(excluded)
  for (const hint of ['.ignore', 'Hidden', 'Later', '@eaDir', '#recycle', media]) assert.ok(!report.includes(hint), hint)
  assert.deepEqual(await readFile(join(media, 'Shelf', 'Hidden', 'Deep', 'Secret.epub')), secret)
  assert.equal((await stat(join(media, 'Later', '.ignore'))).size, 0)

  await rm(join(media, 'Later', '.ignore'))
  assert.equal((await rescan(token)).state, 'completed')
  const restored = (await query(token, { query: 'Later Tide' })).items
  assert.deepEqual(restored.map(item => item.id), [later.id])
  assert.deepEqual(restored[0].tags, ['Harbor'])
  const progress = await api('reading-progress?bookId=' + later.id, { token })
  assert.deepEqual(progress.items[0].text.locator, locator)
})

test('an ignored disc keeps the whole grouped audiobook out, including a previously indexed one', { skip: !audioTools }, async t => {
  const { start, login, api, query, media, folders, rescan } = await fixture(t)
  await place(join(media, 'Kept.epub'), book('Kept Shore'))
  for (const [album, name] of [['Ocean', 'Ocean Recordings'], ['River', 'River Recordings']]) {
    for (const disc of [1, 2]) {
      await mkdir(join(media, album, 'Disc ' + disc), { recursive: true })
      track(join(media, album, 'Disc ' + disc, '01.mp3'), name, name + ' ' + disc, 300 + disc * 100)
    }
  }
  await writeFile(join(media, 'River', 'Disc 2', '.ignore'), '')
  await mkdir(join(media, 'Muted', 'Deep'), { recursive: true })
  await writeFile(join(media, 'Muted', '.ignore'), '')
  track(join(media, 'Muted', 'Deep', 'Muted Track.mp3'), 'Muted Album', 'Muted Track', 500)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  const leaked = async pattern => (await query(token)).items.filter(item => pattern.test(item.title))

  assert.equal((await rescan(token)).state, 'completed')
  const [ocean] = (await query(token, { query: 'Ocean Recordings' })).items
  assert.ok(ocean)
  assert.equal((await api('audiobooks/' + ocean.id + '/manifest', { token })).assets.length, 2)
  assert.deepEqual(await leaked(/River|Muted/), [])

  await writeFile(join(media, 'Ocean', 'Disc 2', '.ignore'), '')
  const excluded = await rescan(token)
  assert.equal(excluded.state, 'completed')
  assert.equal(excluded.excludedFolders, 3)
  assert.deepEqual(await leaked(/Ocean|River|Muted/), [])
  await api('books/' + ocean.id, { token, status: 404 })
  await api('audiobooks/' + ocean.id + '/manifest', { token, status: 404 })
  assert.ok(!JSON.stringify(excluded).includes('.ignore'))

  assert.equal((await rescan(token)).state, 'completed')
  assert.deepEqual(await leaked(/Ocean|River|Muted/), [])

  await rm(join(media, 'Ocean', 'Disc 2', '.ignore'))
  assert.equal((await rescan(token)).state, 'completed')
  assert.deepEqual((await query(token, { query: 'Ocean Recordings' })).items.map(item => item.id), [ocean.id])
  assert.equal((await api('audiobooks/' + ocean.id + '/manifest', { token })).assets.length, 2)
})

test('a failed scan of another mount defers exclusions until a complete pass', async t => {
  const { start, login, query, media, folders, rescan } = await fixture(t)
  const other = join(media, '..', 'Other')
  await mkdir(other)
  await place(join(media, 'Shelf', 'Open.epub'), book('Open Ocean'))
  await start({ username: 'admin', password, folders: [...folders, { libraryId: 1, path: other }] })
  const token = await login('admin')
  assert.equal((await rescan(token)).added, 1)
  const [original] = (await query(token)).items
  await writeFile(join(media, 'Shelf', '.ignore'), '')
  await rm(other, { recursive: true })
  assert.equal((await rescan(token)).state, 'failed')
  assert.equal((await query(token)).items[0].id, original.id)
  await mkdir(other)
  assert.equal((await rescan(token)).state, 'completed')
  assert.equal((await query(token)).items.length, 0)
})
