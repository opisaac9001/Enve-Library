import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { acquisition } from '../lib/acquisition.mjs'
import { configuredDestinations } from '../lib/acquisition-destinations.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

function fixture() {
  const db = new DatabaseSync(':memory:')
  let time = Date.UTC(2026, 0, 1)
  const sent = [], checked = [], imports = [], scans = []
  const state = { found: null, ambiguous: false, indexed: null, visible: true, sourceFailure: undefined }
  const createClient = (user, permissions) => ({
    user,
    async get(path) {
      if (path === 'users/me') return { id: user, permissions }
      assert.equal(path, 'libraries')
      return state.visible ? state.libraries ?? [{ id: 1, name: 'Books', paths: [{ id: 2 }] }] : []
    },
  })
  const admin = createClient(1, { admin: true })
  const secondAdmin = createClient(2, { admin: true })
  const reader = createClient(7, { canAccessBookdrop: true })
  const other = createClient(8, { canAccessBookdrop: true })
  const unauthorized = createClient(9, {})
  const source = {
    key: 'origin-1',
    index: {
      id: 'books', name: 'Test Index',
      async search() { return [{ id: 'record-1', title: 'A Synthetic Book', locator: 'fixture-private-locator' }] },
      async descriptor() { return { format: 'torrent', data: Buffer.from('test') } },
    },
    download: {
      id: 'download',
      async enqueue(_file, tag) {
        sent.push(tag)
        if (state.ambiguous) throw new Error('Connection interrupted')
        return 'download-reference'
      },
      async find(tag, external) {
        checked.push({ tag, external })
        return state.found
      },
    },
  }
  const options = {
    sources: new Map([['books', source]]),
    destinations: { ebook: { libraryId: 1, pathId: 2 } },
    requireApproval: true, now: () => time, pollMs: 10,
    importer: {
      async prepare(_downloader, _download, kind) {
        assert.equal(kind, 'ebook')
        if (state.sourceFailure) throw state.sourceFailure
        return { path: 'fixture-local-file', format: 'epub', bytes: 1024 }
      },
      async restore(record) { return record },
      async store(record, destination, { beforeSend } = {}) {
        beforeSend?.('a'.repeat(64))
        imports.push({ record, destination })
      },
      async scan(destination) { scans.push(destination) },
      async find(_record, _destination, since) {
        if (since !== undefined) assert.ok(Number.isFinite(Date.parse(since)))
        return state.indexed
      },
    },
  }
  let service = acquisition(db, options)
  const query = { indexerId: 'books', kind: 'ebook', query: 'Synthetic' }
  async function selection(client) { return (await service.search(client, query)).matches[0].id }
  async function tick(interval = 11) { time += interval; await service.tick() }
  return { admin, secondAdmin, reader, other, unauthorized, options, source, state, sent, checked, imports, scans, selection, tick,
    advanceClock(interval) { time += interval },
    restart() { service = acquisition(db, options) }, get service() { return service }, db }
}

test('approval starts one targeted job and records the indexed book across a service restart', async () => {
  const lab = fixture()
  const candidateId = await lab.selection(lab.reader)
  const { request } = await lab.service.submit(lab.reader, { candidateId })
  assert.equal(request.status, 'awaiting_approval')
  assert.equal(JSON.stringify(request).includes('fixture-private'), false)
  await lab.tick()
  assert.deepEqual(lab.sent, [])
  await assert.rejects(lab.service.review(lab.reader, request.id, { decision: 'approve' }), { status: 403 })
  const approved = await lab.service.review(lab.admin, request.id, { decision: 'approve' })
  assert.equal(approved.request.status, 'queued')
  await lab.tick()
  assert.deepEqual(lab.sent, ['enve-' + request.id])
  lab.restart()
  await lab.tick()
  assert.deepEqual(lab.checked, [{ tag: 'enve-' + request.id, external: 'download-reference' }])
  lab.state.found = { id: 'download-reference', status: 'completed', directory: '/completed/job' }
  await lab.tick()
  await lab.tick()
  assert.equal(lab.imports.length, 1)
  assert.deepEqual(lab.scans, [{ libraryId: 1, pathId: 2 }])
  assert.equal((await lab.service.directory(lab.reader)).requests[0].status, 'indexing')
  lab.restart()
  lab.state.indexed = 51
  await lab.tick()
  const result = (await lab.service.directory(lab.reader)).requests[0]
  assert.equal(result.status, 'imported')
  assert.equal(result.bookId, 51)
  assert.equal(lab.sent.length, 1)
  assert.equal(lab.imports.length, 1)
})

test('approval and results are private and shared members do not schedule another copy', async () => {
  const lab = fixture()
  const candidateId = await lab.selection(lab.reader)
  await assert.rejects(lab.service.submit(lab.other, { candidateId }), { status: 409 })
  await assert.rejects(lab.service.directory(lab.unauthorized), { status: 403 })
  const { request } = await lab.service.submit(lab.reader, { candidateId })
  assert.deepEqual((await lab.service.directory(lab.other)).requests, [])
  const joined = await lab.service.submit(lab.other, { candidateId: await lab.selection(lab.other) })
  assert.equal(joined.request.id, request.id)
  assert.equal(joined.repeated, true)
  await lab.service.review(lab.admin, request.id, { decision: 'reject' })
  await lab.tick()
  assert.equal(lab.sent.length, 0)
  const retry = await lab.service.submit(lab.reader, { candidateId })
  assert.equal(retry.request.status, 'rejected')
  assert.equal(retry.repeated, true)
  lab.state.visible = false
  assert.deepEqual((await lab.service.directory(lab.reader)).requests, [])
  assert.deepEqual((await lab.service.directory(lab.reader)).destinations, [])
})

test('an admin can approve an exact release from another indexer without losing linked readers', async () => {
  const lab = fixture()
  const firstToken = await lab.selection(lab.reader)
  const { request } = await lab.service.submit(lab.reader, { candidateId: firstToken })
  await lab.service.submit(lab.other, { candidateId: await lab.selection(lab.other) })
  lab.db.exec('ALTER TABLE acquisition_jobs DROP COLUMN approval_selection')
  const returnedByIndexer = [
    { id: 'first-edition', title: 'A Synthetic Book (First edition)', locator: 'private:first' },
    { id: 'archival-edition', title: 'A Synthetic Book (Archival edition)', bytes: 5000, format: 'epub',
      seeders: 0, publishedAt: '2026-01-01T00:00:00.000Z', locator: 'private:archive' },
  ]
  let sent = 0
  lab.options.sources.set('archive', {
    key: 'archive-indexer',
    index: {
      id: 'archive', name: 'Archive',
      async search({ query, kind }) {
        assert.equal(query, 'A Synthetic Book')
        assert.equal(kind, 'ebook')
        return returnedByIndexer
      },
      async descriptor(release) {
        assert.deepEqual(release, returnedByIndexer[1])
        return { format: 'torrent', data: Buffer.from('second result') }
      },
    },
    download: {
      id: 'alternate-client',
      async enqueue(data, tag) {
        assert.equal(data.data.toString(), 'second result')
        assert.equal(tag, 'enve-' + request.id)
        sent++
        return 'from-archive'
      },
      async find() { return null },
    },
  })
  lab.restart()
  const query = { indexerId: 'archive', query: 'A Synthetic Book', kind: 'audiobook' }
  await assert.rejects(lab.service.searchApproval(lab.reader, request.id, query), { status: 403 })
  const { sources, requests } = await lab.service.approvals(lab.admin)
  assert.ok(sources.some(({ id }) => id === 'archive'))
  assert.equal(requests[0].release.title, request.title)
  const { matches } = await lab.service.searchApproval(lab.admin, request.id, query)
  assert.equal(matches.length, 2)
  assert.ok(matches.every((match) => !JSON.stringify(match).includes('private:')))
  const release = { decision: 'approve', candidateId: matches[1].id }
  await assert.rejects(lab.service.review(lab.secondAdmin, request.id, release), { status: 409 })
  await assert.rejects(lab.service.submit(lab.admin, release), { status: 409 })
  lab.state.visible = false
  await assert.rejects(lab.service.review(lab.admin, request.id, release), { status: 409 })
  lab.state.visible = true
  const { request: queued } = await lab.service.review(lab.admin, request.id, release)
  assert.equal(queued.id, request.id)
  assert.equal(queued.title, request.title)
  assert.equal(queued.indexer, 'Archive')
  assert.deepEqual(queued.release, {
    title: returnedByIndexer[1].title, format: 'epub', bytes: 5000, seeders: 0, publishedAt: '2026-01-01T00:00:00.000Z',
  })
  assert.equal((await lab.service.directory(lab.other)).requests[0].id, request.id)
  assert.equal((await lab.service.submit(lab.reader, { candidateId: firstToken })).repeated, true)
  lab.restart()
  await lab.tick()
  assert.equal((await lab.service.review(lab.admin, request.id, release)).repeated, true)
  await assert.rejects(lab.service.review(lab.admin, request.id, { decision: 'approve', candidateId: matches[0].id }), { status: 409 })
  assert.equal(sent, 1)
  assert.deepEqual(lab.sent, [])
})

test('replacement release tokens expire and an already requested release is rejected without changing either job', async () => {
  const lab = fixture()
  const { request: first } = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  lab.source.index.search = async () => [{ id: 'record-2', title: 'A different release', locator: 'fixture-2' }]
  const { request: second } = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  const query = { query: 'A Synthetic Book', indexerId: 'books' }
  const selected = async () => ({
    decision: 'approve', candidateId: (await lab.service.searchApproval(lab.admin, first.id, query)).matches[0].id,
  })
  const old = await selected()
  await assert.rejects(lab.service.review(lab.admin, second.id, old), { status: 409 })
  lab.advanceClock(30 * 60000)
  await assert.rejects(lab.service.review(lab.admin, first.id, old), { status: 409, message: /Search for a release/ })
  const current = await selected()
  await assert.rejects(lab.service.review(lab.admin, first.id, current), {
    status: 409, message: 'Another request already uses this release',
  })
  const { requests } = await lab.service.approvals(lab.admin)
  assert.deepEqual(requests.map((request) => request.release.title), [first.title, second.title])
  await lab.service.review(lab.admin, second.id, { decision: 'reject' })
  assert.equal((await lab.service.review(lab.admin, first.id, current)).request.release.title, second.title)
  const history = (await lab.service.directory(lab.reader)).requests
  assert.equal(history.find(({ id }) => id === second.id).status, 'rejected')
  assert.equal(history.find(({ id }) => id === first.id).status, 'queued')
  assert.deepEqual(lab.sent, [])
})

test('closing a release search aborts its source and frees the administrator to search again', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  const originalSearch = lab.source.index.search
  const started = Promise.withResolvers()
  lab.source.index.search = async ({ signal }) => {
    started.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }
  const controller = new AbortController()
  const query = { query: 'A Synthetic Book', indexerId: 'books' }
  const search = lab.service.searchApproval(lab.admin, request.id, query, controller.signal)
  const interrupted = assert.rejects(search, { name: 'AbortError' })
  assert.equal(await started.promise, controller.signal)
  controller.abort()
  await interrupted
  lab.source.index.search = originalSearch
  assert.equal((await lab.service.searchApproval(lab.admin, request.id, query)).matches.length, 1)
})

test('a reviewed file keeps its download and destination across restart and rechecks stale options', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed', directory: '/completed/job' }
  lab.state.sourceFailure = Object.assign(new HTTPError(422, 'Several books'), { terminal: true })
  await lab.tick()
  const chosen = {
    name: 'Chosen.epub', format: 'epub', bytes: 2000,
    record: { path: '/private/chosen', stamp: 'previous' },
  }
  lab.options.importer.reviewFiles = async (_source, status, kind, target) => {
    assert.equal(status.id, 'download-reference')
    assert.equal(kind, 'ebook')
    assert.equal(target.libraryId, 1)
    return { choices: [chosen], unsupportedArchives: [] }
  }
  let prepared = 0
  lab.options.importer.prepareSelected = async (choice, { requestId }) => {
    assert.equal(requestId, request.id)
    assert.equal(choice.record.stamp, 'current')
    prepared++
    return { path: 'selected-local-file', format: 'epub', bytes: 2000 }
  }
  lab.db.exec('ALTER TABLE acquisition_jobs DROP COLUMN import_choice')
  lab.restart()
  assert.equal((await lab.service.approvals(lab.admin)).attention[0].canChooseFile, true)
  await assert.rejects(lab.service.reviewDownload(lab.reader, request.id), { status: 403 })
  const getPreview = () => lab.service.reviewDownload(lab.admin, request.id)
  const { files, destination } = await getPreview()
  assert.equal(destination, 'Books')
  assert.deepEqual(Object.keys(files[0]).sort(), ['bytes', 'format', 'id', 'name'])
  chosen.record.stamp = 'current'
  await assert.rejects(lab.service.reviewDownload(lab.admin, request.id, { candidateId: files[0].id }), { status: 409 })
  const current = (await getPreview()).files[0].id
  const option = { candidateId: current }
  const queued = await lab.service.reviewDownload(lab.admin, request.id, option)
  assert.equal(queued.request.status, 'preparing')
  lab.restart()
  assert.equal((await lab.service.reviewDownload(lab.admin, request.id, option)).repeated, true)
  await lab.tick()
  assert.equal(prepared, 1)
  const upload = lab.options.importer.store
  lab.options.importer.store = async () => { throw new HTTPError(409, 'The file changed', 'source_changed') }
  await lab.tick()
  assert.equal((await lab.service.approvals(lab.admin)).attention[0].canChooseFile, true)
  await assert.rejects(lab.service.reviewDownload(lab.admin, request.id, option), { status: 409 })
  const newChoice = (await getPreview()).files[0].id
  assert.notEqual(newChoice, current)
  await lab.service.reviewDownload(lab.admin, request.id, { candidateId: newChoice })
  lab.options.importer.store = upload
  await lab.tick()
  await lab.tick()
  assert.equal(lab.imports[0].record.path, 'selected-local-file')
  assert.equal(lab.imports[0].destination.libraryId, 1)
  lab.state.indexed = 57
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].bookId, 57)
  assert.deepEqual(lab.sent, ['enve-' + request.id])
})

test('an ambiguous enqueue is found by its tag and never sent again', async () => {
  const lab = fixture()
  lab.state.ambiguous = true
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.restart()
  lab.state.found = { id: 'matched-later', status: 'downloading', progress: 0.4 }
  await lab.tick()
  const current = (await lab.service.directory(lab.admin)).requests[0]
  assert.equal(current.status, 'downloading')
  assert.equal(current.progress, 0.4)
  assert.deepEqual(lab.checked, [{ tag: 'enve-' + request.id, external: undefined }])
  assert.equal(lab.sent.length, 1)
})

test('only the creator or admin can cancel a shared request and unstarted cancellations allow a new request', async () => {
  const lab = fixture()
  const token = await lab.selection(lab.reader)
  const { request } = await lab.service.submit(lab.reader, { candidateId: token })
  await assert.rejects(lab.service.cancel(lab.other, request.id), { status: 404 })
  await lab.service.submit(lab.other, { candidateId: await lab.selection(lab.other) })
  assert.equal((await lab.service.directory(lab.reader)).requests[0].canCancel, true)
  assert.equal((await lab.service.directory(lab.other)).requests[0].canCancel, false)
  await assert.rejects(lab.service.cancel(lab.other, request.id), { status: 403 })
  assert.equal((await lab.service.cancel(lab.reader, request.id)).request.status, 'cancelled')
  assert.equal((await lab.service.cancel(lab.admin, request.id)).repeated, true)
  assert.equal((await lab.service.directory(lab.other)).requests[0].status, 'cancelled')
  await lab.tick()
  assert.deepEqual(lab.sent, [])
  assert.equal((await lab.service.submit(lab.reader, { candidateId: token })).request.id, request.id)
  const fresh = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  assert.notEqual(fresh.request.id, request.id)
})

test('cancellation catches an in-flight enqueue, survives restart and confirms the targeted pause', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  const beginning = Promise.withResolvers()
  const accepted = Promise.withResolvers()
  lab.source.download.enqueue = async (_descriptor, tag) => {
    lab.sent.push(tag)
    beginning.resolve()
    return accepted.promise
  }
  const started = lab.tick()
  await beginning.promise
  assert.equal((await lab.service.cancel(lab.admin, request.id)).request.status, 'cancelling')
  accepted.resolve('download-reference')
  await started
  lab.restart()
  let attempts = 0
  lab.source.download.stop = async (tag, external) => {
    assert.equal(tag, 'enve-' + request.id)
    assert.equal(external, 'download-reference')
    if (++attempts === 1) throw new Error('Lost pause response')
    return 'stopped'
  }
  await lab.tick()
  assert.equal((await lab.service.approvals(lab.admin)).transfers[0].status, 'cancelling')
  await lab.tick()
  assert.equal((await lab.service.approvals(lab.admin)).transfers[0].status, 'cancelled')
  assert.deepEqual(lab.sent, ['enve-' + request.id])
  assert.deepEqual(lab.checked, [])
  assert.deepEqual(lab.imports, [])
  const again = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  assert.notEqual(again.request.id, request.id)
})

test('a changed destination or a multi-file download requires attention', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  lab.options.destinations.ebook.pathId = 3
  await lab.tick()
  assert.equal((await lab.service.approvals(lab.admin)).attention[0].id, request.id)
  assert.equal(lab.sent.length, 0)

  const next = fixture()
  await next.service.submit(next.admin, { candidateId: await next.selection(next.admin) })
  await next.tick()
  next.state.found = { id: 'download-reference', status: 'completed' }
  next.state.sourceFailure = Object.assign(new HTTPError(422, 'Multiple files need review'), { terminal: true })
  await next.tick()
  assert.equal((await next.service.approvals(next.admin)).attention[0].message, 'Multiple files need review')
  assert.equal(next.imports.length, 0)
})

test('an interrupted or busy upload is recovered and its indexing deadline starts after storage', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()

  const original = lab.options.importer.store
  let failOnce = true
  lab.options.importer.store = async (...args) => {
    if (failOnce) {
      failOnce = false
      throw new HTTPError(429, 'Another upload is in progress')
    }
    lab.advanceClock(25 * 60000)
    await original(...args)
    return { uploaded: true }
  }

  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'ready')
  await assert.rejects(lab.service.cancel(lab.admin, request.id), { status: 409 })
  assert.equal(lab.imports.length, 0)
  // Persist the upload reservation as if the service stopped before the HTTP upload.
  lab.db.prepare("UPDATE acquisition_jobs SET state='uploading',next=next+1800000").run()
  lab.db.exec('ALTER TABLE acquisition_jobs DROP COLUMN upload_started')
  lab.restart()
  await assert.rejects(lab.service.cancel(lab.admin, request.id), { status: 409 })
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'indexing')
  assert.equal(lab.imports.length, 1)
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'indexing')
  lab.state.indexed = 27
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].bookId, 27)
})

test('an upload interrupted after transmission checks Grimmory on restart without resending', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  const sent = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const store = lab.options.importer.store
  lab.options.importer.store = async (...args) => {
    await store(...args)
    sent.resolve()
    await finish.promise
    return { recover: 'uncertain' }
  }
  const pending = lab.tick()
  await sent.promise
  const row = lab.db.prepare('SELECT state,delivery,file FROM acquisition_jobs WHERE id=?').get(request.id)
  assert.equal(row.state, 'uploading')
  assert.equal(row.delivery, 'unconfirmed')
  assert.equal(JSON.parse(row.file).sha256, 'a'.repeat(64))
  const closing = lab.service.close()
  finish.reject(new Error('Upload connection interrupted'))
  await pending
  await closing
  lab.restart()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'reconciling')
  lab.options.importer.scan = async () => { lab.state.indexed = 74 }
  await lab.tick()
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].bookId, 74)
  assert.equal(lab.imports.length, 1)
})

test('an uncertain reply waits for a fresh scan before one authorized retry and does not resend on a second restart', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  const store = lab.options.importer.store
  lab.options.importer.store = async (...args) => {
    await store(...args)
    return { recover: 'uncertain' }
  }
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'reconciling')
  await lab.tick(21 * 60000)
  assert.equal(lab.imports.length, 1)
  assert.ok((await lab.service.approvals(lab.admin)).attention[0].canRetryImport)
  await assert.rejects(lab.service.retryImport(lab.reader, request.id), { status: 403 })
  assert.equal((await lab.service.retryImport(lab.admin, request.id)).request.status, 'reconciling')
  assert.equal((await lab.service.retryImport(lab.admin, request.id)).repeated, true)
  await lab.tick()
  assert.equal(lab.scans.length, 1)
  await lab.tick(60000)
  assert.equal(lab.imports.length, 1)
  await lab.tick(60001)
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'restaging')
  await lab.tick()
  await lab.tick()
  assert.equal(lab.imports.length, 2)
  lab.restart()
  await lab.tick(21 * 60000)
  assert.equal(lab.imports.length, 2)
  assert.equal((await lab.service.approvals(lab.admin)).attention[0].status, 'attention')
  assert.deepEqual(lab.sent, ['enve-' + request.id])
})

test('a filename conflict stays in attention until the destination changes or a matching copy is indexed', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  const store = lab.options.importer.store
  lab.options.importer.store = async (...args) => {
    await store(...args)
    return { recover: 'duplicate' }
  }
  await lab.tick()
  await lab.tick()
  await lab.tick(21 * 60000)
  const conflict = (await lab.service.approvals(lab.admin)).attention[0]
  assert.match(conflict.message, /file with this name exists in the destination folder/)
  assert.equal(conflict.canRetryImport, true)
  await lab.service.recheck(lab.admin, request.id)
  lab.state.indexed = 83
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].bookId, 83)
  assert.equal(lab.imports.length, 1)
})

test('request cancellation interrupts a direct transfer and clears only that private job', async () => {
  const lab = fixture()
  const started = Promise.withResolvers()
  const discarded = []
  const source = { id: 'enve-http' }
  lab.options.direct = {
    source,
    async fetchJob(_tag, _title, _descriptor, signal) {
      started.resolve(signal)
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    },
    async discard(tag) { discarded.push(tag) },
    async tidy() {},
  }
  lab.source.download = source
  lab.restart()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  const running = lab.tick()
  const signal = await started.promise
  assert.equal((await lab.service.cancel(lab.admin, request.id)).request.status, 'cancelling')
  assert.equal(signal.aborted, true)
  await running
  await lab.tick()
  assert.deepEqual(discarded, ['enve-' + request.id])
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'cancelled')
  assert.deepEqual(lab.imports, [])
})

test('a downloader outage after a long transfer is retried and an admin can recheck an indexed file without uploading again', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  const find = lab.source.download.find
  lab.source.download.find = async () => { throw new Error('Connection unavailable') }
  await lab.tick(2 * 60 * 60000)
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'downloading')
  lab.source.download.find = find
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick(60001)
  await lab.tick()
  assert.equal(lab.imports.length, 1)
  await lab.tick(21 * 60000)
  assert.ok((await lab.service.approvals(lab.admin)).attention[0].canRecheck)
  await assert.rejects(lab.service.recheck(lab.reader, request.id), { status: 403 })
  await lab.service.recheck(lab.admin, request.id)
  lab.state.indexed = 91
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].bookId, 91)
  assert.equal(lab.sent.length, 1)
  assert.equal(lab.imports.length, 1)
})

test('shutdown cancels preparation and the next worker resumes the same completed download', async () => {
  const lab = fixture()
  const { request } = await lab.service.submit(lab.admin, { candidateId: await lab.selection(lab.admin) })
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed' }
  const realPrepare = lab.options.importer.prepare
  let active
  const started = new Promise((resolve) => { active = resolve })
  lab.options.importer.prepare = async (_downloader, _status, _kind, { requestId, signal }) => {
    assert.equal(requestId, request.id)
    active()
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }
  const preparing = lab.tick()
  await started
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'preparing')
  await lab.service.close()
  await preparing
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'preparing')
  lab.options.importer.prepare = realPrepare
  lab.restart()
  await lab.tick()
  assert.equal((await lab.service.directory(lab.admin)).requests[0].status, 'ready')
  assert.equal(lab.sent.length, 1)
})

test('a direct transfer can finish after an external client has started and preserves approval and indexing', async () => {
  const lab = fixture()
  const inFlight = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const external = Promise.withResolvers()
  const enqueue = lab.source.download.enqueue
  lab.source.download.enqueue = async (...args) => {
    const id = await enqueue(...args)
    external.resolve()
    return id
  }
  const direct = {
    source: { id: 'enve-http' },
    async fetchJob(tag, _title, descriptor, _signal, progress) {
      assert.equal(tag, 'enve-' + directRequest.id)
      assert.equal((await descriptor()).format, 'epub')
      progress(0.6)
      inFlight.resolve()
      await finish.promise
      return { status: 'completed', directory: '/ready/' + tag }
    },
    async tidy() {},
  }
  lab.options.direct = direct
  lab.options.sources.set('catalog', {
    key: 'opds-example',
    index: {
      id: 'catalog', name: 'Public catalog',
      async search({ query }) { return [{ id: 'direct-edition', title: 'Direct Edition', query }] },
      async descriptor(candidate) {
        assert.deepEqual(candidate, { id: 'direct-edition', title: 'Direct Edition', query: 'Edition', kind: 'ebook' })
        return { url: 'https://example.test/download', format: 'epub' }
      },
    },
    download: direct.source,
  })
  lab.restart()
  const { matches } = await lab.service.search(lab.reader, { indexerId: 'catalog', kind: 'ebook', query: 'Edition' })
  const directRequest = (await lab.service.submit(lab.reader, { candidateId: matches[0].id })).request
  const externalRequest = (await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })).request
  assert.equal(directRequest.status, 'awaiting_approval')
  await lab.tick()
  assert.deepEqual(lab.sent, [])
  await lab.service.review(lab.admin, directRequest.id, { decision: 'approve' })
  await lab.service.review(lab.admin, externalRequest.id, { decision: 'approve' })
  const busy = lab.tick()
  await Promise.all([inFlight.promise, external.promise])
  const history = (await lab.service.directory(lab.reader)).requests
  assert.equal(history.find(row => row.id === directRequest.id).progress, 0.6)
  assert.deepEqual(lab.sent, ['enve-' + externalRequest.id])
  assert.equal(lab.imports.length, 0)
  finish.resolve()
  await busy
  await lab.tick()
  assert.equal(lab.imports.length, 1)
  lab.state.indexed = 61
  await lab.tick()
  await lab.tick()
  assert.equal((await lab.service.directory(lab.reader)).requests.find(row => row.id === directRequest.id).bookId, 61)
  await lab.service.close()
})


async function replacement(lab, row, release = 'Revised edition') {
  lab.source.index.search = async () => [{ title: release, id: release, locator: 'private', format: 'cbr' }]
  const { matches } = await lab.service.searchApproval(lab.admin, row.id, {
    query: row.title, indexerId: 'books', revision: row.revision,
  })
  return { revision: row.revision, candidateId: matches[0].id }
}

test('a failed transfer can be replaced once without losing readers or reusing the old tag', async () => {
  const lab = fixture()
  const { admin, secondAdmin, reader, other } = lab
  const { request } = await lab.service.submit(reader, { candidateId: await lab.selection(reader) })
  const { id } = request
  await lab.service.submit(other, { candidateId: await lab.selection(other) })
  await lab.service.review(admin, id, { decision: 'approve' })
  await lab.tick()
  lab.state.found = { status: 'failed' }
  await lab.tick()
  const [failed] = (await lab.service.approvals(admin)).attention
  assert.equal(failed.canReplaceRelease, true)
  const choice = await replacement(lab, failed)
  const stale = await replacement(lab, failed, 'Third edition')
  await assert.rejects(lab.service.replace(reader, id, choice), { status: 403 })
  await assert.rejects(lab.service.replace(secondAdmin, id, choice), { status: 409 })
  await assert.rejects(lab.service.submit(admin, choice), { status: 409 })
  lab.state.visible = false
  await assert.rejects(lab.service.replace(admin, id, choice), { status: 404 })
  await assert.rejects(lab.service.history(admin, id), { status: 404 })
  lab.state.visible = true
  const result = await lab.service.replace(admin, id, choice)
  assert.equal(result.repeated, false)
  assert.equal(result.request.status, 'queued')
  assert.equal(result.request.progress, null)
  assert.equal(result.request.title, request.title)
  assert.equal(result.request.release.title, 'Revised edition')
  await assert.rejects(lab.service.replace(admin, id, stale), { status: 409 })
  lab.restart()
  assert.equal((await lab.service.replace(admin, id, choice)).repeated, true)
  await assert.rejects(lab.service.replace(secondAdmin, id, choice), { status: 409 })
  await lab.tick()
  assert.equal(lab.sent.length, 2)
  assert.notEqual(lab.sent[1], lab.sent[0])
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  assert.equal(lab.checked.at(-1).tag, lab.sent[1])
  await lab.tick()
  lab.state.indexed = 88
  await lab.tick()
  for (const client of [reader, other]) {
    const [item] = (await lab.service.directory(client)).requests
    assert.equal(item.id, id)
    assert.equal(item.bookId, 88)
  }
  assert.equal((await lab.service.approvals(admin)).recent[0].attempt, 2)
  await assert.rejects(lab.service.history(reader, id), { status: 403 })
  const history = await lab.service.history(admin, id)
  assert.equal(history.nextBefore, null)
  assert.deepEqual(history.events.map(e => e.status).reverse(), [
    'awaiting_approval', 'queued', 'starting', 'downloading', 'attention', 'queued', 'starting',
    'downloading', 'preparing', 'ready', 'uploading', 'indexing', 'imported',
  ])
  assert.equal(history.events[0].attempt, 2)
  assert.equal(history.events.at(-1).release.title, request.title)
  assert.doesNotMatch(JSON.stringify(history), /private|download-reference|local-file/)
})

test('cancelled transfers require a different release, a current search and matching destination', async () => {
  const lab = fixture()
  const { admin, service } = lab
  const { request: { id } } = await service.submit(admin, { candidateId: await lab.selection(admin) })
  await service.cancel(admin, id)
  const [cancelled] = (await service.approvals(admin)).transfers
  assert.ok(cancelled.canReplaceRelease)
  const same = await service.searchApproval(admin, id, { query: 'same', indexerId: 'books', revision: cancelled.revision })
  assert.deepEqual(same.matches, [])
  const choice = await replacement(lab, cancelled)
  lab.options.destinations.ebook.pathId = 9
  await assert.rejects(service.replace(admin, id, choice), { status: 409 })
  lab.options.destinations.ebook.pathId = 2
  lab.advanceClock(31 * 60000)
  await assert.rejects(service.replace(admin, id, choice), { status: 409 })
  await service.submit(admin, { candidateId: await lab.selection(admin) })
  await assert.rejects(service.replace(admin, id, await replacement(lab, cancelled)), /Another request/)
  const next = await replacement(lab, cancelled, 'Next printing')
  await service.replace(admin, id, next)
  await service.cancel(admin, id)
  await assert.rejects(replacement(lab, cancelled, 'New'), { status: 409 })
})

test('uncertain transfers and uploads do not offer replacements', async () => {
  const lab = fixture()
  const { service, admin } = lab
  const { request: { id } } = await service.submit(admin, { candidateId: await lab.selection(admin) })
  await lab.tick()
  await lab.tick(16 * 60000)
  const [attention] = (await service.approvals(admin)).attention
  assert.equal(attention.canReplaceRelease, false)
  await assert.rejects(replacement(lab, attention), { status: 409 })
  await service.recheck(admin, id)
  lab.state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  lab.options.importer.store = async () => { throw new HTTPError(403, 'Denied') }
  await lab.tick()
  const [declined] = (await service.approvals(admin)).attention
  assert.equal(declined.canReplaceRelease, false)
  assert.equal(declined.canRetryImport, true)
})

test('history seeds existing requests once, skips polls and pages events even at identical timestamps', async () => {
  const lab = fixture()
  const { admin } = lab
  const { request: { id } } = await lab.service.submit(admin, { candidateId: await lab.selection(admin) })
  lab.db.exec('DROP TRIGGER acquisition_created; DROP TRIGGER acquisition_transition; DROP TABLE acquisition_events')
  lab.restart()
  lab.restart()
  await lab.tick()
  await lab.tick()
  const history = () => lab.service.history(admin, id)
  assert.equal((await history()).events.length, 3)
  lab.advanceClock(11)
  lab.state.found = { status: 'failed' }
  for (let i = 0; i < 16; i++) {
    await lab.tick(0)
    await lab.service.recheck(admin, id)
  }
  const first = await history()
  assert.equal(first.events.length, 30)
  const last = await lab.service.history(admin, id, String(first.nextBefore))
  assert.equal(last.nextBefore, null)
  assert.equal(new Set([...first.events, ...last.events].map(e => e.id)).size, 35)
  await assert.rejects(lab.service.history(admin, id, '-1'), { status: 400 })
})

test('a reviewed audiobook keeps the exact subset, order and title after restart', async () => {
  const lab = fixture()
  const { admin, options, state } = lab
  options.destinations.audiobook = options.destinations.ebook
  const search = await lab.service.search(admin, { query: 'Harbor', indexerId: 'books', kind: 'audiobook' })
  const { request: { id } } = await lab.service.submit(admin, { candidateId: search.matches[0].id })
  options.importer.prepare = async () => { throw new HTTPError(422, 'Check track order') }
  state.found = { id: 'download-reference', status: 'completed' }
  await lab.tick()
  await lab.tick()
  const choices = ['Close.mp3', 'Opening.flac', 'Trailer.mp3'].map((name, i) => ({
    name, format: name.split('.')[1], bytes: 1024, folder: 'Disc', record: { path: '/private/' + name, stamp: '1' },
    ...(i === 1 && { trackOnly: true, member: { name: 'secret' } }),
  }))
  options.importer.reviewFiles = async () => ({ choices, unsupportedArchives: [], canAssemble: true })
  const submit = body => lab.service.reviewDownload(admin, id, body)
  const preview = await submit()
  assert.equal(preview.tracks.length, 3)
  assert.equal(preview.files.length, 2)
  assert.doesNotMatch(JSON.stringify(preview), /private|secret|record|trackOnly/)
  const [last, first] = preview.tracks.map(f => f.id)
  const body = { title: '  Harbor  ', trackIds: [first, last] }
  for (const invalid of [{ candidateId: first }, { ...body, candidateId: last }, { ...body, title: ' ' },
    { ...body, title: 'x'.repeat(201) }, { ...body, trackIds: [last] }, { ...body, trackIds: [first, first] }])
    await assert.rejects(submit(invalid), { status: invalid.candidateId === first ? 409 : 400 })
  await assert.rejects(lab.service.reviewDownload(lab.reader, id, body), { status: 403 })
  choices[0].record.stamp = '2'
  await assert.rejects(submit(body), { status: 409 })
  choices[0].bytes = 4 * 1024 ** 3
  assert.equal((await submit()).tracks.length, 2)
  choices[0].bytes = 1024
  body.trackIds[1] = (await submit()).tracks[0].id
  assert.equal((await submit(body)).request.status, 'preparing')
  lab.restart()
  assert.equal((await submit(body)).repeated, true)
  await assert.rejects(submit({ ...body, trackIds: [...body.trackIds].reverse() }), { status: 409 })
  let selection
  options.importer.prepareSelected = async choice => {
    selection = choice
    return { bytes: 1200, format: 'm4b' }
  }
  await lab.tick()
  assert.equal(selection.title, 'Harbor')
  assert.deepEqual(selection.tracks.map(f => f.name), ['Opening.flac', 'Close.mp3'])
  await lab.tick()
  assert.equal(lab.imports.length, 1)
  assert.equal(lab.sent.length, 1)
})

test('a paused request destination stays pinned across approval, restart and import', async () => {
  const lab = fixture()
  const folders = [{ libraryId: 1, pathId: 2 }, { libraryId: 1, pathId: 5 }]
  lab.options.destinations.ebook = folders
  lab.state.libraries = [{ id: 1, name: 'Books', paths: [{ id: 2 }, { id: 5, path: '/private/media' }] }]
  const { destinations, revision } = await lab.service.destinationSettings(lab.admin)
  assert.deepEqual(destinations.map(item => item.name), ['Books · Folder 1', 'Books · Folder 2'])
  assert.doesNotMatch(JSON.stringify(destinations), /private|pathId/)
  const destinationId = destinations[1].destinationId
  const query = { query: 'Winter', indexerId: 'books', kind: 'ebook', destinationId }
  const choose = async () => (await lab.service.search(lab.reader, query)).matches[0].id
  const candidateId = await choose()
  const stale = await choose()
  const { request } = await lab.service.submit(lab.reader, { candidateId, destinationId: destinations[0].destinationId })
  const other = await lab.service.submit(lab.reader, { candidateId: await lab.selection(lab.reader) })
  assert.notEqual(other.request.id, request.id)
  destinations[1].enabled = false
  await lab.service.destinationSettings(lab.admin, { revision, destinations })
  await assert.rejects(lab.service.submit(lab.reader, { candidateId: stale }), { status: 403 })
  await assert.rejects(choose(), { status: 403 })
  lab.restart()
  assert.equal((await lab.service.directory(lab.reader)).destinations.length, 1)
  const pending = (await lab.service.approvals(lab.admin)).requests.find(item => item.id === request.id)
  assert.equal(pending.destinationName, 'Books · Folder 2')
  lab.state.visible = false
  await assert.rejects(lab.service.review(lab.admin, request.id, { decision: 'reject' }), { status: 404 })
  lab.state.visible = true
  await lab.service.review(lab.admin, request.id, { decision: 'approve' })
  lab.options.destinations.ebook = [...folders].reverse()
  lab.restart()
  await lab.tick()
  lab.state.found = { id: 'download-reference', status: 'completed', directory: '/completed/job' }
  await lab.tick()
  await lab.tick()
  assert.deepEqual(lab.imports.map(item => item.destination), [folders[1]])
  assert.deepEqual(lab.scans, [folders[1]])
})

test('destination updates are atomic and scoped to configured, visible folders and edition', async () => {
  const lab = fixture()
  const first = { libraryId: 1, pathId: 2 }
  lab.options.destinations.audiobook = first
  lab.options.destinations.ebook = [first, { libraryId: 2, pathId: 4 }]
  lab.state.libraries = [{ id: 1, name: 'Books', paths: [{ id: 2 }] }, { id: 2, name: 'Comics', paths: [{ id: 4 }] }]
  const settings = body => lab.service.destinationSettings(lab.admin, body)
  const initial = await settings()
  const [books, comics, audio] = initial.destinations
  const update = (...destinations) => settings({ revision: initial.revision, destinations })
  const paused = item => ({ ...item, enabled: false, preferred: false })
  await assert.rejects(update(books, books, audio), { status: 400 })
  await assert.rejects(update(books, { ...comics, preferred: true }, audio), { status: 400 })
  await assert.rejects(update(books, { ...comics, destinationId: 'unknown' }, audio), { status: 400 })
  await assert.rejects(update(paused(books), paused(comics), { ...audio, enabled: false }), { status: 400 })
  assert.deepEqual(await settings(), initial)
  await update(paused(books), paused(comics), audio)
  assert.deepEqual((await lab.service.directory(lab.reader)).destinations.map(item => item.kind), ['audiobook'])
  await assert.rejects(lab.selection(lab.reader), { status: 403 })
  await assert.rejects(settings(initial), { status: 409 })
  await assert.rejects(lab.service.search(lab.reader, { kind: 'audiobook', destinationId: books.destinationId,
    query: 'Winter', indexerId: 'books' }), { status: 403 })
})

test('request configuration accepts single or ordered destinations and rejects ambiguous or invalid folders', () => {
  const pair = { libraryId: 1, pathId: 8 }
  const second = { libraryId: 1, pathId: 3 }
  assert.deepEqual(configuredDestinations({ ebook: [pair, second], audiobook: pair }),
    { ebook: [pair, second], audiobook: [pair] })
  for (const ebook of [undefined, null, [], [pair, pair], [[pair]], { ...pair, pathId: 0 },
    Array.from({ length: 33 }, (_, n) => ({ ...pair, pathId: n + 1 }))])
    assert.throws(() => configuredDestinations({ ebook }), { status: 400 })
})
