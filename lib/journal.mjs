import { check, digest, integer, transaction } from './common.mjs'
import { text } from '../vendor/club/http.mjs'
import { locator } from './reading.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const fields = ['body', 'quote', 'chapterTitle', 'positionPercent', 'positionSeconds', 'locator', 'bookFileId']
const imported = /^(?:club|markdown)-[0-9a-f]{32}$/
const importFields = ['sourceId', 'body', 'quote', 'chapterTitle', 'positionPercent', 'positionSeconds', 'occurrence', 'entryDate']
const maxEntries = 5000
const maxSeconds = 10000000

function clientId(value) {
  check(typeof value === 'string' && uuid.test(value), 400, 'Use a UUID clientId')
  return value.toLowerCase()
}

function entryId(value) {
  return typeof value === 'string' && imported.test(value) ? value : clientId(value)
}

// Imported IDs are '<source>-<hash>', a shape manual UUID clientIds can never take; the book is not hashed so
// a re-import finds an entry already filed under another book.
function sourceKey(source, title, entry, seen) {
  if (source === 'club') {
    check(entry.occurrence == null)
    check(typeof entry.sourceId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(entry.sourceId))
    check(!seen.has(entry.sourceId), 400, 'Each club sourceId may appear once')
    seen.set(entry.sourceId, 1)
    return entry.sourceId
  }
  const normal = [entry.body, entry.quote, entry.chapterTitle].map((value) => value?.replace(/\s+/g, ' ') ?? null)
  const content = JSON.stringify(normal)
  const occurrence = entry.occurrence == null ? (seen.get(content) ?? 0) + 1 : integer(entry.occurrence, 1, 20000)
  seen.set(content, Math.max(seen.get(content) ?? 0, occurrence))
  const id = digest(JSON.stringify(['markdown', title.replace(/\s+/g, ' '), normal, occurrence])).slice(0, 32)
  if (entry.sourceId != null) check(entry.sourceId === id, 400, 'Markdown sourceId does not match its content')
  return id
}

function number(value, max) {
  if (value == null) return null
  check(Number.isFinite(value) && value >= 0 && value <= max)
  return value
}

// Locators bind to one EPUB edition; without bookFileId the book must have exactly one EPUB edition.
function position(book, body) {
  if (body.locator == null) {
    check(body.bookFileId == null)
    return { locator: null, bookFileId: null, edition: null }
  }
  const editions = book.files.filter((file) => ['epub', 'kepub'].includes(file.format))
  const file =
    body.bookFileId == null
      ? (check(editions.length === 1, 400, 'Choose bookFileId for this locator'), editions[0])
      : editions.find((item) => item.id === integer(body.bookFileId))
  check(file, 404, 'Edition unavailable')
  return { locator: locator(body.locator, file), bookFileId: file.id, edition: file.version }
}

function content(book, body, place = position(book, body)) {
  const seconds = number(body.positionSeconds, maxSeconds)
  if (seconds != null) check(book.files.some((file) => file.kind === 'AUDIOBOOK'))
  return {
    body: text(body.body, 16000),
    quote: text(body.quote, 4000, false),
    chapterTitle: text(body.chapterTitle, 500, false),
    positionPercent: number(body.positionPercent, 100),
    positionSeconds: seconds,
    ...place,
  }
}

export function journal(db, catalog) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS journal(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, book INTEGER, clientId TEXT, origin TEXT, data TEXT,
      revision INTEGER, createdAt TEXT, updatedAt TEXT, trashedAt TEXT, UNIQUE(user,book,clientId)
    );
    CREATE INDEX IF NOT EXISTS journal_list ON journal(user,book,trashedAt IS NULL,createdAt DESC,id DESC);
    CREATE INDEX IF NOT EXISTS journal_client ON journal(user,clientId);
  `)
  const find = db.prepare('SELECT * FROM journal WHERE user=? AND book=? AND clientId=?')
  const anyBook = db.prepare('SELECT * FROM journal WHERE user=? AND clientId=? ORDER BY id LIMIT 1')
  const insert = db.prepare(
    'INSERT INTO journal(user,book,clientId,origin,data,revision,createdAt,updatedAt) VALUES(?,?,?,?,?,1,?,?)',
  )
  const counted = db.prepare('SELECT count(*) count FROM journal WHERE user=? AND book=?')

  function present(row, book) {
    const data = JSON.parse(row.data)
    const { edition, ...entry } = data
    return {
      clientId: row.clientId,
      bookId: row.book,
      ...entry,
      locatorStale: edition != null && !book.files.some((file) => file.version === edition),
      revision: row.revision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      trashedAt: row.trashedAt,
    }
  }

  function list(client, book, query) {
    const status = query.get('status')
    check(status == null || status === 'trashed')
    const page = integer(Number(query.get('page') ?? 1), 1, 10000)
    const pageSize = integer(Number(query.get('pageSize') ?? 50), 1, 100)
    const trashed = status === 'trashed' ? 0 : 1
    const where = 'WHERE user=? AND book=? AND (trashedAt IS NULL)=?'
    const { total } = db.prepare('SELECT count(*) total FROM journal ' + where).get(client.user, book.id, trashed)
    const items = db
      .prepare('SELECT * FROM journal ' + where + ' ORDER BY createdAt DESC,id DESC LIMIT ? OFFSET ?')
      .all(client.user, book.id, trashed, pageSize, (page - 1) * pageSize)
      .map((row) => present(row, book))
    return { page, pageSize, total, items }
  }

  function create(client, book, body) {
    check(Object.keys(body).every((key) => key === 'clientId' || fields.includes(key)))
    const id = clientId(body.clientId)
    const data = content(book, body)
    const origin = digest(JSON.stringify(data))
    return transaction(db, () => {
      const existing = find.get(client.user, book.id, id)
      if (existing) {
        check(existing.origin === origin, 409, 'This clientId already holds a different entry')
        return present(existing, book)
      }
      check(counted.get(client.user, book.id).count < maxEntries, 409, 'This journal is full')
      const now = new Date().toISOString()
      insert.run(client.user, book.id, id, origin, JSON.stringify(data), now, now)
      return present(find.get(client.user, book.id, id), book)
    })
  }

  function change(client, book, id, method, action, body) {
    return transaction(db, () => {
      const row = find.get(client.user, book.id, entryId(id))
      check(row, 404)
      const now = new Date().toISOString()
      const save = (data, trashedAt) =>
        db
          .prepare('UPDATE journal SET data=?,revision=revision+1,updatedAt=?,trashedAt=? WHERE id=?')
          .run(data, now, trashedAt, row.id)
      if (action === 'restore') {
        check(method === 'POST', 405)
        if (row.trashedAt) save(row.data, null)
      } else if (method === 'DELETE') {
        if (!row.trashedAt) save(row.data, now)
      } else {
        check(method === 'PATCH' && action == null, 405)
        check(!row.trashedAt, 409, 'Restore this entry before editing')
        check(Object.keys(body).every((key) => key === 'revision' || fields.includes(key)))
        if ('revision' in body) check(integer(body.revision) === row.revision, 409, 'Reload the latest entry')
        const old = JSON.parse(row.data)
        const merged = { ...old, ...body }
        const moved = 'locator' in body || 'bookFileId' in body
        if (moved && !('bookFileId' in body)) merged.bookFileId = null
        const place = moved ? position(book, merged) : { locator: old.locator, bookFileId: old.bookFileId, edition: old.edition }
        save(JSON.stringify(content(book, merged, place)), null)
      }
      return method === 'DELETE' ? undefined : present(find.get(client.user, book.id, row.clientId), book)
    })
  }

  async function importBatch(client, book, body) {
    check(
      Object.keys(body).length === 5 &&
        ['accountId', 'source', 'title', 'entries', 'apply'].every((key) => key in body),
    )
    check(integer(body.accountId) === client.user, 403, 'Account mismatch')
    const account = await client.get('users/me')
    check(account?.id === client.user, 401)
    const { source, entries } = body
    check(source === 'club' || source === 'markdown')
    check(typeof body.apply === 'boolean')
    const title = text(body.title, 300)
    check(Array.isArray(entries) && entries.length >= 1 && entries.length <= 10, 400, 'Import 1 to 10 entries')
    const seen = new Map()
    const batch = entries.map((entry) => {
      check(entry && typeof entry === 'object' && !Array.isArray(entry))
      check(Object.keys(entry).every((key) => importFields.includes(key)))
      const data = content(book, { ...entry, locator: null })
      const sourceId = sourceKey(source, title, { ...data, sourceId: entry.sourceId, occurrence: entry.occurrence }, seen)
      const id = source + '-' + digest(JSON.stringify([source, sourceId])).slice(0, 32)
      let importedAt
      if (entry.entryDate != null) {
        check(typeof entry.entryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.entryDate))
        const date = new Date(entry.entryDate + 'T12:00:00.000Z')
        check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === entry.entryDate)
        importedAt = new Date(Math.min(Date.now(), date.getTime())).toISOString()
      }
      return { sourceId, clientId: id, data, importedAt }
    })
    check(new Set(batch.map((item) => item.clientId)).size === batch.length, 400, 'Repeated import entry')
    const report = () =>
      batch.map((item, index) => {
        const row = anyBook.get(client.user, item.clientId)
        const status = !row ? 'new' : row.book !== book.id ? 'different-book' : row.trashedAt ? 'trashed' : 'saved'
        return { index, sourceId: item.sourceId, clientId: item.clientId, status, row }
      })
    const finish = (items, applied) => {
      const counts = { new: 0, saved: 0, trashed: 0, 'different-book': 0 }
      for (const item of items) counts[item.status]++
      return {
        source,
        title,
        applied,
        counts,
        entries: items.map(({ row, ...item }) => {
          const current = row?.book === book.id ? row : applied && find.get(client.user, book.id, item.clientId)
          return current ? { ...item, entry: present(current, book) } : item
        }),
      }
    }
    if (!body.apply) return finish(report(), false)
    return transaction(db, () => {
      const items = report()
      const fresh = items.filter((item) => item.status === 'new')
      check(counted.get(client.user, book.id).count + fresh.length <= maxEntries, 409, 'This journal is full')
      const now = new Date().toISOString()
      for (const item of fresh) {
        const { data, importedAt } = batch[item.index]
        insert.run(client.user, book.id, item.clientId, digest(JSON.stringify(data)), JSON.stringify(data), importedAt ?? now, now)
      }
      return finish(items, true)
    })
  }

  async function handle(client, bookId, method, segments, query, body) {
    const book = await catalog.detail(client, integer(bookId))
    check(segments.length <= 2, 404)
    const [id, action] = segments
    if (id === 'import' && action == null) {
      check(method === 'POST', 405)
      return importBatch(client, book, body)
    }
    if (action != null) check(action === 'restore', 404)
    if (id == null) {
      if (method === 'GET') return list(client, book, query)
      check(method === 'POST', 405)
      return create(client, book, body)
    }
    return change(client, book, id, method, action, body)
  }

  return { handle }
}
