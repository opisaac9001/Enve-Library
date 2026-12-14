import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { catalogRowIdentity, matchImport } from '../lib/catalog-import-matches.mjs'
import { findPairs, fingerprint } from '../lib/duplicate-matches.mjs'
import { duplicateReviews } from '../lib/duplicates.mjs'

function book(id, title, extra = {}) {
  return {
    id, title, authors: ['Ana O’Neil'], narrators: [], formats: ['epub'], libraryId: 1, libraryName: 'Catalog',
    files: [{ id: id + 100, role: 'primary', version: 'version-' + id, filename: title + '.epub', kind: 'EPUB', format: 'epub' }],
    ...extra,
  }
}

test('duplicate matching distinguishes ISBNs, formats and separate editions', () => {
  const a = book(1, 'Harbor Notes', { isbn10: '0140328726' })
  const b = book(2, 'Harbor Notes', { isbn13: '978-0-14-032872-1', authors: ['Ana ONeil'] })
  const c = book(3, 'Harbor Notes', { isbn13: '9780140328723', publisher: 'Bear Press', publishedYear: 2015 })
  const d = book(4, 'Harbor Notes', {
    formats: ['m4b'], files: [{ filename: 'Harbor Notes.m4b', kind: 'AUDIOBOOK', version: 'v4' }],
  })
  const e = book(5, 'Harbor Notes', { publisher: 'Coast Press', publishedYear: 2020 })
  assert.equal(fingerprint(a).isbn, '9780140328721')
  assert.equal(fingerprint(c).isbn, '')
  assert.deepEqual(findPairs([b, a, c, d, e], 'strict', id => id).pairs.map(({ ids, category }) => [ids, category]),
    [[[1, 2], 'duplicates']])
  const { pairs } = findPairs([a, b, c, d, e], 'balanced', id => id)
  const pair = (x, y) => pairs.find(row => row.ids.join(',') === [x, y].join(','))
  assert.equal(pair(3, 5).category, 'editions')
  assert.ok(pair(3, 5).reasons.includes('Different publication years'))
  assert.equal(pair(1, 4).category, 'formats')
  assert.ok(pair(1, 2).reasons.includes('Same title and author'))
  assert.ok(!findPairs([a, b], 'balanced', () => 1).pairs.length)

  const unrelated = book(6, 'Twilight Harbor', { authors: ['Rita Read'], files: a.files })
  assert.equal(findPairs([unrelated, a], 'balanced', id => id).pairs.length, 0)
  assert.deepEqual(findPairs([a, unrelated], 'wide', id => id).pairs[0].reasons, ['Matching filenames'])
  const generic = { filename: 'book 001.epub', kind: 'EPUB', version: 'generic' }
  assert.equal(findPairs([book(8, 'A', { files: [generic] }), book(9, 'B', { files: [generic] })],
    'wide', id => id).pairs.length, 0)
})

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const books = new Map([1, 2, 3].map(id => [id, book(id, 'Harbor Notes')]))
  const worlds = new Map()
  const revision = new Map()
  const calls = []
  const catalog = {
    duplicatePage: async (client) => {
      const items = [...books.values()].filter(row => client.scope.includes(row.libraryId))
      return { total: items.length, items }
    },
    duplicateBatch: async (client, ids) => new Map(ids.flatMap(id => {
      const row = books.get(id)
      return row && client.scope.includes(row.libraryId) ? [[id, row]] : []
    })),
  }
  const work = id => worlds.get(id) ?? id
  const editions = {
    detail: async (client, id) => ({
      canEdit: client.permissions.admin === true, revision: revision.get(id) ?? String(id),
      mainId: work(id), items: [...books.values()].filter(row => work(row.id) === work(id)),
    }),
    change: async (_client, id, body) => {
      for (const selected of [id, ...body.picks.map(pick => pick.id)]) worlds.set(selected, body.mainId)
      return { mainId: body.mainId }
    },
  }
  const changes = []
  const open = () => duplicateReviews(db, { catalog, editions, work, changed: user => changes.push(user) })
  let handle = open()
  const user = id => ({
    user: id, scope: [1], permissions: { admin: true },
    async get(path) {
      return path === 'users/me' ? { id, permissions: this.permissions } : this.scope.map(id => ({ id, name: 'Library ' + id }))
    },
    async request(path) {
      calls.push(path)
      return new Response(path.includes('/3/') ? 'Different contents' : 'These bytes agree.', { status: 200 })
    },
  })
  const send = (client, action, id, body = {}, category = 'duplicates') =>
    handle(client, { action, id }, new URLSearchParams({ category }), body)
  const scan = (client) => send(client, 'scan', undefined, { mode: 'balanced', query: '' })
  return { send, scan, user, books, revision, changes, calls, restart: () => { handle = open() } }
}

test('duplicate scan retains personal dismissals and restores pairs after a restart', async t => {
  const { send, scan, user, restart } = fixture(t)
  const owner = user(1)
  const reader = user(2)
  const first = await scan(owner)
  assert.equal(first.counts.duplicates, 3)
  assert.equal(first.scanned, 3)
  await assert.rejects(send(reader, 'list', first.scan), { status: 404 })
  const list = await send(owner, 'list', first.scan)
  assert.equal(list.items[0].books[0].id, 1)
  const ids = list.items[0].ids
  assert.equal((await send(owner, 'review', first.scan, { ids, action: 'dismiss' })).counts.dismissed, 1)
  restart()
  await assert.rejects(send(owner, 'list', first.scan), { status: 404 })
  const next = await scan(owner)
  assert.deepEqual((await send(owner, 'list', next.scan, undefined, 'dismissed')).items[0].ids, ids)
  assert.equal((await scan(reader)).counts.dismissed, 0)
  const restored = await send(owner, 'review', next.scan, { ids, action: 'restore' })
  assert.equal(restored.counts.duplicates, 3)
  owner.scope = [2]
  await assert.rejects(send(owner, 'list', next.scan), { status: 404 })
})

test('duplicate review checks bytes without exposing hashes and requires a fresh confirmation before grouping', async t => {
  const { send, scan, user, books, revision, changes, calls } = fixture(t)
  const owner = user(1)
  const active = await scan(owner)
  const action = (ids, action, extra) => send(owner, 'review', active.scan, { ids, action, ...extra })
  assert.deepEqual(await action([1, 2], 'compare'), { comparison: 'identical' })
  assert.deepEqual(await action([1, 3], 'compare'), { comparison: 'different' })
  assert.ok(calls.every(path => /^books\/\d+\/content\?bookType=EPUB$/.test(path)))
  const reviewed = await action([1, 2], 'review')
  assert.ok(reviewed.canGroup && reviewed.revision)
  revision.set(2, 'edited')
  await assert.rejects(action([1, 2], 'group', { revision: reviewed.revision, mainId: 2 }), { status: 409 })
  const fresh = await action([1, 2], 'review')
  const result = await action([1, 2], 'group', { revision: fresh.revision, mainId: 2 })
  assert.equal(result.mainId, 2)
  assert.equal(result.counts.duplicates, 2)
  assert.deepEqual(changes, [1])
  books.get(3).title = 'Changed catalog metadata'
  await assert.rejects(send(owner, 'list', active.scan), { status: 409 })
  await assert.rejects(action([1, 3], 'dismiss'), { status: 409 })
})


test('sharing duplicate storage requires access, a selected source and a fresh preview', async t => {
  const { send, scan, user, books } = fixture(t)
  const owner = user(1)
  const revision = 'ab'.repeat(32)
  const requests = []
  owner.scope = [1, 2]
  books.get(2).libraryId = 2
  owner.request = async (path, _, signal, method, body) => {
    requests.push({ path, method, body })
    if (path === 'files/exact-duplicates') return Response.json({ copyOnWriteV1: true })
    if (path.endsWith('/preview')) return Response.json({ status: 'ready', bytes: 42, revision })
    if (body.revision !== revision) return Response.json({}, { status: 409 })
    return Response.json({ status: 'consolidated', bytes: 42 })
  }
  const active = await scan(owner)
  const action = (action, extra = {}) => send(owner, 'review', active.scan, { ids: [2, 1], action, ...extra })
  assert.equal((await action('review')).canConsolidate, true)
  assert.equal((await action('storage-preview', { mainId: 2 })).revision, revision)
  assert.deepEqual(requests.at(-1), { path: 'files/exact-duplicates/preview', method: 'POST', body: { sourceId: 2, targetId: 1 } })
  await assert.rejects(action('storage-preview', { mainId: 3 }), { status: 400 })
  await assert.rejects(action('storage-apply', { mainId: 2 }), { status: 400 })
  await assert.rejects(action('storage-apply', { mainId: 2, revision: 'cd'.repeat(32) }), { status: 409 })
  assert.deepEqual(await action('storage-apply', { mainId: 2, revision }), { status: 'consolidated', bytes: 42 })
  await action('dismiss')
  await assert.rejects(action('storage-preview', { mainId: 2 }), { status: 409 })
  const calls = requests.length
  owner.permissions = { canManageLibrary: true }
  assert.equal((await action('review')).canConsolidate, false)
  await assert.rejects(action('storage-preview', { mainId: 2 }), { status: 403 })
  assert.equal(requests.length, calls)
})


test('catalog import treats Apple Books IDs as a strong identifier within one format', () => {
  const audio = { formats: ['m4b'], files: [{ id: 902, filename: 'Tide.m4b', kind: 'AUDIOBOOK', format: 'm4b', version: 'v2' }] }
  const books = [book(1, 'Tide', { applebooksId: '1001' }), book(2, 'Tide Audio', { ...audio, editionIds: { applebooksId: '1001' } }),
    book(3, 'Reef', { editionIds: { applebooksId: '2002', googleId: 'g-library' } }),
    book(4, 'Gull', { applebooksId: '3003' }), book(5, 'Gull Again', { editionIds: { applebooksId: '3003' } })]
  const extra = { status: null, rating: 4, finishes: [], sessions: [], marks: { items: [] }, collections: [], positions: { proven: 0, reading: [] } }
  const row = (index, externalIds, formats = ['epub']) =>
    ({ ...catalogRowIdentity({ title: 'Imported ' + index, authors: ['Ana O’Neil'], formats, externalIds }, index), ...extra })
  const { items } = matchImport([row(0, { applebooksId: '1001' }), row(1, { applebooksId: '1001' }, ['m4b']),
    row(2, { applebooksId: '1001' }, ['pdf']), row(3, { applebooksId: '2002', googleId: 'g-import' }),
    row(4, { applebooksId: '3003' })], books)
  const view = item => [item.status, item.target?.id ?? item.candidates?.map(target => target.id) ?? null]
  assert.deepEqual(items.map(view), [['matched', 1], ['matched', 2], ['unmatched', null], ['review', [3]], ['review', [4, 5]]])
  assert.equal(items[0].reason, 'Matching Apple Books ID')
  assert.equal(items[1].reason, 'Matching Apple Books ID')
})

test('strict duplicate detection pairs Apple Books IDs and separates formats, editions and conflicts', () => {
  const a = book(1, 'Tide', { applebooksId: '1001', isbn13: '9780140328721' })
  const b = book(2, 'Tide Notes', { editionIds: { applebooksId: '1001' } })
  const c = book(3, 'Tide', { formats: ['m4b'], editionIds: { applebooksId: '1001' },
    files: [{ filename: 'Tide.m4b', kind: 'AUDIOBOOK', version: 'v3' }] })
  const d = book(4, 'Tide', { applebooksId: '1001', isbn13: '9780306406157' })
  const e = book(5, 'Tide', { applebooksId: '4004' })
  assert.equal(fingerprint(a).applebooksId, '1001')
  assert.equal(fingerprint(b).applebooksId, '1001')
  const { pairs } = findPairs([e, d, c, b, a], 'strict', id => id)
  const pair = (x, y) => pairs.find(row => row.ids.join() === [x, y].join())
  assert.deepEqual(pair(1, 2).reasons, ['Same Apple Books edition'])
  assert.equal(pair(1, 2).category, 'duplicates')
  assert.equal(pair(2, 4).category, 'duplicates')
  assert.equal(pair(1, 3).category, 'formats')
  assert.equal(pair(1, 4).category, 'editions')
  assert.ok(pair(1, 4).reasons.includes('Different ISBNs'))
  assert.ok(!pairs.some(row => row.ids.includes(5)))
})
