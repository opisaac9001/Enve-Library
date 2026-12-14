import { passFilter } from '../vendor/club/http.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { createImportedClub } from './club-lists.mjs'

const pageSize = 10
const lifetime = 90 * 86400000

export function closedLists(db, requireAdmin, publish) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_closed_lists(
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
    document TEXT NOT NULL, name TEXT NOT NULL, library INTEGER NOT NULL, picks TEXT NOT NULL,
    closedAt TEXT NOT NULL, expiresAt TEXT NOT NULL, UNIQUE(owner, document));
    CREATE INDEX IF NOT EXISTS closed_lists_owner ON local_closed_lists(owner,id);
    CREATE INDEX IF NOT EXISTS closed_lists_expiry ON local_closed_lists(expiresAt)`)
  const expire = db.prepare('DELETE FROM local_closed_lists WHERE expiresAt<=?')
  const prune = () => expire.run(new Date().toISOString())
  prune()
  const visible = db.prepare('SELECT hash FROM visible_local_books WHERE id=? AND library=?')
  const find = db.prepare('SELECT * FROM local_closed_lists WHERE owner=? AND id=?')

  function save(user, club, library) {
    prune()
    const { name, document } = db.prepare(`SELECT c.name,i.document FROM clubs c JOIN local_club_imports i ON i.club=c.id
      WHERE c.id=? AND c.owner=? AND i.owner=?`).get(club, user, user)
    const picks = db.prepare(`SELECT p.book AS bookId,p.stage,p.finishBy,p.closedAt,m.startsAt,m.checkpoint
      FROM picks p LEFT JOIN meetings m ON m.pick=p.id WHERE p.club=? ORDER BY p.id LIMIT 251`).all(club)
    check(picks.length && picks.length <= 250, 409)
    for (const pick of picks) {
      const book = visible.get(pick.bookId, library)
      check(book, 409, 'A club edition changed. Review the rollback again.')
      pick.hash = book.hash
    }
    const now = Date.now()
    db.prepare(`INSERT INTO local_closed_lists(owner,document,name,library,picks,closedAt,expiresAt)
      VALUES(?,?,?,?,?,?,?)`).run(user, document, name, library, JSON.stringify(picks),
        new Date(now).toISOString(), new Date(now + lifetime).toISOString())
  }

  function inspect(row, sessionId) {
    const { id, name, library, closedAt, expiresAt } = row
    const picks = JSON.parse(row.picks)
    const available = picks.map(pick => visible.get(pick.bookId, library)?.hash === pick.hash)
    const revision = digest(JSON.stringify([sessionId, row, available]))
    return { id, name, closedAt, expiresAt, picks: picks.length, unavailable: available.filter(value => !value).length, revision }
  }

  function list({ user, sessionId }, requested) {
    requireAdmin(user)
    prune()
    const total = db.prepare('SELECT count(*) n FROM local_closed_lists WHERE owner=?').get(user).n
    const pages = Math.max(1, Math.ceil(total / pageSize))
    const page = Math.min(integer(requested, 0), pages - 1)
    const rows = db.prepare('SELECT * FROM local_closed_lists WHERE owner=? ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(user, pageSize, page * pageSize)
    return { page, pages, total, items: rows.map(row => inspect(row, sessionId)) }
  }

  function apply(client, body, restore) {
    const { user, sessionId } = client
    requireAdmin(user)
    check(body.confirm === true)
    prune()
    const result = transaction(db, () => {
      const row = find.get(user, integer(body.id))
      check(row, 404, 'This saved list is unavailable.')
      const review = inspect(row, sessionId)
      check(review.revision === body.revision, 409, 'The list changed. Refresh and review it again.')
      if (!restore) {
        db.prepare('DELETE FROM local_closed_lists WHERE owner=? AND id=?').run(user, row.id)
        return { discarded: true }
      }
      check(!review.unavailable, 409, 'Restore the original editions before recovering this list.')
      passFilter(process.env, row.name)
      const picks = JSON.parse(row.picks)
      for (const pick of picks) {
        if (Date.parse(pick.startsAt) > Date.now()) pick.meeting = { startsAt: pick.startsAt, checkpoint: pick.checkpoint }
      }
      return createImportedClub(db, client, row.library, row.name, row.document, picks)
    })
    if (restore) publish(user, 'clubs')
    return result
  }

  return { save, list, apply }
}
