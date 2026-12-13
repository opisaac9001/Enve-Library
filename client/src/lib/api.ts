import type { RefreshResponse } from '@bookorbit/types'
import { i18n } from '@/i18n'

const EXPIRY_SKEW_MS = 30_000
const REFRESH_COOLDOWN_MS = 5_000

const AUTH_PROXY_RELOAD_KEY = 'bookorbit:auth-proxy-reload-at'
const AUTH_PROXY_RELOAD_WINDOW_MS = 15_000

interface TokenClaims {
  sub?: number
  sid?: number
  exp?: number
}

let _accessToken: string | null = null
let _claims: TokenClaims = {}
let _sessionGeneration = 0
let _onAuthFailure: (() => void) | null = null
let _refreshPromise: Promise<string> | null = null
let _refreshController: AbortController | null = null
let _refreshCooldownUntil = 0
let _sawAuthFailure = false
const _authRecoveryListeners = new Set<() => void>()

// These hints only prevent cross-session retries. The server verifies the JWT.
function readClaims(token: string | null): TokenClaims {
  const payload = token?.split('.')[1]
  if (!payload) return {}
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const { exp, sub, sid } = JSON.parse(atob(padded)) as TokenClaims
    return { exp, sub, sid }
  } catch {
    return {}
  }
}

function installToken(token: string | null, claims: TokenClaims) {
  _accessToken = token
  _claims = claims
  _sawAuthFailure = false
  _refreshCooldownUntil = 0
}

export function setAccessToken(token: string | null): void {
  _sessionGeneration++
  _refreshController?.abort()
  _refreshController = null
  _refreshPromise = null
  installToken(token, readClaims(token))
}

export function getSessionScope(): string | null {
  return _claims.sub && _claims.sid ? _claims.sub + ':' + _claims.sid : null
}

export function getSessionGeneration(): number {
  return _sessionGeneration
}

function assertCurrentSession(generation: number) {
  if (generation !== _sessionGeneration) throw new Error('Session changed')
}

export function getAccessToken(): string | null {
  return _accessToken
}

function isTokenStale(): boolean {
  return typeof _claims.exp === 'number' && Date.now() >= _claims.exp * 1000 - EXPIRY_SKEW_MS
}

async function ensureFreshToken(): Promise<void> {
  if (!_accessToken || !isTokenStale()) return
  if (Date.now() < _refreshCooldownUntil) return
  const generation = _sessionGeneration
  try {
    await refreshAccessToken()
  } catch {
    if (generation === _sessionGeneration) _refreshCooldownUntil = Date.now() + REFRESH_COOLDOWN_MS
  }
}

export async function getValidToken(): Promise<string | null> {
  const generation = _sessionGeneration
  await ensureFreshToken()
  return generation === _sessionGeneration ? _accessToken : null
}

/**
 * Fires after a request was rejected as unauthenticated and a later refresh got the session back.
 * Views that gave up during the outage use it to reload; a routine refresh does not fire it.
 */
export function onAuthRecovered(listener: () => void): () => void {
  _authRecoveryListeners.add(listener)
  return () => {
    _authRecoveryListeners.delete(listener)
  }
}

export function setOnAuthFailure(fn: () => void): void {
  _onAuthFailure = fn
}

/**
 * A request that never reached the server: offline, connection refused, DNS failure, blocked origin.
 * `fetch` rejects these with a `TypeError` whose message is the browser's own untranslated English,
 * "Failed to fetch", and plenty of call sites render `reason.message` straight into a toast. The
 * rejection is retagged here, at the one place every request passes through, so no caller can leak it.
 * Session checks also raise it for a status that only means the server could not answer.
 */
export class NetworkError extends Error {
  /** The browser's own wording. Useful in a log line, never in the interface. */
  readonly browserMessage: string

  constructor(browserMessage: string) {
    super(i18n.global.t('errors.network'))
    this.name = 'NetworkError'
    this.browserMessage = browserMessage
  }
}

/**
 * A status that says nothing about the session: the server is restarting, or a proxy with nothing
 * behind it answered instead (the Vite dev proxy reports a refused connection as a bare 500).
 * Reading one of these as "signed out" strands a signed-in reader on the login page.
 */
export function isServerUnavailableStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

/**
 * True when a same-origin request came back redirected elsewhere. With `redirect: 'manual'` this is
 * how an edge auth proxy (Cloudflare Access, an OAuth2 gateway) shows up once its session cookie has
 * expired: it can't be told apart from a logged-out app any other way, since `fetch` either follows the
 * redirect into a CORS failure or throws before the caller ever sees a status code.
 */
export function isAuthProxyRedirect(res: Response): boolean {
  return res.type === 'opaqueredirect'
}

/**
 * A fetch can't complete a proxy's redirect to its login page itself. A full navigation can, so that's
 * the only way through. Normally returns a promise that never settles: the reload is about to tear down this
 * page, and letting the caller's `.then`/`.catch` run first (e.g. routing to the app's own login screen)
 * would just flash the wrong UI for a moment.
 */
export function reloadForAuthProxy(): Promise<never> {
  // If the reload is answered from the service worker cache again (e.g. the network failed), a second
  // reload would loop forever. Give up and let the caller surface an error instead. Without storage
  // the loop can't be detected, so don't risk the reload at all.
  const now = Date.now()
  let lastReload: number
  try {
    lastReload = Number(sessionStorage.getItem(AUTH_PROXY_RELOAD_KEY)) || 0
    sessionStorage.setItem(AUTH_PROXY_RELOAD_KEY, String(now))
  } catch {
    return Promise.reject(new NetworkError('auth proxy redirect'))
  }
  if (now - lastReload < AUTH_PROXY_RELOAD_WINDOW_MS) {
    return Promise.reject(new NetworkError('auth proxy redirect'))
  }
  window.location.reload()
  return new Promise<never>(() => {})
}

export async function fetchWithAuthProxyRecovery(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, { ...init, redirect: 'manual' })
  return isAuthProxyRedirect(res) ? reloadForAuthProxy() : res
}

async function rawFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  if (_accessToken) headers.set('Authorization', `Bearer ${_accessToken}`)
  // Text the server writes (achievement names, the monthly challenge) follows the language picked
  // in Settings, not the browser's, so the page never mixes two.
  if (!headers.has('Accept-Language')) headers.set('Accept-Language', i18n.global.locale.value)
  try {
    return await fetchWithAuthProxyRecovery(input, { ...init, headers, credentials: 'include' })
  } catch (reason) {
    if (reason instanceof TypeError) throw new NetworkError(reason.message)
    throw reason
  }
}

async function attemptRefresh(generation: number, signal: AbortSignal): Promise<string> {
  const res = await rawFetch('/api/v1/auth/refresh', { method: 'POST', signal })
  assertCurrentSession(generation)
  if (!res.ok) throw isServerUnavailableStatus(res.status) ? new NetworkError(`refresh answered ${res.status}`) : new Error('refresh failed')
  const data: RefreshResponse = await res.json()
  assertCurrentSession(generation)
  const claims = readClaims(data.accessToken)
  const sessionId = data.sessionId ?? claims.sid
  // A sibling tab can replace the refresh cookie while this tab still holds the previous user's page.
  if (
    (_claims.sub != null && _claims.sub !== claims.sub) ||
    (_claims.sid != null && _claims.sid !== sessionId) ||
    (claims.sid != null && claims.sid !== sessionId)
  ) {
    setAccessToken(null)
    _onAuthFailure?.()
    throw new Error('Session changed')
  }
  const recovered = _sawAuthFailure
  installToken(data.accessToken, { ...claims, sid: sessionId })
  if (recovered) {
    for (const listener of _authRecoveryListeners) listener()
  }
  return data.accessToken
}

export async function refreshAccessToken(): Promise<string> {
  if (!_refreshPromise) {
    const generation = _sessionGeneration
    _refreshController = new AbortController()
    _refreshPromise = attemptRefresh(generation, _refreshController.signal).finally(() => {
      if (generation === _sessionGeneration) {
        _refreshPromise = null
        _refreshController = null
      }
    })
  }
  return _refreshPromise
}

export async function api(input: RequestInfo | URL, init?: RequestInit & { _isRetry?: boolean }): Promise<Response> {
  const generation = _sessionGeneration
  const isRetry = init?._isRetry
  const { _isRetry: _, ...rest } = init ?? {}
  if (!isRetry) await ensureFreshToken()
  assertCurrentSession(generation)
  const res = await rawFetch(input, rest)
  assertCurrentSession(generation)

  if (res.status !== 401) return res
  _sawAuthFailure = true

  if (isRetry) {
    _onAuthFailure?.()
    throw new Error('Session expired')
  }

  try {
    await refreshAccessToken()
  } catch (reason) {
    assertCurrentSession(generation)
    if (reason instanceof NetworkError) throw reason
    _onAuthFailure?.()
    throw new Error('Session expired')
  }

  assertCurrentSession(generation)
  return api(input, { ...rest, _isRetry: true })
}
