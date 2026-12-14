import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { check, digest, transaction } from './common.mjs'
import { playerAccessLifetime } from './player-sessions.mjs'
import { decode, encode } from './silo-catalog.mjs'

export function siloUser(account) {
  return {
    id: String(account.id), username: account.username, role: 'user', permissions: [],
    download_allowed: !account.permissions.demoUser && account.permissions.canDownload, password_change_required: false,
  }
}

export function siloAuth(db, auth, native) {
  db.exec(`CREATE TABLE IF NOT EXISTS silo_sessions(
    session INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    access TEXT UNIQUE NOT NULL, refresh TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL)`)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('silo_sessions') WHERE name='publicId'").get()) {
    transaction(db, () => {
      db.exec(`ALTER TABLE silo_sessions ADD COLUMN publicId TEXT;
        ALTER TABLE silo_sessions ADD COLUMN createdAt INTEGER;
        ALTER TABLE silo_sessions ADD COLUMN userAgent TEXT;
        ALTER TABLE silo_sessions ADD COLUMN deviceId TEXT;
        ALTER TABLE silo_sessions ADD COLUMN devicePlatform TEXT;
        ALTER TABLE silo_sessions ADD COLUMN lastSeenAt INTEGER;
        ALTER TABLE silo_sessions ADD COLUMN linkKey BLOB;
        CREATE UNIQUE INDEX silo_session_public_id ON silo_sessions(publicId);
        CREATE INDEX silo_session_order ON silo_sessions(createdAt DESC,publicId DESC)`)
      const assign = db.prepare('UPDATE silo_sessions SET publicId=?,createdAt=?,linkKey=randomblob(32) WHERE session=?')
      for (const row of db.prepare('SELECT session,renewBy FROM silo_sessions JOIN sessions ON id=session').all())
        assign.run(randomUUID(), row.renewBy - 30 * 86400000, row.session)
    })
  }
  const access = db.prepare('SELECT session FROM silo_sessions WHERE access=? AND expires>?')
  const refresh = db.prepare('SELECT session FROM silo_sessions WHERE refresh=?')
  const issue = db.prepare(`INSERT INTO silo_sessions(session,access,refresh,expires,publicId,createdAt,userAgent,deviceId,devicePlatform,linkKey)
    VALUES(?,?,?,?,?,?,?,?,?,randomblob(32)) ON CONFLICT(session) DO UPDATE SET
    access=excluded.access, refresh=excluded.refresh, expires=excluded.expires`)
  const seen = db.prepare(`UPDATE silo_sessions SET lastSeenAt=? WHERE session=? AND (lastSeenAt IS NULL OR lastSeenAt<=?)`)
  const active = `SELECT a.publicId,a.session,a.createdAt,a.userAgent,a.deviceId,a.devicePlatform,a.lastSeenAt,s.renewBy
    FROM silo_sessions a JOIN sessions s ON s.id=a.session WHERE s.user=? AND s.renewBy>?`
  const current = db.prepare(`SELECT a.publicId,a.session,a.createdAt,a.userAgent,a.deviceId,a.devicePlatform,
    a.lastSeenAt,a.expires,a.linkKey,s.renewBy FROM silo_sessions a JOIN sessions s ON a.session=s.id
    WHERE a.session=? AND s.user=? AND s.renewBy>?`)
  const list = db.prepare(active +
    ' AND (a.createdAt,a.publicId)<(?,?) ORDER BY a.createdAt DESC,a.publicId DESC LIMIT ?')
  const revoke = db.prepare('DELETE FROM sessions WHERE user=? AND id=(SELECT session FROM silo_sessions WHERE publicId=?)')

  const artwork = db.prepare('SELECT session,linkKey FROM silo_sessions WHERE publicId=?')
  const sign = (key, message) => createHmac('sha256', key).update(message).digest('base64url')

  function describe(row, client) {
    return {
      id: row.publicId, current: row.session === client.sessionId,
      device_name: row.userAgent ?? '', ip_address: '',
      device_id: row.deviceId ?? undefined, device_platform: row.devicePlatform ?? undefined,
      created_at: new Date(row.createdAt).toISOString(), expires_at: new Date(row.renewBy).toISOString(),
      last_seen_at: row.lastSeenAt == null ? null : new Date(row.lastSeenAt).toISOString(),
    }
  }

  function sessions(client, query) {
    const raw = query.get('limit') ?? '50'
    check(/^\d{1,3}$/.test(raw) && +raw >= 1 && +raw <= 200, 422, 'Choose a page size from 1 to 200')
    const limit = +raw
    const now = Date.now()
    const own = current.get(client.sessionId, client.user, now)
    check(own, 401)
    const signature = (time, id) => sign(own.linkKey, 'sessions:' + time + ':' + id)
    let before = Number.MAX_SAFE_INTEGER
    let tie = ''
    if (query.has('cursor')) {
      const { time, id, sig } = decode(query.get('cursor'))
      check(Number.isSafeInteger(time) && typeof id === 'string' && sig === signature(time, id), 400, 'Invalid cursor')
      before = time
      tie = id
    }
    const rows = list.all(client.user, now, before, tie, limit + 1)
    const page = { has_more: rows.length > limit }
    if (page.has_more) {
      rows.pop()
      const { createdAt: time, publicId: id } = rows.at(-1)
      page.next_cursor = encode({ time, id, sig: signature(time, id) })
    }
    return { items: rows.map(row => describe(row, client)), page, current_session: describe(own, client) }
  }

  function grant(session, headers = {}) {
    const client = auth.scopedClient(session)
    const account = native.account(client.user)
    check(account, 401)
    const user = siloUser(account)
    const access_token = randomBytes(32).toString('base64url')
    const refresh_token = randomBytes(32).toString('base64url')
    const now = Date.now()
    const field = (name, max) => headers[name]?.trim().slice(0, max) || null
    issue.run(session, digest(access_token), digest(refresh_token), now + playerAccessLifetime, randomUUID(), now,
      field('x-silo-device-name', 120) || field('user-agent', 256), field('x-silo-device-id', 128), field('x-silo-device-platform', 40))
    return { access_token, refresh_token, expires_in: playerAccessLifetime / 1000, token_type: 'Bearer', user }
  }

  return {
    list: sessions,
    touch(client) {
      const now = Date.now()
      seen.run(now, client.sessionId, now - 60000)
    },
    revoke(client, id) {
      check(revoke.run(client.user, id).changes, 404, 'Sign-in not found')
    },
    posters(client, items) {
      const row = current.get(client.sessionId, client.user, Date.now())
      check(row, 401)
      for (const item of items) {
        const path = item.poster_url
        if (!path) continue
        item.poster_url += '?s=' + row.publicId + '&until=' + row.expires + '&sig=' + sign(row.linkKey, row.expires + ':' + path)
        const series = (item.ebook ?? item.audiobook)?.series
        if (series) series.entries[0].poster_url = item.poster_url
      }
    },
    poster(path, query) {
      const until = Number(query.get('until'))
      const row = artwork.get(query.get('s'))
      check(row && Number.isSafeInteger(until) && until > Date.now(), 401)
      const expected = Buffer.from(sign(row.linkKey, until + ':/api/v2' + path))
      const signature = Buffer.from(query.get('sig') ?? '')
      check(expected.length === signature.length && timingSafeEqual(expected, signature), 401)
      return auth.scopedClient(row.session)
    },
    async login({ username, password, provider }, headers) {
      check(provider == null || provider === '' || provider === 'local', 400, 'Choose the local account provider')
      const user = await native.authenticate(username, password)
      return transaction(db, () => grant(auth.storeScoped({ user, pair: {} }).session, headers))
    },
    renew({ refresh_token }) {
      return transaction(db, () => {
        const row = typeof refresh_token === 'string' && refresh.get(digest(refresh_token))
        check(row, 401, 'Sign in required')
        return grant(row.session)
      })
    },
    identify(req) {
      const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1]
      const row = bearer && access.get(digest(bearer), Date.now())
      check(row, 401, 'Sign in required')
      return auth.scopedClient(row.session)
    },
    logout(client) {
      db.prepare('DELETE FROM sessions WHERE id=?').run(client.sessionId)
      return { success: true }
    },
  }
}
