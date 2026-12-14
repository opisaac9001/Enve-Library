import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fixture, password } from './standalone-fixture.mjs'
import { audioAlbum, audioInfo } from '../lib/local-audio.mjs'

const crew = [
  { title: 'Part One', artist: 'Avery Lane', narrator: 'Rowan Pike;Mara Quill', editor: 'Edda Marsh',
    translator: 'Tomas Vey', illustrator: 'Iris Holt', cover_artist: 'Corin Slate' },
  { title: 'Part Two', artist: 'Bryn Okafor', narrator: 'mara quill;Ellis Tern', editor: 'Nell Brook',
    translator: 'Pia Sand', illustrator: 'Odo Fenn', cover_artist: 'Lia Moor' },
]
const support = { editor: 'editors', translator: 'translators', illustrator: 'illustrators', cover_artist: 'coverArtists' }

function mp3(path, tags) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame',
    '-id3v2_version', '3', ...Object.entries({ ...tags, album: 'Coastal Almanac' }).flatMap(([key, value]) =>
      ['-metadata', key + '=' + value]), '-threads', '1', '-y', path])
}

test('audioInfo and audioAlbum keep narrator and author roles separate from supporting credits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'enve-audio-roles-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const items = []
  for (const [index, tags] of crew.entries()) {
    const path = join(dir, index + 1 + '.mp3')
    mp3(path, tags)
    items.push({ ...await audioInfo(path, undefined, false), name: index + 1 + '.mp3', bytes: (await stat(path)).size })
  }

  const [first, second] = items
  assert.equal(first.album, 'Coastal Almanac')
  assert.equal(first.metadata.title, 'Part One')
  assert.deepEqual(first.metadata.authors, ['Avery Lane'])
  assert.deepEqual(first.metadata.narrator, ['Rowan Pike', 'Mara Quill'])
  assert.deepEqual(second.metadata.authors, ['Bryn Okafor'])
  assert.deepEqual(second.metadata.narrator, ['mara quill', 'Ellis Tern'])

  const album = audioAlbum('Fallback', items)
  assert.equal(album.metadata.title, 'Coastal Almanac')
  assert.deepEqual(album.metadata.authors, ['Avery Lane'])
  assert.deepEqual(album.metadata.narrator, ['Rowan Pike', 'Mara Quill', 'Ellis Tern'])
  for (const [tag, key] of Object.entries(support)) {
    assert.deepEqual(first.metadata[key], [crew[0][tag]])
    assert.deepEqual(second.metadata[key], [crew[1][tag]])
    assert.deepEqual(album.metadata[key], crew.map(person => person[tag]))
  }
  assert.deepEqual(album.info.tracks.map(track => track.fileName), ['1.mp3', '2.mp3'])
  assert.deepEqual(album.info.chapters.map(chapter => chapter.title), ['Part One', 'Part Two'])
  assert.equal(album.info.chapters[1].startTimeMs, first.info.durationMs)
  assert.equal(album.info.durationMs, first.info.durationMs + second.info.durationMs)
})

test('audio credits can be recovered from a scanned album without replacing local changes', async t => {
  const { media, folders, start, login, rescan, query, api } = await fixture(t)
  const folder = join(media, 'Almanac')
  await mkdir(folder)
  crew.forEach((tags, index) => mp3(join(folder, index + 1 + '.mp3'), tags))
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  await rescan(token)
  const { items } = await query(token)
  assert.equal(items.length, 1)
  const route = 'books/' + items[0].id
  await api(route + '/metadata', { token, method: 'PATCH', body: { editors: ['Manual'], illustrators: [] } })
  const source = await api(route + '/book-credits', { token })
  const saved = await api(route, { token })
  assert.equal(source.revision, saved.metadataLocks.revision)
  assert.deepEqual(saved.editors, ['Manual'])
  assert.equal(saved.illustrators, undefined)
  for (const [tag, key] of Object.entries(support)) assert.deepEqual(source.credits[key], crew.map(person => person[tag]))
})
