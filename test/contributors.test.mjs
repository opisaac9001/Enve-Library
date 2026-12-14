import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import test from 'node:test'
import { writeFile, unlink } from 'node:fs/promises'
import { archive } from './epub-fixture.mjs'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const path = 'enve/contributors'
const admin = { username: 'admin', password }
const pdf = name => Buffer.from('%PDF-1.5\n' + name + '\n%%EOF')
const comic = archive([
  ['1.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')],
  ['ComicInfo.xml', '<ComicInfo><Title>Tide</Title><Writer>Robin West</Writer><Penciller>Robin West</Penciller>' +
    '<Colorist>Alex Park</Colorist><Translator>Lucía Díaz</Translator></ComicInfo>'],
])

async function setup(t) {
  const f = await fixture(t)
  await f.start(admin)
  const token = await f.login('admin')
  const api = (url, body, status = 200, as = token) =>
    f.api(url, { method: body ? 'POST' : 'GET', body, token: as, status })
  const list = (query = '', as, status) => api(path + '?' + query, undefined, status, as)
  const profile = (id, query = '', as, status) => api(path + '/' + id + '?' + query, undefined, status, as)
  const assign = (page, credits, label, status, as) => api(path + '/' + page.id + '/assign',
    { page: page.page, size: page.size, revision: page.revision, credits, label }, status, as)
  const patch = (id, body) => f.api('books/' + id + '/metadata', { token, method: 'PATCH', body })
  const add = (file, bytes, library) => managedEdition(f.url(), token, file, bytes, library)
  return { ...f, token, request: f.api, api, list, profile, assign, patch, add }
}

test('People counts each visible book once and supports case-folded search, book, role and stable paging', async t => {
  const { api, add, patch, list, profile } = await setup(t)
  assert.ok((await api('enve')).features.includes('contributor-directory-v1'))
  assert.ok((await api('auth/me')).canBrowseContributors)
  const { routes } = await api('enve/endpoints')
  assert.ok(routes.GET.includes(path) && routes.GET.includes(path + '/{id}') && routes.POST.includes(path + '/{id}/assign'))
  const id = await add('Tide.cbz', comic)
  const other = await add('Night.pdf', pdf('Night'))
  await patch(other, { authors: ['ROBIN WEST', 'Zoe Lake'] })
  const all = await list()
  assert.equal(all.total, 4)
  assert.deepEqual(all.items.map(item => item.count), [1, 1, 2, 1])
  assert.equal((await list('bookId=' + id)).total, 3)
  assert.equal((await list('q=' + encodeURIComponent('LUCI\u0301A'))).total, 1)
  const [person] = (await list('q=Robin')).items
  assert.deepEqual(person.roles, ['author', 'penciller'])
  assert.equal(person.example.id, id)
  assert.ok(person.example.hasCover)
  const page = await profile(person.id)
  assert.deepEqual(page.items.map(row => row.id), [other, id])
  assert.deepEqual(page.items[1].roles, ['author', 'penciller'])
  assert.equal((await list('role=penciller')).items[0].count, 1)
  assert.equal((await profile(person.id, 'role=penciller')).total, 1)
  assert.deepEqual((await list('size=2&page=1')).items, all.items.slice(2))
  assert.equal((await list('size=2&page=99')).page, 1)
  for (const q of ['role=__proto__', 'size=100', 'page=-1', 'q=' + 'a'.repeat(201)]) await list(q, undefined, 400)
})

test('same-name profiles split and recombine by credit, survive restart and clear when the underlying name changes', async t => {
  const { api, add, patch, list, profile, assign, stop, start } = await setup(t)
  const bookId = await add('Tide.cbz', comic)
  const original = await api('books/' + bookId)
  const [person] = (await list('q=Robin')).items
  const first = await profile(person.id)
  const credit = { bookId, role: 'penciller' }
  await assign(first, [credit, credit], 'Illustrator', 400)
  await assign(first, [{ bookId, role: 'colorist' }], 'Illustrator', 400)
  await assign(first, [credit], 'New\nlabel', 400)
  await assign(first, [credit], '', 400)
  assert.equal((await list('q=Robin')).total, 1)
  const artist = await assign(first, [credit], 'Illustrator')
  await assign(first, [credit], 'Another', 409)
  assert.deepEqual(await api('books/' + bookId), original)
  assert.equal((await list('q=illustrator')).items[0].id, artist.id)
  assert.deepEqual((await list('q=robin')).items.map(row => row.roles), [['author'], ['penciller']])
  await patch(bookId, { title: 'The Tide' })
  await stop()
  await start(admin)
  const overview = await profile(artist.id)
  assert.equal(overview.items[0].title, 'The Tide')
  assert.equal((await assign(overview, [credit], '')).id, person.id)
  await profile(artist.id, '', undefined, 404)
  await assign(await profile(person.id), [credit], 'Illustrator')
  await patch(bookId, { pencillers: ['Someone else'] })
  await profile(artist.id, '', undefined, 404)
  await patch(bookId, { pencillers: ['Robin West'] })
  assert.equal((await list('q=Robin')).total, 1)
})

test('authorizations, counts, covers and names stay within the active library, including a scoped admin API key', async t => {
  const { api, token, login, add, patch, list, profile, assign, request } = await setup(t)
  const other = (await api('enve/admin/libraries', { name: 'Private shelves' }, 201)).id
  const hidden = await add('Private.epub', epub, other)
  const publicId = await add('Coast.pdf', pdf('Coast'))
  await patch(hidden, { authors: ['Avery Lane', 'Private Author'] })
  await patch(publicId, { authors: ['Avery Lane'] })
  const { token: key } = await api('enve/api-keys', { label: 'Directory', password, libraryId: 1, days: 1 }, 201)
  const account = await api('enve/admin/accounts', { username: 'reader', password, email: 'reader@example.invalid',
    permissions: { canEditMetadata: true }, libraryIds: [1] }, 201)
  const reader = await login('reader')
  const [avery, secret] = (await list()).items
  assert.equal(avery.count, 2)
  const before = await profile(avery.id)
  for (const as of [reader, key]) {
    const filtered = await api('books/query', { contributor: { id: avery.id } }, 200, as)
    assert.deepEqual(filtered.items.map(book => book.id), [publicId])
    assert.equal((await api('books/query', { contributor: { id: secret.id } }, 200, as)).total, 0)
    const scope = await list('', as)
    assert.equal(scope.total, 1)
    assert.equal(scope.items[0].count, 1)
    assert.equal(scope.items[0].example.id, publicId)
    assert.deepEqual(scope.libraries, [{ id: 1, name: 'Library' }])
    assert.equal((await list('bookId=' + hidden, as)).total, 0)
    await list('libraryId=' + other, as, 404)
    await profile(secret.id, '', as, 404)
    const detail = await profile(avery.id, '', as)
    assert.equal(detail.total, 1)
    assert.equal(detail.revision, undefined)
    assert.equal(detail.canAssign, false)
    assert.doesNotMatch(JSON.stringify([scope, detail]), /Private|\.epub|Coastal Almanac/i)
    await assign(before, [{ bookId: publicId, role: 'author' }], 'Coast', 403, as)
  }
  const separate = await assign(before, [{ bookId: hidden, role: 'author' }], 'Hidden label')
  await profile(separate.id, '', reader, 404)
  assert.equal((await list('q=Hidden', key)).total, 0)
  await request('enve/admin/accounts/' + account.id, { method: 'PATCH', token,
    body: { revision: account.revision, libraryIds: [other] } })
  await profile(avery.id, '', reader, 404)
  assert.equal((await profile(separate.id, '', reader)).items[0].id, hidden)
})

test('a scoped review cannot be widened and changed credits invalidate an administrator preview', async t => {
  const { api, add, patch, profile, list } = await setup(t)
  const first = await add('Tide.cbz', comic)
  const other = await add('Background.pdf', pdf('Background'))
  await patch(other, { authors: ['Robin West'] })
  const [person] = (await list('q=Robin')).items
  const { revision } = await profile(person.id, 'role=author&size=1&libraryId=1')
  const body = { revision, size: 1, libraryId: 1, role: 'author', label: 'Novelist', credits: [{ bookId: other, role: 'author' }] }
  const send = (data, status) => api(path + '/' + person.id + '/assign', data, status)
  await send({ ...body, role: '' }, 409)
  await send({ ...body, credits: [{ bookId: first, role: 'author' }] }, 400)
  await patch(other, { title: 'A different title' })
  await send(body, 409)
  assert.equal((await list('q=Robin')).total, 1)
})

test('upgrade indexes existing books and hides missing scans until the original returns', async t => {
  const f = await fixture(t)
  const file = join(f.media, 'Coastal.epub')
  await writeFile(file, epub)
  const options = { ...admin, folders: f.folders }
  await f.start(options)
  const token = await f.login('admin')
  await f.rescan(token)
  await f.stop()
  const db = new DatabaseSync(join(f.data, 'native.sqlite'))
  db.exec('DROP TABLE local_contributor_credits')
  db.close()
  await f.start(options)
  const people = () => f.api(path, { token })
  const [person] = (await people()).items
  assert.equal(person.name, 'Avery Lane')
  await writeFile(join(f.media, 'Remaining.pdf'), pdf('Remaining'))
  await unlink(file)
  await f.rescan(token)
  assert.equal((await people()).total, 0)
  await f.api(path + '/' + person.id, { token, status: 404 })
  await writeFile(file, epub)
  await f.rescan(token)
  assert.equal((await people()).items[0].id, person.id)
})

test('private contributor shelves follow new credits without widening a role or library or including a namesake', async t => {
  const { add, api, list, profile, assign, patch, stop, start } = await setup(t)
  const writer = await add('Night.pdf', pdf('Night'))
  await patch(writer, { authors: ['Robin West'], tags: ['Prose'] })
  const comicId = await add('Tide.cbz', comic)
  const other = (await api('enve/admin/libraries', { name: 'Other works' }, 201)).id
  const outside = await add('Elsewhere.pdf', pdf('Elsewhere'), other)
  await patch(outside, { authors: ['Robin West'] })
  const [{ id }] = (await list('q=Robin')).items
  const contributor = { id, role: 'author', libraryId: 1 }
  const shelf = await api('smart-scopes', { name: 'Robin', rules: { contributor } })
  const browse = () => api('smart-scopes/' + shelf.id + '/books/query', { groupEditions: true })
  assert.equal((await browse()).total, 2)
  const moved = await assign(await profile(id), [{ bookId: comicId, role: 'author' }], 'Artist')
  assert.deepEqual((await browse()).items.map(row => row.id), [writer])
  assert.equal((await api('books/query', { contributor: { id: moved.id } })).total, 1)
  assert.equal((await api('books/query', { contributor: { id, role: 'penciller' } })).total, 1)
  assert.equal((await api('books/query', { contributor: { id } })).total, 3)
  const facet = await api('books/facets/tag?creditLibrary=1&creditRole=author&contributor=' + id)
  assert.deepEqual(facet.items, [{ name: 'Prose', bookCount: 1 }])
  await stop()
  await start(admin)
  const added = await add('Sea.pdf', pdf('Sea'))
  await patch(added, { authors: ['Robin West'] })
  assert.equal((await browse()).total, 2)
  for (const filter of [{ id: 'Robin West' }, { id, role: 'constructor' }, { id, libraryId: -1 }, { id, any: true }])
    await api('books/query', { contributor: filter }, 400)
})
