import { check, integer, digest } from './common.mjs'
import { text } from '../vendor/club/http.mjs'
import { locator } from './reading.mjs'

export function marks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS marks(
    id INTEGER PRIMARY KEY AUTOINCREMENT,user INTEGER,book INTEGER,kind TEXT,edition TEXT,
    identity TEXT,data TEXT,UNIQUE(user,book,kind,edition,identity)
  ); CREATE INDEX IF NOT EXISTS marks_edition ON marks(user,book,kind,edition,id)`)
  return function handle(client, book, kind, id, method, query, body) {
    const audio = kind === 'audio'
    const annotation = kind === 'annotations'
    const key = [client.user, book.id, kind]
    const versions = book.files.filter((f) => (f.kind === 'AUDIOBOOK') === audio)
    const reader = query.get('readerFileId')
    const edition = (fileId) => versions.find((f) => f.id === fileId)
    function decode(row) {
      return { ...JSON.parse(row.data), id: audio ? row.identity : row.id }
    }
    if (method === 'GET' && !id) {
      const candidates = reader ? [edition(+reader)] : versions
      if (reader) check(candidates[0], 404)
      if (!candidates.length) return []
      const placeholders = candidates.map(() => '?').join(',')
      return db
        .prepare(
          `SELECT * FROM marks WHERE user=? AND book=? AND kind=? AND edition IN (${placeholders}) ORDER BY id DESC LIMIT 2000`,
        )
        .all(...key, ...candidates.map((file) => file.version))
        .map(decode)
    }
    const updatedAt = new Date().toISOString()
    if (id) {
      const column = audio ? 'identity' : 'id'
      const row = db
        .prepare('SELECT * FROM marks WHERE user=? AND book=? AND kind=? AND ' + column + '=?')
        .get(...key, id)
      check(row && versions.some((f) => f.version === row.edition), 404)
      if (method === 'DELETE') {
        db.prepare('DELETE FROM marks WHERE id=?').run(row.id)
        return
      }
      check(method === 'PATCH', 405)
      const data = decode(row)
      for (const name of annotation ? ['color', 'style'] : ['title'])
        if (name in body) data[name] = text(body[name], 300)
      if ('note' in body) data.note = text(body.note, 4000, false)
      data.updatedAt = updatedAt
      db.prepare('UPDATE marks SET data=? WHERE id=?').run(JSON.stringify(data), row.id)
      return data
    }
    check(method === 'POST', 405)
    const file = audio ? versions[0] : edition(integer(body.bookFileId))
    check(file, 404)
    const data = {
      bookId: book.id,
      bookFileId: file.id,
      createdAt: updatedAt,
      updatedAt,
      note: text(body.note, 4000, false),
    }
    if (annotation)
      Object.assign(data, {
        text: text(body.text, 16000),
        style: text(body.style, 60),
        color: text(body.color, 60),
        chapterTitle: text(body.chapterTitle, 500, false),
      })
    else data.title = text(body.title, 300)
    if (audio) {
      data.positionMs = integer(body.positionMs, 0)
      check(typeof body.clientId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(body.clientId))
    } else if (body.locator) {
      check(body.page == null)
      data.locator = locator(body.locator, file)
    } else {
      check(file.format === 'pdf')
      data.page = data.pageno = integer(body.page, 0)
    }
    const identity = audio ? body.clientId : digest(JSON.stringify([data.page, data.locator, data.text]))
    const fields = [...key, file.version, identity]
    db.prepare('INSERT OR IGNORE INTO marks(user,book,kind,edition,identity,data) VALUES(?,?,?,?,?,?)').run(
      ...fields,
      JSON.stringify(data),
    )
    return decode(
      db
        .prepare('SELECT * FROM marks WHERE user=? AND book=? AND kind=? AND edition=? AND identity=?')
        .get(...fields),
    )
  }
}
