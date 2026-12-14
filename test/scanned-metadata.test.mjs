import assert from 'node:assert/strict'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { archive } from './epub-fixture.mjs'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const book = (title, marker = title) => archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ['OPS/book.opf', '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>' + title + '</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'],
  ['OPS/one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>' + marker + '</p></body></html>'],
])
const abs = title => JSON.stringify({ title, authors: ['Avery Lane'], publisher: 'Beacon Press', tags: ['Maritime'],
  path: '/srv/secret-path', libraryItemId: 'li_secret' })
const opf = title => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata
  xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Avery Lane</dc:creator>
  <dc:publisher>Quay House</dc:publisher><dc:subject>Harbors</dc:subject></metadata></package>`
const leaks = ['secret', 'metadata.json', 'metadata.opf', '.ignore', 'outside', 'Linked', 'Broken']

async function place(root, path, bytes) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), bytes)
}

test('scanned folder metadata reviews each in-place edition against its own folder only', async t => {
  const { start, login, api, query, media, folders, rescan, url } = await fixture(t)
  await place(media, 'Sea/Sea.epub', book('Coastal Almanac', 'sea'))
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  await rescan(token)
  const [{ id: seaId }] = (await query(token)).items
  const files = [['Sea/metadata.json', abs('Coastal Almanac')], ['Twin/Twin.epub', book('Coastal Almanac', 'twin')],
    ['Calibre/Tide.epub', book('Calibre Tide')], ['Calibre/metadata.opf', opf('Calibre Tide')], ['Shared/One.epub', book('Lantern')],
    ['Shared/Two.epub', book('Pier')], ['Shared/metadata.json', abs('Shared Shore')], ['Root.epub', book('Rootstock')],
    ['Linked/Bell.epub', book('Bellbuoy')], ['Broken/Break.epub', book('Breakwater')], ['Broken/metadata.json', '{"title": "secret-marker"'],
    ['Broken/metadata.opf', '<package secret-marker>'], ['Later/Jetty.epub', book('Jetty')], ['Changed/Quayside.epub', book('Quayside')],
    ['../outside.json', abs('secret outside')], ['../outside.opf', opf('secret outside')],
    ...Array.from({ length: 45 }, (_, n) => ['Filler/' + n + '.epub', book('Filler ' + n)]),
    ...['', 'Later/', 'Changed/'].flatMap(dir => [[dir + 'metadata.json', abs('secret ' + dir)], [dir + 'metadata.opf', opf('secret ' + dir)]])]
  for (const [path, bytes] of files) await place(media, path, bytes)
  for (const ext of ['json', 'opf']) await symlink(join(media, '..', 'outside.' + ext), join(media, 'Linked', 'metadata.' + ext))
  assert.equal((await rescan(token)).state, 'completed')
  await writeFile(join(media, 'Later', '.ignore'), '')
  await writeFile(join(media, 'Changed', 'Quayside.epub'), book('Quayside', 'replaced after scan'))
  const managed = await managedEdition(url(), token, 'Managed.epub', book('Coastal Almanac', 'managed'))
  const idOf = async title => (await query(token, { query: title })).items.find(item => item.title === title).id
  const [tide, lantern, pier] = await Promise.all(['Calibre Tide', 'Lantern', 'Pier'].map(idOf))
  const twinId = (await query(token, { query: 'Coastal Almanac' })).items.map(item => item.id).find(id => ![seaId, managed].includes(id))
  assert.ok(twinId)

  const post = (action, body, status = 200, as = token) => api('enve/metadata-import/' + action, { token: as, method: 'POST', body, status })
  const doc = (format, extra = {}) => ({ libraryId: 1, document: { schema: 'scanned-metadata-v1', format, after: 0, ...extra } })
  async function pages(format) {
    const result = []
    for (let after = 0; after !== null;) {
      const page = await post('match', doc(format, { after }))
      assert.equal(page.folderPage.format, format)
      assert.equal(page.folderPage.after, after)
      assert.ok(page.folderPage.next === null || page.folderPage.next > after)
      assert.ok(page.plan && page.folderPage.checked <= 50)
      assert.ok(page.fields.every(field => field.optIn))
      for (const item of page.items) {
        assert.equal(item.status, 'review')
        assert.equal(item.reason, 'Metadata in this edition’s folder')
        assert.equal(item.candidates.length, 1)
        assert.ok(item.candidates[0].id > after)
      }
      for (const hint of [media, ...leaks]) assert.ok(!JSON.stringify(page).includes(hint), hint)
      result.push(page)
      after = page.folderPage.next
    }
    return result
  }
  const totals = list => Object.fromEntries(['checked', 'missing', 'skipped'].map(key =>
    [key, list.reduce((sum, page) => sum + page.folderPage[key], 0)]))
  const rows = list => list.flatMap(page => page.items.map((item, row) => ({ row, plan: page.plan, id: item.candidates[0].id })))

  const absPages = await pages('abs')
  assert.equal(absPages.length, 2)
  assert.equal(absPages[0].folderPage.checked, 50)
  assert.deepEqual(totals(absPages), { checked: 55, missing: 47, skipped: 5 })
  const absRows = rows(absPages)
  assert.deepEqual(absRows.map(row => row.id).sort((a, b) => a - b), [seaId, lantern, pier].sort((a, b) => a - b))
  assert.ok(!absRows.some(row => [twinId, managed].includes(row.id)))
  const calibrePages = await pages('calibre')
  assert.deepEqual(totals(calibrePages), { checked: 55, missing: 49, skipped: 5 })
  assert.deepEqual(rows(calibrePages).map(row => row.id), [tide])

  const empty = await post('match', doc('abs', { after: 10 ** 6 }))
  assert.ok(empty.plan)
  assert.deepEqual([empty.items, empty.folderPage.checked, empty.folderPage.next], [[], 0, null])

  const sea = rows([await post('match', doc('abs'))]).find(row => row.id === seaId)
  const current = id => api('books/' + id, { token })
  const review = (row, bookId, fields, mode = 'fill', status) => post('review', { plan: row.plan, choices: [{ row: row.row, bookId }], fields, mode }, status)
  await review(sea, twinId, ['publisher'], 'fill', 400)
  await review(sea, lantern, ['publisher'], 'fill', 400)
  const seaReview = await review(sea, seaId, ['publisher', 'tags'])
  assert.equal((await current(seaId)).publisher ?? null, null)
  assert.equal((await post('apply', { review: seaReview.review })).items[0].status, 'updated')
  assert.deepEqual([(await current(seaId)).publisher, (await current(seaId)).tags], ['Beacon Press', ['Maritime']])
  for (const id of [twinId, managed, lantern, pier]) assert.equal((await current(id)).publisher ?? null, null)

  await api('books/' + tide + '/metadata', { token, method: 'PATCH',
    body: { publisher: 'Original', tags: ['Former'], locks: { revision: (await current(tide)).metadataLocks.revision, fields: { publisher: true } } } })
  const [calibreRow] = rows([await post('match', doc('calibre', { after: tide - 1 }))])
  const locked = await review(calibreRow, tide, ['publisher', 'tags'], 'replace')
  assert.equal(locked.items[0].fields.find(field => field.key === 'publisher').status, 'locked')
  await post('apply', { review: locked.review }, 400)
  await post('apply', { review: locked.review, allowReplace: true })
  assert.deepEqual([(await current(tide)).publisher, (await current(tide)).tags], ['Original', ['Harbors']])

  for (const bad of [{ format: 'json' }, { format: '../metadata.json' }, { after: -1 }, { after: 1.5 }, { after: '1/../2' },
    { path: '/etc' }, { folder: '../outside' }, { files: [abs('Upload')] }, { schema: 'calibre-opf-v1' }]) await post('match', doc('abs', bad), 400)
  await post('match', { ...doc('abs'), libraryId: 999 }, 404)
  for (const [username, permissions] of [['reader', { canDownload: true }], ['editor', { canBulkEditMetadata: true, canManageLibrary: true }]]) {
    await api('enve/admin/accounts', { token, method: 'POST', status: 201,
      body: { username, password, email: username + '@example.invalid', libraryIds: [1], permissions } })
    const user = await login(username)
    assert.ok(!(await api('auth/me', { token: user })).canImportScannedMetadata)
    await post('match', doc('abs'), 403, user)
  }
  assert.equal((await api('auth/me', { token })).canImportScannedMetadata, true)
})

test('scanned metadata import is unavailable without connected scan folders', async t => {
  const { start, login, api } = await fixture(t)
  await start({ username: 'admin', password })
  assert.ok(!(await api('auth/me', { token: await login('admin') })).canImportScannedMetadata)
})
