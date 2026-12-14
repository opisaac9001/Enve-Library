import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { HTTPError } from '../vendor/club/http.mjs'
import { kobo } from '../lib/kobo.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sessions } from '../lib/sessions.mjs'
import { deviceKeys } from '../lib/device-keys.mjs'
import { digest } from '../lib/common.mjs'

const origin = 'https://library.example'
const keyOne = 'device-key-one-aaaaaaaaaaaaaaaa'
const keyTwo = 'device-key-two-bbbbbbbbbbbbbbbb'
const tokenOne = '11111111-1111-4111-8111-111111111111'
const tokenTwo = '22222222-2222-4222-8222-222222222222'

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  return 'http://127.0.0.1:' + server.address().port
}

async function setup(t) {
  const seen = []
  const fake = { leak: false, huge: false, redirect: false }
  const upstream = await listen(
    t,
    createServer(async (req, res) => {
      let input = ''
      for await (const chunk of req) input += chunk
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: input })
      const [, token, path] = /^\/api\/kobo\/([^/]+)\/v1\/(.+)$/.exec(req.url)
      const host = req.headers['x-forwarded-proto'] + '://' + req.headers['x-forwarded-host']
      const linked = (suffix) => host + '/api/kobo/' + token + '/v1/' + suffix
      const internal = 'http://' + req.headers.host
      const send = (value, headers = {}) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'grimmory=1', ...headers })
        res.end(JSON.stringify(value))
      }
      if (path === 'initialization')
        return send(
          {
            Resources: {
              library_sync: linked('library/sync'),
              reading_state: internal + '/api/kobo/' + token + '/v1/library/{Ids}/state',
              image_host: internal,
              image_url_template: linked('books/{ImageId}/thumbnail/{Width}/{Height}/false/image.jpg'),
              store: 'https://store.kobo.example/x',
              ...(fake.leak && { stray: 'https://elsewhere.example/api/kobo/' + token }),
            },
          },
          { 'x-kobo-apitoken': 'e30=' },
        )
      if (path === 'library/sync') {
        if (fake.huge) return send([{ padding: 'x'.repeat(9 * 1024 * 1024) }])
        const entitlement = (id, cover) => ({
          NewEntitlement: {
            BookMetadata: {
              EntitlementId: String(id),
              CoverImageId: cover,
              DownloadUrls: [{ Url: linked('books/' + id + '/download'), Format: 'EPUB3' }],
            },
          },
        })
        return send([entitlement(5, 'BL-five'), entitlement(6, 'BL-six')], {
          'x-kobo-sync': 'continue',
          'x-kobo-synctoken': 'BLT.next',
        })
      }
      if (/^library\/\d+\/metadata$/.test(path))
        return send([{ EntitlementId: path.split('/')[1], CoverImageId: 'BL-meta', DownloadUrls: [{ Url: linked('books/5/download') }] }])
      if (/^library\/\d+\/state$/.test(path) && req.method === 'GET')
        return send({ ReadingStates: [{ EntitlementId: path.split('/')[1] }] })
      if (/^library\/\d+\/state$/.test(path) && req.method === 'PUT')
        return send({ RequestResult: 'Success', UpdateResults: [{ EntitlementId: path.split('/')[1] }] })
      if (/^books\/\d+\/download$/.test(path)) {
        const ranged = req.headers.range === 'bytes=0-3'
        res.writeHead(ranged ? 206 : 200, {
          'Content-Type': 'application/epub+zip',
          'Set-Cookie': 'grimmory=1',
          ...(ranged && { 'Content-Range': 'bytes 0-3/10' }),
        })
        return res.end(ranged ? 'EPUB' : 'EPUBEPUBEP')
      }
      if (path.includes('/thumbnail/')) {
        if (fake.redirect) {
          res.writeHead(307, { Location: 'https://cdn.example/cover.jpg' })
          return res.end()
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg' })
        return res.end('JPEG')
      }
      res.writeHead(404)
      res.end()
    }),
  )

  const accounts = {
    [keyOne]: { user: 1, permissions: { canSyncKobo: true, canDownload: true }, token: tokenOne, books: new Set([5, 6]) },
    [keyTwo]: { user: 2, permissions: { canSyncKobo: true, canDownload: true }, token: tokenTwo, books: new Set([7]) },
  }
  const covers = new Map()
  const keys = {
    rememberKoboCovers(key, entries) { covers.set(key, entries) },
    koboCover(key, image) { return covers.get(key)?.get(image) },
    recordKoboActivity() {},
    async authenticateKobo(secret) {
      const account = accounts[secret]
      if (!account) throw new HTTPError(401, 'Sign in required')
      return {
        user: account.user,
        async get(path) {
          if (path === 'users/me') return { id: account.reportedId ?? account.user, permissions: account.permissions }
          if (path === 'kobo-settings') return { token: account.token }
          throw new Error('unexpected ' + path)
        },
      }
    },
  }
  const gated = []
  const catalog = {
    async detail(client, id) {
      gated.push([client.user, id])
      const account = Object.values(accounts).find((item) => item.user === client.user)
      if (!account.books.has(id)) throw new HTTPError(404, 'Grimmory declined the request')
      return { id }
    },
  }
  const gateway = kobo({ catalog, keys, upstream, origin })
  const root = await listen(
    t,
    createServer(async (req, res) => {
      try {
        const { pathname, searchParams } = new URL(req.url, 'http://local')
        await gateway.handle(req, res, pathname, searchParams)
      } catch (error) {
        if (res.headersSent) return res.destroy()
        res.writeHead(error.status ?? 500)
        res.end(JSON.stringify({ message: error.message }))
      }
    }),
  )
  const port = new URL(root).port
  const call = (path, { method = 'GET', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers }, async (res) => {
        let raw = ''
        for await (const chunk of res) raw += chunk
        let data
        try {
          data = JSON.parse(raw)
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, raw, data })
      })
      req.on('error', reject)
      req.end(body)
    })
  const kobos = () => seen.filter((item) => item.url.startsWith('/api/kobo/'))
  return { call, seen: kobos, fake, accounts, gated }
}

const route = (key, path) => '/api/kobo/' + key + '/v1/' + path

test('configuration requires a fixed public origin and a plain upstream', () => {
  const parts = { catalog: {}, keys: {} }
  for (const bad of ['https://library.example/app', 'https://u:p@library.example', 'ftp://library.example', 'nope'])
    assert.throws(() => kobo({ ...parts, upstream: 'http://grimmory:6060', origin: bad }), { status: 500 })
  for (const bad of ['http://grimmory:6060?x=1', 'file:///tmp', 'http://u:p@grimmory'])
    assert.throws(() => kobo({ ...parts, upstream: bad, origin }), { status: 500 })
})

test('initialization rewrites every tokened link to the Enve device key and never forwards client credentials', async (t) => {
  const { call, seen } = await setup(t)
  const response = await call(route(keyOne, 'initialization'), {
    headers: { Cookie: 'enve=session', Authorization: 'Bearer abc', Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers['x-kobo-apitoken'], 'e30=')
  assert.equal(response.headers['set-cookie'], undefined)
  assert.ok(!response.raw.includes(tokenOne))
  const resources = response.data.Resources
  assert.equal(resources.library_sync, origin + route(keyOne, 'library/sync'))
  assert.equal(resources.reading_state, origin + route(keyOne, 'library/{Ids}/state'))
  assert.equal(resources.image_host, origin)
  assert.equal(resources.store, 'https://store.kobo.example/x')

  const [forwarded] = seen()
  assert.equal(forwarded.url, route(tokenOne, 'initialization'))
  assert.equal(forwarded.headers['x-forwarded-host'], 'library.example')
  assert.equal(forwarded.headers['x-forwarded-proto'], 'https')
  for (const header of ['cookie', 'authorization', 'origin']) assert.equal(forwarded.headers[header], undefined)
})

test('unexpected token placement and oversized library JSON are refused', async (t) => {
  const { call, fake } = await setup(t)
  fake.leak = true
  const leaked = await call(route(keyOne, 'initialization'))
  assert.equal(leaked.status, 502)
  assert.ok(!leaked.raw.includes(tokenOne))
  fake.huge = true
  assert.equal((await call(route(keyOne, 'library/sync'))).status, 502)
})

test('every request checks the key, the account, Kobo permission and the account token', async (t) => {
  const { call, seen, accounts } = await setup(t)
  assert.equal((await call(route('unknown-key-cccccccccccccccc', 'initialization'))).status, 401)
  assert.equal((await call(route('short', 'initialization'))).status, 404)

  accounts[keyOne].permissions = { canSyncKobo: false, canDownload: true }
  assert.equal((await call(route(keyOne, 'initialization'))).status, 403)
  accounts[keyOne].permissions = { admin: true }
  assert.equal((await call(route(keyOne, 'initialization'))).status, 200)
  accounts[keyOne].permissions = { canSyncKobo: true }

  accounts[keyOne].reportedId = 2
  assert.equal((await call(route(keyOne, 'initialization'))).status, 401)
  delete accounts[keyOne].reportedId

  accounts[keyOne].token = null
  assert.equal((await call(route(keyOne, 'initialization'))).status, 409)
  accounts[keyOne].token = '../../api/v1/users'
  assert.equal((await call(route(keyOne, 'initialization'))).status, 409)
  accounts[keyOne].token = tokenOne
  assert.equal(seen().length, 1)

  await call(route(keyTwo, 'initialization'))
  assert.equal(seen().at(-1).url, route(tokenTwo, 'initialization'))
})

test('sync forwards only the sync token, rewrites download links and returns paging headers', async (t) => {
  const { call, seen } = await setup(t)
  const response = await call(route(keyOne, 'library/sync'), {
    headers: { 'x-kobo-synctoken': 'BLT.previous', 'x-kobo-other': 'drop', Cookie: 'enve=1' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers['x-kobo-sync'], 'continue')
  assert.equal(response.headers['x-kobo-synctoken'], 'BLT.next')
  assert.equal(response.data[0].NewEntitlement.BookMetadata.DownloadUrls[0].Url, origin + route(keyOne, 'books/5/download'))
  assert.ok(!response.raw.includes(tokenOne))
  const forwarded = seen().at(-1)
  assert.equal(forwarded.headers['x-kobo-synctoken'], 'BLT.previous')
  assert.equal(forwarded.headers['x-kobo-other'], undefined)
  assert.equal(forwarded.headers.cookie, undefined)

  await call(route(keyOne, 'library/sync'), { headers: { 'x-kobo-synctoken': 'bad token with spaces' } })
  assert.equal(seen().at(-1).headers['x-kobo-synctoken'], undefined)
})

test('book routes are gated by catalog access before reaching Grimmory', async (t) => {
  const { call, seen, gated } = await setup(t)
  for (const path of ['books/7/download', 'library/7/metadata', 'library/7/state', 'books/999/download']) {
    assert.equal((await call(route(keyOne, path))).status, 404, path)
  }
  assert.equal(seen().length, 0)
  assert.deepEqual(gated.at(-1), [1, 999])

  const partial = await call(route(keyOne, 'books/5/download'), { headers: { Range: 'bytes=0-3' } })
  assert.equal(partial.status, 206)
  assert.equal(partial.raw, 'EPUB')
  assert.equal(partial.headers['content-range'], 'bytes 0-3/10')
  assert.equal(partial.headers['set-cookie'], undefined)
  assert.equal(seen().at(-1).url, route(tokenOne, 'books/5/download'))

  await call(route(keyOne, 'books/5/download'), { headers: { Range: 'items=1-2' } })
  assert.equal(seen().at(-1).headers.range, undefined)

  const metadata = await call(route(keyOne, 'library/5/metadata'))
  assert.equal(metadata.data[0].DownloadUrls[0].Url, origin + route(keyOne, 'books/5/download'))
  assert.deepEqual((await call(route(keyOne, 'library/5/state'))).data, { ReadingStates: [{ EntitlementId: '5' }] })
})

test('malformed, encoded, normalised and unsupported paths never reach Grimmory', async (t) => {
  const { call, seen, gated } = await setup(t)
  for (const path of [
    route(keyOne, 'library/05/state'),
    route(keyOne, 'library/5/state/extra'),
    route(keyOne, 'library/%35/state'),
    route(keyOne, 'library/5/../7/state'),
    route(keyOne, 'library/5%2F..%2F7/state'),
    route(keyOne, 'library/12345678901234567/state'),
    route(keyOne, 'user/profile'),
    route(keyOne, 'deals'),
    route(keyOne, 'library/5'),
    route(keyOne, 'products/5/nextread'),
    '/api/kobo/' + keyOne + '/v2/library/sync',
    '/api/kobo/' + keyOne + '//v1/library/sync',
  ])
    assert.equal((await call(path)).status, 404, path)
  assert.equal((await call(route(keyOne, 'library/5/state'), { method: 'DELETE' })).status, 404)
  assert.equal(seen().length, 0)
  assert.equal(gated.length, 0)
})

test('reading state writes are bounded and limited to the gated book', async (t) => {
  const { call, seen } = await setup(t)
  const put = (path, value, type = 'application/json') =>
    call(route(keyOne, path), {
      method: 'PUT',
      headers: { 'Content-Type': type },
      body: typeof value === 'string' ? value : JSON.stringify(value),
    })
  const state = { EntitlementId: '5', CurrentBookmark: { ProgressPercent: 40 } }
  assert.equal((await put('library/5/state', { ReadingStates: [{ ...state, EntitlementId: '6' }] })).status, 400)
  assert.equal((await put('library/5/state', { ReadingStates: [state, { EntitlementId: '6' }] })).status, 400)
  assert.equal((await put('library/5/state', { ReadingStates: [] })).status, 400)
  assert.equal((await put('library/5/state', { ReadingStates: [state], Extra: 1 })).status, 400)
  assert.equal((await put('library/5/state', { ReadingStates: [state] }, 'text/plain')).status, 415)
  assert.equal((await put('library/5/state', JSON.stringify({ ReadingStates: [state], pad: 'x'.repeat(70000) }))).status, 413)
  assert.equal((await put('library/7/state', { ReadingStates: [{ EntitlementId: '7' }] })).status, 404)
  assert.equal(seen().length, 0)

  const saved = await put('library/5/state', { ReadingStates: [state] })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data.UpdateResults, [{ EntitlementId: '5' }])
  assert.deepEqual(JSON.parse(seen().at(-1).body), { ReadingStates: [state] })
})

test('thumbnails require a cover seen in this account sync and current book access', async (t) => {
  const { call, seen, accounts, fake } = await setup(t)
  const thumbnail = (key, image) => call(route(key, 'books/' + image + '/thumbnail/300/400/false/image.jpg'))
  assert.equal((await thumbnail(keyOne, 'BL-five')).status, 404)
  await call(route(keyOne, 'library/sync'))

  const cover = await thumbnail(keyOne, 'BL-five')
  assert.equal(cover.status, 200)
  assert.equal(cover.raw, 'JPEG')
  assert.equal(seen().at(-1).url, route(tokenOne, 'books/BL-five/thumbnail/300/400/false/image.jpg'))
  assert.equal((await call(route(keyOne, 'books/BL-five/v2/thumbnail/300/400/80/true/image.jpg'))).status, 200)
  assert.equal(seen().at(-1).url, route(tokenOne, 'books/BL-five/v2/thumbnail/300/400/80/true/image.jpg'))

  assert.equal((await thumbnail(keyTwo, 'BL-five')).status, 404)
  accounts[keyOne].books.delete(6)
  assert.equal((await thumbnail(keyOne, 'BL-six')).status, 404)

  fake.redirect = true
  const redirected = await thumbnail(keyOne, 'BL-five')
  assert.equal(redirected.status, 502)
  assert.equal(redirected.headers.location, undefined)
})

test('device setup and analytics are answered locally after authentication', async (t) => {
  const { call, seen } = await setup(t)
  const json = { 'Content-Type': 'application/json' }
  const device = await call(route(keyOne, 'auth/device'), { method: 'POST', headers: json, body: JSON.stringify({ UserKey: 'abc' }) })
  assert.equal(device.status, 200)
  assert.deepEqual(Object.keys(device.data).sort(), ['AccessToken', 'RefreshToken', 'TokenType', 'TrackingId', 'UserKey'])
  assert.equal(device.data.UserKey, 'abc')
  assert.equal((await call(route(keyOne, 'auth/device'), { method: 'POST', headers: json, body: '{}' })).status, 400)
  assert.equal((await call(route('unknown-key-cccccccccccccccc', 'auth/device'), { method: 'POST', headers: json, body: '{"UserKey":"a"}' })).status, 401)
  assert.equal((await call(route(keyOne, 'analytics/gettests'), { method: 'POST', headers: json, body: '{}' })).data.Result, 'Success')
  assert.equal((await call(route(keyOne, 'analytics/event'), { method: 'POST', headers: json, body: '{"a":1}' })).status, 200)
  assert.equal(seen().length, 0)
})

test('renewal rotates only the live scoped session and cannot revive expired or revoked Kobo keys', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const auth = sessions(db, 'https://example.invalid', true)
  const client = { user: 1 }
  const login = { user: { id: 1, username: 'reader', permissions: { canSyncKobo: true } },
    pair: { accessToken: 'fixture', refreshToken: 'fixture-refresh' } }
  const keys = deviceKeys(db, { ...auth, confirmScoped: async () => login })
  const { session } = auth.storeScoped(login)
  const body = { created: new Date().toISOString(), expires: Date.now() + 60000, password: 'test' }
  db.prepare("INSERT INTO device_keys(user,kind,secret,created,expires,session) VALUES(1,'kobo',?,?,?,?)")
    .run(digest(keyOne), body.created, body.expires, session)
  keys.rememberKoboCovers(keyOne, new Map([['original', 5]]))
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n
  const renewed = await keys.renewKobo(client, 1, body)
  assert.throws(() => auth.scopedClient(session), { status: 401 })
  assert.equal(count(), 1)
  assert.equal(keys.koboCover(keyOne, 'original'), 5)
  db.exec('UPDATE device_keys SET expires=0')
  await assert.rejects(keys.renewKobo(client, 1, body), { status: 404 })
  db.prepare('UPDATE device_keys SET expires=?').run(renewed.expires)
  const pending = keys.renewKobo(client, 1, { ...body, expires: renewed.expires })
  keys.revoke(client, 1, 'kobo')
  await assert.rejects(pending, { status: 409 })
  assert.equal(count(), 0)
  assert.throws(() => keys.koboCover(keyOne, 'original'), { status: 401 })
})

test('cover references survive a restart, stay private to the paired reader and expire on revocation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'enve-covers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'covers.sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE sessions(id INTEGER PRIMARY KEY,access TEXT,refresh TEXT)')
  const keys = deviceKeys(db, {})
  const add = db.prepare("INSERT INTO device_keys(user,kind,secret,expires) VALUES(1,'kobo',?,?)")
  for (const secret of [keyOne, keyTwo]) add.run(digest(secret), Date.now() + 60000)
  keys.rememberKoboCovers(keyOne, new Map([['BL-five', 5]]))
  db.close()
  const reopened = new DatabaseSync(file)
  try {
    const readers = deviceKeys(reopened, {})
    assert.equal(readers.koboCover(keyOne, 'BL-five'), 5)
    assert.equal(readers.koboCover(keyTwo, 'BL-five'), undefined)
    readers.rememberKoboCovers(keyOne, new Map([['BL-five', 9]]))
    assert.equal(readers.koboCover(keyOne, 'BL-five'), 9)
    readers.revoke({user: 1}, 1, 'kobo')
    assert.throws(() => readers.koboCover(keyOne, 'BL-five'), { status: 401 })
    assert.equal(reopened.prepare('SELECT count(*) n FROM kobo_covers').get().n, 0)
  } finally {
    reopened.close()
  }
})
