import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { archiveReader } from '../lib/comic-archive.mjs'
import { comicFacets, comicRoles } from '../lib/comic-credits.mjs'
import { comicRoles as editorRoles } from '../web/comic-credits.js'
import { archive } from './epub-fixture.mjs'
import { rar } from './rar-fixture.mjs'
import { fixture, managedEdition, password, epub } from './standalone-fixture.mjs'

const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const metadata = '<ComicInfo><Title>Long Night</Title><Writer>Lisa Hall</Writer>' +
  '<Penciller>Zoe, Amy; ZOE</Penciller><Penciller>Jo Vale</Penciller><Inker>Max &amp; Jo</Inker>' +
  '<Colorist>Li Wen</Colorist><Letterer>Alex</Letterer><CoverArtist>Zoë Fox</CoverArtist>' +
  '<Editor>Lee</Editor><Translator>Lucía Díaz</Translator></ComicInfo>'
const roles = { pencillers: ['Zoe', 'Amy', 'Jo Vale'], inkers: ['Max & Jo'], colorists: ['Li Wen'],
  letterers: ['Alex'], coverArtists: ['Zoë Fox'], editors: ['Lee'], translators: ['Lucía Díaz'] }
const entries = [['1.gif', image], ['ComicInfo.xml', metadata]]
const comic = archive(entries)

test('comic contributors remain ordered and searchable by role, exclusion and private smart shelf', async t => {
  assert.deepEqual(editorRoles, comicRoles)
  const { start, stop, login, url, api, query } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const post = (path, body) => api(path, { method: 'POST', token, body })
  assert.ok((await api('enve')).features.includes('comic-credits-v1'))
  const id = await managedEdition(url(), token, 'Night.cbz', comic)
  const text = await managedEdition(url(), token, 'Book.epub', epub)
  const item = await api('books/' + id, { token })
  assert.deepEqual(item.authors, [{ name: 'Lisa Hall' }])
  assert.equal((await query(token, { query: 'lucía' })).total, 1)
  for (const [field, key] of Object.entries(comicFacets)) {
    assert.deepEqual(item[key], roles[key])
    assert.equal(item.metadataLocks.fields[key], false)
    const name = roles[key][0]
    const values = await api('books/facets/' + field + '?search=' + encodeURIComponent(name), { token })
    assert.deepEqual(values.items, [{ name, bookCount: 1 }])
    const page = await query(token, { facets: { [field]: name.toLowerCase() } })
    assert.equal(page.total, 1)
    assert.deepEqual(page.items[0][key], roles[key])
    const remaining = await query(token, { exclude: { [field]: [name] } })
    assert.deepEqual(remaining.items.map(b => b.id), [text])
  }
  const shelf = await post('smart-scopes', { name: 'Line art', rules: { facets: { penciller: 'Amy', inker: 'Max & Jo' } } })
  await stop()
  await start()
  assert.deepEqual((await post('smart-scopes/' + shelf.id + '/books/query', {})).items.map(b => b.id), [id])
  assert.equal((await query(token, { facets: { editor: 'Amy' } })).total, 0)
  await api('books/' + text + '/metadata', { token, method: 'PATCH', body: { pencillers: ['Jo'] }, status: 400 })
  await api('books/' + text + '/comic-credits', { token, status: 404 })
})

test('reading original CBR credits rechecks source, account permissions and library assignment', { skip: !archiveReader }, async t => {
  const { start, login, api, folders, media, query, rescan } = await fixture(t)
  const path = join(media, 'Night.cbr')
  const bytes = rar(entries)
  await writeFile(path, bytes)
  await start({ username: 'admin', password, folders })
  const token = await login('admin')
  await rescan(token)
  const [book] = (await query(token)).items
  const route = 'books/' + book.id
  const lookup = route + '/comic-credits'
  const edit = (body, status = 200) => api(route + '/metadata', { token, method: 'PATCH', body, status })
  const preview = await api(lookup, { token })
  assert.deepEqual(preview.credits, roles)
  await edit({ pencillers: [], coverArtists: ['Yun, Jay'], locks: { revision: preview.revision, fields: { coverArtists: true } } })
  await edit({ editors: ['Stale'], locks: { revision: preview.revision, fields: {} } }, 409)
  await edit({ editors: ['One', 'one'] }, 400)
  await edit({ editors: ['Two\nLines'] }, 400)
  const current = await api(route, { token })
  assert.equal(current.pencillers, undefined)
  assert.deepEqual(current.coverArtists, ['Yun, Jay'])
  assert.deepEqual(await api(lookup, { token }), { revision: current.metadataLocks.revision, credits: roles })
  assert.deepEqual(await readFile(path), bytes)
  const other = await api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Other' } })
  const reader = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
  } })
  const session = await login('reader')
  await api(lookup, { token: session, status: 403 })
  await api('enve/admin/accounts/' + reader.id, { token, method: 'PATCH',
    body: { permissions: { canEditMetadata: true }, revision: reader.revision, libraryIds: [other.id] } })
  await api(lookup, { token: session, status: 404 })
  assert.deepEqual((await api('books/facets/coverartist', { token: session })).items, [])
  await writeFile(path, 'replaced')
  await api(lookup, { token, status: 412 })
})

test('comic credit exports and reviewed imports respect billing order and protected fields', async t => {
  const { start, login, api, url } = await fixture(t)
  await start({ username: 'admin', password })
  const token = await login('admin')
  const post = (path, body) => api('enve/' + path, { token, method: 'POST', body })
  const id = await managedEdition(url(), token, 'Night.cbz', comic)
  const options = { source: { kind: 'all' }, format: 'json' }
  const { revision } = await post('catalog-export/preview', options)
  const document = await post('catalog-export/download', { ...options, revision })
  for (const key of Object.keys(roles)) assert.deepEqual(document.books[0][key], roles[key])
  const current = () => api('books/' + id, { token })
  await api('books/' + id + '/metadata', { token, method: 'PATCH', body: {
    pencillers: ['Yuki', 'Curt'], editors: ['New'], inkers: [],
    locks: { revision: (await current()).metadataLocks.revision, fields: { editors: true } },
  } })
  const { plan, fields } = await post('metadata-import/match', { document, libraryId: 1 })
  assert.equal(fields.find(f => f.key === 'coverArtists').optIn, true)
  const review = await post('metadata-import/review', { plan, choices: [{ row: 0, bookId: id }],
    fields: ['pencillers', 'editors', 'inkers'], mode: 'replace' })
  assert.equal(review.items[0].fields.find(f => f.key === 'editors').status, 'locked')
  const applied = await post('metadata-import/apply', { review: review.review, allowReplace: true })
  assert.equal(applied.items[0].status, 'updated')
  const saved = await current()
  assert.deepEqual(saved.pencillers, roles.pencillers)
  assert.deepEqual(saved.inkers, roles.inkers)
  assert.deepEqual(saved.editors, ['New'])
})
