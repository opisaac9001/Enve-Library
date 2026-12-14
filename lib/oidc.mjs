import { createHash, randomBytes } from 'node:crypto'
import { identityProvider } from './oidc-provider.mjs'
import { identityConnections } from './oidc-connections.mjs'
import { HTTPError } from '../vendor/club/http.mjs'
import { check, digest } from './common.mjs'

const lifetime = 300000
const capacity = 256
const callbackPath = '/oauth2-callback'
const nativeRedirect = 'com.enve.library://oauth2-callback'
const failure = '/?signin=sso-failed'
const opaque = /^[\w-]{16,128}$/
const verifierPattern = /^[\w.~-]{43,128}$/
const printable = (value, max) => typeof value === 'string' && value.length <= max && /^[\x21-\x7e]+$/.test(value)
const random = () => randomBytes(32).toString('base64url')
const nativeFields = 'clientKind,code,codeVerifier,nonce,redirectUri,state'

function configured(value, name) {
  let url
  try {
    url = new URL(value)
  } catch {
    check(false, 500, name + ' must be an HTTPS URL')
  }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.hash, 500, name + ' must be an HTTPS URL')
  return url
}

export function oidc({ db, origin, authorizationEndpoint, auth, localOptions, activityLog }) {
  const local = localOptions && identityProvider(localOptions)
  const connections = local && identityConnections(db, auth, local)
  const available = Boolean(local || authorizationEndpoint)
  const endpoint = authorizationEndpoint ? configured(authorizationEndpoint, 'ENVE_OIDC_AUTHORIZATION_ENDPOINT').href : null
  if (available) check(configured(origin, 'PUBLIC_ORIGIN').origin === origin, 500, 'PUBLIC_ORIGIN must be an HTTPS origin')
  const redirectUri = origin + callbackPath
  db.exec(`CREATE TABLE IF NOT EXISTS oidc_flows (
    state TEXT PRIMARY KEY, kind TEXT NOT NULL, binding TEXT, verifier TEXT, nonce TEXT, expires INTEGER NOT NULL
  )`)

  const cookie = (res, value, age) =>
    res.setHeader('Set-Cookie', [
      ...[res.getHeader('Set-Cookie') ?? []].flat(),
      'enve_oidc=' + value + '; HttpOnly; SameSite=Lax; Secure; Path=' + callbackPath + '; Max-Age=' + age,
    ])

  async function provider() {
    if (local) {
      const { endpoint } = await local.resolve()
      return { clientId: local.clientId, scopes: local.scopes, endpoint }
    }
    if (!endpoint) return null
    const settings = await auth.anonymous('public-settings')
    const { clientId, scopes } = settings?.oidcProviderDetails ?? {}
    if (settings?.oidcEnabled !== true || !printable(clientId, 512)) return null
    const requested = typeof scopes === 'string' && scopes.length <= 1024 ? scopes.split(/\s+/).filter(Boolean) : []
    return { clientId, endpoint, scopes: [...new Set(['openid', ...requested])].join(' ') }
  }

  async function enabled() {
    const details = await provider()
    check(details, 404, 'Single sign-on is unavailable')
    return details
  }

  const purge = () => db.prepare('DELETE FROM oidc_flows WHERE expires<=?').run(Date.now())
  const room = kind => {
    purge()
    check(db.prepare('SELECT COUNT(*) AS count FROM oidc_flows').get().count < (local && kind !== 'link' ? capacity - 16 : capacity), 429, 'Too many sign-in attempts')
  }

  const purpose = kind => local ? digest(JSON.stringify([local.key, origin, kind])) : kind
  async function begin(kind, binding, verifier, nonce) {
    room(kind)
    const state = local ? random() : (await auth.anonymous('auth/oidc/state')).state
    check(typeof state === 'string' && opaque.test(state), 502)
    room(kind)
    db.prepare('INSERT INTO oidc_flows VALUES(?,?,?,?,?,?)').run(
      digest(state),
      purpose(kind),
      binding,
      verifier,
      nonce,
      Date.now() + lifetime,
    )
    return state
  }

  const consume = (kind, state, binding) =>
    db
      .prepare('DELETE FROM oidc_flows WHERE state=? AND kind=? AND binding IS ? AND expires>? RETURNING verifier, nonce')
      .get(digest(state), purpose(kind), binding, Date.now())

  async function options() {
    let details = null
    try {
      details = await provider()
    } catch (error) {
      if (!(error instanceof HTTPError)) throw error
    }
    return {
      oidcProviders: details
        ? [{ slug: 'enve', enabled: true, clientId: details.clientId, scopes: details.scopes }]
        : [],
    }
  }

  async function authorize(res, kind) {
    const { clientId, scopes, endpoint } = await enabled()
    const key = random(),
      verifier = random(),
      nonce = random()
    const state = await begin(kind, digest(key), verifier, nonce)
    const target = new URL(endpoint)
    const parameters = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopes,
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }
    for (const [name, value] of Object.entries(parameters)) target.searchParams.set(name, value)
    cookie(res, key, lifetime / 1000)
    if (kind === 'link') target.searchParams.set('prompt', 'select_account')
    return { authorizationUrl: target.href, state, expires: Date.now() + lifetime }
  }

  async function startBrowser(req, res) {
    const { authorizationUrl } = await authorize(res, 'browser')
    res.writeHead(302, { Location: authorizationUrl })
    res.end()
  }

  function connection(client, action, body, res) {
    check(connections, 404)
    return connections.manage(client, action, body, () => authorize(res, 'link'))
  }

  async function finishBrowser(req, res, query) {
    const key = req.headers.cookie?.match(/(?:^|; *)enve_oidc=([\w-]{43})(?:;|$)/)?.[1]
    const single = (name) => (query.getAll(name).length === 1 ? query.get(name) : undefined)
    const state = single('state'),
      code = single('code')
    cookie(res, '', 0)
    let location = failure
    if (available && key && state && opaque.test(state)) {
      const link = local && consume('link', state, digest(key))
      if (link) location = '/?signin=sso-link-failed'
      const flow = link || consume('browser', state, digest(key))
      if (flow && !query.has('error') && code && printable(code, 2048)) {
        try {
          const fields = { code, codeVerifier: flow.verifier, redirectUri, nonce: flow.nonce, state }
          if (local) {
            if (link) connections.stage(state, await local.identity({ ...fields, query }))
            else {
              const login = async () => connections.signIn(await local.identity({ ...fields, query }), true, res)
              if (activityLog) await activityLog.signIn('oidc', login)
              else await login()
            }
          } else await auth.sso(fields, origin, 'browser', res)
          location = link ? '/?signin=sso-review' : '/'
        } catch (error) {
          if (!(error instanceof HTTPError)) throw error
          if (local && !link && error.status === 403) location = '/?signin=sso-unlinked'
        }
      }
    }
    res.writeHead(303, { Location: location })
    res.end()
  }

  async function nativeState() {
    const { endpoint } = await enabled()
    return { state: await begin('native', null, null, null), authorizationEndpoint: endpoint }
  }

  async function finishNative(req, res, body) {
    check(available, 404, 'Single sign-on is unavailable')
    const { code, codeVerifier, nonce, state, clientKind, redirectUri: target } = body
    const fields = Object.keys(body).filter(name => name !== 'deviceLabel' && !(local && name === 'iss')).sort().join()
    if (local && body.iss !== undefined) check(body.iss === local.issuer, 401)
    const label = body.deviceLabel
    check(fields === nativeFields && (label === undefined || (typeof label === 'string' && /^[\x20-\x7e]{1,120}$/.test(label))))
    check(clientKind === 'native' && target === nativeRedirect)
    check(
      printable(code, 2048) &&
        typeof codeVerifier === 'string' &&
        verifierPattern.test(codeVerifier) &&
        printable(nonce, 256) &&
        typeof state === 'string' &&
        opaque.test(state),
    )
    check(consume('native', state, null), 401, 'Sign-in expired')
    const fieldsForProvider = { code, codeVerifier, redirectUri: target, nonce, state }
    if (local && body.iss) fieldsForProvider.query = new URLSearchParams({ code, state, iss: body.iss })
    const session = local
      ? await connections.signIn(await local.identity(fieldsForProvider), false, res)
      : await auth.sso(fieldsForProvider, origin, 'native', res)
    return { mode: 'login', ...session }
  }

  return { options, startBrowser, finishBrowser, nativeState, finishNative, connection }
}
