import { passFilter, text } from '../vendor/club/http.mjs'
import { check, digest, integer, timestamp, transaction } from './common.mjs'
import { catalogRowIdentity, matchImport, targetStamp } from './catalog-import-matches.mjs'
import { canChoose, destinationLibrary, scanDestination } from './catalog-migration-targets.mjs'

const schema = 'enve-club-list-v1'
const limit = 2 * 1024 ** 2
const changed = 'The club or catalog changed. Review the list again.'
const hash = value => digest(JSON.stringify(value))

function schedule(item) {
  const { stage, finishBy, closedAt, meeting } = item
  check(['reading', 'ballot', 'past'].includes(stage))
  const result = { stage }
  if (stage === 'past') result.closedAt = timestamp(closedAt)
  if (stage === 'reading') {
    if (finishBy) result.finishBy = timestamp(finishBy)
    if (meeting) {
      const startsAt = timestamp(meeting.startsAt)
      check([0, 25, 50, 75, 100].includes(meeting.checkpoint))
      if (Date.parse(startsAt) > Date.now()) result.meeting = { startsAt, checkpoint: meeting.checkpoint }
    }
  }
  return result
}

function selection(choices, items) {
  check(Array.isArray(choices) && choices.length && choices.length <= items.length)
  const rows = new Set()
  const active = new Set()
  return choices.map(choice => {
    const row = integer(choice?.row, 0, items.length - 1)
    const bookId = integer(choice.bookId)
    const item = items[row]
    check(!rows.has(row) && canChoose(item, bookId), 400, 'Choose only editions shown in the preview.')
    rows.add(row)
    if (item.stage !== 'past') {
      check(!active.has(bookId), 400, 'Choose each active book only once.')
      active.add(bookId)
    }
    return { ...item, bookId }
  }).sort((a, b) => b.row - a.row)
}

export function importedClubState(db, id) {
  const club = db.prepare('SELECT name,owner,expires FROM clubs WHERE id=?').get(id)
  const picks = db.prepare(`SELECT p.*,m.id AS meeting,m.startsAt,m.checkpoint FROM picks p
    LEFT JOIN meetings m ON m.pick=p.id WHERE p.club=? ORDER BY p.id LIMIT 251`).all(id)
  return { stamp: hash([club, picks]), books: picks.map(p => p.book) }
}

export function createImportedClub(db, client, library, name, document, picks) {
  const user = client.user
  check(db.prepare('SELECT 1 FROM local_accounts WHERE id=? AND (admin=1 OR EXISTS (SELECT 1 FROM local_account_libraries WHERE account=? AND library=?))')
    .get(user, user, library), 403)
  check(db.prepare('SELECT count(*) n FROM members WHERE user=?').get(user).n < 50, 409, 'Club limit reached.')
  check(!db.prepare('SELECT 1 FROM local_club_imports WHERE owner=? AND document=?').get(user, document),
    409, 'You already imported this club list.')
  const id = db.prepare('INSERT INTO clubs(name,owner) VALUES(?,?)').run(name, user).lastInsertRowid
  db.prepare('INSERT INTO members VALUES(?,?,?)').run(id, user, client.username)
  const available = db.prepare('SELECT 1 FROM visible_local_books WHERE id=? AND library=?')
  const add = db.prepare('INSERT INTO picks(club,book,stage,finishBy,closedAt) VALUES(?,?,?,?,?)')
  for (const { bookId, stage, finishBy, closedAt, meeting } of picks) {
    check(available.get(bookId, library), 409, changed)
    const pick = add.run(id, bookId, stage, finishBy ?? null, closedAt ?? null).lastInsertRowid
    if (meeting) {
      check(Date.parse(meeting.startsAt) > Date.now(), 409, changed)
      db.prepare('INSERT INTO meetings(pick,startsAt,checkpoint) VALUES(?,?,?)').run(pick, meeting.startsAt, meeting.checkpoint)
    }
  }
  db.prepare('INSERT INTO local_club_imports VALUES(?,?,?)').run(user, document, id)
  db.prepare('INSERT INTO local_imported_club_state(club,stamp) VALUES(?,?)').run(id, importedClubState(db, id).stamp)
  db.prepare('DELETE FROM local_closed_lists WHERE owner=? AND document=?').run(user, document)
  return { id }
}

export function clubLists(db, books, standalone) {
  const active = new Set()
  const host = db.prepare('SELECT c.name,c.owner FROM clubs c JOIN members m ON m.club=c.id WHERE c.id=? AND m.user=?')
  const current = db.prepare(`SELECT p.book,p.stage,p.finishBy,m.startsAt,m.checkpoint FROM picks p
    LEFT JOIN meetings m ON m.pick=p.id WHERE p.club=? AND p.stage IN ('reading','ballot')
    ORDER BY p.stage DESC,p.id DESC LIMIT 50`)
  const past = db.prepare("SELECT book,stage,closedAt FROM picks WHERE club=? AND stage='past' ORDER BY id DESC LIMIT 200")
  const pastCount = db.prepare("SELECT count(*) n FROM picks WHERE club=? AND stage='past'")
  if (standalone) db.exec(`CREATE TABLE IF NOT EXISTS local_club_imports(
    owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
    document TEXT NOT NULL, club INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
    PRIMARY KEY(owner,document)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS local_imported_club_state(
      club INTEGER PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE, stamp TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS local_shared_club AFTER UPDATE OF owner,invite ON clubs
    WHEN NEW.invite IS NOT NULL OR NEW.owner IS NOT OLD.owner
    BEGIN DELETE FROM local_imported_club_state WHERE club=NEW.id; END`)

  function snapshot(id, user) {
    const club = host.get(id, user)
    check(club, 404)
    check(club.owner === user, 403, 'Only the club host can export the reading list.')
    const open = current.all(id)
    return { name: club.name, picks: open.concat(past.all(id)), count: open.length + pastCount.get(id).n }
  }

  async function exportList(client, id, signal, verify) {
    const view = snapshot(id, client.user)
    const items = []
    let bytes = 0
    for (let start = 0; start < view.picks.length; start += 50) {
      check(!signal.aborted, 408)
      const batch = view.picks.slice(start, start + 50)
      const available = await books.duplicateBatch(client, [...new Set(batch.map(item => item.book))])
      for (const pick of batch) {
        const book = available.get(pick.book)
        if (!book) continue
        const { title, authors, formats, isbn10, isbn13, editionIds } = book
        const dates = schedule({ ...pick, meeting: pick.startsAt ? pick : null })
        const item = { ...dates, title, authors, formats, isbn10, isbn13, externalIds: editionIds }
        bytes += Buffer.byteLength(JSON.stringify(item))
        check(bytes <= limit, 413, 'This club list exceeds 2 MiB.')
        items.push(item)
      }
    }
    verify()
    check(hash(view) === hash(snapshot(id, client.user)), 409, changed)
    const document = { schema, name: view.name, items, omitted: view.count - items.length }
    check(Buffer.byteLength(JSON.stringify(document)) <= limit, 413, 'This club list exceeds 2 MiB.')
    return document
  }

  return async (client, clubId, body, apply, signal, verify) => {
    check(!active.has(client.user) && active.size < 3, 429, 'Another club list is being processed.')
    active.add(client.user)
    try {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(60000)])
      const account = await client.get('users/me', stop)
      check(account.id === client.user && !account.permissions?.demoUser, 403)
      if (clubId) return await exportList(client, clubId, stop, verify)
      check(standalone, 404)
      const { document, libraryId } = body
      check(document?.schema === schema && Array.isArray(document.items) && document.items.length > 0 && document.items.length <= 250)
      check(Buffer.byteLength(JSON.stringify(document)) <= limit, 413)
      const name = text(document.name, 100)
      passFilter(process.env, name)
      const omitted = integer(document.omitted ?? 0, 0)
      const dates = document.items.map(item => {
        check(typeof item?.title === 'string' && item.title.trim())
        return schedule(item)
      })
      for (const [stage, max] of [['reading', 1], ['ballot', 49], ['past', 200]])
        check(dates.filter(item => item.stage === stage).length <= max)
      const rows = document.items.map((item, index) => catalogRowIdentity(item, index))
      const library = await destinationLibrary(client, integer(libraryId))
      const catalog = await scanDestination(books, client, libraryId, stop, rows)
      const matches = matchImport(rows, catalog.values(), 'club')
      const items = matches.items.map(item => ({ ...item, ...dates[item.row] }))
      const key = hash(document)
      const revision = hash([client.user, libraryId, library.name, key, items, [...catalog.values()].map(targetStamp)])
      verify()
      check(!stop.aborted, 408)
      if (!apply) return { name, omitted, library: { id: libraryId, name: library.name }, revision, items }
      check(revision === body.revision, 409, changed)
      const picks = selection(body.choices, items)
      return transaction(db, () => createImportedClub(db, client, libraryId, name, key, picks))
    } finally {
      active.delete(client.user)
    }
  }
}
