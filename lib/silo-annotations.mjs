import { check, digest, integer, transaction } from './common.mjs'
import { epub } from './epub.mjs'
import { locator } from './reading.mjs'
import { editTime, markIdentity } from './marks.mjs'
import { text } from '../vendor/club/http.mjs'
import { encode, decode } from './silo-catalog.mjs'

const keys = new Set(['kind', 'selected_text', 'note', 'style', 'color', 'location'])
const publicId = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/
const nativeId = /^enve-(\d+)$/

async function placement(client, books, book, value, bookmark) {
  const file = book.files[0]
  check(typeof value === 'string' && value.length <= 32768)
  if (file.kind === 'PDF') {
    const match = /^page:([1-9]\d*)$/.exec(value)
    check(match, 400, 'A PDF page is required')
    return { page: integer(+match[1]) - 1 }
  }
  if (bookmark && /^fraction:(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value)) {
    const fraction = Number(value.slice(9))
    const { readingOrder } = await epub(null, null, client, books, book.id, file.id)
    const offset = fraction * readingOrder.length
    const section = Math.min(Math.floor(offset), readingOrder.length - 1)
    const { href, type } = readingOrder[section]
    const locations = { totalProgression: fraction, progression: offset - section }
    return { locator: locator({ href, type, locations }, file), fraction: value }
  }
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    check(false, 400, 'A Readium locator is required')
  }
  return { locator: locator(parsed, file) }
}

function record(row, fileId) {
  const data = JSON.parse(row.data)
  const bookmark = row.kind === 'bookmarks'
  const metadata = JSON.parse(row.metadata ?? '{}')
  metadata.enve_file_id = fileId
  if (data.chapterTitle) metadata.enve_chapter_title = data.chapterTitle
  if (data.locator?.locations?.totalProgression != null)
    metadata.enve_position = String(data.locator.locations.totalProgression)
  const location = data.locator ? (row.fraction ?? JSON.stringify(data.locator)) : 'page:' + (data.page + 1)
  const value = {
    id: row.external ?? 'enve-' + row.id, content_id: 'ebook:' + row.book,
    kind: bookmark ? 'bookmark' : data.note ? 'note' : 'highlight',
    location, selected_text: bookmark ? data.title : data.text, note: data.note ?? '',
    style: data.style ?? 'bookmark', color: data.color ?? '#facc15', metadata,
    created_at: data.createdAt, updated_at: data.updatedAt,
  }
  return { ...value, etag: '"' + digest(JSON.stringify(value)) + '"' }
}

export function siloAnnotations(db, mark, books) {
  db.exec(`CREATE TABLE IF NOT EXISTS silo_marks(
    user INTEGER REFERENCES local_accounts(id) ON DELETE CASCADE, book INTEGER REFERENCES local_books(id) ON DELETE CASCADE,
    edition TEXT, external TEXT, mark INTEGER UNIQUE REFERENCES marks(id) ON DELETE SET NULL,
    signature TEXT, metadata TEXT, fraction TEXT, PRIMARY KEY(user,book,edition,external))`)
  const select = `SELECT m.*,s.external,s.metadata,s.fraction,s.signature FROM marks m
    LEFT JOIN silo_marks s ON s.mark=m.id
    WHERE m.user=? AND m.book=? AND m.edition=? AND m.kind IN ('bookmarks','annotations')
    AND m.data->>'$.deletedAt' IS NULL`
  const byId = db.prepare(select + ' AND m.id=?')
  const binding = db.prepare('SELECT mark FROM silo_marks WHERE user=? AND book=? AND edition=? AND external=?')
  const bind = db.prepare(`INSERT INTO silo_marks(user,book,edition,external,mark,signature,metadata,fraction)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(mark) DO UPDATE SET metadata=excluded.metadata,fraction=excluded.fraction`)
  const page = db.prepare(select + ' AND m.id>? ORDER BY m.id LIMIT ?')

  return async function handle({ client, book, fileId, verify, query, method, req, res, id, body }) {
    const file = book.files[0]
    const scope = [client.user, book.id, file.version]
    if (method === 'GET' && !id) {
      const limit = integer(+(query.get('limit') ?? 50), 1, 200)
      const fingerprint = digest(JSON.stringify(scope))
      const cursor = query.has('cursor') ? decode(query.get('cursor')) : null
      if (cursor) check(cursor.f === fingerprint)
      const rows = page.all(...scope, cursor ? integer(cursor.after) : 0, limit + 1)
      const items = rows.slice(0, limit).map(row => record(row, fileId))
      return { items, page: rows.length > limit
        ? { has_more: true, next_cursor: encode({ f: fingerprint, after: rows[limit - 1].id }) }
        : { has_more: false } }
    }
    const creating = method === 'POST' && !id
    check(creating || (id && ['GET', 'PATCH', 'DELETE'].includes(method)), 404)
    const external = creating ? body.id : id
    check(typeof external === 'string' && publicId.test(external))
    const native = nativeId.exec(external)
    check(!creating || !native, 409, 'Reserved annotation ID')
    const alias = binding.get(...scope, external)
    const number = native ? integer(+native[1]) : alias?.mark
    const row = number && byId.get(...scope, number)
    const current = row && record(row, fileId)
    if (!creating) {
      check(current?.id === external, 404)
      if (method === 'GET') {
        res.setHeader('ETag', current.etag)
        return current
      }
      check(req.headers['if-match'] === current.etag, 412, 'Reload this annotation')
      if (method === 'DELETE') return mark(client, book, row.kind, row.id, method, query)
    }

    check(Object.entries(body).every(([key, value]) => {
      if (key === 'id') return creating
      if (key === 'cfi_range') return value == null
      if (key === 'metadata') return value && typeof value === 'object' && !Array.isArray(value) &&
        Object.entries(value).length <= 32 && Object.entries(value).every(([name, field]) =>
          name.length <= 100 && typeof field === 'string' && field.length <= 2048)
      return keys.has(key) && typeof value === 'string'
    }))
    const signature = digest(JSON.stringify(body, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value))
    if (creating && alias) {
      check(current && row.signature === signature, 409, 'Annotation ID already used')
      res.setHeader('ETag', current.etag)
      return current
    }
    const input = { ...current, ...body }
    const metadata = { ...current?.metadata, ...body.metadata }
    check(metadata.enve_file_id == null || metadata.enve_file_id === fileId, 409, 'Edition changed')
    check(['bookmark', 'note', 'highlight'].includes(input.kind))
    const bookmark = input.kind === 'bookmark'
    const kind = bookmark ? 'bookmarks' : 'annotations'
    check(!row || row.kind === kind, 409, 'Cannot change mark type')
    const position = await placement(client, books, book, input.location, bookmark)
    const data = {
      bookFileId: file.id, note: text(input.note, 4000, false),
      ...(position.locator ? { locator: position.locator } : { page: position.page, pageno: position.page }),
      ...(bookmark ? { title: text(input.selected_text || 'Bookmark', 300) } : {
        text: text(input.selected_text, 16000), chapterTitle: text(metadata.enve_chapter_title, 500, false),
        color: text(input.color || '#facc15', 60), style: text(input.style || 'highlight', 60),
      }),
    }
    verify()
    const result = transaction(db, () => {
      const identity = markIdentity(data)
      const conflict = db.prepare('SELECT id FROM marks WHERE user=? AND book=? AND edition=? AND kind=? AND identity=?')
        .get(...scope, kind, identity)
      check(!conflict || conflict.id === number, 409, 'This passage is already marked')
      let markId = number
      if (creating) {
        check(!binding.get(...scope, external), 409, 'Annotation ID already used')
        markId = mark(client, book, kind, null, 'POST', query, data, 'silo').id
      } else {
        const latest = byId.get(...scope, number)
        check(latest && record(latest, fileId).etag === current.etag, 412, 'Reload this annotation')
        const original = JSON.parse(latest.data)
        const edited = { ...original, ...data, updatedAt: editTime(original) }
        db.prepare('UPDATE marks SET identity=?,data=? WHERE id=?').run(identity, JSON.stringify(edited), number)
      }
      bind.run(...scope, external, markId, signature, JSON.stringify(metadata), position.fraction ?? null)
      return record(byId.get(...scope, markId), fileId)
    })
    if (creating) res.statusCode = 201
    res.setHeader('ETag', result.etag)
    return result
  }
}
