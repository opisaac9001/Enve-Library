import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

export function deviceKeys(db, auth) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_keys(
      id INTEGER PRIMARY KEY, user INTEGER, label TEXT, secret TEXT UNIQUE,
      created TEXT, expires INTEGER, kind TEXT NOT NULL,
      session INTEGER REFERENCES sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS keys_user ON device_keys(user);
    CREATE TABLE IF NOT EXISTS koreader_catalog(
      device INTEGER PRIMARY KEY REFERENCES device_keys(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kobo_activity(
      id INTEGER PRIMARY KEY, device INTEGER NOT NULL REFERENCES device_keys(id) ON DELETE CASCADE,
      at INTEGER NOT NULL, action TEXT NOT NULL, status INTEGER NOT NULL, count INTEGER, more INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS activity_device ON kobo_activity(device, id);
    CREATE TABLE IF NOT EXISTS kobo_last_sync(
      device INTEGER PRIMARY KEY REFERENCES device_keys(id) ON DELETE CASCADE, at INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO kobo_last_sync
      SELECT device, MAX(at) FROM kobo_activity WHERE action='sync' AND status=200 AND more=0 GROUP BY device;
    CREATE TABLE IF NOT EXISTS kobo_covers(
      id INTEGER PRIMARY KEY, device INTEGER NOT NULL REFERENCES device_keys(id) ON DELETE CASCADE,
      image TEXT NOT NULL, book INTEGER NOT NULL, UNIQUE(device,image)
    );
    CREATE INDEX IF NOT EXISTS kobo_cover_age ON kobo_covers(device,id);
    CREATE TABLE IF NOT EXISTS kobo_deliveries(
      device INTEGER REFERENCES device_keys(id) ON DELETE CASCADE,
      book INTEGER NOT NULL, version TEXT NOT NULL, PRIMARY KEY (device, book)
    );
    CREATE TABLE IF NOT EXISTS kobo_replacements(
      id INTEGER PRIMARY KEY AUTOINCREMENT, device INTEGER NOT NULL, book INTEGER NOT NULL,
      downloaded TEXT NOT NULL, revision TEXT NOT NULL, confirmed TEXT, UNIQUE(device,book),
      FOREIGN KEY(device, book) REFERENCES kobo_deliveries(device, book) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kobo_chapters(
      device INTEGER NOT NULL, book INTEGER NOT NULL, href TEXT NOT NULL,
      hash TEXT NOT NULL, spans TEXT NOT NULL, PRIMARY KEY(device, book, href),
      FOREIGN KEY(device, book) REFERENCES kobo_deliveries(device, book) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS kobo_position_receipts(
      device INTEGER NOT NULL, book INTEGER NOT NULL, updated TEXT NOT NULL, cursor TEXT,
      PRIMARY KEY(device, book),
      FOREIGN KEY(device, book) REFERENCES kobo_deliveries(device, book) ON DELETE CASCADE
    );
  `)

  async function confirm(client, password, kind) {
    check(typeof password === 'string' && password.length > 0 && password.length <= 4096)
    const login = await auth.confirmScoped(client, password).catch(error => {
      check(error.status !== 401, 403, 'Check your library password')
      throw error
    })
    const permissions = login.user.permissions ?? {}
    const required = { opds: 'canAccessOpds', koreader: 'canSyncKoReader', kobo: 'canSyncKobo' }
    check(permissions.admin || permissions[required[kind]], 403)
    return login
  }

  async function create(client, body, kind = 'opds') {
    const label = text(body.label, 80)
    const login = await confirm(client, body.password, kind)
    if (kind === 'kobo') {
      let settings = await client.get('kobo-settings')
      if (!settings.token) settings = await client.put('kobo-settings/token')
      if (!settings.syncEnabled) await client.put('kobo-settings', {
        syncEnabled: true,
        autoAddToShelf: Boolean(settings.autoAddToShelf),
      })
    }
    const password = randomBytes(32).toString('base64url')
    const credential = kind === 'koreader' ? createHash('md5').update(password).digest('hex') : password
    return transaction(db, () => {
      const now = Date.now()
      const existing = db.prepare('SELECT count(*) count FROM device_keys WHERE user=? AND expires>?').get(client.user, now)
      check(existing.count < 8, 409, 'Revoke a feed key before creating another')
      const { session, expires } = auth.storeScoped(login)
      const created = new Date(now).toISOString()
      const result = db.prepare('INSERT INTO device_keys(user,label,secret,created,expires,session,kind) VALUES(?,?,?,?,?,?,?)')
        .run(client.user, label, digest(credential), created, expires, session, kind)
      if (kind === 'koreader' && body.catalog === true)
        db.prepare('INSERT INTO koreader_catalog VALUES(?)').run(result.lastInsertRowid)
      return { id: Number(result.lastInsertRowid), label, username: 'enve', password, expires }
    })
  }

  function list(client, kind = 'opds') {
    const rows = db.prepare('SELECT id,label,created,expires FROM device_keys WHERE user=? AND kind=? AND expires>? ORDER BY id')
      .all(client.user, kind, Date.now())
    if (kind === 'koreader') {
      const granted = db.prepare('SELECT 1 FROM koreader_catalog WHERE device=?')
      for (const row of rows) if (granted.get(row.id)) row.catalog = true
    }
    if (kind === 'kobo') {
      const last = db.prepare('SELECT at FROM kobo_last_sync WHERE device=?')
      for (const row of rows) row.lastSync = last.get(row.id)?.at ?? null
    }
    return rows
  }

  async function renameKobo(client, id, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    const label = text(body.label, 80)
    check(!/[\r\n\t]/.test(label))
    const row = db.prepare("SELECT label,created FROM device_keys WHERE user=? AND kind='kobo' AND id=? AND expires>?")
      .get(client.user, integer(id), Date.now())
    check(row, 404)
    check(body.created === row.created && body.previousLabel === row.label, 409, 'Reader changed')
    db.prepare('UPDATE device_keys SET label=? WHERE id=?').run(label, id)
    return { id, label }
  }

  async function renewKobo(client, id, body) {
    integer(id)
    integer(body.expires)
    check(typeof body.created === 'string')
    const current = db.prepare("SELECT session,created,expires FROM device_keys WHERE id=? AND user=? AND kind='kobo' AND expires>?")
    const key = current.get(id, client.user, Date.now())
    check(key, 404)
    check(key.expires === body.expires && key.created === body.created, 409, 'Reader changed')
    const login = await confirm(client, body.password, 'kobo')
    return transaction(db, () => {
      const { session, expires } = auth.storeScoped(login)
      const updated = db.prepare(`UPDATE device_keys SET session=?,expires=?
        WHERE id=? AND user=? AND kind='kobo' AND session=? AND expires=? AND expires>?`)
        .run(session, expires, id, client.user, key.session, key.expires, Date.now())
      check(updated.changes === 1 && expires > key.expires, 409, 'Reader changed')
      removeSession.run(key.session)
      return { id, expires }
    })
  }

  const removeSession = db.prepare('DELETE FROM sessions WHERE id=? AND access IS NULL AND refresh IS NULL')

  function revoke(client, id, kind = 'opds') {
    transaction(db, () => {
      const row = db.prepare('DELETE FROM device_keys WHERE user=? AND id=? AND kind=? RETURNING session')
        .get(client.user, integer(id), kind)
      if (row) removeSession.run(row.session)
    })
  }

  function authenticate(req, res, kind = 'opds') {
    let credential
    if (kind === 'opds') {
      const basic = /^Basic ([A-Za-z0-9+/]{1,200}={0,2})$/i.exec(req.headers.authorization ?? '')
      credential = basic && /^enve:([A-Za-z0-9_-]{43})$/.exec(Buffer.from(basic[1], 'base64').toString('utf8'))?.[1]
    } else if (req.headers['x-auth-user'] === 'enve' && /^[0-9a-f]{32}$/i.test(req.headers['x-auth-key'] ?? '')) {
      credential = req.headers['x-auth-key'].toLowerCase()
    }
    const row = credential && db.prepare('SELECT id,session FROM device_keys WHERE secret=? AND kind=? AND expires>?')
      .get(digest(credential), kind, Date.now())
    if (!row) {
      if (kind === 'opds') res.setHeader('WWW-Authenticate', 'Basic realm="Enve Library OPDS", charset="UTF-8"')
      check(false, 401, 'Use an Enve Library device key')
    }
    const client = auth.scopedClient(row.session)
    if (kind === 'koreader') client.syncKey = row.id
    return client
  }

  function authenticateKobo(secret) {
    const row = db.prepare("SELECT session FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?")
      .get(digest(secret), Date.now())
    check(row, 401, 'Use an Enve Library Kobo key')
    return auth.scopedClient(row.session)
  }

  const record = db.prepare(`
    INSERT INTO kobo_activity(device, at, action, status, count, more)
    SELECT id, ?, ?, ?, ?, ? FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?
    RETURNING device
  `)
  const prune = db.prepare(`
    DELETE FROM kobo_activity WHERE id IN
      (SELECT id FROM kobo_activity WHERE device=? ORDER BY id DESC LIMIT -1 OFFSET 30)
    AND id NOT IN (SELECT id FROM kobo_activity WHERE device=? AND status>=400 ORDER BY id DESC LIMIT 30)
  `)

  function recordKoboActivity(secret, action, status, count, more) {
    const now = Date.now()
    transaction(db, () => {
      const row = record.get(now, action, status, count, Number(more), digest(secret), now)
      if (!row) return
      if (action === 'sync' && status === 200 && !more)
        db.prepare('INSERT OR REPLACE INTO kobo_last_sync VALUES(?,?)').run(row.device, now)
      prune.run(row.device, row.device)
    })
  }

  async function koboActivity(client, query) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    for (const key of query.keys()) check(['deviceId', 'failures'].includes(key) && query.getAll(key).length === 1)
    const failures = query.get('failures') ?? 'false'
    check(failures === 'true' || failures === 'false')
    const device = query.get('deviceId')
    if (device !== null) check(/^[1-9]\d*$/.test(device) && Number.isSafeInteger(Number(device)))
    return db.prepare(`
      SELECT k.label AS device, a.at, a.action, a.status, a.count, a.more
      FROM device_keys k JOIN kobo_activity a ON a.device=k.id
      WHERE k.user=? AND k.kind='kobo' AND k.expires>? AND (? IS NULL OR k.id=?) AND a.status>=?
      ORDER BY a.id DESC LIMIT 30
    `).all(client.user, Date.now(), device, device, failures === 'true' ? 400 : 0)
      .map((row) => ({ ...row, more: !!row.more }))
  }

  const coverDevice = db.prepare("SELECT id FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?")
  const insertCover = db.prepare('INSERT OR REPLACE INTO kobo_covers(device,image,book) VALUES(?,?,?)')
  function rememberKoboCovers(secret, covers) {
    transaction(db, () => {
      const device = coverDevice.get(digest(secret), Date.now())?.id
      check(device, 401)
      for (const [image, book] of covers) insertCover.run(device, image, book)
      db.prepare(`DELETE FROM kobo_covers WHERE device=? AND id <= (
        SELECT id FROM kobo_covers WHERE device=? ORDER BY id DESC LIMIT 1 OFFSET 50000
      )`).run(device, device)
    })
  }

  function koboCover(secret, image) {
    const device = coverDevice.get(digest(secret), Date.now())?.id
    check(device, 401)
    return db.prepare('SELECT book FROM kobo_covers WHERE device=? AND image=?').get(device, image)?.book
  }

  const rememberDelivery = db.prepare(`
    INSERT INTO kobo_deliveries (device, book, version)
    SELECT id, ?, ? FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?
    ON CONFLICT(device, book) DO UPDATE SET version=excluded.version RETURNING device
  `)
  const delivered = db.prepare(`
    SELECT device, version, downloaded, revision IS NOT NULL AND confirmed IS NULL AS pending
    FROM kobo_deliveries LEFT JOIN kobo_replacements USING(device,book)
    JOIN device_keys ON device_keys.id=kobo_deliveries.device
    WHERE device_keys.secret=? AND device_keys.expires>? AND book=?
  `)
  const clear = db.prepare('DELETE FROM kobo_chapters WHERE device=? AND book=?')
  const add = db.prepare('INSERT INTO kobo_chapters VALUES(?,?,?,?,?)')
  const lookup = db.prepare('SELECT hash, spans FROM kobo_chapters WHERE device=? AND book=? AND href=?')
  function rememberKoboDelivery(secret, book, version, chapters) {
    transaction(db, () => {
      const key = digest(secret)
      const now = Date.now()
      const prior = delivered.get(key, now, book)
      const replaced = prior && (prior.version !== version || chapters.some((chapter) => {
        const previous = lookup.get(prior.device, book, chapter.href)
        return previous && (previous.hash !== chapter.hash || previous.spans !== JSON.stringify(chapter.spans))
      }))
      if (replaced) db.prepare('DELETE FROM kobo_deliveries WHERE device=? AND book=?').run(prior.device, book)
      const row = rememberDelivery.get(book, version, key, now)
      if (!row) return
      if (replaced) db.prepare('INSERT INTO kobo_replacements(device,book,downloaded,revision) VALUES(?,?,?,?)')
        .run(row.device, book, new Date(now).toISOString(), randomUUID())
      clear.run(row.device, book)
      db.prepare('DELETE FROM kobo_position_receipts WHERE device=? AND book=?').run(row.device, book)
      for (const chapter of chapters)
        add.run(row.device, book, chapter.href, chapter.hash, JSON.stringify(chapter.spans))
    })
  }
  function koboDelivery(secret, book) {
    const row = delivered.get(digest(secret), Date.now(), book)
    if (!row) return
    return {
      device: row.device,
      version: row.version,
      pending: !!row.pending,
      replacedAt: row.downloaded,
      chapter(href) {
        const entry = lookup.get(row.device, book, href)
        if (entry) return { hash: entry.hash, spans: JSON.parse(entry.spans) }
      },
    }
  }
  function acknowledgeKoboPositions(device, cursor) {
    if (cursor) db.prepare('UPDATE kobo_position_receipts SET cursor=NULL WHERE device=? AND cursor=?')
      .run(device, digest(cursor))
  }

  function pendingKoboPositions(secret) {
    const key = db.prepare("SELECT id, user FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?")
      .get(digest(secret), Date.now())
    if (!key) return []
    return db.prepare(`
      SELECT d.device, d.book, d.version, json_extract(p.data, '$.text.updatedAt') AS edited
      FROM kobo_deliveries d JOIN progress p ON p.user=? AND p.version=d.version AND p.book=d.book
      LEFT JOIN kobo_position_receipts r ON r.device=d.device AND r.book=d.book
      WHERE d.device=? AND json_type(p.data,'$.text.locator')='object'
        AND NOT EXISTS (SELECT 1 FROM kobo_replacements x WHERE x.device=d.device AND x.book=d.book AND x.confirmed IS NULL)
        AND json_extract(p.data,'$.text.source') IS NOT 'kobo'
        AND (r.updated IS NULL OR r.cursor IS NOT NULL OR r.updated < json_extract(p.data,'$.text.updatedAt'))
      ORDER BY p.updated DESC LIMIT 8
    `).all(key.user, key.id)
  }

  function offerKoboPosition({ device, book, version, edited }, cursor) {
    db.prepare(`
      INSERT INTO kobo_position_receipts
      SELECT device, book, ?, ? FROM kobo_deliveries WHERE device=? AND book=? AND version=?
      ON CONFLICT(device, book) DO UPDATE SET updated=excluded.updated, cursor=excluded.cursor
      WHERE excluded.updated > updated OR (excluded.updated=updated AND cursor IS NOT NULL)
    `).run(edited, digest(cursor), device, book, version)
  }

  return {
    authenticate, authenticateKobo, create, list, revoke, rememberKoboDelivery, koboDelivery,
    acknowledgeKoboPositions, pendingKoboPositions, offerKoboPosition, recordKoboActivity, koboActivity, renameKobo, renewKobo, rememberKoboCovers, koboCover,
  }
}
