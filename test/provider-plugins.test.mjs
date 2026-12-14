import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { providerPlugins } from '../lib/provider-plugins.mjs'
import { HTTPError } from '../vendor/club/http.mjs'

const origin = 'http://plugins.lan:8080'
const secret = 'test-sealing-secret-0123456789abcdef'
const token = 'Bearer plugin-token-do-not-leak'
const json = (value, init = {}) => new Response(JSON.stringify(value), {
  status: init.status ?? 200, headers: { 'content-type': 'application/json', ...init.headers },
})
const info = (overrides = {}) => ({ key: 'shelfwise', name: 'Shelfwise', version: '1.0.0', capabilities: ['search', 'book'], ...overrides })
const rejects = (promise, status, message) => assert.rejects(promise, (error) =>
  error instanceof HTTPError && error.status === status && (!message || message.test(error.message)))

function setup({ permissions = { admin: true }, options = {} } = {}) {
  const db = new DatabaseSync(':memory:')
  const calls = []
  const routes = {
    '/meta/provider/info': () => json(info()),
    '/meta/search': () => json({ matches: [{ id: 'sw-1', title: 'The Long Road' }] }),
    '/meta/book/sw-1': () => json({ book: { id: 'sw-1', title: 'The Long Road', pageCount: 320 } }),
  }
  async function fetcher(href, init) {
    const url = new URL(href)
    calls.push({ url, init })
    const route = url.origin === origin && routes[url.pathname]
    if (!route) return new Response('missing', { status: 404 })
    return route(url, init)
  }
  const account = { id: 7, permissions: { admin: false, canEditMetadata: false, demoUser: false, ...permissions } }
  const client = { user: 7, token: 'library-session-token', async get(path) {
    assert.equal(path, 'users/me')
    return structuredClone(account)
  } }
  const plugins = providerPlugins(db, { origins: `${origin}, https://other.example`, secret, fetcher, ...options })
  return { db, calls, routes, account, client, plugins }
}

async function registered(context, body = {}) {
  return context.plugins.manage(context.client, 'POST', undefined, undefined, { baseUrl: origin + '/meta', enabled: true, ...body })
}

test('registers from the manifest and serves normalized search and lookup results', async () => {
  const context = setup()
  const plugin = await registered(context)
  assert.deepEqual(
    { key: plugin.key, name: plugin.name, version: plugin.version, capabilities: plugin.capabilities, baseUrl: plugin.baseUrl },
    { key: 'shelfwise', name: 'Shelfwise', version: '1.0.0', capabilities: ['search', 'book'], baseUrl: origin + '/meta/' },
  )
  assert.equal(plugin.status, 'ok')
  assert.equal(plugin.revision, 1)
  assert.equal(plugin.hasAuthorization, false)

  context.routes['/meta/search'] = (url) => {
    assert.equal(url.searchParams.get('query'), 'long road')
    assert.equal(url.searchParams.get('author'), 'Ada Byron')
    assert.equal(url.searchParams.get('isbn'), '9780306406157')
    assert.equal(url.searchParams.get('limit'), '2')
    return json({ matches: [
      {
        id: 'sw-1', title: ' The\u0000 Long‮ Road ', subtitle: 7, authors: ['Ada Byron', 'Ada Byron', '', 4],
        description: '<p>First line</p>\r\n\r\n\r\n<script>alert(1)</script>Second', isbn13: '978-0-306-40615-7',
        isbn10: '0306406152', publishedDate: '2021-02-30', language: 'en-GB', pageCount: 320.5, seriesNumber: 1.5,
        cover: 'http://evil.example/logo.png', url: 'javascript:alert(1)', categories: ['Fiction'], __proto__: { admin: true },
      },
      { id: '../etc', title: 'Traversal' },
      { id: 'sw-3', title: '   ' },
      { id: 'sw-4', title: 'Second', publishedDate: '1999-12' },
      { id: 'sw-5', title: 'Over limit' },
    ] })
  }
  const result = await context.plugins.search(context.client, 'shelfwise', {
    query: 'long road', author: 'Ada Byron', isbn: '978-0306406157', limit: 2,
  })
  assert.deepEqual(result.provider, { key: 'shelfwise', name: 'Shelfwise', version: '1.0.0', capabilities: ['search', 'book'] })
  assert.deepEqual(result.matches, [
    {
      id: 'sw-1', title: 'The Long Road', authors: ['Ada Byron'], description: 'First line\n\nSecond',
      language: 'en-GB', isbn13: '9780306406157', isbn10: '0306406152', seriesNumber: 1.5, categories: ['Fiction'],
    },
    { id: 'sw-4', title: 'Second', publishedDate: '1999-12' },
  ])

  const lookup = await context.plugins.lookup(context.client, 'shelfwise', 'sw-1')
  assert.deepEqual(lookup.book, { id: 'sw-1', title: 'The Long Road', pageCount: 320 })
  for (const { init } of context.calls) {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.method, 'GET')
    assert.equal(init.headers.authorization, undefined)
    assert.ok(!JSON.stringify(init.headers).includes('library-session-token'))
  }
})

test('validates the operator allowlist and plugin addresses', async () => {
  const db = new DatabaseSync(':memory:')
  for (const origins of ['ftp://plugins.lan', 'http://plugins.lan/path', 'http://user:pw@plugins.lan', 'http://plugins.lan/?a=1', 'not a url'])
    assert.throws(() => providerPlugins(db, { origins }), (error) => error.status === 500)
  assert.throws(() => providerPlugins(db, { origins: origin, secret: 'short' }), (error) => error.status === 500)

  const context = setup()
  for (const baseUrl of [
    'http://elsewhere.lan:8080/meta', 'http://plugins.lan:8081/meta', 'https://plugins.lan:8080/meta', 'file:///etc/passwd',
    'http://user:pw@plugins.lan:8080/meta', origin + '/meta?x=1', origin + '/meta#frag', origin + '/a/../meta',
    origin + '/a/%2e%2e/meta', origin + '/a\\meta', origin + '/a/.\n./meta', origin + '//meta', 42, 'x'.repeat(3000),
  ]) await rejects(registered(context, { baseUrl }), 400)
  assert.equal(context.calls.length, 0)

  await rejects(registered(context, { extra: true }), 400)
  await rejects(registered(context, { enabled: 'yes' }), 400)
  context.routes['/provider/info'] = () => json(info({ key: 'rooted' }))
  const rooted = await registered(context, { baseUrl: origin })
  assert.equal(rooted.baseUrl, origin + '/')
})

test('rejects malformed, oversized and unreachable providers without leaking upstream bodies', async () => {
  const context = setup({ options: { timeout: 30 } })
  const cases = [
    [() => json({ ...info(), key: 'Bad Key' }), 502, /manifest/],
    [() => json(info({ capabilities: ['book'] })), 502, /manifest/],
    [() => json(info({ version: '' })), 502, /manifest/],
    [() => new Response('{"key":', { headers: { 'content-type': 'application/json' } }), 502, /invalid response/],
    [() => new Response(JSON.stringify(info()), { headers: { 'content-type': 'text/html' } }), 502, /invalid response/],
    [() => new Response('stack trace with internal-secret', { status: 500 }), 502, /^Provider responded with status 500$/],
    [() => json({ pad: 'x'.repeat(20000) }), 502, /too large/],
    [() => new Response(JSON.stringify({ pad: 'x'.repeat(20000) }), { headers: { 'content-type': 'application/json', 'content-length': '5' } }), 502, /too large/],
    [() => Promise.reject(new TypeError('fetch failed: getaddrinfo ENOTFOUND internal-host')), 504, /^Provider is unreachable$/],
    [(url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))), 504, /timed out/],
  ]
  for (const [route, status, message] of cases) {
    context.routes['/meta/provider/info'] = route
    await rejects(registered(context), status, message)
  }
  assert.equal((await context.plugins.manage(context.client, 'GET')).plugins.length, 0)

  context.routes['/meta/provider/info'] = () => json(info())
  await registered(context)
  context.routes['/meta/search'] = () => json({ results: [] })
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 502, /invalid response/)
  context.routes['/meta/search'] = () => json({ matches: Array.from({ length: 40000 }, (_, i) => ({ id: 'id' + i, title: 'T' })) })
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 502, /too large/)
  context.routes['/meta/book/sw-2'] = () => json({ book: { id: 'sw-other', title: 'Swapped' } })
  await rejects(context.plugins.lookup(context.client, 'shelfwise', 'sw-2'), 502)
  await rejects(context.plugins.lookup(context.client, 'shelfwise', 'missing'), 404)
  for (const id of ['../admin', '..', 'a/b', 'a%2fb', '', 'x'.repeat(200), 5])
    await rejects(context.plugins.lookup(context.client, 'shelfwise', id), 400)
  for (const input of [{}, { query: '   ' }, { isbn: '123' }, { query: 'x', limit: 0 }, { query: 'x', limit: 26 }, { query: 'x', extra: 1 }])
    await rejects(context.plugins.search(context.client, 'shelfwise', input), 400)
})

test('never follows redirects', async () => {
  const context = setup()
  context.routes['/meta/provider/info'] = () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })
  await rejects(registered(context), 502, /redirect/)
  context.routes['/meta/provider/info'] = () => json(info())
  await registered(context)
  context.routes['/meta/search'] = () => new Response(null, { status: 307, headers: { location: 'https://other.example/steal' } })
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 502, /redirect/)
  assert.ok(context.calls.every(({ url, init }) => url.origin === origin && init.redirect === 'manual'))
})

test('seals the authorization header and only sends it to the pinned origin', async () => {
  const context = setup()
  const headers = []
  context.routes['/meta/provider/info'] = (url, init) => {
    headers.push(init.headers.authorization)
    return json(info())
  }
  context.routes['/meta/search'] = (url, init) => {
    headers.push(init.headers.authorization)
    return json({ matches: [] })
  }
  const plugin = await registered(context, { authorization: token })
  assert.equal(plugin.hasAuthorization, true)
  assert.equal(plugin.authorizationUsable, true)
  const stored = context.db.prepare('SELECT authorization FROM provider_plugins').get().authorization
  assert.match(stored, /^v1\./)
  assert.ok(!stored.includes('plugin-token'))
  const listing = await context.plugins.manage(context.client, 'GET')
  assert.ok(!JSON.stringify(listing).includes('plugin-token') && !JSON.stringify(listing).includes(stored))
  assert.equal(listing.canStoreAuthorization, true)
  await context.plugins.search(context.client, 'shelfwise', { query: 'x' })
  assert.deepEqual(headers, [token, token])

  for (const authorization of ['a\r\nX-Injected: 1', '', ' padded ', 'é'])
    await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, authorization }), 400)

  context.routes['/provider/info'] = () => json(info())
  const moved = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, baseUrl: origin })
  assert.equal(moved.hasAuthorization, true)
  const unpinned = setup()
  await registered(unpinned, { authorization: token })
  const otherOrigin = 'https://other.example'
  await rejects(unpinned.plugins.manage(unpinned.client, 'PATCH', 'shelfwise', undefined, { revision: 1, baseUrl: otherOrigin }), 404)
  const relocated = unpinned.calls.filter(({ url }) => url.origin === otherOrigin)
  assert.equal(relocated.length, 1)
  assert.equal(relocated[0].init.headers.authorization, undefined)

  const cleared = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: moved.revision, authorization: null })
  assert.equal(cleared.hasAuthorization, false)
  assert.equal(context.db.prepare('SELECT authorization FROM provider_plugins').get().authorization, null)

  const unsealed = setup({ options: { secret: undefined } })
  await rejects(registered(unsealed, { authorization: token }), 400, /ENVE_PLUGIN_SECRET/)
  assert.equal(unsealed.calls.length, 0)
  assert.equal((await unsealed.plugins.manage(unsealed.client, 'GET')).canStoreAuthorization, false)

  const rotated = setup()
  await registered(rotated, { authorization: token })
  const restarted = providerPlugins(rotated.db, { origins: origin, secret: 'a-different-sealing-secret-0123456789', fetcher: () => assert.fail('must not send') })
  const view = await restarted.manage(rotated.client, 'GET', 'shelfwise')
  assert.equal(view.authorizationUsable, false)
  await rejects(restarted.search(rotated.client, 'shelfwise', { query: 'x' }), 503, /enter it again/)
})

test('enforces admin and metadata editor permissions', async () => {
  const reader = setup({ permissions: {} })
  await rejects(reader.plugins.manage(reader.client, 'GET'), 403)
  await rejects(reader.plugins.list(reader.client), 403)
  await rejects(reader.plugins.search(reader.client, 'shelfwise', { query: 'x' }), 403)
  await rejects(reader.plugins.lookup(reader.client, 'shelfwise', 'sw-1'), 403)

  const demo = setup({ permissions: { admin: true, demoUser: true } })
  await rejects(demo.plugins.manage(demo.client, 'GET'), 403)
  await rejects(demo.plugins.list(demo.client), 403)

  const context = setup()
  await registered(context)
  context.account.permissions = { canEditMetadata: true }
  await rejects(context.plugins.manage(context.client, 'GET'), 403)
  await rejects(context.plugins.manage(context.client, 'POST', 'shelfwise', 'test'), 403)
  assert.deepEqual(await context.plugins.list(context.client), [
    { key: 'shelfwise', name: 'Shelfwise', version: '1.0.0', capabilities: ['search', 'book'] },
  ])
  assert.equal((await context.plugins.search(context.client, 'shelfwise', { query: 'x' })).matches.length, 1)
  context.client.user = 8
  await rejects(context.plugins.list(context.client), 401)
})

test('detects manifest changes on explicit checks', async () => {
  const context = setup()
  await registered(context)
  context.routes['/meta/provider/info'] = () => json(info({ version: '1.1.0', capabilities: ['search'] }))
  const updated = await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  assert.equal(updated.ok, true)
  assert.deepEqual(updated.changes, ['version', 'capabilities'])
  assert.equal(updated.plugin.revision, 2)
  await rejects(context.plugins.lookup(context.client, 'shelfwise', 'sw-1'), 404, /book lookups/)

  context.routes['/meta/provider/info'] = () => json(info({ key: 'impostor' }))
  const mismatch = await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.plugin.status, 'mismatch')
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 404)
  assert.deepEqual(await context.plugins.list(context.client), [])

  context.routes['/meta/provider/info'] = () => Promise.reject(new TypeError('fetch failed'))
  const down = await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  assert.deepEqual([down.ok, down.error, down.plugin.status], [false, 'Provider is unreachable', 'unreachable'])
  assert.match(down.plugin.checkedAt, /^\d{4}-/)

  context.routes['/meta/provider/info'] = () => json(info({ version: '1.1.0', capabilities: ['search'] }))
  const restored = await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  assert.deepEqual([restored.ok, restored.changes, restored.plugin.status], [true, [], 'ok'])

  context.routes['/v2/provider/info'] = () => json(info({ key: 'impostor' }))
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 2, baseUrl: origin + '/v2' }), 409, /different provider/)
  assert.equal((await context.plugins.manage(context.client, 'GET', 'shelfwise')).baseUrl, origin + '/meta/')
})

test('requires current revisions and unique keys', async () => {
  const context = setup()
  await registered(context)
  await rejects(registered(context), 409, /already registered/)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { enabled: false }), 409)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 5, enabled: false }), 409)
  const next = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, enabled: false })
  assert.equal(next.revision, 2)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, enabled: true }), 409)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 2, key: 'other' }), 400)
  await rejects(context.plugins.manage(context.client, 'PUT', 'shelfwise'), 405)
  await rejects(context.plugins.manage(context.client, 'GET', 'shelfwise', 'other'), 404)
  await rejects(context.plugins.manage(context.client, 'GET', '../x'), 404)
  await rejects(context.plugins.manage(context.client, 'GET', 'unknown'), 404)
})

test('disabling, removing or unlisting an origin stops future searches', async () => {
  const context = setup()
  const plugin = await registered(context)
  const disabled = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: plugin.revision, enabled: false })
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 404)
  assert.deepEqual(await context.plugins.list(context.client), [])
  await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: disabled.revision, enabled: true })

  const restricted = providerPlugins(context.db, { origins: 'https://other.example', secret, fetcher: () => assert.fail('must not send') })
  assert.deepEqual(await restricted.list(context.client), [])
  await rejects(restricted.search(context.client, 'shelfwise', { query: 'x' }), 404)
  assert.equal((await restricted.manage(context.client, 'GET', 'shelfwise')).originAllowed, false)
  assert.equal((await restricted.manage(context.client, 'POST', 'shelfwise', 'test')).plugin.status, 'invalid')

  await rejects(context.plugins.manage(context.client, 'DELETE', 'shelfwise', undefined, { revision: 99 }), 409)
  assert.deepEqual(await context.plugins.manage(context.client, 'DELETE', 'shelfwise'), { deleted: 'shelfwise' })
  assert.equal(context.db.prepare('SELECT count(*) count FROM provider_plugins').get().count, 0)
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'x' }), 404)
  await rejects(context.plugins.manage(context.client, 'DELETE', 'shelfwise'), 404)
})

test('bounds concurrent provider requests', async () => {
  const context = setup()
  await registered(context)
  const pending = []
  context.routes['/meta/search'] = () => new Promise((resolve) => pending.push(resolve))
  const first = context.plugins.search(context.client, 'shelfwise', { query: 'a' })
  const second = context.plugins.search(context.client, 'shelfwise', { query: 'b' })
  await new Promise((resolve) => setImmediate(resolve))
  await rejects(context.plugins.search(context.client, 'shelfwise', { query: 'c' }), 429)
  for (const resolve of pending) resolve(json({ matches: [] }))
  assert.equal((await first).matches.length + (await second).matches.length, 0)
  context.routes['/meta/search'] = () => json({ matches: [] })
  assert.deepEqual((await context.plugins.search(context.client, 'shelfwise', { query: 'd' })).matches, [])
})

test('accepts capability arrays and the documented capabilities object', async () => {
  const shapes = [
    [{ search: true, lookup: true }, ['search', 'book']],
    [{ search: true, lookup: false }, ['search']],
    [{ lookup: 'yes' }, ['search']],
    [['book', 'search', 'other'], ['search', 'book']],
  ]
  for (const [capabilities, expected] of shapes) {
    const context = setup()
    context.routes['/meta/provider/info'] = () => json(info({ capabilities }))
    assert.deepEqual((await registered(context)).capabilities, expected)
  }
  for (const capabilities of [{ search: false, lookup: true }, ['book'], null, 'search']) {
    const context = setup()
    context.routes['/meta/provider/info'] = () => json(info({ capabilities }))
    await rejects(registered(context), 502, /manifest/)
  }
})

test('bounds bibliographic fields to Enve edit limits and accepts direct book payloads', async () => {
  const context = setup()
  await registered(context)
  const long = (length) => 'x'.repeat(length)
  context.routes['/meta/book/sw-1'] = () => json({
    id: 'sw-1', title: long(400), subtitle: long(301), publisher: long(250), seriesName: long(250),
    authors: ['Ada Byron', 'ada byron', long(121), 'Grace Hopper'],
    categories: ['Fiction', 'FICTION', long(121), 'History'],
    tags: ['cozy', 'Cozy', 'a, b', long(101), ...Array.from({ length: 30 }, (_, i) => 'tag' + i)],
  })
  const { book } = await context.plugins.lookup(context.client, 'shelfwise', 'sw-1')
  assert.equal(book.title.length, 300)
  assert.equal(book.subtitle.length, 300)
  assert.equal(book.publisher.length, 240)
  assert.equal(book.seriesName.length, 240)
  assert.deepEqual(book.authors, ['Ada Byron', 'Grace Hopper'])
  assert.deepEqual(book.categories, ['Fiction', 'History'])
  assert.equal(book.tags.length, 20)
  assert.deepEqual(book.tags.slice(0, 2), ['cozy', 'tag0'])
  assert.ok(book.tags.every((tag) => tag.length <= 100 && !tag.includes(',')))

  context.routes['/meta/book/sw-1'] = () => json({ book: { id: 'sw-1', title: 'Wrapped' } })
  assert.equal((await context.plugins.lookup(context.client, 'shelfwise', 'sw-1')).book.title, 'Wrapped')
  context.routes['/meta/book/sw-1'] = () => json({ book: null, id: 'sw-1', title: 'Ambiguous' })
  await rejects(context.plugins.lookup(context.client, 'shelfwise', 'sw-1'), 502)
})

test('cancels the body when the content type is rejected', async () => {
  const context = setup()
  let cancelled = false
  context.routes['/meta/provider/info'] = () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new TextEncoder().encode('<html>')) },
    cancel() { cancelled = true },
  }), { headers: { 'content-type': 'text/html' } })
  await rejects(registered(context), 502, /invalid response/)
  assert.equal(cancelled, true)
})

function gate() {
  let open
  const opened = new Promise((resolve) => { open = resolve })
  return { opened, open }
}

test('a check never writes over an address change made while it was in flight', async () => {
  const context = setup()
  await registered(context)
  const held = gate()
  context.routes['/meta/provider/info'] = async () => {
    await held.opened
    return json(info({ key: 'impostor' }))
  }
  context.routes['/v2/provider/info'] = () => json(info({ version: '2.0.0' }))
  const checking = context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  await new Promise((resolve) => setImmediate(resolve))
  const moved = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, baseUrl: origin + '/v2' })
  held.open()
  await rejects(checking, 409, /changed during the check/)
  const after = await context.plugins.manage(context.client, 'GET', 'shelfwise')
  assert.deepEqual(after, moved)
  assert.deepEqual([after.baseUrl, after.version, after.status, after.revision], [origin + '/v2/', '2.0.0', 'ok', 2])
})

test('a check never writes onto a deleted and re-registered plugin', async () => {
  const context = setup()
  await registered(context)
  const held = gate()
  let calls = 0
  context.routes['/meta/provider/info'] = async () => {
    if (++calls === 1) await held.opened
    return json(info({ version: calls === 1 ? '9.9.9' : '1.0.0' }))
  }
  const checking = context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  await new Promise((resolve) => setImmediate(resolve))
  await context.plugins.manage(context.client, 'DELETE', 'shelfwise')
  const recreated = await registered(context, { enabled: false })
  assert.equal(recreated.revision, 1)
  held.open()
  await rejects(checking, 409)
  assert.deepEqual(await context.plugins.manage(context.client, 'GET', 'shelfwise'), recreated)
})

test('changing authorization clears a stale failure but never a mismatch', async () => {
  const context = setup()
  await registered(context, { authorization: token })
  context.routes['/meta/provider/info'] = () => new Response('denied', { status: 401 })
  const failed = await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')
  assert.equal(failed.plugin.status, 'invalid')

  const toggled = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, enabled: false })
  assert.deepEqual([toggled.status, toggled.checkedAt], ['invalid', failed.plugin.checkedAt])
  const same = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 2, authorization: token })
  assert.equal(same.status, 'invalid')
  const fresh = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 3, authorization: 'Bearer new' })
  assert.deepEqual([fresh.status, fresh.checkedAt, fresh.hasAuthorization], ['unchecked', null, true])

  context.routes['/meta/provider/info'] = () => json(info({ key: 'impostor' }))
  assert.equal((await context.plugins.manage(context.client, 'POST', 'shelfwise', 'test')).plugin.status, 'mismatch')
  const cleared = await context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 4, authorization: null })
  assert.deepEqual([cleared.status, cleared.hasAuthorization], ['mismatch', false])
})

const requestInfo = (overrides = {}) => info({ key: 'shelfreq', name: 'Shelf Requests', capabilities: { search: false, request: true }, ...overrides })
const requestMatches = (count = 2) => Array.from({ length: count }, (_, index) => ({
  id: 'r-' + index, title: 'Wanted ' + index, authors: ['Ada Byron'], isbn13: '9780306406157', url: 'http://evil.example/' + index,
}))

async function requestSetup({ permissions = { canAccessBookdrop: true }, manifest = requestInfo(), allowRequests = true, options } = {}) {
  const context = setup({ permissions: { admin: true }, options })
  context.posts = []
  context.routes['/req/provider/info'] = () => json(manifest)
  context.routes['/req/search'] = (url) => json({ matches: requestMatches(Number(url.searchParams.get('limit'))) })
  context.routes['/req/request'] = async (url, init) => {
    context.posts.push({ init, body: JSON.parse(init.body) })
    return json({ status: 'accepted', reference: 'REF-' + context.posts.length, url: 'http://evil.example', message: '<b>hi</b>' })
  }
  await context.plugins.manage(context.client, 'POST', undefined, undefined, {
    baseUrl: origin + '/req', enabled: true, allowRequests, authorization: token,
  })
  context.account.permissions = { admin: false, canEditMetadata: false, demoUser: false, ...permissions }
  return context
}

const asUser = (context, id, permissions = { canAccessBookdrop: true }) => {
  context.account.id = id
  context.client.user = id
  context.account.permissions = permissions
}

test('normalizes request declarations and keeps request-only plugins out of metadata', async () => {
  const shapes = [
    [['request'], ['request']],
    [{ search: false, request: true }, ['request']],
    [{ request: true }, ['search', 'request']],
    [['search', 'request'], ['search', 'request']],
    [['book', 'request'], ['request']],
    [{ search: false, lookup: true, request: true }, ['request']],
  ]
  for (const [capabilities, expected] of shapes) {
    const context = setup()
    context.routes['/meta/provider/info'] = () => json(info({ capabilities }))
    assert.deepEqual((await registered(context)).capabilities, expected)
  }
  const context = await requestSetup({ permissions: { canEditMetadata: true, canAccessBookdrop: true } })
  context.routes['/meta/provider/info'] = () => json(info({ capabilities: ['search'] }))
  context.account.permissions.admin = true
  const metadata = await registered(context)
  context.account.permissions.admin = false
  assert.equal(metadata.allowRequests, false)
  assert.deepEqual((await context.plugins.list(context.client)).map(({ key }) => key), ['shelfwise'])
  await rejects(context.plugins.search(context.client, 'shelfreq', { query: 'x' }), 404)
  await rejects(context.plugins.lookup(context.client, 'shelfreq', 'r-1'), 404)
  assert.deepEqual((await context.plugins.requests(context.client)).providers, [{ key: 'shelfreq', name: 'Shelf Requests', version: '1.0.0' }])
  await rejects(context.plugins.searchRequests(context.client, 'shelfwise', { query: 'x' }), 404)
})

test('requests stay off until an admin allows them and reset when the address moves', async () => {
  const context = await requestSetup({ allowRequests: false, permissions: { admin: true } })
  assert.deepEqual((await context.plugins.requests(context.client)).providers, [])
  await rejects(context.plugins.searchRequests(context.client, 'shelfreq', { query: 'x' }), 404)
  let plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 1, allowRequests: true })
  assert.equal(plugin.allowRequests, true)
  assert.equal((await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'x', limit: 2 })).matches.length, 2)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 2, allowRequests: 'yes' }), 400)

  context.routes['/req2/provider/info'] = () => json(requestInfo())
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 2, baseUrl: origin + '/req2' })
  assert.equal(plugin.allowRequests, false)
  await rejects(context.plugins.searchRequests(context.client, 'shelfreq', { query: 'x' }), 404)

  context.routes['/req2/provider/info'] = () => json(requestInfo({ capabilities: ['search'] }))
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 3, allowRequests: true })
  await context.plugins.manage(context.client, 'POST', 'shelfreq', 'test')
  await rejects(context.plugins.searchRequests(context.client, 'shelfreq', { query: 'x' }), 404)
})

test('request access needs a fresh non-demo account with BookDrop access or admin', async () => {
  const context = await requestSetup({ permissions: {} })
  for (const permissions of [{}, { canEditMetadata: true }, { admin: true, demoUser: true }, { canAccessBookdrop: true, demoUser: true }]) {
    context.account.permissions = permissions
    await rejects(context.plugins.requests(context.client), 403)
    await rejects(context.plugins.searchRequests(context.client, 'shelfreq', { query: 'x' }), 403)
    await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-0'), 403)
  }
  for (const permissions of [{ canAccessBookdrop: true }, { admin: true }]) {
    context.account.permissions = permissions
    assert.equal((await context.plugins.requests(context.client)).providers.length, 1)
  }
  context.client.user = 99
  await rejects(context.plugins.requests(context.client), 401)
  assert.equal(context.posts.length, 0)
})

test('submits one minimal request after a search and returns it on repeat', async () => {
  const context = await requestSetup()
  const found = await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted', limit: 2 })
  const searchCall = context.calls.at(-1)
  assert.equal(searchCall.url.searchParams.get('purpose'), 'request')
  assert.deepEqual(found.matches[0], { id: 'r-0', title: 'Wanted 0', authors: ['Ada Byron'], isbn13: '9780306406157' })

  let observed
  context.routes['/req/request'] = async (url, init) => {
    observed = context.db.prepare('SELECT status, idempotency FROM provider_requests').get()
    context.posts.push({ init, body: JSON.parse(init.body) })
    return json({ status: 'accepted', reference: 'REF-1', url: 'http://evil.example/file.epub', message: '<b>hi</b>' })
  }
  const first = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.equal(observed.status, 'pending')
  assert.equal(context.posts.length, 1)
  const [{ init, body }] = context.posts
  assert.deepEqual(body, { id: 'r-0', title: 'Wanted 0', authors: ['Ada Byron'], isbn13: '9780306406157' })
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'manual')
  assert.equal(init.headers.authorization, token)
  assert.equal(init.headers['content-type'], 'application/json')
  assert.equal(init.headers['idempotency-key'], observed.idempotency)
  assert.match(observed.idempotency, /^[0-9a-f-]{36}$/)
  assert.ok(!JSON.stringify(init).includes('library-session-token'))
  assert.equal(first.repeated, false)
  assert.deepEqual({ ...first.request, createdAt: undefined, updatedAt: undefined }, {
    id: 1, provider: { key: 'shelfreq', name: 'Shelf Requests' }, resultId: 'r-0', title: 'Wanted 0', authors: ['Ada Byron'],
    status: 'submitted', reference: 'REF-1', message: 'Request sent to the provider', createdAt: undefined, updatedAt: undefined,
  })
  assert.ok(!JSON.stringify(first).includes('evil') && !JSON.stringify(first).includes('<b>'))

  const repeat = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.equal(repeat.repeated, true)
  assert.deepEqual(repeat.request, first.request)
  assert.equal(context.posts.length, 1)

  const history = await context.plugins.requests(context.client)
  assert.deepEqual(history.requests, [first.request])
  assert.deepEqual(history.quota, { limit: 10, remaining: 9 })
})

test('concurrent submits for the same result send once', async () => {
  const context = await requestSetup()
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted' })
  const held = gate()
  context.routes['/req/request'] = async (url, init) => {
    context.posts.push({ init })
    await held.opened
    return json({ status: 'accepted' })
  }
  const first = context.plugins.submitRequest(context.client, 'shelfreq', 'r-1')
  await new Promise((resolve) => setImmediate(resolve))
  const second = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-1')
  assert.deepEqual([second.repeated, second.request.status, second.request.reference], [true, 'pending', null])
  held.open()
  assert.equal((await first).request.status, 'submitted')
  assert.equal(context.posts.length, 1)
})

test('requires the requesting account to have searched that registration recently', async () => {
  const context = await requestSetup()
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-0'), 409, /Search this provider again/)
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted' })
  for (const id of ['../x', '', 'a/b', 7]) await rejects(context.plugins.submitRequest(context.client, 'shelfreq', id), 400)
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-99'), 409)

  asUser(context, 8)
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-0'), 409)
  asUser(context, 7)

  context.db.prepare('UPDATE provider_request_candidates SET expires=?').run(Date.now() - 1)
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-0'), 409)

  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted' })
  context.account.permissions = { admin: true }
  await context.plugins.manage(context.client, 'DELETE', 'shelfreq')
  assert.equal(context.db.prepare('SELECT count(*) count FROM provider_request_candidates').get().count, 0)
  await context.plugins.manage(context.client, 'POST', undefined, undefined, { baseUrl: origin + '/req', enabled: true, allowRequests: true })
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-0'), 409)
  assert.equal(context.posts.length, 0)
})

test('records definite rejections and uncertain outcomes without resending or relaying bodies', async () => {
  const context = await requestSetup({ options: { timeout: 30 } })
  const cases = [
    [() => json({ status: 'rejected', reason: 'secret upstream reason' }), 'failed'],
    [() => new Response('bad id: secret upstream reason', { status: 400 }), 'failed'],
    [() => new Response('nope', { status: 404 }), 'failed'],
    [() => new Response('secret upstream reason', { status: 500 }), 'unknown'],
    [() => new Response('slow down', { status: 429 }), 'unknown'],
    [() => new Response(null, { status: 303, headers: { location: 'http://evil.example/' } }), 'unknown'],
    [() => json({ status: 'queued', reference: 'X' }), 'unknown'],
    [() => json({ status: 'accepted', reference: '../../etc' }), 'submitted'],
    [() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), 'unknown'],
    [() => Promise.reject(new TypeError('fetch failed')), 'unknown'],
    [(url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))), 'unknown'],
  ]
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted', limit: cases.length })
  for (const [index, [route, status]] of cases.entries()) {
    context.routes['/req/request'] = route
    const { request } = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-' + index)
    assert.equal(request.status, status, 'case ' + index)
    assert.equal(request.reference, null)
    assert.ok(!JSON.stringify(request).includes('secret') && !JSON.stringify(request).includes('evil'))
    context.routes['/req/request'] = () => assert.fail('must not resend')
    assert.equal((await context.plugins.submitRequest(context.client, 'shelfreq', 'r-' + index)).request.status, status)
    context.db.prepare('UPDATE provider_requests SET created=0').run()
  }
})

test('enforces a shared daily quota and refuses before recording when sending is impossible', async () => {
  const context = await requestSetup()
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted', limit: 12 })
  context.routes['/req/request'] = () => json({ status: 'rejected' })
  for (let index = 0; index < 10; index++) await context.plugins.submitRequest(context.client, 'shelfreq', 'r-' + index)
  await rejects(context.plugins.submitRequest(context.client, 'shelfreq', 'r-10'), 429, /Daily request limit/)
  assert.deepEqual((await context.plugins.requests(context.client)).quota, { limit: 10, remaining: 0 })
  context.db.prepare('UPDATE provider_requests SET created=created-?').run(24 * 60 * 60 * 1000 + 1)
  assert.equal((await context.plugins.submitRequest(context.client, 'shelfreq', 'r-10')).request.status, 'failed')

  const rotated = providerPlugins(context.db, { origins: origin, secret: 'another-sealing-secret-0123456789abcdef', fetcher: () => assert.fail('must not send') })
  await rejects(rotated.submitRequest(context.client, 'shelfreq', 'r-11'), 503)
  assert.equal(context.db.prepare("SELECT count(*) count FROM provider_requests WHERE result='r-11'").get().count, 0)
})

test('history is private and a restart settles in-flight requests as unknown', async () => {
  const context = await requestSetup()
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted' })
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  asUser(context, 8, { admin: true })
  assert.deepEqual((await context.plugins.requests(context.client)).requests, [])
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted' })
  assert.equal((await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')).repeated, false)
  assert.equal(context.posts.length, 2)

  context.db.prepare("UPDATE provider_requests SET status='pending' WHERE user=8").run()
  const restarted = providerPlugins(context.db, { origins: origin, secret, fetcher: () => assert.fail('must not send') })
  const [mine] = (await restarted.requests(context.client)).requests
  assert.deepEqual([mine.status, mine.message, mine.reference], ['unknown', 'Outcome unknown; the provider may have received it', null])
  asUser(context, 7)
  assert.equal((await restarted.requests(context.client)).requests[0].status, 'submitted')

  context.account.permissions = { admin: true }
  await context.plugins.manage(context.client, 'DELETE', 'shelfreq')
  const after = await context.plugins.requests(context.client)
  assert.deepEqual([after.providers, after.requests.length], [[], 1])
})

async function approvalSetup(options) {
  const context = await requestSetup(options)
  asUser(context, 1, { admin: true })
  const plugin = await context.plugins.manage(context.client, 'GET', 'shelfreq')
  await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: plugin.revision, requireApproval: true })
  asUser(context, 7)
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'wanted', limit: 3 })
  return context
}

const asAdmin = (context) => asUser(context, 1, { admin: true })

test('approval is off by default, admin-only to change and kept while requests are off', async () => {
  const context = await requestSetup()
  asAdmin(context)
  let plugin = await context.plugins.manage(context.client, 'GET', 'shelfreq')
  assert.equal(plugin.requireApproval, false)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 1, requireApproval: 'yes' }), 400)
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 1, requireApproval: true })
  assert.deepEqual([plugin.requireApproval, plugin.revision], [true, 2])
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 2, allowRequests: false })
  assert.deepEqual([plugin.allowRequests, plugin.requireApproval], [false, true])

  context.routes['/meta/provider/info'] = () => json(info())
  await rejects(registered(context, { requireApproval: true }), 400, /does not support requests/)
  const metadata = await registered(context)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfwise', undefined, { revision: 1, requireApproval: true }), 400)
  assert.equal(metadata.requireApproval, false)

  asUser(context, 7)
  await rejects(context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: 3, requireApproval: false }), 403)
  await rejects(context.plugins.reviewRequests(context.client), 403)
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'approve' }), 403)
})

test('an approval-gated request is stored without contacting the provider and stays private', async () => {
  const context = await approvalSetup()
  const posts = context.calls.length
  const { request, repeated } = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.equal(repeated, false)
  assert.deepEqual([request.status, request.message, request.reference], ['awaiting_approval', 'Waiting for an admin to approve', null])
  assert.equal(context.calls.length, posts)
  const stored = context.db.prepare('SELECT * FROM provider_requests').get()
  assert.deepEqual(JSON.parse(stored.payload), { id: 'r-0', title: 'Wanted 0', authors: ['Ada Byron'], isbn13: '9780306406157' })
  assert.equal(stored.base, origin + '/req/')
  assert.match(stored.idempotency, /^[0-9a-f-]{36}$/)
  assert.equal(context.db.prepare('SELECT count(*) count FROM provider_request_candidates WHERE id=?').get('r-0').count, 0)

  const again = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.deepEqual([again.repeated, again.request.status], [true, 'awaiting_approval'])
  const mine = await context.plugins.requests(context.client)
  assert.deepEqual([mine.requests, mine.quota.remaining], [[request], 9])

  asUser(context, 8)
  assert.deepEqual((await context.plugins.requests(context.client)).requests, [])
  const restarted = providerPlugins(context.db, { origins: origin, secret, fetcher: () => assert.fail('must not send') })
  asUser(context, 7)
  assert.equal((await restarted.requests(context.client)).requests[0].status, 'awaiting_approval')
  assert.equal(context.posts.length, 0)
})

test('admins review pending requests newest or oldest and approve exactly once', async () => {
  const context = await approvalSetup()
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-1')
  context.db.prepare('UPDATE provider_requests SET created=created+id').run()
  asAdmin(context)
  const newest = await context.plugins.reviewRequests(context.client)
  assert.deepEqual(newest.requests.map(({ id, requester, status }) => [id, requester, status]), [[2, 7, 'awaiting_approval'], [1, 7, 'awaiting_approval']])
  assert.deepEqual((await context.plugins.reviewRequests(context.client, { order: 'oldest' })).requests.map(({ id }) => id), [1, 2])
  await rejects(context.plugins.reviewRequests(context.client, { order: 'random' }), 400)
  assert.ok(!JSON.stringify(newest).includes('plugin-token') && !JSON.stringify(newest).includes('idempotency'))

  for (const body of [{ decision: 'maybe' }, { decision: 'approve', extra: 1 }, null])
    await rejects(context.plugins.reviewRequest(context.client, 1, body), 400)
  for (const id of [99, '1', 0, 1.5]) await rejects(context.plugins.reviewRequest(context.client, id, { decision: 'approve' }), 404, /not found/)

  const stored = context.db.prepare('SELECT idempotency FROM provider_requests WHERE id=1').get()
  const approved = await context.plugins.reviewRequest(context.client, 1, { decision: 'approve' })
  assert.deepEqual([approved.repeated, approved.request.status, approved.request.reference], [false, 'submitted', 'REF-1'])
  assert.equal(context.posts.length, 1)
  const [{ init, body }] = context.posts
  assert.deepEqual(body, { id: 'r-0', title: 'Wanted 0', authors: ['Ada Byron'], isbn13: '9780306406157' })
  assert.deepEqual([init.headers.authorization, init.headers['idempotency-key']], [token, stored.idempotency])

  const repeat = await context.plugins.reviewRequest(context.client, 1, { decision: 'approve' })
  assert.deepEqual([repeat.repeated, repeat.request.status], [true, 'submitted'])
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'reject' }), 409, /already approved/)
  assert.equal(context.posts.length, 1)
  assert.deepEqual((await context.plugins.reviewRequests(context.client)).requests.map(({ id }) => id), [2])

  asUser(context, 7)
  assert.equal((await context.plugins.requests(context.client)).requests.find(({ id }) => id === 1).status, 'submitted')
})

test('rejection never contacts the provider and is final', async () => {
  const context = await approvalSetup()
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  asAdmin(context)
  const before = context.calls.length
  const rejected = await context.plugins.reviewRequest(context.client, 1, { decision: 'reject' })
  assert.deepEqual([rejected.repeated, rejected.request.status, rejected.request.message], [false, 'rejected', 'An admin declined the request'])
  assert.equal(context.calls.length, before)
  assert.equal((await context.plugins.reviewRequest(context.client, 1, { decision: 'reject' })).repeated, true)
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'approve' }), 409, /already rejected/)
  asUser(context, 7)
  const resubmit = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.deepEqual([resubmit.repeated, resubmit.request.status], [true, 'rejected'])
  assert.equal((await context.plugins.requests(context.client)).quota.remaining, 9)
  assert.equal(context.posts.length, 0)
})

test('concurrent approvals, rejections and author resubmits dispatch once and never retry', async () => {
  const context = await approvalSetup()
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  await context.plugins.submitRequest(context.client, 'shelfreq', 'r-1')
  const held = gate()
  context.routes['/req/request'] = async (url, init) => {
    context.posts.push({ init })
    await held.opened
    return new Response('boom', { status: 500 })
  }
  asAdmin(context)
  const first = context.plugins.reviewRequest(context.client, 1, { decision: 'approve' })
  await new Promise((resolve) => setImmediate(resolve))
  const second = await context.plugins.reviewRequest(context.client, 1, { decision: 'approve' })
  assert.deepEqual([second.repeated, second.request.status], [true, 'pending'])
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'reject' }), 409, /already approved/)
  asUser(context, 7)
  assert.deepEqual((await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')).request.status, 'pending')
  held.open()
  assert.equal((await first).request.status, 'unknown')
  asAdmin(context)
  assert.equal((await context.plugins.reviewRequest(context.client, 1, { decision: 'approve' })).request.status, 'unknown')
  assert.equal(context.posts.length, 1)

  const [approve, reject] = await Promise.allSettled([
    context.plugins.reviewRequest(context.client, 2, { decision: 'approve' }),
    context.plugins.reviewRequest(context.client, 2, { decision: 'reject' }),
  ])
  assert.equal(context.posts.length, approve.status === 'fulfilled' && !approve.value.repeated ? 2 : 1)
  assert.equal([approve, reject].filter(({ status }) => status === 'rejected').length, 1)
  assert.match([approve, reject].find(({ status }) => status === 'rejected').reason.message, /already (approved|rejected)/)
})

test('approval refuses safely after an address change, disable, origin removal or deletion', async () => {
  const context = await approvalSetup()
  for (const id of ['r-0', 'r-1', 'r-2']) await context.plugins.submitRequest(context.client, 'shelfreq', id)
  asAdmin(context)
  let plugin = await context.plugins.manage(context.client, 'GET', 'shelfreq')

  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: plugin.revision, enabled: false })
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'approve' }), 409, /disabled or not accepting/)
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: plugin.revision, enabled: true })

  const restricted = providerPlugins(context.db, { origins: 'https://other.example', secret, fetcher: () => assert.fail('must not send') })
  await rejects(restricted.reviewRequest(context.client, 1, { decision: 'approve' }), 409, /no longer allows/)

  context.routes['/req2/provider/info'] = () => json(requestInfo())
  context.routes['/req2/request'] = () => assert.fail('must not move to the new address')
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: plugin.revision, baseUrl: origin + '/req2' })
  assert.equal(plugin.requireApproval, true)
  plugin = await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, { revision: plugin.revision, allowRequests: true })
  await rejects(context.plugins.reviewRequest(context.client, 1, { decision: 'approve' }), 409, /address changed/)
  assert.equal((await context.plugins.reviewRequests(context.client)).requests.length, 3)
  assert.equal((await context.plugins.reviewRequest(context.client, 1, { decision: 'reject' })).request.status, 'rejected')

  await context.plugins.manage(context.client, 'DELETE', 'shelfreq')
  await context.plugins.manage(context.client, 'POST', undefined, undefined, { baseUrl: origin + '/req', enabled: true, allowRequests: true })
  await rejects(context.plugins.reviewRequest(context.client, 2, { decision: 'approve' }), 409, /removed/)
  assert.equal((await context.plugins.reviewRequest(context.client, 3, { decision: 'reject' })).request.status, 'rejected')
  assert.equal(context.posts.length, 0)

  asUser(context, 7)
  const history = (await context.plugins.requests(context.client)).requests
  assert.deepEqual(history.map(({ id, status, provider }) => [id, status, provider.name]).sort(),
    [[1, 'rejected', 'Shelf Requests'], [2, 'awaiting_approval', 'Shelf Requests'], [3, 'rejected', 'Shelf Requests']])
})

test('readers can request the same result again after a provider address change', async () => {
  const context = await approvalSetup()
  const first = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  asAdmin(context)
  const plugin = await context.plugins.manage(context.client, 'GET', 'shelfreq')
  context.routes['/new/provider/info'] = () => json(requestInfo())
  context.routes['/new/search'] = context.routes['/req/search']
  await context.plugins.manage(context.client, 'PATCH', 'shelfreq', undefined, {
    revision: plugin.revision, baseUrl: origin + '/new', allowRequests: true,
  })
  await context.plugins.reviewRequest(context.client, first.request.id, { decision: 'reject' })
  asUser(context, 7)
  await context.plugins.searchRequests(context.client, 'shelfreq', { query: 'Dune' })
  const next = await context.plugins.submitRequest(context.client, 'shelfreq', 'r-0')
  assert.equal(next.repeated, false)
  assert.equal(next.request.status, 'awaiting_approval')
  assert.notEqual(next.request.id, first.request.id)
})

test('existing direct providers keep sending immediately and legacy databases migrate', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE provider_plugins (
    key TEXT PRIMARY KEY, instance TEXT NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL, capabilities TEXT NOT NULL,
    base TEXT NOT NULL, enabled INTEGER NOT NULL, allow_requests INTEGER NOT NULL, authorization TEXT, status TEXT NOT NULL,
    checked TEXT, revision INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
  CREATE TABLE provider_requests (
    id INTEGER PRIMARY KEY, user INTEGER NOT NULL, plugin TEXT NOT NULL, instance TEXT NOT NULL, provider TEXT NOT NULL,
    result TEXT NOT NULL, title TEXT NOT NULL, authors TEXT, idempotency TEXT NOT NULL, status TEXT NOT NULL,
    reference TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(user, instance, result));
  INSERT INTO provider_plugins VALUES('shelfreq','i1','Shelf Requests','1.0.0','["request"]','${origin}/req/',1,1,NULL,'ok',NULL,1,'x','x')`)
  const posts = []
  const fetcher = async (href, init) => {
    if (href.endsWith('/search?query=wanted&limit=10&purpose=request')) return json({ matches: requestMatches(1) })
    posts.push(init)
    return json({ status: 'accepted' })
  }
  const plugins = providerPlugins(db, { origins: origin, secret, fetcher })
  const client = { user: 7, async get() { return { id: 7, permissions: { canAccessBookdrop: true } } } }
  await plugins.searchRequests(client, 'shelfreq', { query: 'wanted' })
  assert.equal((await plugins.submitRequest(client, 'shelfreq', 'r-0')).request.status, 'submitted')
  assert.equal(posts.length, 1)
  assert.equal(db.prepare('SELECT require_approval FROM provider_plugins').get().require_approval, 0)
})
