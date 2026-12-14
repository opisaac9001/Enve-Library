import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { bookDelivery } from '../lib/book-delivery.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const file = (id, bookType, fileSizeKb, extra = {}) => ({ id, bookType, fileSizeKb, fileName: 'f.' + bookType.toLowerCase(), ...extra })

function setup({ admin = false, canEmailBook = true, demoUser = false } = {}) {
  const state = {
    me: { id: 2, permissions: { admin, canEmailBook, demoUser } },
    providers: [
      { id: 10, userId: 1, name: 'House relay', host: '192.168.1.5', port: 587, username: 'owner@example.test', fromAddress: 'library@example.test', auth: true, startTls: true, shared: true, defaultProvider: false },
      { id: 11, userId: 2, name: 'Personal', host: 'smtp.example.test', port: 465, username: 'reader@example.test', fromAddress: '', auth: true, startTls: false, shared: false, defaultProvider: true },
      { id: 12, userId: 1, name: 'Admin private', host: 'mail.example.test', port: 25, username: '', fromAddress: 'admin@example.test', auth: false, startTls: false, shared: false, defaultProvider: false },
    ],
    recipients: [
      { id: 20, userId: 2, name: 'Kindle', email: 'reader@kindle.example', defaultRecipient: true },
      { id: 21, userId: 2, name: 'Tablet', email: 'tablet@example.test', defaultRecipient: false },
    ],
    books: {
      5: { id: 5, libraryId: 1, metadata: { title: 'Visible' }, primaryFile: file(50, 'EPUB', 900), alternativeFormats: [file(51, 'PDF', 40_000), file(52, 'AUDIOBOOK', 100, { folderBased: true }), file(53, 'MOBI', null)] },
    },
    calls: [],
    postStatus: null,
  }
  let clock = 1_000_000_000
  const client = {
    user: 2,
    async get(path) {
      state.calls.push(['GET', path])
      if (path === 'users/me') return structuredClone(state.me)
      if (path === 'email/providers') {
        const me = state.me
        return structuredClone(state.providers.filter((p) => p.userId === me.id || (!me.permissions.admin && p.shared && p.userId === 1)))
      }
      if (path === 'email/recipients') return structuredClone(state.recipients.filter((r) => r.userId === state.me.id))
      const book = state.books[Number(path.split('/')[1])]
      if (!book) throw new HTTPError(404, 'Grimmory declined the request')
      return structuredClone(book)
    },
    async post(path, body) {
      state.calls.push(['POST', path, structuredClone(body)])
      if (path === 'email/book') {
        if (state.postStatus) throw new HTTPError(state.postStatus, 'Grimmory declined the request')
        return undefined
      }
      if (path === 'email/providers') {
        const saved = { ...body, id: 30, userId: state.me.id, defaultProvider: false }
        delete saved.password
        return saved
      }
      if (path === 'email/recipients') return { id: 31, userId: state.me.id, name: body.name, email: body.email, defaultRecipient: body.defaultRecipient }
      assert.fail(path)
    },
    async put(path, body) {
      state.calls.push(['PUT', path, structuredClone(body)])
      const id = Number(path.split('/').pop())
      if (path.startsWith('email/providers/')) {
        const saved = { ...state.providers.find((p) => p.id === id), ...body }
        delete saved.password
        return saved
      }
      const recipient = state.recipients.find((r) => r.id === id)
      return { ...recipient, ...body }
    },
    async request(path, range, signal, method) {
      state.calls.push([method, path])
      return new Response(null, { status: 204 })
    },
  }
  const catalog = {
    async detail(c, id) {
      const book = await c.get('books/' + id)
      return { id, files: [book.primaryFile, ...book.alternativeFormats].map(({ id }) => ({ id })) }
    },
  }
  const deliver = bookDelivery(new DatabaseSync(':memory:'), catalog, () => clock)
  return { state, client, deliver, advance: (ms) => { clock += ms } }
}

const rejects = (promise, status) => assert.rejects(promise, (error) => error instanceof HTTPError && error.status === status)
const sends = (state) => state.calls.filter(([method, path]) => method === 'POST' && path === 'email/book')
const request = { bookId: 5, bookFileId: 50, providerId: 10, recipientId: 20 }

test('directory hides connection details and personal providers from readers', async () => {
  const { deliver, client } = setup()
  const view = await deliver(client, 'GET', 'directory')
  assert.deepEqual(view.providers, [{ id: 10, name: 'House relay', shared: true, owned: false, isDefault: false }])
  assert.ok(!JSON.stringify(view).includes('192.168.1.5'))
  assert.ok(!JSON.stringify(view).includes('userId'))
  assert.deepEqual(view.recipients[0], { id: 20, name: 'Kindle', email: 'reader@kindle.example', isDefault: true })
  assert.equal(view.canManageProviders, false)
  assert.equal(view.limits.maxAttachmentKb, 18 * 1024)
})

test('admins see their own providers with real SMTP security mode', async () => {
  const { deliver, client, state } = setup({ admin: true })
  state.me.id = 1
  client.user = 1
  const view = await deliver(client, 'GET', 'directory')
  assert.deepEqual(view.providers.map(({ id }) => id), [10, 12])
  const relay = view.providers[0]
  assert.equal(relay.security, 'starttls')
  assert.equal(relay.host, '192.168.1.5')
  assert.equal(view.providers[1].security, 'none')
  assert.equal(view.providers[1].plaintextCredentials, false)
  assert.ok(!('password' in relay) && !('userId' in relay))
})

test('rejects accounts without delivery permission, demo users and mismatched sessions', async () => {
  const reader = setup({ canEmailBook: false })
  await rejects(reader.deliver(reader.client, 'GET', 'directory'), 403)
  const demo = setup({ demoUser: true })
  await rejects(demo.deliver(demo.client, 'GET', 'directory'), 403)
  const other = setup()
  other.client.user = 3
  await rejects(other.deliver(other.client, 'GET', 'directory'), 403)
  await rejects(other.deliver(other.client, 'POST', 'send', undefined, request), 403)
  assert.equal(sends(other.state).length, 0)
})

test('queues a visible book through a shared provider', async () => {
  const { deliver, client, state } = setup()
  const result = await deliver(client, 'POST', 'send', undefined, request)
  assert.deepEqual(result, { status: 'queued', bookId: 5, bookFileId: 50, recipient: { id: 20, name: 'Kindle' } })
  assert.deepEqual(sends(state), [['POST', 'email/book', request]])
})

test('refuses providers and recipients outside the account directory', async () => {
  const { deliver, client, state } = setup()
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, providerId: 11 }), 404)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, providerId: 12 }), 404)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, recipientId: 99 }), 404)
  assert.equal(sends(state).length, 0)
  assert.equal((await deliver(client, 'POST', 'send', undefined, request)).status, 'queued')
})

test('refuses invisible books, foreign files, unsupported formats and large files', async () => {
  const { deliver, client, state } = setup()
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookId: 6 }), 404)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: 99 }), 404)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: 52 }), 400)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: 53 }), 400)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: 51 }), 413)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: '50' }), 400)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookFileId: undefined }), 400)
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, note: 'x' }), 400)
  assert.equal(sends(state).length, 0)
})

test('paces repeats and hourly volume and releases definite failures', async () => {
  const { deliver, client, state, advance } = setup()
  await deliver(client, 'POST', 'send', undefined, request)
  await rejects(deliver(client, 'POST', 'send', undefined, request), 429)
  advance(11 * 60_000)
  await deliver(client, 'POST', 'send', undefined, request)

  state.postStatus = 404
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, recipientId: 21 }), 404)
  state.postStatus = null
  await deliver(client, 'POST', 'send', undefined, { ...request, recipientId: 21 })

  state.postStatus = 502
  advance(11 * 60_000)
  await rejects(deliver(client, 'POST', 'send', undefined, request), 502)
  state.postStatus = null
  await rejects(deliver(client, 'POST', 'send', undefined, request), 429)

  for (let index = 0; index < 6; index++) {
    advance(60_000)
    state.books[100 + index] = { ...state.books[5], id: 100 + index, primaryFile: file(200 + index, 'EPUB', 10), alternativeFormats: [] }
    await deliver(client, 'POST', 'send', undefined, { ...request, bookId: 100 + index, bookFileId: 200 + index })
  }
  state.books[120] = { ...state.books[5], id: 120, primaryFile: file(220, 'EPUB', 10), alternativeFormats: [] }
  await rejects(deliver(client, 'POST', 'send', undefined, { ...request, bookId: 120, bookFileId: 220 }), 429)
  advance(61 * 60_000)
  assert.equal((await deliver(client, 'POST', 'send', undefined, { ...request, bookId: 120, bookFileId: 220 })).status, 'queued')
})

test('concurrent duplicate sends forward once', async () => {
  const { deliver, client, state } = setup()
  const results = await Promise.allSettled([
    deliver(client, 'POST', 'send', undefined, request),
    deliver(client, 'POST', 'send', undefined, request),
  ])
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  assert.equal(sends(state).length, 1)
})

test('only admins manage providers and secrets stay write-only', async () => {
  const reader = setup()
  await rejects(reader.deliver(reader.client, 'POST', 'providers', undefined, { name: 'Mine', host: 'smtp.example.test', port: 587, username: 'me@example.test', password: 'pw' }), 403)

  const { deliver, client, state } = setup({ admin: true })
  state.me.id = 1
  client.user = 1
  const created = await deliver(client, 'POST', 'providers', undefined, {
    name: 'Relay', host: 'Mail.Example.Test', port: 587, username: 'me@example.test', password: 'secret-pass', shared: true,
  })
  const sent = state.calls.at(-1)[2]
  assert.deepEqual(sent, {
    name: 'Relay', host: 'mail.example.test', port: 587, startTls: true, auth: true, username: 'me@example.test', fromAddress: '', shared: true, password: 'secret-pass',
  })
  assert.ok(!JSON.stringify(created).includes('secret-pass'))
  assert.equal(created.security, 'starttls')

  const updated = await deliver(client, 'PATCH', 'providers', 10, { port: 2525 })
  const put = state.calls.at(-1)
  assert.equal(put[1], 'email/providers/10')
  assert.equal(put[2].shared, true)
  assert.ok(!('password' in put[2]))
  assert.equal(updated.port, 2525)
  await deliver(client, 'PATCH', 'providers', 10, { password: 'rotated' })
  assert.equal(state.calls.at(-1)[2].password, 'rotated')
  await rejects(deliver(client, 'PATCH', 'providers', 11, { port: 25 }), 404)
})

test('validates SMTP provider fields', async () => {
  const { deliver, client, state } = setup({ admin: true })
  state.me.id = 1
  client.user = 1
  const base = { name: 'Relay', host: 'smtp.example.test', port: 587, username: 'me@example.test', password: 'pw' }
  const create = (changes) => deliver(client, 'POST', 'providers', undefined, { ...base, ...changes })
  for (const host of ['smtp://smtp.example.test', 'smtp.example.test:25', 'smtp example.test', 'user@smtp.example.test', 'smtp.example.test\r\n', '-bad.example', ''])
    await rejects(create({ host }), 400)
  for (const port of [0, 65536, '587', 1.5]) await rejects(create({ port }), 400)
  await rejects(create({ port: 465, startTls: true }), 400)
  await rejects(create({ password: undefined }), 400)
  await rejects(create({ username: '', fromAddress: '' }), 400)
  await rejects(create({ username: 'relayuser' }), 400)
  await rejects(create({ fromAddress: 'a@b.test\r\nBcc: x@y.test' }), 400)
  await rejects(create({ name: 'House relay' }), 409)
  await rejects(create({ userId: 9 }), 400)
  await rejects(deliver(client, 'PATCH', 'providers', 10, { password: '' }), 400)
  assert.equal(state.calls.filter(([method]) => method !== 'GET').length, 0)

  await create({ host: '10.0.0.4', port: 25, auth: false, username: '', password: undefined, fromAddress: 'library@example.test', startTls: false })
  assert.equal(state.calls.at(-1)[2].password, '')
  await create({ name: 'Implicit', host: 'fd00::25', port: 465, startTls: false })
  await create({ name: 'Single', host: 'mailrelay' })
  assert.equal(state.calls.at(-1)[2].host, 'mailrelay')
})

test('manages recipients without forwarding unsafe default changes', async () => {
  const { deliver, client, state } = setup()
  const added = await deliver(client, 'POST', 'recipients', undefined, { name: 'Phone', email: 'phone@example.test' })
  assert.equal(state.calls.at(-1)[2].defaultRecipient, false)
  assert.equal(added.isDefault, false)
  await rejects(deliver(client, 'POST', 'recipients', undefined, { name: 'Dup', email: 'Reader@Kindle.example' }), 409)
  await rejects(deliver(client, 'POST', 'recipients', undefined, { name: 'Bad', email: 'x@y.test\nBcc: z@w.test' }), 400)

  await deliver(client, 'PATCH', 'recipients', 21, { name: 'Tablet 2' })
  assert.deepEqual(state.calls.at(-1)[2], { name: 'Tablet 2', email: 'tablet@example.test', defaultRecipient: false })
  await deliver(client, 'PATCH', 'recipients', 20, { email: 'new@kindle.example' })
  assert.equal(state.calls.at(-1)[2].defaultRecipient, true)
  await rejects(deliver(client, 'PATCH', 'recipients', 20, { isDefault: false }), 400)

  const before = state.calls.length
  await rejects(deliver(client, 'DELETE', 'recipients', 20), 409)
  assert.ok(!state.calls.slice(before).some(([method]) => method === 'DELETE'))
  await deliver(client, 'DELETE', 'recipients', 21)
  assert.deepEqual(state.calls.at(-1), ['DELETE', 'email/recipients/21'])
  await rejects(deliver(client, 'DELETE', 'recipients', 99), 404)
})

test('makes the first recipient the default for a new account', async () => {
  const { deliver, client, state } = setup()
  state.recipients = []
  await deliver(client, 'POST', 'recipients', undefined, { name: 'Kindle', email: 'reader@kindle.example' })
  assert.equal(state.calls.at(-1)[2].defaultRecipient, true)
})

test('rejects unknown groups and methods', async () => {
  const { deliver, client } = setup({ admin: true })
  await rejects(deliver(client, 'GET', 'send'), 405)
  await rejects(deliver(client, 'DELETE', 'providers', 10), 405)
  await rejects(deliver(client, 'GET', 'settings'), 404)
  await rejects(deliver(client, 'PATCH', 'recipients', 'abc', {}), 400)
})
