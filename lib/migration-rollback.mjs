import { check, digest, integer, transaction } from './common.mjs'
import { importedClubState } from './club-lists.mjs'
import { closedLists } from './closed-lists.mjs'
import { closeClub } from './local-club-removal.mjs'

const changed = 'This move changed. Review the rollback again.'
const pageSize = 25

function selection(values, limit, strings = false) {
  check(Array.isArray(values) && values.length <= limit && new Set(values).size === values.length)
  for (const id of values) {
    if (strings) check(typeof id === 'string' && id.length === 36)
    else integer(id)
  }
  return new Set(values)
}

function privateImports(db, user, created) {
  const candidates = db.prepare(`SELECT c.id,c.name,s.stamp FROM local_imported_club_state s
    JOIN clubs c ON c.id=s.club JOIN local_club_imports i ON i.club=c.id
    JOIN members host ON host.club=c.id AND host.user=c.owner
    WHERE c.owner=? AND i.owner=c.owner AND c.invite IS NULL
    AND NOT EXISTS (SELECT 1 FROM members WHERE club=c.id AND user<>c.owner)
    AND NOT EXISTS (SELECT 1 FROM picks p WHERE p.club=c.id AND (
      EXISTS (SELECT 1 FROM posts WHERE pick=p.id) OR EXISTS (SELECT 1 FROM votes WHERE pick=p.id) OR
      EXISTS (SELECT 1 FROM checkpoints WHERE pick=p.id) OR EXISTS (
        SELECT 1 FROM meetings m JOIN attendance a ON a.meeting=m.id WHERE m.pick=p.id)))
    ORDER BY c.id LIMIT 50`).all(user)
  const eligible = []
  for (const club of candidates) {
    const { stamp, books } = importedClubState(db, club.id)
    if (books.length && club.stamp === stamp && books.every(id => created.has(id))) eligible.push({ ...club, books })
  }
  return eligible
}

export function migrationRollback(db, accounts, transfers, requireAdmin, busy, notify, publish) {
  const recovery = closedLists(db, requireAdmin, publish)
  const find = db.prepare('SELECT * FROM local_transfer_runs WHERE runId=? AND owner=?')
  const entries = db.prepare('SELECT book,created FROM local_transfer_entries WHERE runId=? ORDER BY rowid LIMIT 501')
  const grantScope = `FROM local_grant_origins o JOIN local_migration_grants g ON g.id=o.grantId
    JOIN local_accounts a ON a.id=g.account WHERE o.scope=? AND g.owner=? AND g.library=? AND g.provider=?`
  const total = db.prepare('SELECT count(*) n ' + grantScope)
  const grants = db.prepare(`SELECT g.id,g.account,g.createdAt,a.username,a.admin,a.permissions,
    (SELECT count(*) FROM local_account_libraries WHERE account=g.account) AS assignments
    ${grantScope} ORDER BY g.createdAt DESC,g.rowid DESC LIMIT 25 OFFSET ?`)

  function plan(client, { runIds, grantPage = 0 }) {
    const { user, sessionId } = client
    requireAdmin(user)
    check(!busy(user) && !transfers.busy(user), 409, 'Finish the current migration step before rollback.')
    const ids = selection(runIds, 25, true)
    check(ids.size > 0)
    const created = new Set()
    let first, count = 0
    for (const id of ids) {
      const row = find.get(id, user)
      check(row, 404)
      first ??= row
      check(row.scope === first.scope && row.library === first.library && row.provider === first.provider,
        409, 'Choose runs from the same source account and library pair.')
      const rows = entries.all(id)
      count += rows.length
      check(count <= 500, 413, 'Review up to 500 editions together.')
      for (const item of rows) if (item.created) created.add(item.book)
    }
    const candidates = privateImports(db, user, created)
    const closing = candidates.map(row => row.id)
    const reviews = runIds.map(id => transfers.review(user, id, false, closing))
    const copies = new Map()
    for (const review of reviews) for (const item of review.items) {
      if (item.status !== 'existing' || !copies.has(item.bookId)) copies.set(item.bookId, item)
    }
    const items = [...copies.values()]
    // One protected pick keeps its whole list, including books shared with other lists.
    const eligible = new Set(candidates)
    let previous
    do {
      previous = eligible.size
      for (const club of eligible) {
        if (club.books.every(book => copies.get(book)?.status === 'ready')) continue
        eligible.delete(club)
        for (const book of club.books) {
          const item = copies.get(book)
          if (item.status === 'ready') {
            item.status = 'protected'
            item.reason = 'This edition is in use. Its files and access will stay in place.'
          }
        }
      }
    } while (eligible.size !== previous)
    const clubs = []
    for (const { id, name, books } of eligible) {
      clubs.push({ id, name, picks: books.length })
      for (const book of new Set(books)) (copies.get(book).clubIds ??= []).push(id)
    }
    const scope = [first.scope, user, first.library, first.provider]
    const n = total.get(...scope).n
    const pages = Math.max(1, Math.ceil(n / pageSize))
    const page = Math.min(integer(grantPage, 0), pages - 1)
    const rows = grants.all(...scope, page * pageSize)
    const revision = digest(JSON.stringify([user, sessionId, reviews.map(r => r.revision), candidates, page, n, rows]))
    const data = {
      revision, library: reviews[0].library, provider: first.provider, items, clubs,
      runs: reviews.map(({ runId, createdAt, total }) => ({ runId, createdAt, total })),
      grants: { page, pages, total: n, items: rows.map(row => ({
        id: row.id, username: row.username, createdAt: row.createdAt, canUndo: !row.admin && row.assignments > 1,
      })) },
    }
    return { data, library: first.library, rows, reviews }
  }

  function apply(client, body) {
    const { user } = client
    const result = transaction(db, () => {
      const { data, library, rows, reviews } = plan(client, body)
      check(body.confirm === true, 400, 'Confirm the rollback.')
      check(data.revision === body.revision, 409, changed)
      const books = selection(body.bookIds, 500)
      const clubs = selection(body.clubIds, 50)
      const access = selection(body.grantIds, pageSize, true)
      check(books.size || clubs.size || access.size)
      const hide = data.items.filter(item => books.has(item.bookId) && item.status === 'ready')
      check(hide.length === books.size && hide.every(item => !item.clubIds || item.clubIds.every(id => clubs.has(id))),
        409, 'Select only eligible copies and confirm any required club closures.')
      check(data.clubs.filter(row => clubs.has(row.id)).length === clubs.size, 409, changed)
      const remove = rows.filter(row => access.has(row.id) && row.assignments > 1 && !row.admin)
      check(remove.length === access.size, 409, changed)
      for (const id of clubs) {
        recovery.save(user, id, library)
        closeClub(db, id)
      }
      for (const review of reviews) {
        const ids = review.items.filter(item => item.status === 'ready' && books.has(item.bookId)).map(item => item.bookId)
        if (ids.length) transfers.setHidden(review.runId, ids, true)
      }
      for (const row of remove) accounts.changeLibrary(row.account, library, false)
      return { library, readers: remove.map(row => row.account), hidden: books.size, closed: clubs.size }
    })
    if (result.hidden) notify(result.library)
    if (result.closed) publish(user, 'clubs')
    for (const reader of result.readers) publish(reader, 'book')
    return { hidden: result.hidden, revoked: result.readers.length, closed: result.closed }
  }

  return { recovery, review: (client, body) => plan(client, body).data, apply }
}
