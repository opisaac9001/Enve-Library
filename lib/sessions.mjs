import { randomBytes } from 'node:crypto'
import { check, digest } from './common.mjs'

const hour = 3600000
const token = () => randomBytes(32).toString('base64url')

export function sessions(db, upstream, secure) {
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, username TEXT,
    access TEXT UNIQUE, refresh TEXT UNIQUE, expires INTEGER, renewBy INTEGER,
    upstreamAccess TEXT, upstreamRefresh TEXT
  ); CREATE INDEX IF NOT EXISTS expiry ON sessions(renewBy)`)
  const renewing = new Map()
  const cookie = (res, value, age) =>
    res.setHeader(
      'Set-Cookie',
      'enve=' + value + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age + (secure ? '; Secure' : ''),
    )

  async function send(path, access, body, range, signal) {
    try {
      return await fetch(upstream + '/api/v1/' + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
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

  async function json(response) {
    if (!response.ok) {
      await response.body?.cancel()
      check(
        false,
        [400, 401, 403, 404, 409, 429].includes(response.status) ? response.status : 502,
        'Grimmory declined the request',
      )
    }
    return response.json()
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

  function client(row) {
    async function request(path, range, signal) {
      const response = await send(path, row.upstreamAccess, undefined, range, signal)
      if (response.status !== 401) return response
      await response.body?.cancel()
      if (!renewing.has(row.id))
        renewing.set(
          row.id,
          renew(row).finally(() => renewing.delete(row.id)),
        )
      row.upstreamAccess = await renewing.get(row.id)
      return send(path, row.upstreamAccess, undefined, range, signal)
    }
    return { user: row.user, username: row.username, request, get: async (path) => json(await request(path)) }
  }

  async function login(body, res) {
    const { username, password, clientKind } = body
    check(typeof username === 'string' && username.trim() && typeof password === 'string' && password)
    check(['browser', 'native'].includes(clientKind))
    const browser = clientKind === 'browser'
    const pair = await json(await send('auth/login', null, { username, password }))
    check(pair.accessToken && pair.refreshToken, 401, 'Sign in failed')
    const { id, username: name } = await json(await send('users/me', pair.accessToken))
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
      pair.accessToken,
      pair.refreshToken,
    )
    const user = { id, username: name }
    if (browser) {
      cookie(res, accessToken, 43200)
      return { user }
    }
    return { accessToken, refreshToken, user }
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
  async function logout(req, res, body) {
    const native = typeof body.refreshToken === 'string'
    const row = native
      ? db.prepare('DELETE FROM sessions WHERE refresh=? RETURNING *').get(digest(body.refreshToken))
      : db.prepare('DELETE FROM sessions WHERE access=? AND refresh IS NULL RETURNING *').get(browserKey(req))
    if (!native) cookie(res, '', 0)
    if (row)
      await send('auth/logout', row.upstreamAccess, { refreshToken: row.upstreamRefresh })
        .then((response) => response.body?.cancel())
        .catch(() => {})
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
  return { login, refresh, logout, authenticate }
}
