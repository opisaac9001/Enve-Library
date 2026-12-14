import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { metadataJobs } from '../lib/metadata-jobs.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T3 = '33333333-3333-4333-8333-333333333333'

function setup({ permissions = { admin: true, canBulkAutoFetchMetadata: true }, revision } = {}) {
  const state = {
    permissions: { demoUser: false, ...permissions },
    libraries: { 1: 'Fiction', 2: 'Comics' },
    books: { 10: 1, 11: 2 },
    hidden: new Set(),
    settings: {
      defaultMetadataRefreshOptions: { reviewBeforeApply: false },
      libraryMetadataRefreshOptions: [{ libraryId: 2, reviewBeforeApply: true }],
    },
    ids: [T1, T2, T3],
    starts: [],
    tasks: new Map(),
    running: new Set(),
    cancels: [],
    marks: [],
    edits: [],
    failMark: false,
  }
  const client = {
    user: 7,
    async get(path) {
      if (path === 'users/me') return { id: 7, permissions: structuredClone(state.permissions) }
      if (path === 'settings') return structuredClone(state.settings)
      const library = /^libraries\/(\d+)$/.exec(path)
      assert.ok(library, 'unexpected path ' + path)
      const id = Number(library[1])
      if (!state.libraries[id]) throw new HTTPError(404, 'missing')
      if (state.hidden.has('library:' + id)) throw new HTTPError(403, 'forbidden')
      return { id, name: state.libraries[id] }
    },
    async post(path, body) {
      assert.equal(path, 'tasks/start')
      state.starts.push(structuredClone(body))
      if (state.running.size) throw new HTTPError(409, 'busy')
      const taskId = state.ids.shift()
      state.running.add(taskId)
      return { taskId, taskType: 'REFRESH_METADATA_MANUAL', status: 'ACCEPTED' }
    },
    async request(path, range, signal, method) {
      assert.equal(method, 'DELETE')
      const id = /^tasks\/([0-9a-f-]+)\/cancel$/.exec(path)[1]
      state.cancels.push(id)
      const ok = state.running.has(id)
      if (ok) state.running.delete(id)
      return { ok, status: ok ? 200 : 404, body: null }
    },
    async metadataTask(id, proposalId, status) {
      const task = state.tasks.get(id)
      if (!task) throw new HTTPError(404, 'missing')
      if (proposalId === undefined)
        return { task: { ...structuredClone(task), proposals: task.proposals.filter((p) => p.status === 'FETCHED').map((p) => structuredClone(p)) } }
      if (state.failMark) throw new HTTPError(502, 'down')
      const proposal = task.proposals.find((p) => p.proposalId === proposalId)
      if (!proposal) throw new HTTPError(404, 'missing')
      state.marks.push([id, proposalId, status])
      proposal.status = status
    },
  }
  const catalog = {
    async detail(client, id) {
      if (!state.books[id] || state.hidden.has('book:' + id)) throw new HTTPError(404, 'missing')
      return { id, libraryId: state.books[id] }
    },
  }
  async function editMetadata(client, catalog, id, body) {
    await catalog.detail(client, id)
    state.edits.push([id, structuredClone(body)])
    return { id }
  }
  const db = new DatabaseSync(':memory:')
  const checker = revision === undefined ? undefined : async (client, id) => revision(id)
  return { state, client, db, handle: metadataJobs(db, catalog, editMetadata, checker) }
}

function task(state, id, fields = {}) {
  const value = { id, status: 'IN_PROGRESS', completed: 0, totalBooks: 0, initiatedBy: 7, proposals: [], ...fields }
  state.tasks.set(id, value)
  return value
}

function proposal(id, proposalId, bookId, metadataJson, status = 'FETCHED') {
  return { proposalId, taskId: id, bookId, status, fetchedAt: '2026-12-12T10:00:00Z', reviewerUserId: null, metadataJson }
}

const rejects = (promise, status) => assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)

test('starts a library refresh with the policy Grimmory resolves', async () => {
  const { handle, client, state, db } = setup()
  const job = await handle(client, 'POST', undefined, undefined, { libraryId: 2 })
  assert.deepEqual(state.starts, [{ taskType: 'REFRESH_METADATA_MANUAL', options: { refreshType: 'LIBRARY', libraryId: 2 } }])
  assert.equal(job.id, T1)
  assert.deepEqual(job.target, { libraryId: 2 })
  assert.equal(job.review, true)
  assert.equal(job.status, 'queued')
  assert.deepEqual(job.progress, { completed: 0, total: 0 })
  assert.equal(db.prepare('SELECT user FROM metadata_jobs WHERE id=?').get(T1).user, 7)

  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 1 }), 409)
  state.running.clear()
  const fiction = await handle(client, 'POST', undefined, undefined, { libraryId: 1 })
  assert.equal(fiction.review, false)
})

test('library refresh requires bulk permission and a visible library', async () => {
  const noBulk = setup({ permissions: { admin: true } })
  await rejects(noBulk.handle(noBulk.client, 'POST', undefined, undefined, { libraryId: 1 }), 403)
  const { handle, client, state } = setup()
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 9 }), 404)
  state.hidden.add('library:1')
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 1 }), 404)
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: '1' }), 400)
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 2, bookId: 10 }), 400)
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 2, revision: 'abc' }), 400)
  assert.equal(noBulk.state.starts.length + state.starts.length, 0)
})

test('compares the library settings revision before starting', async () => {
  const { handle, client, state } = setup({ revision: (id) => 'rev-' + id })
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 2, revision: 'rev-1' }), 409)
  await rejects(handle(client, 'POST', undefined, undefined, { libraryId: 2, revision: 7 }), 400)
  assert.equal(state.starts.length, 0)
  const job = await handle(client, 'POST', undefined, undefined, { libraryId: 2, revision: 'rev-2' })
  assert.equal(job.id, T1)
})

test('starts a single book refresh after checking visibility', async () => {
  const { handle, client, state } = setup({ permissions: { admin: true } })
  const job = await handle(client, 'POST', undefined, undefined, { bookId: 11 })
  assert.deepEqual(state.starts[0].options, { refreshType: 'BOOKS', bookIds: [11] })
  assert.deepEqual(job.target, { bookId: 11, libraryId: 2 })
  assert.equal(job.review, true)
  state.running.clear()
  state.hidden.add('book:10')
  await rejects(handle(client, 'POST', undefined, undefined, { bookId: 10 }), 404)
  await rejects(handle(client, 'POST', undefined, undefined, { bookId: 10, extra: 1 }), 400)
  await rejects(handle(client, 'POST', undefined, undefined, {}), 400)
  await rejects(handle(client, 'POST', undefined, undefined, [10]), 400)
  assert.equal(state.starts.length, 1)
})

test('requires a fresh admin identity', async () => {
  for (const permissions of [{ canEditMetadata: true, canBulkAutoFetchMetadata: true }, { admin: true, demoUser: true }]) {
    const { handle, client, state } = setup({ permissions })
    await rejects(handle(client, 'GET'), 403)
    await rejects(handle(client, 'POST', undefined, undefined, { bookId: 10 }), 403)
    assert.equal(state.starts.length, 0)
  }
  const { handle, client } = setup()
  client.user = 8
  await rejects(handle(client, 'GET'), 401)
})

test('keeps jobs scoped to the starting account', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { bookId: 10 })
  task(state, T1, { initiatedBy: 7, proposals: [proposal(T1, 1, 10, { title: 'X' })] })
  const other = { ...client, user: 8, get: async (path) => path === 'users/me' ? { id: 8, permissions: { admin: true } } : client.get(path) }
  await rejects(handle(other, 'GET', T1), 404)
  await rejects(handle(other, 'POST', T1, 'cancel', {}), 404)
  await rejects(handle(other, 'POST', T1, 'review', { proposalId: 1, decision: 'reject' }), 404)
  assert.deepEqual((await handle(other, 'GET')).items, [])
  await rejects(handle(client, 'GET', 'not-a-task'), 404)
  await rejects(handle(client, 'GET', T2), 404)

  state.tasks.get(T1).initiatedBy = 9
  await rejects(handle(client, 'GET', T1), 404)
  await rejects(handle(client, 'POST', T1, 'cancel', {}), 404)
  assert.deepEqual(state.cancels, [])
  assert.deepEqual(state.marks, [])
})

test('maps progress and exposes only bounded, sanitized candidates', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 2 })
  let view = await handle(client, 'GET', T1)
  assert.equal(view.status, 'queued')
  assert.deepEqual(view.proposals, { remaining: 0, items: [] })

  const rich = {
    title: '  <b>Dune</b> ', subtitle: 'x'.repeat(301), description: '<p>Spice</p>', publisher: 'Ace\u0007',
    seriesName: 'Dune', seriesNumber: 0, seriesTotal: 6, authors: ['Frank Herbert', 'frank herbert', '', 7, 'Line\nBreak'],
    tags: ['sci-fi', 'a,b', 'y'.repeat(101)], categories: ['Fiction'], thumbnailUrl: 'http://evil.example/c.jpg',
    isbn13: '9780441013593', provider: 'Amazon', asin: 'B000', amazonRating: 4.2,
  }
  const proposals = [proposal(T1, 1, 11, rich), proposal('other-task', 2, 11, { title: 'Other' })]
  for (let n = 3; n < 33; n++) proposals.push(proposal(T1, n, 11, { title: 'Book ' + n }))
  proposals.push(proposal(T1, 99, 11, { title: 'Done' }, 'ACCEPTED'))
  task(state, T1, { status: 'COMPLETED', completed: 31, totalBooks: 31, proposals, startedAt: 'x', secret: 'hidden' })

  view = await handle(client, 'GET', T1)
  assert.equal(view.status, 'completed')
  assert.deepEqual(view.progress, { completed: 31, total: 31 })
  assert.equal(view.proposals.remaining, 31)
  assert.equal(view.proposals.items.length, 25)
  assert.deepEqual(view.proposals.items[0], {
    proposalId: 1, bookId: 11, fetchedAt: '2026-12-12T10:00:00Z',
    candidate: { title: 'Dune', description: 'Spice', seriesName: 'Dune', seriesNumber: 0, seriesTotal: 6, authors: ['Frank Herbert'], tags: ['sci-fi'], genres: ['Fiction'] },
  })
  const serialized = JSON.stringify(view)
  for (const leaked of ['evil.example', '9780441013593', 'Amazon', 'hidden', 'other-task', 'B000']) assert.ok(!serialized.includes(leaked))
  assert.ok(!view.proposals.items.some(({ proposalId }) => proposalId === 2 || proposalId === 99))

  state.tasks.get(T1).completed = 50
  assert.deepEqual((await handle(client, 'GET', T1)).progress, { completed: 31, total: 31 })
  state.tasks.get(T1).status = 'ERROR'
  state.tasks.get(T1).completed = -3
  view = await handle(client, 'GET', T1)
  assert.equal(view.status, 'failed')
  assert.deepEqual(view.progress, { completed: 0, total: 31 })
})

test('lists newest jobs first and refreshes only active ones', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 1 })
  state.running.clear()
  await handle(client, 'POST', undefined, undefined, { bookId: 11 })
  task(state, T1, { status: 'COMPLETED', completed: 4, totalBooks: 4 })
  task(state, T2, { completed: 0, totalBooks: 1 })
  let calls = 0
  const fetch = client.metadataTask
  client.metadataTask = async (...args) => { calls++; return fetch(...args) }
  let { items } = await handle(client, 'GET')
  assert.deepEqual(items.map(({ id, status }) => [id, status]), [[T2, 'running'], [T1, 'completed']])
  assert.equal(calls, 2)
  calls = 0
  ;({ items } = await handle(client, 'GET'))
  assert.equal(calls, 1)
  await rejects(handle(client, 'GET', undefined, 'cancel'), 404)
  await rejects(handle(client, 'DELETE'), 405)
})

test('cancels only owned, running jobs and stays idempotent', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 1 })
  task(state, T1, { completed: 2, totalBooks: 10 })
  let view = await handle(client, 'POST', T1, 'cancel', {})
  assert.deepEqual(state.cancels, [T1])
  assert.equal(view.status, 'cancelling')
  view = await handle(client, 'GET', T1)
  assert.equal(view.status, 'cancelling')
  state.tasks.get(T1).status = 'CANCELLED'
  view = await handle(client, 'POST', T1, 'cancel', {})
  assert.equal(view.status, 'cancelled')
  assert.deepEqual(state.cancels, [T1])

  await handle(client, 'POST', undefined, undefined, { bookId: 10 })
  view = await handle(client, 'POST', T2, 'cancel', {})
  assert.equal(view.status, 'cancelled')
  assert.deepEqual(state.cancels, [T1, T2])
  view = await handle(client, 'POST', T2, 'cancel', {})
  assert.deepEqual(state.cancels, [T1, T2])

  await handle(client, 'POST', undefined, undefined, { bookId: 10 })
  task(state, T3, { status: 'IN_PROGRESS' })
  state.running.clear()
  view = await handle(client, 'POST', T3, 'cancel', {})
  assert.equal(view.status, 'running')
  await rejects(handle(client, 'GET', T3, 'cancel'), 405)
  await rejects(handle(client, 'POST', T3, 'delete', {}), 404)
})

test('accepts proposals through the metadata editor and marks them reviewed', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 2 })
  task(state, T1, {
    status: 'COMPLETED', completed: 2, totalBooks: 2, proposals: [
      proposal(T1, 1, 11, { title: 'Dune', authors: ['Frank Herbert'], categories: ['Fiction'], thumbnailUrl: 'http://x/y' }),
      proposal(T1, 2, 10, { title: 'Emma', subtitle: 'A Novel', description: 'Austen' }),
    ],
  })
  let view = await handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept' })
  assert.deepEqual(state.edits, [[11, { title: 'Dune', authors: ['Frank Herbert'], genres: ['Fiction'] }]])
  assert.deepEqual(state.marks, [[T1, 1, 'ACCEPTED']])
  assert.deepEqual(view.proposals.items.map(({ proposalId }) => proposalId), [2])

  view = await handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept' })
  assert.equal(state.edits.length, 1)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'reject' }), 409)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept', fields: ['title'] }), 409)

  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', fields: ['publisher'] }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', fields: ['cover'] }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', fields: [] }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', fields: ['title', 'title'] }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'reject', fields: ['title'] }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'maybe' }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', url: 'x' }), 400)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 404, decision: 'reject' }), 404)
  assert.equal(state.edits.length, 1)

  await handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept', fields: ['subtitle', 'title'] })
  assert.deepEqual(state.edits[1], [10, { subtitle: 'A Novel', title: 'Emma' }])
  assert.deepEqual(state.marks[1], [T1, 2, 'ACCEPTED'])
})

test('rejects after a visibility check and recovers from a failed status update', async () => {
  const { handle, client, state, db } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 2 })
  task(state, T1, { status: 'COMPLETED', proposals: [proposal(T1, 1, 11, { title: 'Dune' }), proposal(T1, 2, 10, { title: 'Emma' })] })

  state.hidden.add('book:11')
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'reject' }), 404)
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept' }), 404)
  assert.deepEqual(state.marks, [])
  state.hidden.clear()
  await handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'reject' })
  assert.deepEqual(state.marks, [[T1, 1, 'REJECTED']])
  assert.equal(state.edits.length, 0)

  state.failMark = true
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept' }), 502)
  assert.equal(db.prepare('SELECT decision FROM metadata_reviews WHERE job=? AND proposal=2').get(T1).decision, 'accept')
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'reject' }), 409)
  state.failMark = false
  await handle(client, 'POST', T1, 'review', { proposalId: 2, decision: 'accept' })
  assert.equal(state.edits.length, 1)
  assert.deepEqual(state.marks[1], [T1, 2, 'ACCEPTED'])
})

test('serializes concurrent reviews of one proposal', async () => {
  const { handle, client, state } = setup()
  await handle(client, 'POST', undefined, undefined, { libraryId: 2 })
  task(state, T1, { status: 'COMPLETED', proposals: [proposal(T1, 1, 11, { title: 'Dune' })] })
  let release
  const mark = client.metadataTask
  client.metadataTask = async (...args) => {
    if (args.length > 1) await new Promise((resolve) => { release = resolve })
    return mark(...args)
  }
  const first = handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept' })
  while (!release) await new Promise((resolve) => setImmediate(resolve))
  await rejects(handle(client, 'POST', T1, 'review', { proposalId: 1, decision: 'accept' }), 409)
  release()
  await first
  assert.equal(state.edits.length, 1)
})
