import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { coverImage, epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
const pier = archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ['OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Pier</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'],
  ['OPS/one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Pier</p></body></html>'],
])
const jpeg = color => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':size=120x180',
  '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', 'pipe:1']).toString('base64')

test('standalone metadata import undo restores exact artwork and keeps later cover edits and locks', { skip: !ffmpeg }, async t => {
  const { start, stop, login, api, query, media, data, folders, url, rescan } = await fixture(t)
  await writeFile(join(media, 'Pier.epub'), pier)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-f', 'lavfi', '-i', 'color=c=orange:s=400x400',
    '-map', '0:a', '-map', '1:v', '-frames:v', '1', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic',
    '-metadata', 'artist=Alex Reed', '-metadata', 'title=Lighthouse', join(media, 'Lighthouse.mp3')])
  const options = { coverEncoder: 'ffmpeg' }
  await start({ username: 'admin', password, folders }, undefined, options)
  let token = await login('admin')
  await rescan(token)
  const coast = await managedEdition(url(), token, 'Coast.epub', epub)
  const find = async title => (await query(token, { query: title })).items.find(item => item.title === title).id
  const [pierId, light] = [await find('Pier'), await find('Lighthouse')]
  const state = id => api('books/' + id, { token })
  const audio = '?kind=audio'
  async function cover(id, kind = '', method = 'GET', body) {
    const headers = { Authorization: 'Bearer ' + token }
    if (method !== 'GET') headers['If-Match'] = '"' + (await state(id)).coverArt.revision + '"'
    return fetch(url() + 'books/' + id + '/cover' + kind, { method, headers, body })
  }
  async function bytes(id, kind) {
    const response = await cover(id, kind)
    if (response.status === 200) return Buffer.from(await response.arrayBuffer())
    await response.body?.cancel()
    return response.status
  }
  const edit = (id, body) => api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const lock = async (id, fields) => edit(id, { locks: { revision: (await state(id)).metadataLocks.revision, fields } })
  const post = (path, body, status = 200) => api('enve/' + path, { token, method: 'POST', body, status })
  const undo = (run, action, body = {}, status) => post('metadata-import/' + run + '/' + action, body, status)
  const statuses = preview => Object.fromEntries(preview.items.flatMap(item => item.fields.map(field => [item.id + ':' + field.key, field.status])))

  assert.equal((await cover(coast, '', 'PUT', coverImage('teal'))).status, 200)
  const custom = await bytes(coast)
  assert.equal(await bytes(pierId), 404)
  const embedded = await bytes(light, audio)
  assert.equal((await state(light)).coverArt.custom, false)
  await edit(coast, { tags: ['Shelf'] })

  const exported = { source: { kind: 'all' }, format: 'json' }
  const document = await post('catalog-export/download', { ...exported, revision: (await post('catalog-export/preview', exported)).revision })
  const rows = Object.fromEntries(document.books.map((book, row) => [book.title, row]))
  for (const book of document.books) book.tags = ['Imported']
  document.books[rows['Coastal Almanac']].covers = { cover: jpeg('red') }
  document.books[rows.Pier].covers = { cover: jpeg('navy') }
  document.books[rows.Lighthouse].covers = { audiobookCover: jpeg('purple') }
  async function importRun(targets, fields) {
    const { plan } = await post('metadata-import/match', { libraryId: 1, document })
    const choices = targets.map(([title, bookId]) => ({ row: rows[title], bookId }))
    const { review } = await post('metadata-import/review', { plan, choices, fields, mode: 'replace' })
    const applied = await post('metadata-import/apply', { review, allowReplace: true })
    assert.deepEqual(applied.items.map(item => item.status), targets.map(() => 'updated'))
    assert.equal(applied.pending, false)
    assert.equal(applied.canUndo, true)
    return applied.run
  }
  const run = await importRun([['Coastal Almanac', coast], ['Pier', pierId], ['Lighthouse', light]], ['tags', 'cover', 'audiobookCover'])
  assert.notDeepEqual(await bytes(coast), custom)
  assert.ok(Buffer.isBuffer(await bytes(pierId)))
  assert.notDeepEqual(await bytes(light, audio), embedded)
  assert.equal((await api('enve/metadata-import/history', { token })).items.find(item => item.run === run).canUndo, true)

  await lock(coast, { tags: true })
  assert.equal((await cover(light, audio, 'PUT', coverImage('green'))).status, 200)
  const later = await bytes(light, audio)
  await stop()
  await start({ folders }, undefined, options)
  token = await login('admin')

  const database = new DatabaseSync(join(data, 'native.sqlite'), { readOnly: true })
  t.after(() => database.close())
  const saved = database.prepare('SELECT jpeg FROM metadata_undo_artwork WHERE run=?')
  assert.deepEqual(Buffer.from(saved.get(run).jpeg), custom)
  const stale = await undo(run, 'undo-preview')
  assert.equal(stale.unavailable, 0)
  assert.deepEqual(statuses(stale), { [coast + ':cover']: 'restore', [coast + ':tags']: 'locked', [pierId + ':cover']: 'restore',
    [pierId + ':tags']: 'restore', [light + ':audiobookCover']: 'changed', [light + ':tags']: 'restore' })
  for (const field of stale.items.flatMap(item => item.fields).filter(field => field.key !== 'tags')) {
    assert.ok(['cover', 'audiobookCover'].includes(field.key) && typeof field.label === 'string')
    for (const text of [field.before, field.after]) assert.ok(typeof text === 'string' && text.length && text.length <= 200)
  }
  await lock(light, { audiobookCover: true })
  await undo(run, 'undo', { revision: stale.revision }, 409)
  assert.notDeepEqual(await bytes(coast), custom)

  const preview = await undo(run, 'undo-preview')
  assert.equal(statuses(preview)[light + ':audiobookCover'], 'locked')
  assert.deepEqual(await undo(run, 'undo', { revision: preview.revision }), { run, restored: 4, kept: 2, unavailable: 0 })
  assert.equal(saved.get(run), undefined)
  assert.deepEqual(await bytes(coast), custom)
  assert.equal((await state(coast)).coverArt.custom, true)
  assert.equal(await bytes(pierId), 404)
  const [coastBook, pierBook, lightBook] = [await state(coast), await state(pierId), await state(light)]
  assert.deepEqual([pierBook.hasCover, pierBook.coverArt.custom], [false, false])
  assert.deepEqual([coastBook.tags, pierBook.tags ?? [], lightBook.tags ?? []], [['Imported'], [], []])
  assert.deepEqual(await bytes(light, audio), later)
  await lock(light, { audiobookCover: false })
  assert.equal((await cover(light, audio, 'DELETE')).status, 200)
  assert.deepEqual(await bytes(light, audio), embedded)
  const completed = (await api('enve/metadata-import/history', { token })).items.find(item => item.run === run)
  assert.ok(!completed.canUndo)
  assert.deepEqual(completed.undo, { restored: 4, kept: 2, unavailable: 0 })
  await undo(run, 'undo-preview', {}, 404)

  document.books[rows['Coastal Almanac']].covers = { cover: jpeg('maroon') }
  const second = await importRun([['Coastal Almanac', coast]], ['cover'])
  assert.equal((await cover(coast, '', 'PUT', coverImage('gold'))).status, 200)
  const gold = await bytes(coast)
  const kept = await undo(second, 'undo-preview')
  assert.deepEqual(statuses(kept), { [coast + ':cover']: 'changed' })
  await undo(second, 'undo', { revision: kept.revision }, 409)
  assert.deepEqual(await bytes(coast), gold)
})
