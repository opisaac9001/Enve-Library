
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { creditRoles } from '../lib/comic-credits.mjs'
import { creditRoles as browserRoles } from '../web/comic-credits.js'
import { archive } from './epub-fixture.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const container = '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
const book = (title, version, metadata) => archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', container],
  ['OPS/book.opf', '<package version="' + version + '" xmlns="http://www.idpf.org/2007/opf" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><metadata>' +
    '<dc:title>' + title + '</dc:title><dc:language>en</dc:language>' + metadata + '</metadata>' +
    '<manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'],
  ['OPS/c.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Harbor</p></body></html>'],
])
const refined = (id, name, role, element = 'contributor') => '<dc:' + element + ' id="' + id + '">' + name + '</dc:' + element + '>' +
  '<meta refines="#' + id + '" property="role" scheme="marc:relators">' + role + '</meta>'
const modernBook = book('Harbor Lights', '3.0', refined('a1', 'Avery Lane', 'aut', 'creator') +
  refined('e1', 'Lee Park', 'edt') + refined('t1', 'Lucía Díaz', 'trl') + refined('i1', 'Zoë Fox', 'ill') +
  refined('i2', 'Kai Moss', 'ill') + refined('p1', 'Press Desk', 'bkp'))
const legacyBook = book('Tides', '2.0', '<dc:creator opf:role="aut" opf:file-as="West, Robin">Robin West</dc:creator>' +
  '<dc:creator opf:role="ill">Amy Chen</dc:creator><dc:contributor opf:role="edt">Max Hale</dc:contributor>' +
  '<dc:contributor opf:role="trl">Jo Vale</dc:contributor><dc:contributor opf:role="ill">Sam Ito</dc:contributor>')
const modernCredits = { authors: [{ name: 'Avery Lane' }], editors: ['Lee Park'], translators: ['Lucía Díaz'], illustrators: ['Zoë Fox', 'Kai Moss'] }
const legacyCredits = { authors: [{ name: 'Robin West' }], editors: ['Max Hale'], translators: ['Jo Vale'], illustrators: ['Amy Chen', 'Sam Ito'] }
const ids = page => new Set(page.items.map(b => b.id))

async function setup(t) {
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const token = await f.login('admin')
  const add = (name, bytes, libraryId) => managedEdition(f.url(), token, name, bytes, libraryId)
  return { ...f, token, add }
}

test('uploaded EPUB3 refines and EPUB2 roles import ordered authors, editors, translators and illustrators', async t => {
  const { api, query, token, add } = await setup(t)
  assert.deepEqual(creditRoles, browserRoles)
  assert.ok((await api('enve')).features.includes('book-credits-v1'))
  const modern = await add('Harbor.epub', modernBook)
  const legacy = await add('Tides.epub', legacyBook)
  const plain = await add('Coastal.epub', epub)
  for (const [id, credits] of [[modern, modernCredits], [legacy, legacyCredits]]) {
    const item = await api('books/' + id, { token })
    for (const [key, value] of Object.entries(credits)) {
      assert.deepEqual(item[key], value)
      if (key !== 'authors') assert.equal(item.metadataLocks.fields[key], false)
    }
    assert.doesNotMatch(JSON.stringify(item), /Press Desk/)
  }
  const untouched = await api('books/' + plain, { token })
  for (const key of ['editors', 'translators', 'illustrators']) assert.equal(untouched[key], undefined)
  assert.deepEqual(ids(await query(token, { query: 'lucía' })), new Set([modern]))
  assert.equal((await query(token, { query: 'Press Desk' })).total, 0)
  for (const [field, name, id] of [['editor', 'Lee Park', modern], ['translator', 'Jo Vale', legacy],
    ['illustrator', 'Amy Chen', legacy], ['illustrator', 'Kai Moss', modern]]) {
    const values = await api('books/facets/' + field + '?search=' + encodeURIComponent(name), { token })
    assert.deepEqual(values.items, [{ name, bookCount: 1 }])
    assert.deepEqual(ids(await query(token, { facets: { [field]: name.toLowerCase() } })), new Set([id]))
  }
  assert.deepEqual(ids(await query(token, { exclude: { illustrator: ['Zoë Fox'] } })), new Set([legacy, plain]))
  assert.equal((await query(token, { facets: { editor: 'Jo Vale' } })).total, 0)
  const people = await api('enve/contributors?bookId=' + legacy, { token })
  assert.deepEqual(Object.fromEntries(people.items.map(p => [p.name, p.roles])), {
    'Robin West': ['author'], 'Amy Chen': ['illustrator'], 'Max Hale': ['editor'], 'Jo Vale': ['translator'], 'Sam Ito': ['illustrator'],
  })
})

test('EPUB contributor edits validate, honor locks across restart and reviewed imports, and reindex search', async t => {
  const { api, query, token, add, stop, start } = await setup(t)
  const id = await add('Harbor.epub', modernBook)
  const route = 'books/' + id
  const current = () => api(route, { token })
  const edit = (body, status = 200) => api(route + '/metadata', { token, method: 'PATCH', body, status })
  const post = (path, body) => api('enve/' + path, { token, method: 'POST', body })
  const options = { source: { kind: 'all' }, format: 'json' }
  const { revision: exportRevision } = await post('catalog-export/preview', options)
  const document = await post('catalog-export/download', { ...options, revision: exportRevision })
  for (const [key, value] of Object.entries(modernCredits)) if (key !== 'authors') assert.deepEqual(document.books[0][key], value)
  const { revision } = (await current()).metadataLocks
  await edit({ editors: ['Lee Park', 'lee park'] }, 400)
  await edit({ translators: ['Two\nLines'] }, 400)
  await edit({ illustrators: ['Kai Moss'], translators: ['Mara Quist'], editors: [],
    locks: { revision, fields: { translators: true } } })
  await edit({ editors: ['Stale'], locks: { revision, fields: {} } }, 409)
  const saved = await current()
  assert.equal(saved.editors, undefined)
  const source = await api(route + '/book-credits', { token })
  assert.equal(source.revision, saved.metadataLocks.revision)
  assert.deepEqual(source.credits.editors, modernCredits.editors)
  assert.deepEqual(source.credits.translators, modernCredits.translators)
  assert.deepEqual(saved.translators, ['Mara Quist'])
  assert.deepEqual(saved.illustrators, ['Kai Moss'])
  assert.deepEqual(saved.authors, modernCredits.authors)
  assert.equal(saved.metadataLocks.fields.translators, true)
  assert.equal(saved.metadataLocks.fields.illustrators, false)
  assert.equal((await query(token, { query: 'lucía' })).total, 0)
  assert.equal((await query(token, { facets: { editor: 'lee park' } })).total, 0)
  assert.equal((await query(token, { facets: { translator: 'mara quist' } })).total, 1)
  await stop()
  await start()
  assert.deepEqual(await current(), saved)
  const { plan } = await post('metadata-import/match', { document, libraryId: 1 })
  const review = await post('metadata-import/review', { plan, choices: [{ row: 0, bookId: id }],
    fields: ['translators', 'illustrators', 'editors'], mode: 'replace' })
  assert.equal(review.items[0].fields.find(f => f.key === 'translators').status, 'locked')
  assert.equal((await post('metadata-import/apply', { review: review.review, allowReplace: true })).items[0].status, 'updated')
  const imported = await current()
  assert.deepEqual(imported.translators, ['Mara Quist'])
  assert.deepEqual(imported.illustrators, modernCredits.illustrators)
  assert.deepEqual(imported.editors, modernCredits.editors)
  assert.deepEqual(ids(await query(token, { facets: { illustrator: 'zoë fox' } })), new Set([id]))
})

test('EPUB contributor detail, facets, search and edits stay within the reader account libraries', async t => {
  const { api, query, token, login, add } = await setup(t)
  const other = await api('enve/admin/libraries', { token, method: 'POST', status: 201, body: { name: 'Private shelves' } })
  const visible = await add('Harbor.epub', modernBook)
  const hidden = await add('Tides.epub', legacyBook, other.id)
  await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', permissions: { canEditMetadata: true }, libraryIds: [1],
  } })
  const session = await login('reader')
  const facets = await Promise.all(['editor', 'translator', 'illustrator'].map(field => api('books/facets/' + field, { token: session })))
  assert.deepEqual(facets.map(f => f.items.map(v => v.name)), [['Lee Park'], ['Lucía Díaz'], ['Kai Moss', 'Zoë Fox']])
  for (const body of [{ query: 'Jo Vale' }, { facets: { illustrator: 'amy chen' } }, { facets: { editor: 'max hale' } }])
    assert.equal((await query(session, body)).total, 0)
  assert.deepEqual(ids(await query(session, { facets: { translator: 'lucía díaz' } })), new Set([visible]))
  await api('books/' + hidden, { token: session, status: 404 })
  await api('books/' + hidden + '/book-credits', { token: session, status: 404 })
  await api('books/' + hidden + '/metadata', { token: session, method: 'PATCH', body: { editors: ['Intruder'] }, status: 404 })
  const people = await api('enve/contributors?q=' + encodeURIComponent('Max Hale'), { token: session })
  assert.equal(people.total, 0)
  assert.doesNotMatch(JSON.stringify([facets, people]), /Max Hale|Sam Ito|Amy Chen|Jo Vale|Tides/)
  assert.deepEqual((await api('books/' + hidden, { token })).editors, legacyCredits.editors)
})

test('one person may have several roles and an editor alone is not an author', async t => {
  const { api, token, add } = await setup(t)
  const file = book('A collection', '3.0', refined('one', 'Zia Noel', 'edt', 'creator') +
    '<meta refines="#one" property="role">trl</meta>' + refined('two', 'ZIA NOEL', 'trl') +
    refined('three', 'Leigh Dean', 'cov') + refined('four', 'Lu Diaz', 'nrt'))
  const id = await add('Collection.epub', file)
  const entry = await api('books/' + id, { token })
  assert.deepEqual(entry.authors, [])
  assert.deepEqual(entry.translators, ['Zia Noel'])
  assert.deepEqual(entry.editors, ['Zia Noel'])
  assert.deepEqual(entry.coverArtists, ['Leigh Dean'])
  assert.deepEqual(entry.narrators, ['Lu Diaz'])
})
