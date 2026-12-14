import { check, integer, transaction } from './common.mjs'

const maxGoals = 50

function parse(map) {
  check(map && typeof map === 'object' && !Array.isArray(map))
  const entries = Object.entries(map)
  check(entries.length <= maxGoals)
  return new Map(
    entries.map(([year, target]) => {
      check(/^\d{4}$/.test(year) && +year >= 1900)
      return [+year, integer(target, 1, 1000)]
    }),
  )
}

export function goals(db) {
  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE name='book_finishes'").get()
  db.exec(`
    CREATE TABLE IF NOT EXISTS reading_goals(user INTEGER, year INTEGER, target INTEGER, PRIMARY KEY(user,year));
    CREATE TABLE IF NOT EXISTS book_finishes(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, book INTEGER, finishedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS finishes_year ON book_finishes(user,finishedAt);
    CREATE INDEX IF NOT EXISTS finishes_book ON book_finishes(user,book);
  `)
  if (fresh)
    db.exec(
      "INSERT INTO book_finishes(user,book,finishedAt) SELECT user,book,statusUpdatedAt FROM reader_state WHERE status='read'",
    )

  const read = db.prepare('SELECT year,target FROM reading_goals WHERE user=? ORDER BY year')
  const target = db.prepare('SELECT target FROM reading_goals WHERE user=? AND year=?')
  const count = db.prepare(
    'SELECT count(DISTINCT book) AS n FROM book_finishes WHERE user=? AND finishedAt>=? AND finishedAt<?',
  )
  const current = db.prepare('SELECT status FROM reader_state WHERE user=? AND book=?')
  const yearly = (user) => Object.fromEntries(read.all(user).map((row) => [row.year, row.target]))
  const sameGoals = (a, b) => a.size === b.size && [...a].every(([year, value]) => b.get(year) === value)

  function widget(user, year) {
    const row = target.get(user, year)
    const from = String(year).padStart(4, '0') + '-01-01'
    const to = String(year + 1).padStart(4, '0') + '-01-01'
    return { year, goalBooks: row?.target ?? null, completedBooks: count.get(user, from, to).n }
  }

  function update(client, body) {
    const keys = Object.keys(body)
    check(keys.length === 3 && 'accountId' in body && 'expectedYearlyGoals' in body && 'settings' in body)
    check(integer(body.accountId, 0) === client.user, 403, 'Account mismatch')
    const expected = parse(body.expectedYearlyGoals)
    const settings = body.settings
    check(settings && typeof settings === 'object' && Object.keys(settings).join() === 'yearlyReadingGoals')
    const next = parse(settings.yearlyReadingGoals)
    transaction(db, () => {
      const current = new Map(read.all(client.user).map((row) => [row.year, row.target]))
      check(sameGoals(expected, current), 409, 'Reload your reading goals')
      db.prepare('DELETE FROM reading_goals WHERE user=?').run(client.user)
      const insert = db.prepare('INSERT INTO reading_goals VALUES(?,?,?)')
      for (const [year, value] of next) insert.run(client.user, year, value)
    })
    return { accountId: client.user, settings: { yearlyReadingGoals: yearly(client.user) } }
  }

  // Re-sending read is not a new finish; leaving read for unread undoes a mistaken finish, other statuses keep history.
  function status(user, book, next, save) {
    return transaction(db, () => {
      const previous = current.get(user, book)?.status
      const result = save()
      if (next === 'read' && previous !== 'read')
        db.prepare('INSERT INTO book_finishes(user,book,finishedAt) VALUES(?,?,?)').run(
          user,
          book,
          result?.readStatus?.updatedAt ?? new Date().toISOString(),
        )
      else if (next === 'unread' && previous === 'read')
        db.prepare(
          'DELETE FROM book_finishes WHERE id=(SELECT max(id) FROM book_finishes WHERE user=? AND book=?)',
        ).run(user, book)
      return result
    })
  }

  const forExport = db.prepare(`
    SELECT book,finishedAt FROM book_finishes
    WHERE user=? AND finishedAt IS NOT NULL AND book IN (SELECT value FROM json_each(?))
    ORDER BY book,finishedAt,id LIMIT ?`)

  function exportFinishes(user, ids, limit) {
    return forExport.all(user, JSON.stringify(ids), limit)
  }

  return { yearly, widget, update, status, exportFinishes }
}
