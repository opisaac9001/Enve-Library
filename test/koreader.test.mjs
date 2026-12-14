import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { koreader } from '../lib/koreader.mjs'
import { reading } from '../lib/reading.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const now = Date.parse('2026-12-01T12:00:00Z') / 1000
const filenameDigest = '2cd3c5a2e94d18640b25b59a2d4b7413'
const fixture = (size) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + 7) & 255))

const books = {
  1: [
    { id: 11, kind: 'EPUB', format: 'epub', filename: 'Café Book.epub', version: 'e1' },
    { id: 12, kind: 'AUDIOBOOK', format: 'm4b', filename: 'Café Book.m4b', version: 'a1' },
  ],
  2: [{ id: 21, kind: 'PDF', format: 'pdf', filename: 'Manual.pdf', version: 'p1' }],
  3: [{ id: 31, kind: 'EPUB', format: 'epub', filename: 'Café Book.epub', version: 'x1' }],
  4: [
    { id: 41, kind: 'EPUB', format: 'epub', filename: 'One.epub', version: 'o1' },
    { id: 42, kind: 'EPUB', format: 'epub', filename: 'Two.epub', version: 'o2' },
  ],
}

function setup(t) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') })
  t.after(() => mock.timers.reset())
  const state = { denied: new Set(), versions: {}, content: { 1: fixture(300000), 2: fixture(3000) }, mode: 'normal' }
  const bookFor = (user, id) => {
    if (!books[id] || state.denied.has(user + ':' + id)) throw new HTTPError(404, 'Not found')
    return { id, files: books[id].map((file) => ({ ...file, version: state.versions[file.id] ?? file.version })) }
  }
  const catalog = {
    detail: async (client, id) => bookFor(client.user, id),
    byFiles: async (client, ids) =>
      ids.map((fileId) => {
        const book = bookFor(client.user, +Object.keys(books).find((id) => books[id].some((f) => f.id === fileId)))
        return { book, file: book.files.find((f) => f.id === fileId) }
      }),
  }
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE device_keys(id INTEGER PRIMARY KEY); INSERT INTO device_keys VALUES (1),(2),(3)')
  const reader = reading(db, catalog, {})
  const saves = []
  const service = koreader(db, catalog, {
    ...reader,
    save: async (client, writes, options) => (saves.push([client.user, writes]), reader.save(client, writes, options)),
  })
  const ranges = []
  const cancelled = []
  const client = (user, permissions = { canDownload: true }) => ({
    user,
    syncKey: user,
    get: async (path) => {
      if (path === 'epub/1/info?bookType=EPUB') return { spine: state.spine ?? [] }
      assert.equal(path, 'users/me')
      return { id: user, permissions }
    },
    async request(path, range) {
      if (path === 'epub/1/file/Text/harbor.xhtml?bookType=EPUB') return state.chapter()
      const [, book, kind] = /^books\/(\d+)\/content\?bookType=(\w+)$/.exec(path)
      assert.equal(kind, books[book][0].kind)
      if (state.denied.has(user + ':' + book)) return new Response(null, { status: 403 })
      const data = state.content[book]
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number)
      ranges.push([+book, from, to])
      const body = (bytes) =>
        new ReadableStream(
          {
            pull(controller) {
              if (controller.sent) return controller.close()
              controller.enqueue(bytes)
              controller.sent = true
            },
            cancel: () => cancelled.push(range),
          },
          { highWaterMark: 0 },
        )
      if (state.mode === 'ignore') return new Response(body(data), { status: 200 })
      if (from >= data.length) return new Response(null, { status: 416 })
      const end = Math.min(to, data.length - 1)
      const slice = data.subarray(from, end + 1)
      const shift = state.mode === 'shifted' ? 1 : 0
      const sent = state.mode === 'oversize' ? Buffer.concat([slice, Buffer.alloc(8)]) : slice
      return new Response(body(sent), {
        status: 206,
        headers: {
          'content-range': `bytes ${from + shift}-${end + shift}/${data.length}`,
          ...(state.mode !== 'oversize' && { 'content-length': String(slice.length) }),
        },
      })
    },
  })
  const progress = async (user, fileId) =>
    (await reader.list(client(user), new URLSearchParams({ fileId }))).items[0]
  return { state, service, client, ranges, cancelled, saves, progress, db, reader }
}

const rejects = (promise, status) =>
  assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status, 'expected ' + status)

const update = (document, extra = {}) => ({
  document,
  progress: '/body/DocFragment[12]/body/div/p[3]/text().157',
  percentage: 0.4217,
  device: 'Kobo Libra 2',
  device_id: '8A3F0C2E9B7D4E61A5C3F2B1D0E9C8A7',
  ...extra,
})

test('binary partial digest samples bounded ranges and matches an independent fixture', async (t) => {
  const { service, client, ranges, state } = setup(t)
  const result = await service.link(client(1), 1, 11, { method: 'binary' })
  assert.deepEqual(result, { document: '3840df5dc77bb7f3d6d4b67e0979ed0b', method: 'binary' })
  assert.deepEqual(
    ranges.map(([, from, to]) => [from, to]),
    [
      [0, 1023],
      [1024, 2047],
      [4096, 5119],
      [16384, 17407],
      [65536, 66559],
      [262144, 263167],
    ],
  )
  for (const [size, expected, count] of [
    [3000, 'fbb2e3b38a23c7d820533df281b4b6ec', 2],
    [1500, 'af9c96c4a71b9d281d66b79ec8281c1b', 2],
    [1024, '63b2177a7af739b5cc52ab1d1c714702', 1],
  ]) {
    ranges.length = 0
    state.content[2] = fixture(size)
    assert.equal((await service.link(client(1), 2, 21, { method: 'binary' })).document, expected)
    assert.equal(ranges.length, count)
    assert.deepEqual(ranges.at(-1).slice(2), [Math.min(size, ranges.at(-1)[1] + 1024) - 1])
  }
})

test('filename digest uses the UTF-8 basename and needs no media request', async (t) => {
  const { service, client, ranges } = setup(t)
  assert.deepEqual(await service.link(client(1), 1, 11, { method: 'filename' }), {
    document: filenameDigest,
    method: 'filename',
  })
  assert.equal(ranges.length, 0)
})

test('upstream range violations reject without storing a link', async (t) => {
  const { service, client, state, cancelled } = setup(t)
  for (const mode of ['ignore', 'shifted', 'oversize']) {
    state.mode = mode
    cancelled.length = 0
    await rejects(service.link(client(1), 1, 11, { method: 'binary' }), 502)
    assert.equal(cancelled.length, 1, mode)
  }
  state.content[2] = Buffer.alloc(0)
  state.mode = 'normal'
  await rejects(service.link(client(1), 2, 21, { method: 'binary' }), 422)
  state.mode = 'ignore'
  await rejects(service.get(client(1), '3840df5dc77bb7f3d6d4b67e0979ed0b'), 404)
})

test('linking requires download permission, catalog access and a matching single ebook file', async (t) => {
  const { service, client, state, ranges } = setup(t)
  await rejects(service.link(client(1, {}), 1, 11, { method: 'binary' }), 403)
  await rejects(service.link({ ...client(1), get: async () => ({ id: 2, permissions: { admin: true } }) }, 1, 11, { method: 'binary' }), 403)
  await rejects(service.link(client(1), 2, 11, { method: 'filename' }), 404)
  await rejects(service.link(client(1), 1, 12, { method: 'filename' }), 409)
  await rejects(service.link(client(1), 4, 41, { method: 'binary' }), 409)
  await rejects(service.link(client(1), 1, 11, { method: 'cfi' }), 400)
  await rejects(service.link(client(1), 1, 11, { method: 'binary', extra: 1 }), 400)
  state.denied.add('1:1')
  await rejects(service.link(client(1), 1, 11, { method: 'binary' }), 404)
  assert.equal(ranges.length, 0)
  assert.equal((await service.link(client(1, { admin: true }), 4, 41, { method: 'filename' })).method, 'filename')
})

test('a digest collision with another file is rejected instead of switching', async (t) => {
  const { service, client } = setup(t)
  await service.link(client(1), 1, 11, { method: 'filename' })
  await rejects(service.link(client(1), 3, 31, { method: 'filename' }), 409)
  assert.deepEqual(await service.link(client(1), 1, 11, { method: 'filename' }), {
    document: filenameDigest,
    method: 'filename',
  })
  await service.put(client(1), update(filenameDigest))
  assert.equal((await service.get(client(1), filenameDigest)).percentage, 0.4217)
})

test('progress round-trips raw KOReader state and writes percentage-only Enve progress for EPUB', async (t) => {
  const { service, client, saves, progress } = setup(t)
  const { document } = await service.link(client(1), 1, 11, { method: 'binary' })
  assert.deepEqual(await service.get(client(1), document), {})
  const body = update(document, { progress: '42' })
  assert.deepEqual(await service.put(client(1), body), { document, timestamp: now })
  assert.deepEqual(await service.get(client(1), document), { ...body, timestamp: now })
  assert.deepEqual(saves[0][1], [
    { fileId: 11, kind: 'text', percentage: 42.17, editedAt: '2026-12-01T12:00:00.000Z' },
  ])
  const saved = await progress(1, 11)
  assert.equal(saved.percentage, 42.17)
  assert.deepEqual(saved.text, { percentage: 42.17, updatedAt: '2026-12-01T12:00:00.000Z' })
})

test('PDF page numbers map to 1-based Enve pages, other positions stay opaque', async (t) => {
  const { service, client, progress } = setup(t)
  const { document } = await service.link(client(1), 2, 21, { method: 'binary' })
  await service.put(client(1), update(document, { progress: '17', percentage: 0.5 }))
  assert.equal((await progress(1, 21)).text.page, 17)
  mock.timers.tick(1000)
  await service.put(client(1), update(document, { progress: '0', percentage: 0.25 }))
  const saved = await progress(1, 21)
  assert.equal(saved.text.page, undefined)
  assert.equal(saved.percentage, 25)
  assert.equal((await service.get(client(1), document)).progress, '0')
})

test('retried updates are idempotent and later updates replace earlier ones', async (t) => {
  const { service, client, db } = setup(t)
  const { document } = await service.link(client(1), 1, 11, { method: 'filename' })
  await service.put(client(1), update(document))
  await service.put(client(1), update(document))
  mock.timers.tick(5000)
  await service.put(client(1), update(document, { percentage: 0.5, progress: '/body/DocFragment[13]' }))
  assert.equal(db.prepare('SELECT count(*) n FROM koreader_progress').get().n, 1)
  const current = await service.get(client(1), document)
  assert.equal(current.percentage, 0.5)
  assert.equal(current.timestamp, now + 5)
})

test('documents, devices and progress are isolated per account', async (t) => {
  const { service, client, progress } = setup(t)
  const { document } = await service.link(client(1), 1, 11, { method: 'filename' })
  await service.put(client(1), update(document))
  await rejects(service.get(client(2), document), 404)
  await rejects(service.put(client(2), update(document)), 404)
  await service.link(client(2), 3, 31, { method: 'filename' })
  assert.deepEqual(await service.get(client(2), document), {})
  await service.put(client(2), update(document, { device: 'Other', percentage: 0.9 }))
  assert.equal((await service.get(client(1), document)).device, 'Kobo Libra 2')
  assert.equal((await progress(1, 11)).percentage, 42.17)
  assert.equal((await progress(2, 31)).percentage, 90)
})

test('every sync re-checks access and the linked edition revision', async (t) => {
  const { service, client, state, saves } = setup(t)
  const { document } = await service.link(client(1), 1, 11, { method: 'filename' })
  await service.put(client(1), update(document))
  state.denied.add('1:1')
  await rejects(service.get(client(1), document), 404)
  await rejects(service.put(client(1), update(document)), 404)
  state.denied.clear()
  state.versions[11] = 'e2'
  await rejects(service.get(client(1), document), 412)
  await rejects(service.put(client(1), update(document)), 412)
  assert.equal(saves.length, 1)
  await rejects(service.link(client(1), 3, 31, { method: 'filename' }), 409)
  await service.link(client(1), 1, 11, { method: 'filename' })
  assert.deepEqual(await service.get(client(1), document), {})
})

test('updates are validated before any catalog or progress work', async (t) => {
  const { service, client, saves } = setup(t)
  const { document } = await service.link(client(1), 1, 11, { method: 'filename' })
  for (const body of [
    update(document.toUpperCase()),
    update(document.slice(1)),
    update(document, { percentage: 1.01 }),
    update(document, { percentage: '0.5' }),
    update(document, { progress: '' }),
    update(document, { device: 'Kobo\nLibra' }),
    update(document, { device_id: 'x'.repeat(201) }),
    update(document, { timestamp: 1 }),
    null,
  ])
    await rejects(service.put(client(1), body), 400)
  await rejects(service.get(client(1), 'not-a-digest'), 400)
  assert.equal(saves.length, 0)
})

const href = 'Text/harbor.xhtml'
const type = 'application/xhtml+xml'
const xml = '<html><body><h1>Atlas</h1><p>North</p><p>🪼   Sea tides and sand.</p><p>A <em>blue</em> lantern glows.</p></body></html>'
const path = '/body/DocFragment[2]/body/p[2]/text().2'

async function linked(t) {
  const env = setup(t)
  const { state, client, service, reader } = env
  state.spine = [{ href: 'nav.xhtml', mediaType: type, linear: false }, { href, mediaType: type }]
  state.chapter = () => new Response(xml)
  const user = client(1)
  const { document } = await service.link(user, 1, 11, { method: 'filename' })
  const edit = (highlight, extra = {}) => reader.save(user, [{
    fileId: 11, kind: 'text', editedAt: new Date().toISOString(), percentage: 73.125,
    text: { locator: { href, type, text: { highlight }, locations: { progression: 0.7 } } }, ...extra,
  }])
  return { ...env, user, document, edit }
}

test('KOReader text offsets map to passage quotes and browser quotes map to inline nodes', async t => {
  const { user, service, document, edit, progress } = await linked(t)
  const first = update(document, { progress: path })
  await service.put(user, first)
  const { text } = await progress(1, 11)
  assert.equal(text.locator.href, href)
  assert.ok(text.locator.text.highlight.startsWith('Sea tides'))
  assert.ok(text.locator.locations.progression > 0)
  assert.deepEqual(await service.get(user, document), { ...first, timestamp: now })
  mock.timers.tick(250)
  await edit('blue')
  const next = await service.get(user, document)
  assert.deepEqual(next, {
    document, progress: '/body/DocFragment[2]/body/p[3]/em/text().0', percentage: 0.73125,
    device: 'Enve Library', device_id: 'enve-library', timestamp: now,
  })
  mock.timers.tick(2000)
  await service.put(user, first)
  await service.put(user, update(document, { progress: next.progress, percentage: next.percentage }))
  assert.deepEqual(await service.get(user, document), next)
  assert.equal((await progress(1, 11)).text.locator.text.highlight, 'blue')
})

test('missing and ambiguous passages do not send obsolete XPointers', async t => {
  const { user, service, document, state, edit, progress } = await linked(t)
  state.chapter = () => new Response('<html><body><p>Repeated</p><p>Repeated</p></body></html>')
  await service.put(user, update(document, { progress: '/body/DocFragment[2]/body/p[7]/text().0' }))
  assert.equal((await progress(1, 11)).text.locator, undefined)
  mock.timers.tick(100)
  await edit('Repeated')
  assert.deepEqual(await service.get(user, document), {})
  mock.timers.tick(100)
  await edit('Missing')
  assert.deepEqual(await service.get(user, document), {})
  mock.timers.tick(100)
  state.chapter = () => new Response(null, { status: 403 })
  await rejects(service.get(user, document), 403)
  state.chapter = () => new Response(xml)
  await service.get(user, document)
  state.chapter = () => new Response(null, { status: 403 })
  await rejects(service.put(user, update(document, { progress: path })), 403)
})

test('KOReader retries and stale conditional uploads cannot resurrect progress after reset', async t => {
  const { user, service, document, reader, progress } = await linked(t)
  const first = update(document, { progress: path })
  await service.put(user, first)
  let tag
  await service.get(user, document, { setHeader(name, value) { if (name === 'ETag') tag = value } })
  assert.ok(tag)
  mock.timers.tick(1000)
  await reader.reset(user, 11)
  assert.deepEqual(await service.get(user, document), {})
  mock.timers.tick(1000)
  await service.put(user, first)
  await rejects(service.put(user, update(document), tag), 412)
  assert.deepEqual(await service.get(user, document), {})
  assert.deepEqual((await progress(1, 11)).text, {})
})

test('a newer browser write wins while a chapter is loading in either direction', async t => {
  const { user, service, document, state, edit, progress, db } = await linked(t)
  state.chapter = async () => {
    mock.timers.tick(100)
    await edit('lantern')
    return new Response(xml)
  }
  await rejects(service.put(user, update(document, { progress: path })), 409)
  assert.equal((await progress(1, 11)).text.locator.text.highlight, 'lantern')
  assert.equal(db.prepare('SELECT count(*) AS count FROM koreader_progress').get().count, 0)
  await rejects(service.get(user, document), 409)
  state.chapter = () => new Response(xml)
  assert.equal((await service.get(user, document)).progress, '/body/DocFragment[2]/body/p[3]/text()[2].1')
})

test('PDF pages are returned to KOReader without disturbing independent narration', async t => {
  const { client, service, reader, progress } = setup(t)
  const user = client(1)
  const { document } = await service.link(user, 2, 21, { method: 'filename' })
  const editedAt = new Date().toISOString()
  await reader.save(user, [{ fileId: 21, kind: 'text', text: { page: 12 }, percentage: 45, editedAt }])
  mock.timers.tick(1000)
  await reader.save(user, [{ fileId: 21, kind: 'narration', narration: { seconds: 12 },
    percentage: 8, editedAt: new Date().toISOString() }])
  const result = await service.get(user, document)
  assert.equal(result.progress, '12')
  assert.equal(result.percentage, 0.45)
  assert.equal(result.timestamp, now)
  await service.put(user, update(document, { progress: '15' }))
  assert.equal((await progress(1, 21)).narration.seconds, 12)
})

test('each device key must pull after another reader moves, including after a reset', async t => {
  const { user, service, document, edit, progress, reader } = await linked(t)
  const other = { ...user, syncKey: 3 }
  await service.get(user, document)
  await edit('blue')
  mock.timers.tick(1000)
  await service.get(other, document)
  const incoming = update(document, { progress: path })
  await rejects(service.put(user, incoming), 409)
  assert.equal((await progress(1, 11)).text.locator.text.highlight, 'blue')
  await service.get(user, document)
  await service.put(user, incoming)
  mock.timers.tick(1000)
  await rejects(service.put(other, update(document)), 409)
  await reader.reset(user, 11)
  mock.timers.tick(1000)
  await rejects(service.put(user, update(document)), 409)
  assert.deepEqual(await service.get(user, document), {})
  await service.put(user, update(document))
})

test('links are account scoped and unlinking preserves reading progress while invalidating stale requests', async t => {
  const { service, user, client, state, document, progress, db } = await linked(t)
  await service.put(user, update(document, { progress: path }))
  const prior = await progress(1, 11)
  let tag
  await service.get(user, document, { setHeader(name, value) { tag = value } })
  const [link] = await service.list(user, 1, 11)
  assert.equal(link.stale, false)
  assert.equal(link.lastUpload.device, 'Kobo Libra 2')
  assert.equal(link.lastUpload.percentage, 42.17)
  assert.equal(link.document, undefined)
  assert.deepEqual(await service.list(client(2), 1, 11), [])
  await rejects(service.unlink(client(2), 1, 11, link.id), 404)
  await rejects(service.unlink(user, 2, 21, link.id), 404)
  state.versions[11] = 'next'
  assert.equal((await service.list(user, 1, 11))[0].stale, true)
  delete state.versions[11]
  await service.unlink(user, 1, 11, link.id)
  await rejects(service.get(user, document), 404)
  assert.equal(db.prepare('SELECT count(*) n FROM koreader_seen').get().n, 0)
  assert.deepEqual(await progress(1, 11), prior)
  await service.link(user, 1, 11, { method: 'filename' })
  await rejects(service.put(user, update(document), tag), 412)
  await rejects(service.unlink(user, 1, 11, link.id), 404)
})

test('unlinking and relinking the same file during mapping invalidates the old write', async t => {
  const { user, state, document, service, progress } = await linked(t)
  const [link] = await service.list(user, 1, 11)
  state.chapter = async () => {
    await service.unlink(user, 1, 11, link.id)
    await service.link(user, 1, 11, { method: 'filename' })
    return new Response(xml)
  }
  await rejects(service.put(user, update(document, { progress: path })), 412)
  assert.deepEqual((await progress(1, 11)).text, {})
})

test('optional KOReader metadata never changes the linked edition or appears in position responses', async t => {
  const { service, user, document } = await linked(t)
  const metadata = { filename: 'Another.epub', title: 'Private title', authors: 'First\nSecond' }
  await service.put(user, update(document, { metadata }))
  assert.deepEqual(await service.get(user, document), { ...update(document), timestamp: now })
  await rejects(service.put(user, update(document, { metadata: { fileId: 123 } })), 400)
})
