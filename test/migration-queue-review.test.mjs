import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { archive } from './epub-fixture.mjs'
import { fixture, managedEdition, password } from './standalone-fixture.mjs'

const admin = { username: 'admin', password }
const path = 'enve/admin/migration/'

const book = (title, text) => archive([
  ['mimetype', 'application/epub+zip'],
  ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ['OPS/book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>Avery Lane</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="text"/></spine></package>`],
  ['OPS/text.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><p>${text}</p></body></html>`],
])

async function server(t, options) {
  const f = await fixture(t)
  await f.start(admin, undefined, options)
  const token = await f.login('admin')
  const call = (route, body, status = 200) => f.api(path + route, { method: body ? 'POST' : 'GET', token, status, body })
  async function poll(id) {
    for (let i = 0; i < 300; i++) {
      const job = await call('jobs/' + id)
      if (job.state !== 'copying') return job
      await delay(10)
    }
    assert.fail('Transfer timed out')
  }
  return { ...f, token, call, poll }
}

async function pair(t) {
  const source = await server(t)
  const ids = {
    first: await managedEdition(source.url(), source.token, 'Harbor One.epub', book('Harbor Notes', 'The tide turns.')),
    second: await managedEdition(source.url(), source.token, 'Harbor Two.epub', book('Harbor Notes', 'A different printing of the tide.')),
    other: await managedEdition(source.url(), source.token, 'Distant.epub', book('Distant Lights', 'Lamps across the bay.')),
  }
  const f = await server(t, { libraryImportUrl: new URL(source.url()).origin })
  const { connection } = await f.call('connect', { ...admin, source: 'enve' })
  const request = { libraryId: '1', destinationId: 1, source: 'enve', connection }
  const { items } = await f.call('preview', request)
  assert.deepEqual(items.map(item => item.status), ['ready', 'ready', 'ready'])
  const find = id => items.find(item => item.itemId.startsWith(id + '.'))
  const editions = { first: find(ids.first), second: find(ids.second), other: find(ids.other) }
  const entries = [editions.first, editions.second, editions.other].map(({ itemId, kind, revision }) => ({ itemId, kind, revision }))
  return { source, f, request, ids, editions, entries }
}

test('a queue defers a ready edition that only matches a copy from the same run and continues', async t => {
  const { f, request, editions, entries } = await pair(t)
  await f.call('batch', { ...request, version: null, entries: entries.map(({ revision }) => ({ revision, page: 0 })) })
  const { id, runId } = await f.call('queue', { ...request, entries }, 202)
  const job = await f.poll(id)
  assert.equal(job.state, 'completed', job.message)
  const [first, second, other] = job.results
  assert.ok(Number.isSafeInteger(first.bookId) && !first.duplicate)
  assert.deepEqual(second, { review: true, title: 'Harbor Notes', revision: editions.second.revision,
    kind: 'ebook', itemId: editions.second.itemId })
  assert.ok(Number.isSafeInteger(other.bookId) && !other.duplicate)
  assert.deepEqual((await f.query(f.token)).items.map(item => item.title).sort(), ['Distant Lights', 'Harbor Notes'])
  await f.call('preview', request, 403)
  request.connection = (await f.call('connect', { ...admin, source: 'enve' })).connection
  const plan = await f.call('preview', request)
  const status = Object.fromEntries(plan.items.map(item => [item.itemId, item]))
  assert.equal(status[editions.first.itemId].status, 'copied')
  assert.equal(status[editions.other.itemId].status, 'copied')
  const review = status[editions.second.itemId]
  assert.equal(review.status, 'review')
  assert.deepEqual(review.comparison.matches.map(match => match.bookId), [first.bookId])
  assert.deepEqual(plan.batch.entries, [{ revision: editions.second.revision, page: 0 }])
  const history = await f.call('transfers')
  assert.equal(history.items[0].runId, runId)
  assert.equal(history.items[0].total, 2)
  const stale = await f.poll((await f.call('queue', { ...request, entries: [entries[1]] }, 202)).id)
  assert.equal(stale.status, 409)
  assert.deepEqual(stale.results, [])
  await f.call('queue', { ...request, entries: [entries[1], { ...entries[2], revision: entries[1].revision }] }, 400)
})

test('a deferred match still halts when the source edition also changed', async t => {
  const { source, f, request, ids, entries } = await pair(t)
  await source.api('books/' + ids.second + '/metadata', { token: source.token, method: 'PATCH', body: { title: 'harbor notes' } })
  const job = await f.poll((await f.call('queue', { ...request, entries }, 202)).id)
  assert.equal(job.state, 'failed')
  assert.equal(job.status, 409)
  assert.equal(job.results.length, 1)
  assert.equal((await f.query(f.token)).items.length, 1)
})

test('a new destination audience halts the queue before any copy', async t => {
  const { f, request, entries } = await pair(t)
  await f.api('enve/admin/accounts/invitations', { token: f.token, method: 'POST', status: 201,
    body: { label: 'Family', libraryIds: [1] } })
  const job = await f.poll((await f.call('queue', { ...request, entries }, 202)).id)
  assert.equal(job.status, 409)
  assert.deepEqual(job.results, [])
  assert.equal((await f.query(f.token)).items.length, 0)
})

test('an individual copy keeps rejecting a stale ready revision after a same-title copy', async t => {
  const { f, request, editions } = await pair(t)
  const copy = async ({ itemId, kind, revision }) => f.poll((await f.call('copy', { ...request, itemId, kind, revision }, 202)).id)
  assert.equal((await copy(editions.first)).state, 'completed')
  const second = await copy(editions.second)
  assert.equal(second.state, 'failed')
  assert.equal(second.status, 409)
  assert.equal((await f.query(f.token)).items.length, 1)
})
