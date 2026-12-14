import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { journal } from '../lib/journal.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const idA = '0f8fad5b-d9cb-469f-a165-70867728950e'
const idB = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const locator = { href: 'OPS/chapter.xhtml', type: 'application/xhtml+xml', locations: { progression: 0.25 } }

function setup() {
  const state = { denied: new Set(), version: 'v1', twoEditions: false }
  const files = () => [
    { id: 2, format: 'epub', kind: 'EPUB', version: state.version },
    ...(state.twoEditions ? [{ id: 4, format: 'epub', kind: 'EPUB', version: 'w1' }] : []),
    { id: 3, format: 'mp3', kind: 'AUDIOBOOK', version: 'a1' },
  ]
  const calls = []
  const catalog = {
    async detail(client, id) {
      calls.push([client.user, id])
      if (state.denied.has(client.user + ':' + id) || id > 5) throw new HTTPError(404, 'Not found')
      return { id, files: id === 5 ? [{ id: 9, format: 'pdf', kind: 'PDF', version: 'p' }] : files() }
    },
  }
  const service = journal(new DatabaseSync(':memory:'), catalog)
  const call = (user, book, method, segments = [], body = {}, query = '') =>
    service.handle(
      { user, get: async (path) => (assert.equal(path, 'users/me'), { id: state.impostor ?? user }) },
      book,
      method,
      segments,
      new URLSearchParams(query),
      body,
    )
  return { state, calls, call }
}

const rejects = (promise, status) =>
  assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status, 'expected ' + status)

test('entries are private to the account and book, and every operation checks the catalog', async () => {
  const { call, calls, state } = setup()
  const entry = await call(1, 1, 'POST', [], { clientId: idA, body: ' First thought ', quote: 'A line', locator })
  assert.equal(entry.clientId, idA)
  assert.equal(entry.body, 'First thought')
  assert.equal(entry.bookFileId, 2)
  assert.equal(entry.revision, 1)
  assert.equal(entry.locatorStale, false)
  assert.equal(entry.trashedAt, null)
  assert.equal('edition' in entry, false)
  assert.equal((await call(1, 1, 'GET')).total, 1)
  assert.equal((await call(2, 1, 'GET')).total, 0)
  assert.equal((await call(1, 2, 'GET')).total, 0)
  await rejects(call(2, 1, 'PATCH', [idA], { body: 'Hijack' }), 404)
  await rejects(call(2, 1, 'DELETE', [idA]), 404)
  await rejects(call(1, 2, 'DELETE', [idA]), 404)
  const other = await call(2, 1, 'POST', [], { clientId: idA, body: 'Same id, other reader' })
  assert.equal(other.body, 'Same id, other reader')
  assert.equal((await call(1, 1, 'GET')).items[0].body, 'First thought')

  state.denied.add('1:1')
  calls.length = 0
  await rejects(call(1, 1, 'GET'), 404)
  await rejects(call(1, 1, 'PATCH', [idA], { body: 'x' }), 404)
  await rejects(call(1, 1, 'DELETE', [idA]), 404)
  await rejects(call(1, 1, 'POST', [idA, 'restore']), 404)
  await rejects(call(1, 1, 'POST', [], { clientId: idB, body: 'x' }), 404)
  assert.equal(calls.length, 5)
})

test('create retries return the stored entry and never overwrite it', async () => {
  const { call } = setup()
  const payload = { clientId: idA.toUpperCase(), body: 'Note', positionPercent: 12.5, positionSeconds: 30 }
  const first = await call(1, 1, 'POST', [], payload)
  assert.equal(first.clientId, idA)
  const edited = await call(1, 1, 'PATCH', [idA], { body: 'Edited later', revision: 1 })
  assert.equal(edited.revision, 2)
  const retry = await call(1, 1, 'POST', [], { ...payload, clientId: idA })
  assert.equal(retry.body, 'Edited later')
  assert.equal(retry.revision, 2)
  await rejects(call(1, 1, 'POST', [], { ...payload, body: 'Different' }), 409)
  assert.equal((await call(1, 1, 'GET')).items[0].body, 'Edited later')
  await call(1, 1, 'DELETE', [idA])
  assert.ok((await call(1, 1, 'POST', [], payload)).trashedAt)
  assert.equal((await call(1, 1, 'GET')).total, 0)
})

test('input validation rejects malformed entries, CFI and unknown fields', async () => {
  const { call, state } = setup()
  const bad = [
    {},
    { clientId: 'abc', body: 'x' },
    { clientId: '0f8fad5b-d9cb-069f-a165-70867728950e', body: 'x' },
    { clientId: idA },
    { clientId: idA, body: '   ' },
    { clientId: idA, body: 'x'.repeat(16001) },
    { clientId: idA, body: 'x', quote: 'q'.repeat(4001) },
    { clientId: idA, body: 'x', chapterTitle: 7 },
    { clientId: idA, body: 'x', positionPercent: 101 },
    { clientId: idA, body: 'x', positionPercent: -1 },
    { clientId: idA, body: 'x', positionPercent: '5' },
    { clientId: idA, body: 'x', positionSeconds: -2 },
    { clientId: idA, body: 'x', positionSeconds: 1e8 },
    { clientId: idA, body: 'x', cfi: 'epubcfi(/6/4!/4/2)' },
    { clientId: idA, body: 'x', locator: { ...locator, locations: { fragments: ['epubcfi(/6/4)'] } } },
    { clientId: idA, body: 'x', locator: { ...locator, href: '../secret' } },
    { clientId: idA, body: 'x', bookFileId: 2 },
    { clientId: idA, body: 'x', locator, bookFileId: 3 },
    { clientId: idA, body: 'x', revision: 1 },
  ]
  for (const body of bad) await assert.rejects(call(1, 1, 'POST', [], body), HTTPError, JSON.stringify(body))
  await rejects(call(1, 5, 'POST', [], { clientId: idA, body: 'x', locator }), 400)
  await rejects(call(1, 5, 'POST', [], { clientId: idA, body: 'x', positionSeconds: 4 }), 400)
  state.twoEditions = true
  await rejects(call(1, 1, 'POST', [], { clientId: idA, body: 'x', locator }), 400)
  assert.equal((await call(1, 1, 'POST', [], { clientId: idA, body: 'x', locator, bookFileId: 4 })).bookFileId, 4)
  for (const query of ['status=active', 'page=0', 'page=10001', 'pageSize=101', 'pageSize=x'])
    await rejects(call(1, 1, 'GET', [], {}, query), 400)
  await rejects(call(1, 1, 'GET', [idA, 'archive']), 404)
  await rejects(call(1, 1, 'GET', [idA, 'restore', 'x']), 404)
  await rejects(call(1, 1, 'PUT', []), 405)
  await rejects(call(1, 1, 'PATCH', ['not-a-uuid'], { body: 'x' }), 400)
  await rejects(call(1, 1, 'PATCH', [idA], { body: 'x', clientId: idB }), 400)
  await rejects(call(1, 1, 'PATCH', [idA], { revision: 9, body: 'x' }), 409)
  await rejects(call(1, 1, 'PATCH', [idB], { body: 'x' }), 404)
})

test('delete moves to trash, restore brings it back and editing a trashed entry is refused', async () => {
  const { call } = setup()
  await call(1, 1, 'POST', [], { clientId: idA, body: 'Keep me', quote: 'Q' })
  await call(1, 1, 'POST', [], { clientId: idB, body: 'Other' })
  assert.equal(await call(1, 1, 'DELETE', [idA]), undefined)
  assert.equal(await call(1, 1, 'DELETE', [idA]), undefined)
  assert.deepEqual((await call(1, 1, 'GET')).items.map((e) => e.clientId), [idB])
  const trash = await call(1, 1, 'GET', [], {}, 'status=trashed')
  assert.equal(trash.total, 1)
  assert.equal(trash.items[0].body, 'Keep me')
  assert.ok(trash.items[0].trashedAt)
  await rejects(call(1, 1, 'PATCH', [idA], { body: 'Edit in trash' }), 409)
  await rejects(call(1, 1, 'GET', [idA, 'restore']), 405)
  await rejects(call(2, 1, 'POST', [idA, 'restore']), 404)
  const restored = await call(1, 1, 'POST', [idA, 'restore'])
  assert.equal(restored.trashedAt, null)
  assert.equal(restored.body, 'Keep me')
  assert.equal(restored.quote, 'Q')
  assert.equal(restored.revision, 3)
  assert.equal((await call(1, 1, 'POST', [idA, 'restore'])).revision, 3)
  assert.equal((await call(1, 1, 'GET')).total, 2)
})

test('patch keeps untouched fields, clears nullable ones and keeps stale locators until moved', async () => {
  const { call, state } = setup()
  await call(1, 1, 'POST', [], { clientId: idA, body: 'B', quote: 'Q', chapterTitle: 'One', locator })
  state.version = 'v2'
  const stale = (await call(1, 1, 'GET')).items[0]
  assert.equal(stale.locatorStale, true)
  const edited = await call(1, 1, 'PATCH', [idA], { body: 'B2', quote: null })
  assert.deepEqual([edited.body, edited.quote, edited.chapterTitle, edited.locatorStale], ['B2', null, 'One', true])
  assert.deepEqual(edited.locator.locations, { progression: 0.25 })
  const moved = await call(1, 1, 'PATCH', [idA], { locator: { ...locator, locations: { progression: 0.5 } } })
  assert.equal(moved.locatorStale, false)
  const cleared = await call(1, 1, 'PATCH', [idA], { locator: null })
  assert.deepEqual([cleared.locator, cleared.bookFileId], [null, null])
})

test('lists are paginated newest first', async () => {
  const { call } = setup()
  const ids = Array.from({ length: 5 }, (_, i) => `0f8fad5b-d9cb-469f-a165-7086772895${10 + i}`)
  for (const clientId of ids) await call(1, 1, 'POST', [], { clientId, body: clientId })
  const page = await call(1, 1, 'GET', [], {}, 'page=2&pageSize=2')
  assert.deepEqual([page.page, page.pageSize, page.total], [2, 2, 5])
  assert.deepEqual(page.items.map((e) => e.clientId), [ids[2], ids[1]])
})

const batch = (source, entries, apply = false, extra = {}) => ({
  accountId: 1,
  source,
  title: 'Coast Club',
  entries,
  apply,
  ...extra,
})

test('club import previews, applies atomically and preserves later edits, trash and the chosen book', async () => {
  const { call, calls } = setup()
  const entries = [
    { sourceId: 'post-1', body: 'First', quote: 'Q', positionPercent: 10 },
    { sourceId: 'post-2', body: 'Second' },
    { sourceId: 'post-3', body: 'Third', positionSeconds: 5 },
  ]
  calls.length = 0
  const preview = await call(1, 1, 'POST', ['import'], batch('club', entries))
  assert.equal(calls.length, 1)
  assert.equal(preview.applied, false)
  assert.deepEqual(preview.counts, { new: 3, saved: 0, trashed: 0, 'different-book': 0 })
  assert.ok(preview.entries.every((e) => /^club-[0-9a-f]{32}$/.test(e.clientId) && !e.entry))
  assert.deepEqual(preview.entries.map((e) => e.sourceId), ['post-1', 'post-2', 'post-3'])
  assert.equal((await call(1, 1, 'GET')).total, 0)

  const applied = await call(1, 1, 'POST', ['import'], batch('club', entries, true))
  assert.equal(applied.applied, true)
  assert.deepEqual(applied.entries.map((e) => e.clientId), preview.entries.map((e) => e.clientId))
  assert.equal(applied.entries[0].entry.body, 'First')
  assert.equal(applied.entries[0].entry.quote, 'Q')
  assert.equal((await call(1, 1, 'GET')).total, 3)

  const [one, two, three] = applied.entries.map((e) => e.clientId)
  await call(1, 1, 'PATCH', [one], { body: 'Edited after import' })
  await call(1, 1, 'DELETE', [two])
  const again = await call(1, 1, 'POST', ['import'], batch('club', entries, true))
  assert.deepEqual(again.entries.map((e) => e.status), ['saved', 'trashed', 'saved'])
  assert.equal(again.entries[0].entry.body, 'Edited after import')
  assert.ok(again.entries[1].entry.trashedAt)
  assert.equal((await call(1, 1, 'GET')).total, 2)
  assert.equal((await call(1, 1, 'POST', [two, 'restore'])).body, 'Second')

  const moved = await call(1, 2, 'POST', ['import'], batch('club', [...entries, { sourceId: 'post-4', body: 'Four' }], true))
  assert.deepEqual(moved.entries.map((e) => e.status), ['different-book', 'different-book', 'different-book', 'new'])
  assert.equal(moved.entries[0].entry, undefined)
  assert.equal((await call(1, 2, 'GET')).total, 1)
  assert.equal((await call(1, 1, 'GET')).total, 3)

  const other = await call(2, 1, 'POST', ['import'], batch('club', entries, true, { accountId: 2 }))
  assert.deepEqual(other.counts, { new: 3, saved: 0, trashed: 0, 'different-book': 0 })
  assert.equal((await call(1, 1, 'GET')).items.find((e) => e.clientId === one).body, 'Edited after import')
  await rejects(call(1, 1, 'PATCH', [three.replace('club', 'markdown')], { body: 'x' }), 404)
})

test('markdown IDs follow normalized content, occurrence and title, and never collide with UUIDs', async () => {
  const { call } = setup()
  const note = { body: 'Same  paragraph\n here' }
  const first = await call(1, 1, 'POST', ['import'], batch('markdown', [note, { body: 'Same paragraph here' }, { body: 'Other' }]))
  const [a, b, c] = first.entries
  assert.ok(/^markdown-[0-9a-f]{32}$/.test(a.clientId))
  assert.match(a.sourceId, /^[0-9a-f]{32}$/)
  assert.notEqual(a.clientId, b.clientId)
  const repeat = await call(1, 1, 'POST', ['import'], batch('markdown', [{ body: ' Same paragraph here ' }, note, { body: 'Other' }]))
  assert.deepEqual(repeat.entries.map((e) => e.clientId), [a.clientId, b.clientId, c.clientId])
  const renamed = await call(1, 1, 'POST', ['import'], batch('markdown', [note], false, { title: 'Another file' }))
  assert.notEqual(renamed.entries[0].clientId, a.clientId)
  const club = await call(1, 1, 'POST', ['import'], batch('club', [{ sourceId: a.sourceId, body: 'Same paragraph here' }]))
  assert.notEqual(club.entries[0].clientId, a.clientId)

  const echoed = await call(1, 1, 'POST', ['import'], batch('markdown', [{ ...note, sourceId: a.sourceId }], true))
  assert.equal(echoed.entries[0].status, 'new')
  await rejects(call(1, 1, 'POST', ['import'], batch('markdown', [{ body: 'Other', sourceId: a.sourceId }])), 400)
  await rejects(call(1, 1, 'POST', [], { clientId: a.clientId, body: 'manual' }), 400)
  assert.equal((await call(1, 1, 'POST', [], { clientId: idA, body: 'Same paragraph here' })).clientId, idA)
  assert.equal((await call(1, 1, 'GET')).total, 2)
})

test('import validates the account and the whole batch before writing', async () => {
  const { call, state } = setup()
  const good = { sourceId: 'p1', body: 'Fine' }
  const invalid = [
    batch('club', [good], true, { accountId: '1' }),
    batch('club', [], true),
    batch('club', Array.from({ length: 11 }, (_, i) => ({ sourceId: 'p' + i, body: 'x' })), true),
    batch('rss', [good], true),
    batch('club', [good], 'yes'),
    batch('club', [good], true, { title: '' }),
    batch('club', [good], true, { extra: 1 }),
    { accountId: 1, source: 'club', title: 'T', entries: [good] },
    batch('club', [good, { sourceId: 'p2', body: '' }], true),
    batch('club', [good, { sourceId: 'p1', body: 'Dup' }], true),
    batch('club', [good, { sourceId: 'bad id', body: 'x' }], true),
    batch('club', [good, { body: 'missing id' }], true),
    batch('club', [good, { sourceId: 'p3', body: 'x', locator: {} }], true),
    batch('club', [good, { sourceId: 'p4', body: 'x', positionPercent: 200 }], true),
    batch('club', [good, null], true),
    batch('markdown', [{ body: 'x', sourceId: 'abc' }], true),
  ]
  for (const body of invalid) await assert.rejects(call(1, 1, 'POST', ['import'], body), HTTPError, JSON.stringify(body))
  await rejects(call(1, 5, 'POST', ['import'], batch('club', [good, { sourceId: 'p5', body: 'x', positionSeconds: 1 }], true)), 400)
  await rejects(call(1, 1, 'POST', ['import'], batch('club', [good], true, { accountId: 2 })), 403)
  state.impostor = 9
  await rejects(call(1, 1, 'POST', ['import'], batch('club', [good], true)), 401)
  state.impostor = undefined
  state.denied.add('1:1')
  await rejects(call(1, 1, 'POST', ['import'], batch('club', [good], true)), 404)
  state.denied.clear()
  await rejects(call(1, 1, 'GET', ['import']), 405)
  assert.equal((await call(1, 1, 'GET')).total, 0)
})
