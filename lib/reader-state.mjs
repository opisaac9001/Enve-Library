import { check, integer } from './common.mjs'

export const readingStatuses = new Set([
  'unread',
  'want_to_read',
  'reading',
  'on_hold',
  'rereading',
  'read',
  'skimmed',
  'abandoned',
])

export function readerState(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS reader_state(
    user INTEGER, book INTEGER, status TEXT, statusUpdatedAt TEXT, rating REAL, ratedAt TEXT, PRIMARY KEY(user,book)
  )`)
  const putStatus = db.prepare(
    `INSERT INTO reader_state VALUES(?,?,?,?,NULL,NULL)
     ON CONFLICT(user,book) DO UPDATE SET status=excluded.status,statusUpdatedAt=excluded.statusUpdatedAt`,
  )
  const putRating = db.prepare(
    `INSERT INTO reader_state VALUES(?,?,NULL,NULL,?,?)
     ON CONFLICT(user,book) DO UPDATE SET rating=excluded.rating,ratedAt=excluded.ratedAt
     WHERE reader_state.ratedAt IS NULL OR reader_state.ratedAt < excluded.ratedAt OR ?`,
  )
  const keepStatus = db.prepare(
    `INSERT INTO reader_state VALUES(?,?,?,?,NULL,NULL)
     ON CONFLICT(user,book) DO UPDATE SET status=excluded.status,statusUpdatedAt=excluded.statusUpdatedAt
     WHERE reader_state.status IS NULL AND reader_state.statusUpdatedAt IS NULL`,
  )

  // Grimmory recalculates its status on progress writes, even when Enve's automatic status is off.
  function preserveStatus(user, book) {
    const status = book.readStatus?.status ?? null
    const stamp = status ? book.readStatus.updatedAt ?? null : new Date().toISOString()
    keepStatus.run(user, book.id, status, stamp)
  }

  function apply(user, books) {
    if (!books.length) return []
    const rows = db
      .prepare(
        `SELECT book,status,statusUpdatedAt,rating,ratedAt FROM reader_state
         WHERE user=? AND book IN (${books.map(() => '?').join(',')})`,
      )
      .all(user, ...books.map((book) => book.id))
    const own = new Map(rows.map((row) => [row.book, row]))
    return books.map((book) => {
      const row = own.get(book.id)
      if (!row) return book
      const out = { ...book }
      if (row.status) out.readStatus = { status: row.status, updatedAt: row.statusUpdatedAt ?? undefined }
      else if (row.statusUpdatedAt) delete out.readStatus
      // ratedAt marks any explicit rating write, so a cleared rating overrides upstream with null
      if (row.ratedAt) {
        out.rating = row.rating
        out.personalRating = row.rating
      }
      return out
    })
  }

  function setStatus(user, bookId, status, updatedAt = new Date().toISOString()) {
    check(readingStatuses.has(status), 400, 'Unknown reading status')
    putStatus.run(user, integer(bookId), status, updatedAt)
    return { readStatus: { status, updatedAt } }
  }

  function setRating(user, bookId, rating, recordedAt) {
    check(
      rating === null ||
        (typeof rating === 'number' && Number.isInteger(rating * 2) && rating >= 0.5 && rating <= 5),
      400,
      'Rate in half stars from 0.5 to 5, or clear with null',
    )
    putRating.run(user, integer(bookId), rating, recordedAt ?? new Date().toISOString(), Number(!recordedAt))
    return { rating, personalRating: rating }
  }

  return { apply, setStatus, setRating, preserveStatus }
}
