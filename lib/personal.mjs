import { check, integer, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'

export function personal(db, catalog, reader) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notebook(
      user INTEGER, book INTEGER, note TEXT, revision INTEGER, updatedAt TEXT, PRIMARY KEY(user,book)
    );
    CREATE INDEX IF NOT EXISTS notebook_recent ON notebook(user,updatedAt DESC);
    CREATE TABLE IF NOT EXISTS queue(user INTEGER,book INTEGER,rank INTEGER, PRIMARY KEY(user,book));
    CREATE INDEX IF NOT EXISTS queue_order ON queue(user,rank);
  `)
  const noteRow = db.prepare('SELECT note,revision,updatedAt FROM notebook WHERE user=? AND book=?')
  const queued = db.prepare('SELECT book FROM queue WHERE user=? ORDER BY rank LIMIT 100')

  async function note(client, id, method, body) {
    await catalog.detail(client, id)
    const old = noteRow.get(client.user, id) ?? { note: null, revision: 0 }
    if (method === 'GET') return old
    check(method === 'PATCH' && 'note' in body)
    if ('revision' in body) check(integer(body.revision, 0) === old.revision, 409, 'Reload the latest note')
    const value = text(body.note, 16000, false)
    db.prepare('INSERT OR REPLACE INTO notebook VALUES(?,?,?,?,?)').run(
      client.user,
      id,
      value,
      old.revision + 1,
      new Date().toISOString(),
    )
    return noteRow.get(client.user, id)
  }

  async function list(client, notebook, offset = 0) {
    const rows = notebook
      ? db
          .prepare(
            'SELECT book,note,revision,updatedAt FROM notebook WHERE user=? AND note IS NOT NULL ORDER BY updatedAt DESC,book LIMIT 51 OFFSET ?',
          )
          .all(client.user, integer(offset, 0, 1000000))
      : queued.all(client.user)
    const hasMore = notebook && rows.length > 50
    if (hasMore) rows.pop()
    const ids = rows.map((row) => row.book)
    const books = []
    for (let i = 0; i < ids.length; i += 50) {
      const batch = await catalog.batch(client, ids.slice(i, i + 50))
      for (const row of rows.slice(i, i + 50)) {
        const book = batch.get(row.book)
        if (!book) continue
        if (notebook) books.push({ id: book.id, title: book.title, authors: book.authors, ...row })
        else {
          const state = reader.snapshot(client.user, book)
          books.push({
            ...book,
            ...state,
            readFileFormat: book.files.find((f) => f.id === state.readFileId)?.format,
            readPercentage: state.positions[0]?.percentage ?? null,
            audioPercentage: state.audioPosition?.percentage ?? null,
          })
        }
      }
    }
    return { books, hasMore }
  }

  async function move(client, id, reorder, body, method) {
    const user = client.user
    if (method === 'DELETE' && !reorder) {
      db.prepare('DELETE FROM queue WHERE user=? AND book=?').run(user, id)
      return
    }
    check(method === 'PUT', 405)
    const before = reorder ? body.beforeBookId : null
    if (before != null) check(integer(before) !== id)
    if (reorder) check('beforeBookId' in body)
    const visible = await catalog.batch(client, before ? [id, before] : [id])
    check(visible.has(id) && (!before || visible.has(before)), 404)
    return transaction(db, () => {
      const order = queued.all(user).map((row) => row.book)
      if (!reorder) {
        if (order.includes(id)) return
        check(order.length < 100, 409, 'Up next is full')
        db.prepare(
          'INSERT INTO queue VALUES(?,?,coalesce((SELECT max(rank)+1 FROM queue WHERE user=?),0))',
        ).run(user, id, user)
        return
      }
      check(order.includes(id) && (!before || order.includes(before)), 404)
      order.splice(order.indexOf(id), 1)
      order.splice(before ? order.indexOf(before) : order.length, 0, id)
      const update = db.prepare('UPDATE queue SET rank=? WHERE user=? AND book=?')
      order.forEach((book, rank) => update.run(rank, user, book))
    })
  }
  return { list, note, move }
}
