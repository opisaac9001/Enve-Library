import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createSnapshot } from '../lib/backup-files.mjs'
import { identityProvider } from '../lib/oidc-provider.mjs'
import { fixture, password } from './standalone-fixture.mjs'

const origin = 'https://library.example'
const issuer = 'https://identity.example/home'
const native = 'com.enve.library://oauth2-callback'
const base = 'auth/oidc/connection'
const clientId = 'library'
const secret = 'fixture'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const cookie = (res, key = 'enve') => res.headers.getSetCookie().find(c => c.startsWith(key + '='))?.split(';')[0]

async function setup(t, metadata = {}) {
  const env = await fixture(t)
  const idp = { claims: {}, grants: [] }
  async function fetcher(url, options) {
    if (String(url) === issuer + '/.well-known/openid-configuration') return Response.json({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      jwks_uri: issuer + '/keys', ...metadata,
    })
    if (String(url) === issuer + '/keys') return Response.json({
      keys: [{ ...publicKey.export({ format: 'jwk' }), use: 'sig', kid: 'a', alg: 'RS256' }],
    })
    assert.equal(String(url), issuer + '/token')
    assert.equal(new Headers(options.headers).get('Authorization'), 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'))
    const grant = Object.fromEntries(new URLSearchParams(options.body))
    idp.grants.push(grant)
    const iat = Math.floor(Date.now() / 1000)
    const jwt = encode({ alg: 'RS256', kid: 'a' }) + '.' + encode({
      iss: issuer, sub: 'reader-42', preferred_username: 'Mira', email: 'reader@example.invalid',
      aud: clientId, nonce: idp.nonce, iat, exp: iat + 300, ...idp.claims,
    })
    const signature = sign('sha256', Buffer.from(jwt), privateKey)
    if (idp.damaged) signature[0] ^= 1
    return Response.json({ token_type: 'Bearer', access_token: 'provider-token', refresh_token: 'provider-refresh',
      id_token: jwt + '.' + signature.toString('base64url') })
  }
  await env.start({ username: 'admin', password, oidc: { issuer, clientId, secret, fetcher } }, undefined, { origin })
  async function request(path, session, body, status = 200) {
    const res = await fetch(new URL(path, env.url()), {
      method: body ? 'POST' : 'GET', redirect: 'manual', body: JSON.stringify(body),
      headers: { ...(session && { Cookie: session }), ...(body && { 'Content-Type': 'application/json', Origin: origin }) },
    })
    assert.equal(res.status, status, path + ' returned ' + res.status)
    return res
  }
  const browser = async (username = 'admin') => cookie(await request('auth/login', null, { username, password, clientKind: 'browser' }))
  const view = async session => (await request(base, session)).json()
  async function start(session) {
    const res = session ? await request(base + '/start', session, { password, revision: (await view(session)).revision })
      : await request('auth/oidc/start', null, undefined, 302)
    const params = new URL(session ? (await res.json()).authorizationUrl : res.headers.get('location')).searchParams
    const key = cookie(res, 'enve_oidc')
    assert.ok(key)
    assert.equal(params.get('redirect_uri'), origin + '/oauth2-callback')
    assert.equal(params.get('code_challenge_method'), 'S256')
    async function finish(result, binding = key, extra = '') {
      idp.nonce = params.get('nonce')
      const response = await request('/oauth2-callback?code=once&state=' + params.get('state') + extra, binding, undefined, 303)
      assert.equal(response.headers.get('location'), result === '/' ? '/' : '/?signin=' + result)
      return cookie(response)
    }
    return { finish, params }
  }
  async function link(session) {
    const { finish } = await start(session)
    await finish('sso-review')
    const { pending } = await view(session)
    return (await request(base + '/confirm', session, { revision: pending.revision })).json()
  }
  const post = (path, body, status = 200) => env.api(path, { method: 'POST', body, status })
  async function mobile() {
    const { state, authorizationEndpoint } = await post('auth/oidc/enve/state', {})
    assert.equal(authorizationEndpoint, issuer + '/authorize')
    idp.nonce = 'one-nonce'
    return { clientKind: 'native', code: 'native-code', codeVerifier: 'a'.repeat(43), nonce: idp.nonce,
      state, redirectUri: native, deviceLabel: 'Enve Book Player for iOS' }
  }
  return { ...env, browser, view, request, start, link, mobile, post, idp }
}

test('standalone linking requires password, browser binding, verified identity and same-session approval', async t => {
  const { api, browser, view, request, start, idp, link, login } = await setup(t)
  assert.ok((await api('enve')).features.includes('standalone-oidc-v1'))
  assert.deepEqual(await api('auth/login-options'), { oidcProviders: [{ slug: 'enve', clientId, scopes: 'openid profile', enabled: true }] })
  const first = await browser()
  const other = await browser()
  await api(base, { token: await login('admin'), status: 403 })
  await request(base + '/start', first, undefined, 405)
  await request(base + '/start', first, { revision: (await view(first)).revision, password: 'wrong' }, 403)
  const { finish, params } = await start(first)
  await finish('sso-failed', other)
  assert.equal(idp.grants.length, 0)
  assert.equal(await finish('sso-review'), undefined)
  await finish('sso-failed')
  assert.equal(idp.grants.length, 1)
  assert.equal(createHash('sha256').update(idp.grants[0].code_verifier).digest('base64url'), params.get('code_challenge'))
  const { pending, linked } = await view(first)
  assert.equal(linked, false)
  assert.equal(pending.label, 'Mira')
  assert.equal((await view(other)).pending, undefined)
  await request(base + '/confirm', other, { revision: pending.revision }, 409)
  await request(base + '/cancel', first, { revision: pending.revision })
  await request(base + '/confirm', first, { revision: pending.revision }, 409)
  assert.equal(await (await start()).finish('sso-unlinked'), undefined)
  assert.equal((await link(first)).linked, true)
  const signedIn = await (await start()).finish('/')
  assert.ok(signedIn)
  assert.equal((await (await request('auth/me', signedIn)).json()).username, 'admin')
})

test('native SSO returns only Enve credentials and disconnect revokes browser and mobile sessions', async t => {
  const { api, browser, request, link, mobile, post, idp } = await setup(t)
  const session = await browser()
  const { revision } = await link(session)
  const callback = 'auth/oidc/callback'
  const body = await mobile()
  await post(callback, { ...body, redirectUri: origin }, 400)
  await post(callback, { ...body, iss: 'https://wrong.example' }, 401)
  const result = await post(callback, body)
  assert.equal(result.mode, 'login')
  assert.deepEqual(result.user, { id: 1, username: 'admin' })
  assert.doesNotMatch(JSON.stringify(result), /provider-|fixture/)
  assert.equal(idp.grants.at(-1).redirect_uri, native)
  assert.equal(idp.grants.at(-1).code_verifier, body.codeVerifier)
  await post(callback, body, 401)
  const fresh = await post('auth/refresh', { refreshToken: result.refreshToken })
  assert.equal((await api('auth/me', { token: fresh.accessToken })).id, 1)
  const android = await post(callback, { ...await mobile(), deviceLabel: 'Enve Book Player for Android' })
  await request(base + '/remove', session, { password, revision: 'stale' }, 409)
  const removed = await request(base + '/remove', session, { password, revision }, 204)
  assert.equal(cookie(removed), 'enve=')
  await request('auth/me', session, undefined, 401)
  for (const pair of [fresh, android]) {
    await api('auth/me', { token: pair.accessToken, status: 401 })
    await post('auth/refresh', { refreshToken: pair.refreshToken }, 401)
  }
  await post(callback, await mobile(), 403)
})

test('signed tokens are checked for issuer, audience, expiration, nonce and signature', async t => {
  const { browser, link, mobile, post, idp } = await setup(t)
  await link(await browser())
  const callback = 'auth/oidc/callback'
  for (const claims of [{ iss: 'https://wrong.example' }, { aud: 'other' }, { exp: 1 }, { nonce: 'wrong' }, { azp: 'other' }]) {
    idp.claims = claims
    await post(callback, await mobile(), 401)
  }
  idp.claims = {}
  idp.damaged = true
  await post(callback, await mobile(), 401)
  idp.damaged = false
  idp.claims = { sub: 'different', email_verified: true }
  await post(callback, await mobile(), 403)
  idp.claims = { preferred_username: 'Renamed' }
  await post(callback, await mobile())
})

test('issuer discovery failure leaves password login available and rejects insecure configuration', async t => {
  for (const value of ['http://identity.example', issuer + '?tenant=2', issuer + '#', 'https://user@identity.example'])
    assert.throws(() => identityProvider({ issuer: value, clientId }), { status: 500 })
  const { api, login } = await setup(t, { jwks_uri: 'http://wrong.example/keys' })
  assert.deepEqual(await api('auth/login-options'), { oidcProviders: [] })
  assert.ok(await login('admin'))
})

test('providers requiring issuer on redirect validate it for browser and native clients', async t => {
  const { browser, start, view, request, mobile, post } = await setup(t, { authorization_response_iss_parameter_supported: true })
  const session = await browser()
  await (await start(session)).finish('sso-link-failed')
  await (await start(session)).finish('sso-review', undefined, '&iss=' + encodeURIComponent(issuer))
  await request(base + '/confirm', session, { revision: (await view(session)).pending.revision })
  await post('auth/oidc/callback', await mobile(), 401)
  await post('auth/oidc/callback', { ...await mobile(), iss: issuer })
})

test('account recovery cancels pending reviews, drops links and prevents identity reassignment', async t => {
  const { login, browser, start, api, request, link, media, data, view, idp } = await setup(t)
  const token = await login('admin')
  const { id } = await api('enve/admin/accounts', { token, method: 'POST', status: 201, body: {
    username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1],
  } })
  const reset = () => api('enve/admin/accounts/' + id + '/password', { token, method: 'POST', body: { password } })
  const admin = await browser()
  const waiting = await start(await browser('reader'))
  await reset()
  await waiting.finish('sso-link-failed')
  const reader = await browser('reader')
  await link(reader)
  await (await start(admin)).finish('sso-link-failed')
  assert.equal((await view(admin)).pending, undefined)
  idp.claims = { sub: 'another' }
  await (await start(admin)).finish('sso-review')
  await createSnapshot({ root: await realpath(media), source: join(data, 'native.sqlite'), data, id: 'test',
    created: new Date().toISOString(), kind: 'manual', signal: new AbortController().signal })
  const db = new DatabaseSync(join(media, 'test', 'library-native.sqlite'), { readOnly: true })
  try {
    for (const table of ['local_oidc_links', 'local_oidc_reviews', 'oidc_flows'])
      assert.equal(db.prepare('SELECT COUNT(*) n FROM ' + table).get().n, 0)
  } finally {
    db.close()
  }
  idp.claims = {}
  await reset()
  await request('auth/me', reader, undefined, 401)
  await (await start()).finish('sso-unlinked')
})
