import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { HTTPError } from '../vendor/club/http.mjs'
import { sessions } from '../lib/sessions.mjs'
import { uploads } from '../lib/uploads.mjs'

const secret = '/srv/grimmory/books/private'

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return 'http://127.0.0.1:' + server.address().port
}

function multipart(headers, body) {
  const boundary = /boundary=(.+)$/.exec(headers['content-type'])[1]
  const start = body.indexOf('\r\n\r\n') + 4
  const head = body.subarray(0, start).toString()
  const end = body.lastIndexOf('\r\n--' + boundary + '--')
  const encoded = /filename\*=UTF-8''([^\r;]+)/.exec(head)[1]
  return { name: decodeURIComponent(encoded), fallback: /filename="([^"]*)"/.exec(head)[1], content: body.subarray(start, end) }
}

async function setup(t, options = {}) {
  const fake = {
    permissions: { canUpload: true },
    limitMb: 5,
    expired: false,
    refreshes: 0,
    reply: null,
    hold: null,
    received: [],
    libraries: [
      { id: 7, name: 'Books', allowedFormats: ['EPUB', 'PDF'], paths: [{ id: 70, libraryId: 7, path: secret }, { id: 71, path: secret + '2' }] },
      { id: 8, name: 'Audio', watch: true, paths: [{ id: 80, path: '/srv/audio' }] },
    ],
  }
  const upstream = await listen(t, createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const path = req.url.replace(/^\/api\/v1\//, '')
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(value === undefined ? '' : JSON.stringify(value))
    }
    if (path === 'auth/login') return send(200, { accessToken: 'a1', refreshToken: 'r1' })
    if (path === 'auth/refresh') {
      fake.refreshes++
      fake.expired = false
      return send(200, { accessToken: 'a2', refreshToken: 'r2' })
    }
    if (fake.expired && path.startsWith('files/upload') && req.headers.authorization === 'Bearer a1') {
      fake.received.push({ rejected: true, bytes: body.length })
      return send(401, { message: 'expired' })
    }
    if (path === 'users/me') return send(200, { id: 3, username: 'reader', permissions: fake.permissions })
    if (path === 'app/users/me') return send(200, { canUpload: true, maxFileUploadSizeMb: fake.limitMb })
    if (path === 'libraries') return send(200, fake.libraries)
    if (path.startsWith('files/upload?')) {
      assert.equal(Number(req.headers['content-length']), body.length)
      fake.received.push({ url: req.url, ...multipart(req.headers, body) })
      if (fake.hold) await fake.hold
      if (fake.reply) return send(...fake.reply)
      res.writeHead(204)
      return res.end()
    }
    send(404, { message: 'missing' })
  }))

  const directory = await mkdtemp(join(tmpdir(), 'enve-upload-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  if (options.stale) {
    await mkdir(join(directory, 'enve-uploads', 'upload-stale'), { recursive: true })
    await writeFile(join(directory, 'enve-uploads', 'upload-stale', 'file'), 'old')
  }
  const volume = options.unmounted ? join(directory, 'volume') : directory
  if (options.unmounted) await writeFile(volume, 'not a directory')
  const service = uploads({ directory: volume, reserveBytes: 0, idleMs: 300, ...options.service })
  const auth = sessions(new DatabaseSync(':memory:'), upstream, false)
  const { accessToken } = await auth.login({ username: 'reader', password: 'pw', clientKind: 'native' })
  const client = auth.authenticate({ headers: { authorization: 'Bearer ' + accessToken } })

  const finished = new EventEmitter()
  const host = await listen(t, createServer(async (req, res) => {
    const url = new URL(req.url, 'http://host')
    try {
      const value = req.method === 'GET'
        ? await service.destinations(client)
        : await service.put(options.clientFor?.(req) ?? client, req, url.searchParams)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    } catch (error) {
      assert.ok(error instanceof HTTPError, error.stack)
      res.writeHead(error.status, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({ message: error.message, code: error.code }))
    } finally {
      finished.emit('request')
    }
  }))

  function upload(filename, content, extra = {}) {
    const query = new URLSearchParams({ libraryId: extra.libraryId ?? '7', pathId: extra.pathId ?? '70', filename })
    return new Promise((resolve, reject) => {
      const req = request(host + '/?' + query, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': content.length,
          ...extra.headers,
          ...extra.user,
        },
      }, async (res) => {
        let text = ''
        for await (const chunk of res) text += chunk
        resolve({ status: res.statusCode, text, body: text && JSON.parse(text) })
      })
      req.on('error', extra.partial || extra.stall ? () => resolve({ reset: true }) : reject)
      if (extra.partial) {
        req.write(content.subarray(0, extra.partial))
        setTimeout(() => req.destroy(), 50)
      } else if (extra.stall) req.write(content.subarray(0, 1))
      else req.end(content)
    })
  }

  const staged = async () => (await readdir(join(volume, 'enve-uploads')).catch(() => [])).length
  return { fake, service, client, host, upload, staged, directory, volume, finished }
}

test('destinations omit physical paths and reflect allowed formats', async (t) => {
  const { host, fake } = await setup(t)
  const response = await fetch(host)
  const text = await response.text()
  assert.equal(response.status, 200)
  assert.ok(!text.includes('/srv'), text)
  assert.deepEqual(JSON.parse(text), [
    { id: 7, name: 'Books', maxBytes: 5 * 1024 * 1024, paths: [{ id: 70, label: 'Folder 1' }, { id: 71, label: 'Folder 2' }], formats: ['pdf', 'epub'] },
    { id: 8, name: 'Audio', maxBytes: 5 * 1024 * 1024, paths: [{ id: 80, label: 'Folder 1' }], formats: ['pdf', 'epub', 'cbz', 'cbr', 'cb7', 'mobi', 'azw3', 'azw', 'fb2', 'm4b', 'm4a', 'mp3', 'opus'] },
  ])
  fake.permissions = { canUpload: false }
  assert.equal((await fetch(host)).status, 403)
  fake.permissions = { admin: true, demoUser: true }
  assert.equal((await fetch(host)).status, 403)
  fake.permissions = { admin: true }
  fake.limitMb = 4096
  const capped = await (await fetch(host)).json()
  assert.ok(capped.every(({ maxBytes }) => maxBytes === 1024 * 1024 * 1024 - 64 * 1024))
})

test('streams a unicode file once, renews upstream auth and resends the full body', async (t) => {
  const { fake, upload, staged } = await setup(t, { stale: true })
  fake.expired = true
  const name = "O'Brien (100%) Ünïcødé 書 — Part 1.epub"
  const content = Buffer.from('epub-bytes-'.repeat(1000))
  const result = await upload(name, content)
  assert.equal(result.status, 200, result.text)
  assert.deepEqual(result.body, { uploaded: true, filename: name, scanRequired: true })
  assert.equal(fake.refreshes, 1)
  const [rejected, accepted] = fake.received
  assert.equal(rejected.rejected, true)
  assert.ok(rejected.bytes > content.length)
  assert.equal(accepted.url, '/api/v1/files/upload?libraryId=7&pathId=70')
  assert.equal(accepted.name, name)
  assert.match(accepted.fallback, /^[\x20-\x7e]+\.epub$/)
  assert.ok(accepted.content.equals(content))
  assert.equal(await staged(), 0)
})

test('preserves decomposed names as NFC and rejects unsafe names before staging', async (t) => {
  const { fake, upload } = await setup(t)
  const decomposed = 'Café.pdf'
  assert.equal((await upload(decomposed, Buffer.from('x'))).body.filename, 'Café.pdf')
  for (const name of ['../x.epub', 'a/b.epub', 'a\\b.epub', '.epub', '.hidden.epub', 'x.epub.', ' x.epub',
    'evil‮bupe.exe.epub', 'tab\t.epub', 'quote".epub', 'nul\u0000.epub', 'x'.repeat(240) + '.epub', 'x']) {
    const result = await upload(name, Buffer.from('x'))
    assert.equal(result.status, 400, name)
  }
  assert.equal((await upload('setup.exe', Buffer.from('x'))).status, 415)
  assert.equal((await upload('song.flac', Buffer.from('x'))).status, 415)
  assert.equal(fake.received.length, 1)
})

test('checks visible library, folder and allowed formats fresh on every upload', async (t) => {
  const { fake, upload } = await setup(t)
  assert.equal((await upload('a.epub', Buffer.from('x'), { libraryId: '9' })).status, 404)
  assert.equal((await upload('a.epub', Buffer.from('x'), { pathId: '80' })).status, 404)
  assert.equal((await upload('a.mp3', Buffer.from('x'))).status, 415)
  const watched = await upload('a.mp3', Buffer.from('x'), { libraryId: '8', pathId: '80' })
  assert.deepEqual(watched.body, { uploaded: true, filename: 'a.mp3', scanRequired: false })
  fake.permissions = { canUpload: false }
  assert.equal((await upload('b.epub', Buffer.from('x'))).status, 403)
  fake.permissions = { canUpload: true, demoUser: true }
  assert.equal((await upload('b.epub', Buffer.from('x'))).status, 403)
  assert.equal(fake.received.length, 1)
})

test('requires an exact octet-stream length within the Grimmory limit', async (t) => {
  const { fake, upload, staged } = await setup(t)
  assert.equal((await upload('a.epub', Buffer.from('x'), { headers: { 'Content-Type': 'multipart/form-data' } })).status, 415)
  assert.equal((await upload('a.epub', Buffer.alloc(0))).status, 400)
  fake.limitMb = 1
  const oversized = await upload('a.epub', Buffer.from('x'), {
    headers: { 'Content-Length': 1024 * 1024 + 1 }, stall: true,
  })
  assert.equal(oversized.status, 413)
  fake.limitMb = 4096
  assert.equal((await upload('a.epub', Buffer.alloc(1024))).status, 200)
  assert.equal(fake.received.length, 1)
  assert.equal(await staged(), 0)
})

test('rejects chunked bodies and bodies longer than declared', async (t) => {
  const { service, client, staged } = await setup(t)
  const query = new URLSearchParams({ libraryId: '7', pathId: '70', filename: 'a.epub' })
  const chunked = Object.assign(Readable.from([Buffer.from('x')]), {
    headers: { 'content-type': 'application/octet-stream', 'transfer-encoding': 'chunked' },
  })
  await assert.rejects(service.put(client, chunked, query), { status: 411 })
  const longer = Object.assign(Readable.from([Buffer.from('abc'), Buffer.from('def')]), {
    headers: { 'content-type': 'application/octet-stream', 'content-length': '4' },
  })
  await assert.rejects(service.put(client, longer, query), { status: 413 })
  const shorter = Object.assign(Readable.from([Buffer.from('ab')]), {
    headers: { 'content-type': 'application/octet-stream', 'content-length': '4' },
  })
  await assert.rejects(service.put(client, shorter, query), { status: 400 })
  assert.equal(await staged(), 0)
})

test('removes staged bytes after aborted and stalled uploads without contacting Grimmory', { timeout: 10000 }, async (t) => {
  const { fake, upload, staged, finished } = await setup(t)
  // A socket reset can arrive before the server frees the account's upload slot.
  const aborted = once(finished, 'request')
  assert.deepEqual(await upload('a.epub', Buffer.alloc(200000), { partial: 1000 }), { reset: true })
  await aborted
  assert.equal(await staged(), 0)
  const cleaned = once(finished, 'request')
  const stalled = await upload('b.epub', Buffer.alloc(10), { stall: true })
  assert.ok(stalled.reset || stalled.status === 408)
  await cleaned
  assert.equal(await staged(), 0)
  assert.equal(fake.received.length, 0)
  assert.equal((await upload('c.epub', Buffer.from('ok'))).status, 200)
})

test('maps duplicate and upstream failures to stable responses without leaking paths', async (t) => {
  const { fake, upload, staged } = await setup(t)
  const cases = [
    [[409, { status: 409, message: 'File already exists' }], 409, 'duplicate'],
    [[400, { status: 400, message: "File format 'EPUB' is not allowed in library 'Books'" }], 415, 'format_not_allowed'],
    [[400, { status: 400, message: 'File size exceeds the limit: 5 MB' }], 413, 'too_large'],
    [[400, { status: 400, message: 'Invalid library path' }], 404, 'missing_destination'],
    [[400, { status: 400, message: 'Something at ' + secret }], 422, 'rejected'],
    [[413, { status: 413, message: 'Maximum upload size exceeded' }], 413, 'too_large'],
    [[403, { status: 403, message: 'You are not authorized to access this library.' }], 403, 'forbidden'],
    [[500, { status: 500, message: 'Error reading files from path: ' + secret + '/x.epub' }], 502, 'upstream_failed'],
  ]
  for (const [reply, status, code] of cases) {
    fake.reply = reply
    const result = await upload('a.epub', Buffer.from('x'))
    assert.equal(result.status, status, reply[1].message)
    assert.equal(result.body.code, code)
    assert.ok(!result.text.includes('/srv'), result.text)
  }
  assert.equal(await staged(), 0)
})

test('caps simultaneous uploads globally and to one per account', async (t) => {
  let release
  const users = new Map()
  const context = await setup(t, {
    service: { concurrency: 1 },
    clientFor: (req) => users.get(req.headers['x-user']),
  })
  const { fake, upload, client, staged } = context
  users.set('a', client)
  users.set('b', {
    ...client,
    user: 4,
    get: async (path) => (path === 'users/me' ? { ...(await client.get(path)), id: 4 } : client.get(path)),
  })
  fake.hold = new Promise((resolve) => (release = resolve))
  const first = upload('one.epub', Buffer.from('1'), { user: { 'x-user': 'a' } })
  while (fake.received.length < 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal((await upload('two.epub', Buffer.from('2'), { user: { 'x-user': 'a' } })).status, 429)
  assert.equal((await upload('two.epub', Buffer.from('2'), { user: { 'x-user': 'b' } })).status, 429)
  assert.equal(await staged(), 1)
  release()
  assert.equal((await first).status, 200)
  assert.equal(await staged(), 0)
  fake.hold = null
  assert.equal((await upload('three.epub', Buffer.from('3'), { user: { 'x-user': 'b' } })).status, 200)
  assert.equal(fake.received.length, 2)
})

test('reports a timeout when Grimmory does not answer', async (t) => {
  const { fake, upload, staged } = await setup(t, { service: { timeoutMs: 200 } })
  let release
  fake.hold = new Promise((resolve) => (release = resolve))
  t.after(() => release())
  const result = await upload('slow.epub', Buffer.from('x'))
  assert.equal(result.status, 504)
  assert.equal(await staged(), 0)
})

test('prepares storage lazily and retries once a missing volume becomes writable', async (t) => {
  const users = new Map()
  const { fake, upload, client, host, staged, volume } = await setup(t, {
    unmounted: true,
    clientFor: (req) => users.get(req.headers['x-user']),
  })
  users.set('a', client)
  users.set('b', {
    ...client,
    user: 4,
    get: async (path) => (path === 'users/me' ? { ...(await client.get(path)), id: 4 } : client.get(path)),
  })
  assert.equal((await fetch(host)).status, 200)
  const failed = await upload('a.epub', Buffer.from('x'), { user: { 'x-user': 'a' } })
  assert.equal(failed.status, 503)
  assert.equal(failed.body.code, 'storage_unavailable')
  assert.equal(fake.received.length, 0)

  await rm(volume)
  await mkdir(join(volume, 'enve-uploads', 'upload-stale'), { recursive: true })
  await writeFile(join(volume, 'enve-uploads', 'upload-stale', 'file'), 'old')
  let release
  fake.hold = new Promise((resolve) => (release = resolve))
  const results = Promise.all([
    upload('a.epub', Buffer.from('first'), { user: { 'x-user': 'a' } }),
    upload('b.epub', Buffer.from('second'), { user: { 'x-user': 'b' } }),
  ])
  while (fake.received.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual((await readdir(join(volume, 'enve-uploads'))).filter((name) => name === 'upload-stale'), [])
  assert.equal(await staged(), 2)
  release()
  assert.deepEqual((await results).map(({ status }) => status), [200, 200])
  assert.deepEqual(fake.received.map(({ content }) => content.toString()).sort(), ['first', 'second'])
  assert.equal(await staged(), 0)
})
