import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { sessions } from '../lib/sessions.mjs'
import { oidc } from '../lib/oidc.mjs'

const origin = 'https://library.example'
const authorizationEndpoint = 'https://id.example/authorize?tenant=home'
const nativeRedirect = 'com.enve.library://oauth2-callback'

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

async function setup(t, { enabled = true, endpoint = authorizationEndpoint } = {}) {
  const grimmory = { states: new Set(), callbacks: [], issued: 0 }
  const upstream = await listen(
    t,
    createServer(async (req, res) => {
      const path = new URL(req.url, 'http://local').pathname.slice(8)
      let input = ''
      for await (const chunk of req) input += chunk
      const send = (value, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (path === 'public-settings')
        return send({
          oidcEnabled: enabled,
          oidcForceOnlyMode: false,
          oidcProviderDetails: { clientId: 'enve-library', scopes: 'profile email', issuerUri: 'https://id.example' },
        })
      if (path === 'auth/oidc/state') {
        const state = 'state' + Math.random().toString(36).slice(2) + Date.now().toString(36) + 'x'.repeat(20)
        grimmory.states.add(state)
        return send({ state })
      }
      if (path === 'auth/oidc/callback' && req.method === 'POST') {
        const body = JSON.parse(input)
        grimmory.callbacks.push({ body, origin: req.headers.origin, forwarded: req.headers.cookie })
        if (!grimmory.states.delete(body.state) || body.code !== 'good') return send({ message: 'no' }, 401)
        grimmory.issued += 1
        return send({ accessToken: 'UP-ACCESS-' + grimmory.issued, refreshToken: 'UP-REFRESH-' + grimmory.issued })
      }
      if (path === 'users/me' && req.headers.authorization?.startsWith('Bearer UP-ACCESS-'))
        return send({ id: 7, username: 'reader' })
      send({}, 404)
    }),
  )
  const db = new DatabaseSync(':memory:')
  const auth = sessions(db, upstream, true)
  const flow = oidc({ db, origin, authorizationEndpoint: endpoint, auth })
  const root = await listen(
    t,
    createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json')
      try {
        const { pathname, searchParams } = new URL(req.url, 'http://local')
        let input = ''
        for await (const chunk of req) input += chunk
        const body = input ? JSON.parse(input) : {}
        let result
        if (pathname === '/options') result = await flow.options()
        else if (pathname === '/start') result = await flow.startBrowser(req, res)
        else if (pathname === '/oauth2-callback') result = await flow.finishBrowser(req, res, searchParams)
        else if (pathname === '/native/state') result = await flow.nativeState(req, res)
        else if (pathname === '/native/finish') result = await flow.finishNative(req, res, body)
        else if (pathname === '/me') result = { user: auth.authenticate(req).user }
        if (!res.writableEnded) res.end(JSON.stringify(result))
      } catch (error) {
        res.writeHead(error.status ?? 500)
        res.end(JSON.stringify({ message: error.message }))
      }
    }),
  )
  const call = async (path, { body, cookie, token } = {}) => {
    const response = await fetch(root + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(cookie && { Cookie: cookie }),
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: body && JSON.stringify(body),
    })
    const raw = await response.text()
    return {
      status: response.status,
      location: response.headers.get('location'),
      cookies: response.headers.getSetCookie(),
      raw,
      data: raw ? JSON.parse(raw) : undefined,
    }
  }
  async function start() {
    const response = await call('/start')
    assert.equal(response.status, 302)
    const url = new URL(response.location)
    const preauth = response.cookies.find((value) => value.startsWith('enve_oidc='))
    return { url, state: url.searchParams.get('state'), cookie: preauth.split(';')[0], header: preauth }
  }
  return { db, grimmory, call, start }
}

const sessionCookie = (cookies) => cookies.find((value) => /^enve=[\w-]{43};/.test(value))?.split(';')[0]

test('configuration is validated and a disabled integration exposes nothing', async (t) => {
  const auth = { anonymous: async () => ({}) }
  const db = new DatabaseSync(':memory:')
  for (const endpoint of ['http://id.example/authorize', 'https://user:pass@id.example/a', 'https://id.example/a#x', 'nope'])
    assert.throws(() => oidc({ db, origin, authorizationEndpoint: endpoint, auth }), { status: 500 })
  for (const bad of ['http://library.example', 'https://library.example/app', undefined])
    assert.throws(() => oidc({ db, origin: bad, authorizationEndpoint, auth }), { status: 500 })

  for (const options of [{ endpoint: null }, { enabled: false }]) {
    const { call, grimmory } = await setup(t, options)
    assert.deepEqual((await call('/options')).data, { oidcProviders: [] })
    assert.equal((await call('/start')).status, 404)
    assert.equal((await call('/native/state', { body: {} })).status, 404)
    const finished = await call('/native/finish', {
      body: { code: 'good', codeVerifier: 'v'.repeat(43), nonce: 'n', state: 's'.repeat(43), clientKind: 'native', redirectUri: nativeRedirect },
    })
    assert.ok([401, 404].includes(finished.status))
    assert.equal(grimmory.callbacks.length, 0)
  }
})

test('options describe the Grimmory provider with openid scope', async (t) => {
  const { call } = await setup(t)
  assert.deepEqual((await call('/options')).data, {
    oidcProviders: [{ slug: 'enve', enabled: true, clientId: 'enve-library', scopes: 'openid profile email' }],
  })
})

test('browser flow uses PKCE, the fixed callback and the configured origin, then issues an Enve session', async (t) => {
  const { call, start, grimmory } = await setup(t)
  const { url, state, cookie, header } = await start()
  assert.equal(url.origin + url.pathname, 'https://id.example/authorize')
  assert.equal(url.searchParams.get('tenant'), 'home')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('client_id'), 'enve-library')
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/oauth2-callback')
  assert.equal(url.searchParams.get('scope'), 'openid profile email')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.match(header, /^enve_oidc=[\w-]{43}; HttpOnly; SameSite=Lax; Secure; Path=\/oauth2-callback; Max-Age=300$/)

  const done = await call('/oauth2-callback?code=good&state=' + state, { cookie })
  assert.equal(done.status, 303)
  assert.equal(done.location, '/')
  assert.ok(done.cookies.some((value) => value.startsWith('enve_oidc=;') && value.includes('Max-Age=0')))
  const session = sessionCookie(done.cookies)
  assert.ok(session)
  assert.match(done.cookies.find((value) => value.startsWith('enve=')), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure/)

  const [sent] = grimmory.callbacks
  assert.equal(sent.origin, origin)
  assert.equal(sent.forwarded, undefined)
  assert.deepEqual(Object.keys(sent.body).sort(), ['code', 'codeVerifier', 'nonce', 'redirectUri', 'state'])
  assert.equal(sent.body.redirectUri, origin + '/oauth2-callback')
  assert.equal(sent.body.nonce, url.searchParams.get('nonce'))
  assert.equal(createHash('sha256').update(sent.body.codeVerifier).digest('base64url'), url.searchParams.get('code_challenge'))
  assert.ok(!JSON.stringify(done).includes('UP-'))

  assert.deepEqual((await call('/me', { cookie: session })).data, { user: 7 })
})

test('browser callbacks are single use and bound to the pre-auth cookie', async (t) => {
  const { call, start, grimmory } = await setup(t)
  const first = await start()
  const second = await start()

  for (const cookie of [undefined, second.cookie, 'enve_oidc=' + 'a'.repeat(43)]) {
    const crossed = await call('/oauth2-callback?code=good&state=' + first.state, { cookie })
    assert.equal(crossed.location, '/?signin=sso-failed')
    assert.equal(sessionCookie(crossed.cookies), undefined)
  }
  assert.equal(grimmory.callbacks.length, 0)

  const duplicate = await call('/oauth2-callback?code=good&state=' + first.state + '&state=' + first.state, { cookie: first.cookie })
  assert.equal(duplicate.location, '/?signin=sso-failed')
  const done = await call('/oauth2-callback?code=good&state=' + first.state, { cookie: first.cookie })
  assert.equal(done.location, '/')
  const replay = await call('/oauth2-callback?code=good&state=' + first.state, { cookie: first.cookie })
  assert.equal(replay.location, '/?signin=sso-failed')
  assert.equal(sessionCookie(replay.cookies), undefined)
  assert.equal(grimmory.callbacks.length, 1)
})

test('provider denial and upstream refusal end on the fixed failure page', async (t) => {
  const { call, start, grimmory } = await setup(t)
  const denied = await start()
  const response = await call('/oauth2-callback?error=access_denied&state=' + denied.state, { cookie: denied.cookie })
  assert.equal(response.status, 303)
  assert.equal(response.location, '/?signin=sso-failed')
  assert.equal((await call('/oauth2-callback?code=good&state=' + denied.state, { cookie: denied.cookie })).location, '/?signin=sso-failed')
  assert.equal(grimmory.callbacks.length, 0)

  const refused = await start()
  const rejected = await call('/oauth2-callback?code=bad&state=' + refused.state, { cookie: refused.cookie })
  assert.equal(rejected.location, '/?signin=sso-failed')
  assert.equal(sessionCookie(rejected.cookies), undefined)
})

test('native flow requires its own state, the exact redirect URI and returns only Enve tokens', async (t) => {
  const { call, start, grimmory } = await setup(t)
  const issued = await call('/native/state', { body: {} })
  assert.equal(issued.status, 200)
  assert.deepEqual(Object.keys(issued.data).sort(), ['authorizationEndpoint', 'state'])
  assert.equal(issued.data.authorizationEndpoint, authorizationEndpoint)
  const body = {
    code: 'good',
    codeVerifier: 'v'.repeat(64),
    nonce: 'native-nonce',
    state: issued.data.state,
    clientKind: 'native',
    redirectUri: nativeRedirect,
  }

  for (const change of [
    { redirectUri: nativeRedirect + '/' },
    { redirectUri: 'com.enve.library://oauth2-callback?x=1' },
    { redirectUri: origin + '/oauth2-callback' },
    { clientKind: 'browser' },
    { codeVerifier: 'short' },
    { code: 'x'.repeat(2049) },
    { nonce: 'has space' },
    { extra: true },
  ])
    assert.equal((await call('/native/finish', { body: { ...body, ...change } })).status, 400, JSON.stringify(change))

  const browser = await start()
  assert.equal((await call('/native/finish', { body: { ...body, state: browser.state } })).status, 401)
  assert.equal(grimmory.callbacks.length, 0)

  const done = await call('/native/finish', { body })
  assert.equal(done.status, 200)
  assert.deepEqual(Object.keys(done.data).sort(), ['accessToken', 'mode', 'refreshToken', 'user'])
  assert.equal(done.data.mode, 'login')
  assert.deepEqual(done.data.user, { id: 7, username: 'reader' })
  assert.ok(!done.raw.includes('UP-'))
  assert.equal(grimmory.callbacks[0].body.redirectUri, nativeRedirect)
  assert.equal(grimmory.callbacks[0].origin, origin)
  assert.deepEqual((await call('/me', { token: done.data.accessToken })).data, { user: 7 })

  assert.equal((await call('/native/finish', { body })).status, 401)
  assert.equal(grimmory.callbacks.length, 1)
  const browserAfter = await call('/oauth2-callback?code=good&state=' + issued.data.state, { cookie: browser.cookie })
  assert.equal(browserAfter.location, '/?signin=sso-failed')
})

test('expired flows are refused and active flows are bounded', async (t) => {
  const { db, call } = await setup(t)
  const issued = await call('/native/state', { body: {} })
  db.prepare('UPDATE oidc_flows SET expires=?').run(Date.now() - 1)
  const body = { code: 'good', codeVerifier: 'v'.repeat(43), nonce: 'n', state: issued.data.state, clientKind: 'native', redirectUri: nativeRedirect }
  assert.equal((await call('/native/finish', { body })).status, 401)

  const insert = db.prepare("INSERT INTO oidc_flows VALUES(?, 'native', NULL, NULL, NULL, ?)")
  for (let index = 0; index < 256; index++) insert.run('filler' + index, Date.now() + 60000)
  assert.equal((await call('/native/state', { body: {} })).status, 429)
  assert.equal((await call('/start')).status, 429)
  db.prepare('UPDATE oidc_flows SET expires=?').run(Date.now() - 1)
  assert.equal((await call('/native/state', { body: {} })).status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM oidc_flows').get().count, 1)
})
