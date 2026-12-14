import { randomBytes, randomUUID } from 'node:crypto'
import { check, integer, transaction } from './common.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const opaqueToken = /^[A-Za-z0-9_-]{43}$/
const limits = {
  state: 'available', allowed: true, mode: 'full_replace', incremental: false, max_page_size: 200,
  max_snapshot_items: 100000, max_snapshot_bytes: 67108864, snapshot_ttl_seconds: 900, max_active_snapshots_per_account: 2,
}
const retainMs = 24 * 60 * 60 * 1000
const opaque = () => randomBytes(32).toString('base64url')
const assigned = account => JSON.stringify([...new Set(account.assignedLibraries.map(library => library.id))].sort((a, b) => a - b))

export function resetSiloProgress(db, user) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='silo_generations'").get()) return
  db.prepare('INSERT OR REPLACE INTO silo_generations VALUES (?,?)').run(user, randomUUID())
  db.prepare('UPDATE silo_snapshots SET expires=min(expires,?) WHERE account=?').run(Date.now(), user)
}

export function siloSnapshots(db, progress) {
  db.exec(`CREATE TABLE IF NOT EXISTS silo_identity (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), installation_id TEXT NOT NULL, generation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS silo_generations (
      account INTEGER PRIMARY KEY REFERENCES local_accounts(id) ON DELETE CASCADE, generation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS silo_snapshots (
      id TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, page_size INTEGER NOT NULL, libraries TEXT NOT NULL, generation TEXT NOT NULL,
      captured INTEGER NOT NULL, expires INTEGER NOT NULL, item_count INTEGER NOT NULL, completion TEXT NOT NULL,
      UNIQUE (account, request_id));
    CREATE INDEX IF NOT EXISTS silo_snapshots_active ON silo_snapshots(account, expires);
    CREATE INDEX IF NOT EXISTS silo_snapshots_expires ON silo_snapshots(expires);
    CREATE INDEX IF NOT EXISTS silo_snapshots_captured ON silo_snapshots(captured);
    CREATE TABLE IF NOT EXISTS silo_snapshot_pages (
      snapshot TEXT NOT NULL REFERENCES silo_snapshots(id) ON DELETE CASCADE, number INTEGER NOT NULL,
      cursor TEXT UNIQUE, items TEXT NOT NULL, PRIMARY KEY (snapshot, number));`)
  db.prepare('INSERT OR IGNORE INTO silo_identity VALUES (1, ?, ?)').run(randomUUID(), randomUUID())

  const identity = db.prepare('SELECT installation_id, generation FROM silo_identity WHERE singleton=1')
  const expirePages = db.prepare('DELETE FROM silo_snapshot_pages WHERE snapshot IN (SELECT id FROM silo_snapshots WHERE expires<=?)')
  const expireSnapshots = db.prepare('DELETE FROM silo_snapshots WHERE captured<=?')
  const byRequest = db.prepare('SELECT * FROM silo_snapshots WHERE account=? AND request_id=?')
  const byOwner = db.prepare('SELECT * FROM silo_snapshots WHERE id=? AND account=?')
  const activeCount = db.prepare('SELECT count(*) AS n FROM silo_snapshots WHERE account=? AND expires>?')
  const insertSnapshot = db.prepare(`INSERT INTO silo_snapshots
    (id, account, request_id, page_size, libraries, generation, captured, expires, item_count, completion)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insertPage = db.prepare('INSERT INTO silo_snapshot_pages (snapshot, number, cursor, items) VALUES (?, ?, ?, ?)')
  const pageAt = db.prepare('SELECT number, cursor, items FROM silo_snapshot_pages WHERE snapshot=? AND number=?')
  const pageBy = db.prepare('SELECT number, cursor, items FROM silo_snapshot_pages WHERE snapshot=? AND cursor=?')
  const current = db.prepare(`SELECT count(*) AS n FROM json_each(?) j
    JOIN catalog_books b ON b.id=json_extract(j.value,'$.id')
    LEFT JOIN local_file_originals o ON o.book=b.id
    WHERE json_extract(j.value,'$.version')=silo_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)
      AND b.library IN (SELECT value FROM json_each(?))`)
  const { installation_id, generation: initial } = identity.get()
  const latest = db.prepare('SELECT generation FROM silo_generations WHERE account=?')
  const generation = account => latest.get(account.id)?.generation ?? initial
  const capabilities = account => ({ ...limits, installation_id, generation: generation(account) })

  function validate(account, snapshot) {
    check(snapshot.expires > Date.now() && snapshot.generation === generation(account), 409, 'Snapshot expired')
    check(snapshot.libraries === assigned(account), 409, 'Library access changed')
  }

  function render(account, snapshot, page, res) {
    const entries = JSON.parse(page.items)
    check(current.get(page.items, snapshot.libraries).n === entries.length, 409, 'Snapshot items changed')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Location', '/api/v2/sync/progress/snapshots/' + snapshot.id)
    const next = pageAt.get(snapshot.id, page.number + 1)
    return {
      snapshot_id: snapshot.id, installation_id, account_id: String(account.id), profile_id: String(account.id),
      generation: snapshot.generation, mode: limits.mode,
      captured_at: new Date(snapshot.captured).toISOString(), expires_at: new Date(snapshot.expires).toISOString(),
      item_count: snapshot.item_count, items: entries.map(entry => entry.item),
      page: next ? { has_more: true, next_cursor: next.cursor } : { has_more: false },
      complete: !next, ...(!next && { completion_token: snapshot.completion }),
    }
  }

  function create(account, body, res) {
    check(body !== null && typeof body === 'object' && !Array.isArray(body) &&
      Object.keys(body).every(key => key === 'request_id' || key === 'limit'), 400, 'Invalid snapshot request')
    check(typeof body.request_id === 'string' && uuid.test(body.request_id), 400, 'Invalid request_id')
    const limit = body.limit === undefined ? limits.max_page_size : integer(body.limit, 1, limits.max_page_size)
    const now = Date.now()
    expirePages.run(now)
    expireSnapshots.run(now - retainMs)
    const snapshot = transaction(db, () => {
      const prior = byRequest.get(account.id, body.request_id)
      if (prior) {
        check(prior.page_size === limit, 409, 'Snapshot request conflicts with an earlier limit')
        validate(account, prior)
        return prior
      }
      if (activeCount.get(account.id, now).n >= limits.max_active_snapshots_per_account) return null

      const id = randomUUID()
      const expires = now + limits.snapshot_ttl_seconds * 1000
      insertSnapshot.run(id, account.id, body.request_id, limit, assigned(account), generation(account), now, expires, 0, opaque())
      let number = 0
      let count = 0
      let bytes = 0
      const page = []
      function flush() {
        const data = JSON.stringify(page)
        bytes += Buffer.byteLength(data)
        check(bytes <= limits.max_snapshot_bytes, 413, 'Snapshot too large')
        insertPage.run(id, number + 1, number ? opaque() : null, data)
        page.length = 0
        number++
      }
      for (const entry of progress.capture(account)) {
        check(++count <= limits.max_snapshot_items, 413, 'Snapshot too large')
        page.push(entry)
        if (page.length === limit) flush()
      }
      if (page.length || !count) flush()
      db.prepare('UPDATE silo_snapshots SET item_count=? WHERE id=?').run(count, id)
      return byOwner.get(id, account.id)
    })
    if (!snapshot) {
      res.setHeader('Retry-After', '30')
      check(false, 429, 'Too many active snapshots')
    }
    const first = pageAt.get(snapshot.id, 1)
    const result = render(account, snapshot, first, res)
    res.statusCode = 201
    return result
  }

  function read(account, id, query, res) {
    const snapshot = typeof id === 'string' && uuid.test(id) && byOwner.get(id, account.id)
    check(snapshot, 404, 'Snapshot not found')
    validate(account, snapshot)
    check(query.size === 1, 400, 'Expected one cursor')
    const cursor = query.get('cursor')
    const page = opaqueToken.test(cursor) && pageBy.get(id, cursor)
    check(page, 400, 'Invalid cursor')
    return render(account, snapshot, page, res)
  }

  return { installation_id, capabilities, create, read }
}
