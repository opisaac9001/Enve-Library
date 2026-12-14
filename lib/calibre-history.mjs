import { check } from './common.mjs'
import { isbn } from './duplicate-matches.mjs'
import { conversion } from './ebook-conversion.mjs'

const maxBooks = 100000
const maxMemberships = 200000
const maxShelves = 200
const maxBookShelves = 100
const maxAuthors = 80
const maxIdentifiers = 50
const maxFormats = 50
const statuses = ['unread', 'read', 'reading']

const clean = (value, limit) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, limit).toWellFormed() : ''
const id = value => Number.isSafeInteger(value) && value > 0
const database = value => value !== null && typeof value === 'object' && typeof value.prepare === 'function'

const validBook = column => `typeof(${column}) = 'integer' AND ${column} BETWEEN 1 AND 9007199254740991`
const privateShelf = `s.user_id = ? AND s.is_public = 0 AND coalesce(s.kobo_sync, 0) = 0`
const memberships = `FROM book_shelf_link l JOIN shelf s ON s.id = l.shelf WHERE ${privateShelf} AND ${validBook('l.book_id')}`
const selected = column => `${column} IN (SELECT value FROM json_each(?))`
// Calibre keeps author and identifier order in link insertion order.
const capped = (columns, from, limit) =>
  `SELECT ${columns} FROM (SELECT ${columns}, row_number() OVER (PARTITION BY book ORDER BY link) AS n FROM (${from})) WHERE n <= ${limit} ORDER BY book, n`

function externalId(type, value) {
  if (type === 'google' && /^[\w-]{1,80}$/.test(value)) return ['googleId', value]
  if ((type === 'amazon' || type === 'asin') && /^[A-Z0-9]{10}$/i.test(value)) return ['asin', value.toUpperCase()]
  if (type === 'openlibrary' && /^OL\d{1,15}[MW]$/.test(value)) return ['openlibraryId', value]
}

function format(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z0-9]{1,12}$/.test(key)) return ''
  return conversion.formats.includes(key) ? 'epub' : key
}

function sourceUser(app, username) {
  const users = app.prepare('SELECT id FROM "user" WHERE name = ? COLLATE BINARY LIMIT 2').all(username)
  check(users.length, 404, 'No Calibre-Web user has that exact username.')
  check(users.length === 1 && id(users[0].id), 409, 'The Calibre-Web user table is inconsistent.')
  return users[0].id
}

function readHistory(app, user, skipped) {
  const totals = app.prepare(`SELECT
      (SELECT count(*) FROM (SELECT book_id FROM book_read_link WHERE user_id = ? AND ${validBook('book_id')}
        UNION SELECT l.book_id ${memberships})) AS books,
      (SELECT count(*) ${memberships}) AS memberships,
      (SELECT count(*) FROM shelf s WHERE ${privateShelf}) AS shelves,
      (SELECT count(*) FROM shelf WHERE user_id = ? AND (is_public IS NOT 0 OR coalesce(kobo_sync, 0) != 0)) AS excluded`)
    .get(user, user, user, user, user)
  check(totals.books, 400, 'This Calibre-Web user has no reading history or private shelves.')
  check(totals.books <= maxBooks, 413, 'Choose a Calibre-Web user with up to 100,000 books in their history.')
  check(totals.memberships <= maxMemberships, 413, 'Choose a Calibre-Web user with up to 200,000 shelf entries.')
  check(totals.shelves <= maxShelves, 413, 'Choose a Calibre-Web user with up to 200 private shelves.')
  skipped.sharedShelves = totals.excluded

  const shelves = new Map()
  for (const shelf of app.prepare(`SELECT s.id, s.name FROM shelf s WHERE ${privateShelf} ORDER BY s.id`).iterate(user)) {
    const name = clean(shelf.name, 101)
    if (id(shelf.id) && name && name.length <= 100) shelves.set(shelf.id, name)
    else skipped.shelves++
  }

  const books = new Map()
  const entry = book => books.get(book) ?? books.set(book, { collections: [] }).get(book)
  const reads = app.prepare(`SELECT book_id AS book, count(DISTINCT read_status) AS kinds, min(read_status) AS status,
      count(read_status) = count(*) AS complete
    FROM book_read_link WHERE user_id = ? AND ${validBook('book_id')} GROUP BY book_id`)
  for (const { book, kinds, status, complete } of reads.iterate(user)) {
    if (kinds === 1 && complete && Number.isInteger(status) && statuses[status]) entry(book).status = statuses[status]
    else skipped.statuses++
  }
  for (const { book, shelf } of app.prepare(`SELECT DISTINCT l.book_id AS book, s.id AS shelf ${memberships} ORDER BY l.book_id, s.id`).iterate(user)) {
    if (!shelves.has(shelf)) continue
    const { collections } = entry(book)
    check(collections.length < maxBookShelves, 413, 'Choose books on up to 100 private shelves each.')
    collections.push({ id: shelf, name: shelves.get(shelf) })
  }
  return books
}

export function calibreMetadata(catalog, ids) {
  const list = JSON.stringify(ids)
  const titles = new Map()
  for (const { id: book, title } of catalog.prepare(`SELECT id, title FROM books WHERE ${selected('id')}`).iterate(list))
    titles.set(book, title)
  const authors = new Map()
  const authorRows = catalog.prepare(capped('book, name',
    `SELECT l.book AS book, a.name AS name, l.rowid AS link FROM books_authors_link l JOIN authors a ON a.id = l.author WHERE ${selected('l.book')}`,
    maxAuthors))
  for (const { book, name } of authorRows.iterate(list)) {
    const value = clean(name, 300).replaceAll('|', ',')
    if (!value || value === 'Unknown') continue
    const names = authors.get(book) ?? authors.set(book, []).get(book)
    if (!names.some(other => other.toLowerCase() === value.toLowerCase())) names.push(value)
  }
  const identifiers = new Map()
  const identifierRows = catalog.prepare(capped('book, type, val',
    `SELECT book, type, val, rowid AS link FROM identifiers WHERE ${selected('book')}`, maxIdentifiers))
  for (const { book, type, val } of identifierRows.iterate(list)) {
    if (typeof type !== 'string' || typeof val !== 'string') continue
    const ids = identifiers.get(book) ?? identifiers.set(book, { externalIds: {} }).get(book)
    const scheme = type.trim().toLowerCase()
    const value = val.trim()
    if (scheme === 'isbn') {
      const normalized = isbn(value)
      if (!normalized || (ids.isbn13 && normalized !== ids.isbn13)) continue
      ids.isbn13 = normalized
      const digits = value.replace(/[\s-]+/g, '').toUpperCase()
      if (digits.length === 10) ids.isbn10 = digits
    } else {
      const [key, normalized] = externalId(scheme, value) ?? []
      if (key) ids.externalIds[key] ??= normalized
    }
  }
  const formats = new Map()
  const formatRows = catalog.prepare(capped('book, format',
    `SELECT book, format, rowid AS link FROM data WHERE ${selected('book')}`, maxFormats))
  for (const row of formatRows.iterate(list)) {
    const value = format(row.format)
    if (value) (formats.get(row.book) ?? formats.set(row.book, new Set()).get(row.book)).add(value)
  }
  return { titles, authors, identifiers, formats }
}

function calibrePositions(app, catalog, user, ids) {
  const positions = new Map()
  if (!ids.length) return positions
  const has = (db, table, names) => db.prepare(
    "SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = ?").get(table)?.type === 'table'
    && db.prepare('SELECT count(*) AS n FROM pragma_table_info(?) WHERE name IN (SELECT value FROM json_each(?))')
      .get(table, JSON.stringify(names)).n === names.length
  if (!has(app, 'kobo_reading_state', ['id', 'user_id', 'book_id']) ||
      !has(app, 'kobo_bookmark', ['kobo_reading_state_id', 'last_modified', 'progress_percent']) ||
      !has(catalog, 'data', ['uncompressed_size'])) return positions

  const key = app.prepare("SELECT name, type FROM pragma_table_info('kobo_reading_state') WHERE pk > 0").all()
  if (key.length !== 1 || key[0].name !== 'id' || key[0].type !== 'INTEGER') return positions

  // A Kobo bookmark identifies the book, not which of several formats was read.
  const list = JSON.stringify(ids)
  const sizes = new Map()
  const files = catalog.prepare(`SELECT book, uncompressed_size AS bytes FROM data WHERE ${selected('book')}
    GROUP BY book HAVING count(*) = 1 AND upper(format) = 'EPUB' AND uncompressed_size BETWEEN 1 AND 2147483648`)
  for (const { book, bytes } of files.iterate(list)) if (id(bytes)) sizes.set(book, bytes)
  if (!sizes.size) return positions

  const bookmarks = app.prepare(`SELECT s.book_id AS book, m.progress_percent AS percentage, m.last_modified AS modified
    FROM kobo_reading_state s LEFT JOIN kobo_bookmark m ON m.kobo_reading_state_id = s.id
    WHERE s.user_id = ? AND ${selected('s.book_id')} GROUP BY s.book_id HAVING count(*) = 1`)
  for (const { book, percentage, modified } of bookmarks.iterate(user, list)) {
    const bytes = sizes.get(book)
    if (!bytes || !Number.isFinite(percentage) || percentage <= 0 || percentage >= 100) continue
    if (typeof modified !== 'string') continue
    const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)?$/.exec(modified)
    if (!match) continue
    const capturedAt = match[1] + 'T' + match[2] + '.' + (match[3] ?? '').padEnd(3, '0').slice(0, 3) + 'Z'
    const time = Date.parse(capturedAt)
    if (!Number.isFinite(time) || time > Date.now() || new Date(time).toISOString() !== capturedAt) continue
    positions.set(book, { percentage, format: 'epub', bytes, capturedAt })
  }
  return positions
}

export function calibreHistory(app, catalog, username) {
  check(database(app) && database(catalog) && app !== catalog)
  check(typeof username === 'string' && username.length > 0 && username.length <= 256)
  const skipped = { books: 0, titles: 0, statuses: 0, shelves: 0, sharedShelves: 0 }
  const user = sourceUser(app, username)
  const history = readHistory(app, user, skipped)
  const ids = [...history.keys()].sort((a, b) => a - b)
  const { titles, authors, identifiers, formats } = calibreMetadata(catalog, ids)
  const positions = calibrePositions(app, catalog, user, ids.filter(book => history.get(book).status === 'reading'))
  const books = []
  for (const book of ids) {
    const { status, collections } = history.get(book)
    if (!titles.has(book)) {
      skipped.books++
      continue
    }
    const title = clean(titles.get(book), 401)
    if (!title || title.length > 400) {
      skipped.titles++
      continue
    }
    const { isbn13, externalIds = {} } = identifiers.get(book) ?? {}
    books.push({
      title,
      authors: authors.get(book) ?? [],
      formats: [...(formats.get(book) ?? [])],
      ...(isbn13 && { isbn13 }),
      ...(Object.keys(externalIds).length && { externalIds }),
      ...(positions.has(book) && { ebookPosition: positions.get(book) }),
      ...(status && { readStatus: { status } }),
      ...(collections.length && { collections }),
    })
  }
  check(books.length, 400, 'This Calibre-Web user has no books that can be imported.')
  return { books, skipped }
}
