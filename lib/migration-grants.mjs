import { randomUUID } from 'node:crypto'
import { check, digest, integer, transaction } from './common.mjs'

const stale = 'Reader access changed. Review it again.'
const revision = value => digest(JSON.stringify(value))
const pageSize = 25

function selected(keys, rows, field) {
  check(Array.isArray(keys) && keys.length && keys.length <= pageSize && new Set(keys).size === keys.length &&
    keys.every(key => typeof key === 'string' && key.length > 0), 400, 'Select up to 25 readers.')
  const items = rows.filter(row => keys.includes(row[field]))
  check(items.length === keys.length, 409, stale)
  return items
}

export function migrationGrants(db, accounts, requireAdmin, notify) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_migration_grants(
    id TEXT PRIMARY KEY, owner INTEGER REFERENCES local_accounts(id) ON DELETE SET NULL,
    account INTEGER NOT NULL, library INTEGER NOT NULL, provider TEXT NOT NULL, createdAt TEXT NOT NULL,
    UNIQUE(account,library),
    FOREIGN KEY(account,library) REFERENCES local_account_libraries(account,library) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS local_migration_grant_time ON local_migration_grants(createdAt DESC);
  CREATE TABLE IF NOT EXISTS local_grant_origins(
    grantId TEXT PRIMARY KEY REFERENCES local_migration_grants(id) ON DELETE CASCADE, scope TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS local_grant_scope ON local_grant_origins(scope)`)
  const insert = db.prepare('INSERT INTO local_migration_grants(id,owner,account,library,provider,createdAt) VALUES(?,?,?,?,?,?)')
  const origin = db.prepare('INSERT INTO local_grant_origins(grantId,scope) VALUES(?,?)')
  const total = db.prepare('SELECT count(*) n FROM local_migration_grants')
  const list = db.prepare(`SELECT g.*,a.username,a.admin,a.permissions,l.name,owner.username AS grantedBy,
    (SELECT count(*) FROM local_account_libraries WHERE account=g.account) AS assignments
    FROM local_migration_grants g JOIN local_accounts a ON a.id=g.account JOIN local_libraries l ON l.id=g.library
    LEFT JOIN local_accounts owner ON owner.id=g.owner
    ORDER BY g.createdAt DESC,g.rowid DESC LIMIT 25 OFFSET ?`)
  const books = db.prepare('SELECT count(*) n FROM visible_local_books WHERE library=?')
  const previews = new Map()

  function grant(client, provider, scope, destination, report, body, apply) {
    const { user, sessionId } = client
    const { library } = destination
    const ids = []
    const result = transaction(db, () => {
      requireAdmin(user)
      check(report.revision === body.revision, 409, stale)
      const items = selected(body.sourceKeys, report.items, 'sourceKey')
      check(destination.readers.length + items.length <= 10000, 413, 'This library would exceed 10,000 readers.')
      const readers = items.map(item => {
        check(item.canGrant && item.linked && !item.restricted && item.status === 'blocked', 409, stale)
        const account = accounts.get(item.accountId)
        check(account && !account.permissions.admin && !account.assignedLibraries.some(row => row.id === library.id), 409, stale)
        ids.push(account.id)
        return { username: item.username, localUsername: account.username,
          permissions: Object.keys(account.permissions).filter(key => account.permissions[key]) }
      })
      const bookCount = books.get(library.id).n
      const stamp = revision([user, provider, destination.revision, report.revision, items, readers, bookCount])
      if (!apply) {
        for (const [key, preview] of previews) if (preview.expires <= Date.now()) previews.delete(key)
        check(previews.has(sessionId) || previews.size < 128, 429, 'Too many access reviews in progress.')
        const token = randomUUID()
        previews.set(sessionId, { token, stamp, expires: Date.now() + 600000 })
        return { library, bookCount, readers, revision: token }
      }
      check(body.confirm === true, 400, 'Confirm access to the whole destination library.')
      const preview = previews.get(sessionId)
      check(preview && preview.token === body.grantRevision && preview.stamp === stamp && preview.expires > Date.now(), 409, stale)
      const now = new Date().toISOString()
      for (const id of ids) {
        accounts.changeLibrary(id, library.id, true)
        const grantId = randomUUID()
        insert.run(grantId, user, id, library.id, provider, now)
        origin.run(grantId, scope)
      }
      return { granted: ids.length }
    })
    if (apply) {
      previews.delete(sessionId)
      for (const id of ids) notify(id)
    }
    return result
  }

  function pageOf(user, page) {
    requireAdmin(user)
    const n = total.get().n
    const pages = Math.max(1, Math.ceil(n / pageSize))
    page = Math.min(integer(page, 0), pages - 1)
    const rows = list.all(page * pageSize)
    return { page, pages, total: n, revision: revision([user, page, rows]), rows }
  }

  function history(user, page) {
    const { rows, ...data } = pageOf(user, page)
    return { ...data, items: rows.map(row => ({
      id: row.id, username: row.username, library: row.name, provider: row.provider,
      createdAt: row.createdAt, grantedBy: row.grantedBy, libraryCount: row.assignments,
      canUndo: !row.admin && row.assignments > 1,
    })) }
  }

  function undo(user, body) {
    const ids = transaction(db, () => {
      const current = pageOf(user, body.page)
      check(body.confirm === true, 400, 'Confirm removing the selected access.')
      check(current.revision === body.revision, 409, stale)
      const rows = selected(body.ids, current.rows, 'id')
      const counts = new Map()
      for (const row of rows) {
        const count = (counts.get(row.account) ?? 0) + 1
        check(count < row.assignments, 409, `Keep at least one library for ${row.username}.`)
        counts.set(row.account, count)
      }
      for (const row of rows) accounts.changeLibrary(row.account, row.library, false)
      return rows.map(row => row.account)
    })
    for (const id of new Set(ids)) notify(id)
    return { removed: ids.length }
  }

  return { grant, history, undo, available: () => Boolean(total.get().n) }
}
