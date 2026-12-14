import { randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { check, digest } from './common.mjs'

const hour = 3600000
const token = () => randomBytes(32).toString('base64url')

export function sessions(db, upstream, secure, local) {
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, username TEXT,
    access TEXT UNIQUE, refresh TEXT UNIQUE, expires INTEGER, renewBy INTEGER,
    upstreamAccess TEXT, upstreamRefresh TEXT
  ); CREATE INDEX IF NOT EXISTS expiry ON sessions(renewBy)`)
  const renewing = new Map()
  const cookie = (res, value, age) =>
    res.setHeader('Set-Cookie', [
      ...[res.getHeader('Set-Cookie') ?? []].flat(),
      'enve=' + value + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age + (secure ? '; Secure' : ''),
    ])

  async function send(path, access, body, range, signal, extra, method = body ? 'POST' : 'GET', namespace = '/api/v1/') {
    try {
      return await fetch(upstream + namespace + path, {
        method,
        redirect: 'error',
        headers: {
          ...extra,
          ...(access && { Authorization: 'Bearer ' + access }),
          ...(body && { 'Content-Type': 'application/json' }),
          ...(range && { Range: range }),
          'Accept-Encoding': 'identity',
        },
        signal: signal ?? AbortSignal.timeout(20000),
        body: body && JSON.stringify(body),
      })
    } catch {
      check(false, 502, 'Grimmory is unavailable')
    }
  }

  // fetch buffers file-backed bodies in memory, so streamed uploads use node:http with backpressure.
  function transmit(path, access, open, signal) {
    const url = new URL(upstream + '/api/v1/' + path)
    const { body, headers } = open()
    return new Promise((resolve, reject) => {
      let answered = false
      const outgoing = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        method: 'POST',
        signal,
        headers: { ...headers, ...(access && { Authorization: 'Bearer ' + access }), 'Accept-Encoding': 'identity' },
      }, async (response) => {
        answered = true
        let text = ''
        try {
          for await (const chunk of response) if (text.length < 65536) text += chunk
          resolve({ status: response.statusCode, text })
        } catch (error) {
          reject(error)
        } finally {
          if (!outgoing.writableFinished) outgoing.destroy()
        }
      })
      const fail = (error) => {
        body.destroy()
        if (!answered) reject(error)
      }
      outgoing.once('error', fail)
      pipeline(body, outgoing).catch(fail)
    }).catch(() => {
      if (signal.aborted) throw signal.reason
      check(false, 502, 'Grimmory is unavailable')
    })
  }

  async function json(response) {
    if (!response.ok) {
      await response.body?.cancel()
      check(
        false,
        [400, 401, 403, 404, 409, 429].includes(response.status) ? response.status : 502,
        local ? 'Request unavailable' : 'Grimmory declined the request',
      )
    }
    const content = await response.text()
    return content ? JSON.parse(content) : undefined
  }

  async function renew(session) {
    const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(session.id)
    check(row, 401)
    if (row.upstreamAccess !== session.upstreamAccess) return row.upstreamAccess
    const pair = await json(await send('auth/refresh', null, { refreshToken: row.upstreamRefresh }))
    check(pair.accessToken, 401)
    const saved = db
      .prepare('UPDATE sessions SET upstreamAccess=?, upstreamRefresh=? WHERE id=?')
      .run(pair.accessToken, pair.refreshToken || row.upstreamRefresh, row.id)
    check(saved.changes, 401)
    return pair.accessToken
  }

  function client(row, recover = async () => {
    if (!renewing.has(row.id)) renewing.set(row.id, renew(row).finally(() => renewing.delete(row.id)))
    return renewing.get(row.id)
  }) {
    async function request(path, range, signal, method, body, namespace) {
      if (local) return local.handle(row.user, method ?? (body ? 'POST' : 'GET'), path, body, range, signal)
      const response = await send(path, row.upstreamAccess, body, range, signal, undefined, method, namespace)
      if (response.status !== 401) return response
      await response.body?.cancel()
      row.upstreamAccess = await recover()
      return send(path, row.upstreamAccess, body, range, signal, undefined, method, namespace)
    }
    async function upload(path, open, signal) {
      const result = await transmit(path, row.upstreamAccess, open, signal)
      if (result.status !== 401) return result
      row.upstreamAccess = await recover()
      return transmit(path, row.upstreamAccess, open, signal)
    }
    async function metadataTask(id, proposalId, status) {
      check(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
      const path = 'metadata/tasks/' + id
      if (proposalId === undefined) return json(await request(path, undefined, undefined, 'GET', undefined, '/api/'))
      check(Number.isSafeInteger(proposalId) && proposalId > 0 && ['ACCEPTED', 'REJECTED'].includes(status))
      return json(await request(`${path}/proposals/${proposalId}/status?status=${status}`, undefined, undefined, 'POST', undefined, '/api/'))
    }
    return {
      user: row.user,
      username: row.username,
      request,
      upload,
      ...(local && {
        sessionId: row.id,
        browserSession: row.refresh === null && row.access ? row.id : null,
        ingest: input => local.ingest(row.user, input),
        importPage: (library, after) => local.importPage(row.user, library, after),
        applyMetadata: (rows, capture) => local.applyMetadata(row.user, rows, capture),
      }),
      metadataTask,
      get: async (path, signal) => json(await request(path, undefined, signal)),
      put: async (path, body) => json(await request(path, undefined, undefined, 'PUT', body)),
      post: async (path, body) => json(await request(path, undefined, undefined, 'POST', body)),
      patch: async (path, body) => json(await request(path, undefined, undefined, 'PATCH', body)),
    }
  }

  function serviceAccount(credentials) {
    if (local) return async () => {
      const user = await local.authenticate(credentials.username, credentials.password)
      return client({ user: user.id, username: user.username })
    }
    let current, loginPending
    function signIn() {
      loginPending ??= (async () => {
        const pair = await json(await send('auth/login', null, credentials))
        check(pair?.accessToken, 503, 'The Grimmory import account could not sign in')
        const user = await json(await send('users/me', pair.accessToken))
        check(Number.isSafeInteger(user?.id) && !user.permissions?.demoUser &&
          (!current || current.user === user.id), 503, 'The Grimmory import account is unavailable')
        current ??= { user: user.id, username: user.username }
        current.upstreamAccess = pair.accessToken
        return pair.accessToken
      })().finally(() => { loginPending = undefined })
      return loginPending
    }
    return async () => {
      if (!current) await signIn()
      return client(current, signIn)
    }
  }

  async function login(body, res) {
    const { username, password, clientKind } = body
    check(typeof username === 'string' && username.trim() && typeof password === 'string' && password)
    check(['browser', 'native'].includes(clientKind))
    if (local) return open({}, clientKind === 'browser', res, await local.authenticate(username, password))
    return open(await json(await send('auth/login', null, { username, password })), clientKind === 'browser', res)
  }

  async function sso(fields, origin, clientKind, res) {
    check(!local, 404, 'Single sign-on is unavailable')
    const pair = await json(await send('auth/oidc/callback', null, fields, undefined, undefined, { Origin: origin }))
    return open(pair, clientKind === 'browser', res)
  }

  const anonymous = async (path) => local ? undefined : json(await send(path))

  async function confirmScoped(owner, password) {
    if (local) {
      const user = await local.authenticate(owner.username, password)
      check(user.id === owner.user, 403, 'Account mismatch')
      return { pair: {}, user: await owner.get('users/me') }
    }
    const pair = await json(await send('auth/login', null, { username: owner.username, password }))
    check(pair.accessToken && pair.refreshToken, 401, 'Sign in failed')
    const user = await json(await send('users/me', pair.accessToken))
    check(user.id === owner.user && user.username, 403, 'Account mismatch')
    return { pair, user }
  }

  function storeScoped({ pair, user }) {
    const expires = Date.now() + 720 * hour
    db.prepare('DELETE FROM sessions WHERE renewBy <= ?').run(Date.now())
    const result = db.prepare(
      'INSERT INTO sessions(user,username,expires,renewBy,upstreamAccess,upstreamRefresh) VALUES(?,?,?,?,?,?)',
    ).run(user.id, user.username, expires, expires, pair.accessToken ?? null, pair.refreshToken ?? null)
    return { session: Number(result.lastInsertRowid), expires }
  }

  function scopedClient(id) {
    const row = db.prepare('SELECT * FROM sessions WHERE id=? AND access IS NULL AND refresh IS NULL AND renewBy>?')
      .get(id, Date.now())
    check(row, 401, 'Recreate this feed key')
    return client(row)
  }

  async function open(pair, browser, res, localUser) {
    check(localUser || (pair.accessToken && pair.refreshToken), 401, 'Sign in failed')
    const { id, username: name } = localUser ?? await json(await send('users/me', pair.accessToken))
    check(Number.isSafeInteger(id) && name, 502)
    const accessToken = token(),
      refreshToken = token()
    const expires = Date.now() + (browser ? 12 * hour : hour)
    db.prepare('DELETE FROM sessions WHERE renewBy <= ?').run(Date.now())
    db.prepare(
      `INSERT INTO sessions (user,username,access,refresh,expires,renewBy,upstreamAccess,upstreamRefresh)
      VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      name,
      digest(accessToken),
      browser ? null : digest(refreshToken),
      expires,
      browser ? expires : Date.now() + 720 * hour,
      pair.accessToken ?? null,
      pair.refreshToken ?? null,
    )
    const user = { id, username: name }
    if (browser) {
      cookie(res, accessToken, 43200)
      return { user }
    }
    return { accessToken, refreshToken, user }
  }

  function localSession(id, browser, res) {
    check(local, 404)
    const user = local.account(id)
    check(user, 401, 'Sign in failed')
    return open({}, browser, res, user)
  }

  function refresh(body) {
    check(typeof body.refreshToken === 'string', 401)
    const accessToken = token(),
      refreshToken = token()
    const saved = db
      .prepare('UPDATE sessions SET access=?, refresh=?, expires=? WHERE refresh=? AND renewBy>?')
      .run(
        digest(accessToken),
        digest(refreshToken),
        Date.now() + hour,
        digest(body.refreshToken),
        Date.now(),
      )
    check(saved.changes, 401)
    return { accessToken, refreshToken }
  }

  const browserKey = (req) => digest(req.headers.cookie?.match(/(?:^|; *)enve=([^;]+)/)?.[1] ?? '')
  function logout(req, res, body, onLogout) {
    const native = typeof body.refreshToken === 'string'
    // Grimmory logout revokes every upstream grant for the user.
    // Deleting this session discards this Enve device's private upstream pair.
    const ended = native
      ? db.prepare('DELETE FROM sessions WHERE refresh=? RETURNING id').get(digest(body.refreshToken))
      : db.prepare('DELETE FROM sessions WHERE access=? AND refresh IS NULL RETURNING id').get(browserKey(req))
    if (!native) cookie(res, '', 0)
    if (ended) onLogout?.(ended.id)
    return {}
  }

  function authenticate(req) {
    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
    const row = db
      .prepare('SELECT * FROM sessions WHERE access=? AND expires>? AND (refresh IS NULL)=?')
      .get(bearer ? digest(bearer) : browserKey(req), Date.now(), bearer ? 0 : 1)
    check(row, 401, 'Sign in required')
    return client(row)
  }
  return { login, sso, localSession, anonymous, refresh, logout, authenticate, confirmScoped, storeScoped, scopedClient, serviceAccount }
}
