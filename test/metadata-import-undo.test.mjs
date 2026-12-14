import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { archive } from './epub-fixture.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const writeback = 'enve/admin/metadata/writeback'
const pier = archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ['OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Pier</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'],
  ['OPS/one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Pier</p></body></html>'],
])

test('standalone metadata import undo restores original fields and keeps later edits and locks', async t => {
  const { start, stop, login, api, query, data, media, folders, url, rescan } = await fixture(t)
  await writeFile(join(media, 'Pier.epub'), pier)
  await start({ username: 'admin', password, folders })
  let token = await login('admin')
  assert.ok((await api('enve', { token })).features.includes('metadata-import-undo-v1'))
  const settings = await api(writeback, { token })
  await api(writeback, { token, method: 'PATCH',
    body: { revision: settings.revision, sidecar: { enabled: true, writeOnScan: true, writeOnUpdate: true } } })
  for (const [username, permissions] of [['reader', { canDownload: true }], ['editor', { canBulkEditMetadata: true }]]) {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201,
      body: { username, password, email: username + '@example.invalid', libraryIds: [1], permissions } })
  }
  await rescan(token)
  const pierId = (await query(token, { query: 'Pier' })).items.find(item => item.title === 'Pier').id
  const sea = await managedEdition(url(), token, 'Sea.epub', epub)
  async function settle() {
    for (let n = 0; n < 300; n++) {
      if (!(await api(writeback, { token })).status.pending) return
      await delay(20)
    }
    assert.fail('Sidecars did not finish')
  }
  await settle()
  const sidecar = async id => JSON.parse(await readFile(join(data, 'sidecars', String(id), 'book.metadata.json'), 'utf8'))
  const [seaSaved, pierSaved] = [await sidecar(sea), await sidecar(pierId)]
  const current = id => api('books/' + id, { token })
  const edit = (id, body) => api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const post = (path, body, status = 200, as = token) => api('enve/metadata-import/' + path, { token: as, method: 'POST', body, status })
  const wanted = ['title', 'tags', 'publisher', 'description', 'genres']
  async function importRun(saved, bookId, metadata) {
    const { plan, fields } = await post('match', { libraryId: 1, document: { ...saved, metadata: { ...saved.metadata, ...metadata } } })
    const keys = fields.map(field => field.key).filter(key => wanted.includes(key))
    assert.deepEqual(keys.toSorted(), wanted.toSorted())
    const { review } = await post('review', { plan, choices: [{ row: 0, bookId }], fields: keys, mode: 'replace' })
    const applied = await post('apply', { review, allowReplace: true })
    assert.equal(applied.items[0].status, 'updated')
    assert.equal(applied.pending, false)
    assert.equal(applied.canUndo, true)
    return applied.run
  }

  await edit(sea, { title: 'Draft Almanac', tags: ['Shelf'] })
  const before = await current(sea)
  assert.equal(before.publisher ?? null, null)
  assert.equal(before.description ?? null, null)
  const run = await importRun(seaSaved, sea, { title: 'Harbor Atlas', tags: ['Imported'], publisher: 'Import Press',
    description: 'Imported notes', categories: ['Travel'] })
  assert.equal((await current(sea)).title, 'Harbor Atlas')
  const history = await api('enve/metadata-import/history', { token })
  assert.equal(history.items.find(item => item.run === run).canUndo, true)

  await edit(sea, { genres: ['Hand picked'] })
  await edit(sea, { locks: { revision: (await current(sea)).metadataLocks.revision, fields: { publisher: true } } })
  await settle()
  await stop()
  await start({ folders })
  token = await login('admin')
  const [reader, editor] = [await login('reader'), await login('editor')]
  await post(run + '/undo-preview', {}, 403, reader)
  await post(run + '/undo-preview', {}, 404, editor)

  const stale = await post(run + '/undo-preview', {})
  await post(run + '/undo', { revision: stale.revision }, 403, reader)
  await post(run + '/undo', { revision: stale.revision }, 404, editor)
  assert.equal(stale.run, run)
  assert.equal(stale.unavailable, 0)
  assert.equal(stale.items[0].id, sea)
  const fields = Object.fromEntries(stale.items[0].fields.map(field => [field.key, field]))
  assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.status])),
    { title: 'restore', tags: 'restore', description: 'restore', publisher: 'locked', genres: 'changed' })
  assert.deepEqual([fields.title.before, fields.title.after], ['Harbor Atlas', 'Draft Almanac'])
  assert.ok(!Object.hasOwn(fields, 'cover') && !Object.hasOwn(fields, 'catalogLabels'))
  await edit(sea, { genres: ['Hand picked', 'Later'] })
  await post(run + '/undo', { revision: stale.revision }, 409)
  assert.equal((await current(sea)).title, 'Harbor Atlas')

  const preview = await post(run + '/undo-preview', {})
  assert.notEqual(preview.revision, stale.revision)
  assert.deepEqual(await post(run + '/undo', { revision: preview.revision }), { run, restored: 3, kept: 2, unavailable: 0 })
  const book = await current(sea)
  assert.deepEqual([book.title, book.tags, book.publisher, book.genres], ['Draft Almanac', ['Shelf'], 'Import Press', ['Hand picked', 'Later']])
  assert.equal(book.description ?? null, null)
  assert.ok((await query(token, { query: 'Draft Almanac' })).items.some(item => item.id === sea))
  await settle()
  assert.equal((await sidecar(sea)).metadata.title, 'Draft Almanac')
  assert.equal((await sidecar(sea)).metadata.publisher, 'Import Press')
  await post(run + '/undo-preview', {}, 404)
  await post(run + '/undo', { revision: preview.revision }, 404)
  const after = await api('enve/metadata-import/history', { token })
  const completed = after.items.find(item => item.run === run)
  assert.ok(!completed.canUndo)
  assert.deepEqual(completed.undo, { restored: 3, kept: 2, unavailable: 0 })

  const gone = await importRun(pierSaved, pierId, { title: 'Pier Revised', tags: ['Imported'],
    categories: ['Travel'], description: 'A long pier', publisher: 'Press' })
  await writeFile(join(media, 'mount.txt'), 'mounted')
  await rm(join(media, 'Pier.epub'))
  await rescan(token)
  const missing = await post(gone + '/undo-preview', {})
  assert.deepEqual([missing.items, missing.unavailable], [[], 1])
  await post(gone + '/undo', { revision: missing.revision }, 409)
})
