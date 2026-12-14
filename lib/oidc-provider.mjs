import * as oidc from 'openid-client'
import { check, digest } from './common.mjs'

function https(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.href.includes('#')
  } catch {
    return false
  }
}

export function identityProvider({ issuer, clientId, secret, fetcher = fetch }) {
  check(https(issuer) && !issuer.includes('?') && !issuer.includes('/.well-known/'), 500, 'Set ENVE_OIDC_ISSUER to the HTTPS issuer URL')
  check(typeof clientId === 'string' && /^[\x21-\x7e]{1,512}$/.test(clientId), 500, 'Set ENVE_OIDC_CLIENT_ID')
  check(secret === undefined || (typeof secret === 'string' && /^[\x21-\x7e]{1,4096}$/.test(secret)), 500, 'Check the OIDC client secret file')
  const key = digest(JSON.stringify([issuer, clientId]))
  const scopes = 'openid profile'
  let pending, expires = 0

  async function request(url, options) {
    const response = await fetcher(url, { ...options, redirect: 'error' })
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      check(length <= 1024 * 1024, 502)
      chunks.push(chunk)
    }
    return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers })
  }

  async function discover() {
    const discovery = await oidc.discovery(new URL(issuer), clientId, undefined, undefined, {
      timeout: 8, [oidc.customFetch]: request,
    })
    const metadata = discovery.serverMetadata()
    check(metadata.issuer === issuer &&
      [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri].every(https), 502)
    const methods = metadata.token_endpoint_auth_methods_supported ?? ['client_secret_basic']
    check(!secret || methods.includes('client_secret_basic') || methods.includes('client_secret_post'), 502)
    const auth = !secret ? oidc.None() : methods.includes('client_secret_basic')
      ? oidc.ClientSecretBasic(secret) : oidc.ClientSecretPost(secret)
    const config = new oidc.Configuration(metadata, clientId, undefined, auth)
    config[oidc.customFetch] = request
    config.timeout = 8
    oidc.enableNonRepudiationChecks(config)
    return { config, endpoint: metadata.authorization_endpoint }
  }

  async function resolve() {
    if (!pending || expires <= Date.now()) {
      expires = Date.now() + 600000
      pending = discover().catch(() => {
        expires = Date.now() + 15000
        check(false, 503, 'Single sign-on is temporarily unavailable')
      })
    }
    return pending
  }

  async function identity({ code, state, codeVerifier, nonce, redirectUri, query }) {
    const { config } = await resolve()
    const callback = new URL(redirectUri)
    callback.search = query ?? new URLSearchParams({ code, state })
    try {
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        expectedState: state, expectedNonce: nonce, pkceCodeVerifier: codeVerifier, idTokenExpected: true,
      })
      const claims = tokens.claims()
      check(claims?.iss === issuer && typeof claims.sub === 'string' && /^[\x20-\x7e]{1,255}$/.test(claims.sub))
      check(claims.azp === undefined || claims.azp === clientId)
      const label = [claims.preferred_username, claims.name, claims.sub].find(value =>
        typeof value === 'string' && value.trim() && value.length <= 255 && !/[\p{Cc}\p{Cf}]/u.test(value))
      return { subject: claims.sub, label: label || claims.sub }
    } catch {
      check(false, 401, 'Single sign-on did not complete')
    }
  }

  return { issuer, key, clientId, scopes, resolve, identity }
}
