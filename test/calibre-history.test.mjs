import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { calibreHistory } from '../lib/calibre-history.mjs'
import { isbn } from '../lib/duplicate-matches.mjs'
import { catalogRowIdentity } from '../lib/catalog-import-matches.mjs'

const UNREAD = 0
const READ = 1
const READING = 2

function appDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE user (
      id INTEGER PRIMARY KEY, name VARCHAR(64) UNIQUE, email VARCHAR(120) UNIQUE, role SMALLINT, password VARCHAR,
      kindle_mail VARCHAR(120), kindle_mail_subject VARCHAR(256), locale VARCHAR(2), sidebar_view INTEGER,
      default_language VARCHAR(3), denied_tags VARCHAR, allowed_tags VARCHAR, denied_column_value VARCHAR,
      allowed_column_value VARCHAR, view_settings JSON, kobo_only_shelves_sync INTEGER, opds_only_shelves_sync INTEGER,
      hardcover_token VARCHAR UNIQUE, theme INTEGER, auto_send_enabled BOOLEAN, allow_additional_ereader_emails BOOLEAN);
    CREATE TABLE shelf (
      id INTEGER PRIMARY KEY, uuid VARCHAR, name VARCHAR, is_public INTEGER, user_id INTEGER REFERENCES user(id),
      kobo_sync BOOLEAN, created DATETIME, last_modified DATETIME);
    CREATE TABLE magic_shelf (
      id INTEGER PRIMARY KEY, uuid VARCHAR, name VARCHAR, is_public INTEGER, is_system BOOLEAN,
      user_id INTEGER REFERENCES user(id), icon VARCHAR, rules JSON, kobo_sync BOOLEAN, created DATETIME,
      last_modified DATETIME);
    CREATE TABLE book_shelf_link (
      id INTEGER PRIMARY KEY, book_id INTEGER, "order" INTEGER, shelf INTEGER REFERENCES shelf(id), date_added DATETIME);
    CREATE TABLE book_read_link (
      id INTEGER PRIMARY KEY, book_id INTEGER, user_id INTEGER REFERENCES user(id), read_status INTEGER NOT NULL,
      last_modified DATETIME, last_time_started_reading DATETIME, times_started_reading INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE kobo_reading_state (
      id INTEGER PRIMARY KEY, user_id INTEGER, book_id INTEGER, last_modified DATETIME, priority_timestamp DATETIME);
  `)
  return db
}

function catalogDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT 'Unknown' COLLATE NOCASE, sort TEXT COLLATE NOCASE,
      timestamp TIMESTAMP, pubdate TIMESTAMP, series_index REAL NOT NULL DEFAULT 1.0, author_sort TEXT COLLATE NOCASE,
      isbn TEXT DEFAULT '' COLLATE NOCASE, lccn TEXT DEFAULT '' COLLATE NOCASE, path TEXT NOT NULL DEFAULT '',
      flags INTEGER NOT NULL DEFAULT 1, uuid TEXT, has_cover BOOL DEFAULT 0, last_modified TIMESTAMP);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE,
      link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, author INTEGER NOT NULL,
      UNIQUE(book, author));
    CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'isbn' COLLATE NOCASE,
      val TEXT NOT NULL COLLATE NOCASE, UNIQUE(book, type));
    CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL COLLATE NOCASE,
      uncompressed_size INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(book, format));
    CREATE TABLE ratings (id INTEGER PRIMARY KEY, rating INTEGER, link TEXT NOT NULL DEFAULT '', UNIQUE(rating));
    CREATE TABLE books_ratings_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, rating INTEGER NOT NULL,
      UNIQUE(book, rating));
    CREATE TABLE comments (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, text TEXT NOT NULL COLLATE NOCASE, UNIQUE(book));
  `)
  return db
}

const run = (db, sql, ...params) => db.prepare(sql).run(...params)

function addUser(app, id, name, extra = {}) {
  run(app, `INSERT INTO user (id, name, email, role, password, kindle_mail, hardcover_token, view_settings,
    kobo_only_shelves_sync) VALUES (?, ?, ?, 0, ?, ?, ?, '{}', 0)`,
  id, name, extra.email ?? `user${id}@example.invalid`, extra.password ?? `pbkdf2:sha256:600000$salt${id}$hash${id}`,
  extra.kindle ?? `kindle${id}@example.invalid`, extra.token ?? `hc-token-${id}`)
}

function addBook(catalog, id, title, { authors = [], formats = ['EPUB'], identifiers = {}, rating } = {}) {
  run(catalog, `INSERT INTO books (id, title, sort, timestamp, pubdate, path, uuid, has_cover, last_modified)
    VALUES (?, ?, ?, '2024-01-02 03:04:05+00:00', '0101-01-01 00:00:00+00:00', ?, ?, 1, '2024-01-02 03:04:05+00:00')`,
  id, title, title, `private-vault/Author ${id}/Book (${id})`, `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`)
  for (const name of authors) {
    run(catalog, 'INSERT OR IGNORE INTO authors (name, sort) VALUES (?, ?)', name, name)
    const { id: author } = catalog.prepare('SELECT id FROM authors WHERE name = ?').get(name)
    run(catalog, 'INSERT INTO books_authors_link (book, author) VALUES (?, ?)', id, author)
  }
  for (const format of formats) {
    run(catalog, 'INSERT INTO data (book, format, uncompressed_size, name) VALUES (?, ?, 1024, ?)', id, format, `hidden-file-${id}`)
  }
  for (const [type, val] of Object.entries(identifiers)) {
    run(catalog, 'INSERT INTO identifiers (book, type, val) VALUES (?, ?, ?)', id, type, val)
  }
  if (rating !== undefined) {
    run(catalog, 'INSERT OR IGNORE INTO ratings (rating) VALUES (?)', rating)
    const { id: ratingId } = catalog.prepare('SELECT id FROM ratings WHERE rating = ?').get(rating)
    run(catalog, 'INSERT INTO books_ratings_link (book, rating) VALUES (?, ?)', id, ratingId)
    run(catalog, 'INSERT INTO comments (book, text) VALUES (?, ?)', id, '<p>private review text</p>')
  }
}

const status = (app, userId, bookId, value) => run(app, `INSERT INTO book_read_link
  (book_id, user_id, read_status, last_modified, last_time_started_reading, times_started_reading)
  VALUES (?, ?, ?, '2024-05-06 07:08:09', '2024-05-01 00:00:00', 3)`, bookId, userId, value)

function shelf(app, id, userId, name, { isPublic = 0, kobo = 0 } = {}) {
  run(app, `INSERT INTO shelf (id, uuid, name, is_public, user_id, kobo_sync, created, last_modified)
    VALUES (?, ?, ?, ?, ?, ?, '2024-01-01 00:00:00', '2024-01-01 00:00:00')`,
  id, `shelf-uuid-${id}`, name, isPublic, userId, kobo)
}

const shelve = (app, shelfId, bookId, order = 1) => run(app,
  'INSERT INTO book_shelf_link (book_id, "order", shelf, date_added) VALUES (?, ?, ?, \'2024-02-03 00:00:00\')',
  bookId, order, shelfId)

function fixture() {
  const app = appDb()
  const catalog = catalogDb()
  addUser(app, 1, 'Reader', { email: 'reader-secret@example.invalid', password: 'pbkdf2:sha256:600000$readersalt$readerhash' })
  addUser(app, 2, 'reader', { email: 'lowercase-other@example.invalid' })
  addUser(app, 3, 'Neighbor', { email: 'neighbor@example.invalid' })

  addBook(catalog, 1, 'The Lighthouse Ledger', {
    authors: ['Ada Marsh', 'Tomas Reyes'], formats: ['EPUB', 'MOBI'], rating: 10,
    identifiers: { isbn: '978-0-306-40615-7', goodreads: '12345', google: 'zyTCAlFPjgYC' },
  })
  addBook(catalog, 2, 'Drift Lines', { authors: ['Iris Vale'], formats: ['PDF'], identifiers: { isbn: '9780306406158' } })
  addBook(catalog, 3, 'Salt Roads', { authors: ['Noel Fenn'], identifiers: { isbn: '0-19-852663-6' } })
  addBook(catalog, 4, 'Harbor Songs', { authors: ['Ada Marsh'] })
  addBook(catalog, 5, 'Wren Notes', { authors: ['Wren Hale'] })
  addBook(catalog, 6, 'Tidewater', { authors: ['Iris Vale'] })

  status(app, 1, 1, READ)
  status(app, 1, 2, READING)
  status(app, 1, 3, UNREAD)
  status(app, 1, 6, READ)
  status(app, 1, 6, READ)
  status(app, 2, 4, READ)
  status(app, 3, 5, READING)
  run(app, `INSERT INTO kobo_reading_state (user_id, book_id, last_modified, priority_timestamp)
    VALUES (1, 1, '2024-05-06 07:08:09', '2024-05-06 07:08:09')`)

  shelf(app, 10, 1, 'Favorites')
  shelf(app, 11, 1, 'Winter List')
  shelf(app, 12, 1, 'Shared Picks Public', { isPublic: 1 })
  shelf(app, 13, 1, 'Kobo Device Sync', { kobo: 1 })
  shelf(app, 14, 2, 'Lowercase Private')
  shelf(app, 15, 3, 'Neighbor Private')
  shelve(app, 10, 3, 1)
  shelve(app, 10, 4, 2)
  shelve(app, 11, 4, 1)
  shelve(app, 12, 1)
  shelve(app, 13, 2)
  shelve(app, 14, 1)
  shelve(app, 15, 5)
  run(app, `INSERT INTO magic_shelf (id, uuid, name, is_public, is_system, user_id, icon, rules, kobo_sync)
    VALUES (20, 'magic-uuid', 'Magic Recents', 0, 0, 1, 'glyphicon-star', '{"rules":[]}', 0)`)
  return { app, catalog }
}

const byTitle = (result, title) => result.books.find(book => book.title === title)
const total = skipped => Object.values(skipped).reduce((sum, value) => sum + value, 0)

function keys(value, found = new Set()) {
  if (Array.isArray(value)) for (const item of value) keys(item, found)
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      found.add(key)
      keys(item, found)
    }
  }
  return found
}

function expectStatus(fn, status) {
  assert.throws(fn, error => {
    assert.equal(error.status, status, `expected ${status}, got ${error.status}: ${error.message}`)
    return true
  })
}

test('returns synchronously with books and aggregate skipped counts', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  assert.equal(result.skipped.sharedShelves, 2)
  assert.ok(Array.isArray(result.books))
  assert.ok(result.skipped && typeof result.skipped === 'object' && !Array.isArray(result.skipped))
  for (const value of Object.values(result.skipped)) assert.ok(Number.isSafeInteger(value) && value >= 0)
})

test('maps statuses 0, 1 and 2 to unread, read and reading', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  assert.deepEqual(byTitle(result, 'The Lighthouse Ledger').readStatus, { status: 'read' })
  assert.deepEqual(byTitle(result, 'Drift Lines').readStatus, { status: 'reading' })
  assert.deepEqual(byTitle(result, 'Salt Roads').readStatus, { status: 'unread' })
  assert.deepEqual(byTitle(result, 'Tidewater').readStatus, { status: 'read' }, 'agreeing duplicates are kept')
  assert.equal(byTitle(result, 'Harbor Songs')?.readStatus, undefined, 'another account status must not apply')
})

test('emits enve-catalog-v1 rows with title, authors, formats and validated identifiers', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  for (const book of result.books) {
    assert.equal(typeof book.title, 'string')
    assert.ok(book.title.trim())
    assert.ok(Array.isArray(book.authors) && book.authors.every(name => typeof name === 'string' && name))
    assert.ok(Array.isArray(book.formats) && book.formats.every(format => /^[a-z0-9]+$/.test(format)))
    if ('isbn13' in book) assert.equal(isbn(book.isbn13), book.isbn13)
    if ('externalIds' in book) {
      assert.ok(book.externalIds && typeof book.externalIds === 'object' && !Array.isArray(book.externalIds))
      for (const value of Object.values(book.externalIds)) assert.equal(typeof value, 'string')
    }
    if ('readStatus' in book) assert.deepEqual(Object.keys(book.readStatus), ['status'])
    if ('collections' in book) {
      for (const entry of book.collections) assert.deepEqual(Object.keys(entry).sort(), ['id', 'name'])
    }
  }
  const ledger = byTitle(result, 'The Lighthouse Ledger')
  assert.deepEqual(ledger.externalIds, { googleId: 'zyTCAlFPjgYC' })
  assert.deepEqual(new Set(ledger.authors), new Set(['Ada Marsh', 'Tomas Reyes']))
  assert.ok(ledger.formats.includes('epub'))
  assert.equal(ledger.isbn13, '9780306406157')
  assert.ok(byTitle(result, 'Drift Lines').formats.includes('pdf'))
  assert.equal(byTitle(result, 'Drift Lines').isbn13, undefined, 'bad checksum is dropped')
  const salt = byTitle(result, 'Salt Roads')
  assert.equal(salt.isbn13, isbn('0-19-852663-6'))
})

test('decodes the Calibre author separator and refuses to truncate an ambiguous title', () => {
  const { app, catalog } = fixture()
  addBook(catalog, 25, 'Seaways', { authors: ['Ray Smith| Jr.'] })
  addBook(catalog, 26, 'H'.repeat(401))
  status(app, 1, 25, READING)
  status(app, 1, 26, READ)
  const result = calibreHistory(app, catalog, 'Reader')
  assert.deepEqual(byTitle(result, 'Seaways').authors, ['Ray Smith, Jr.'])
  assert.equal(result.skipped.titles, 1)
})

test('keeps only the account private non-Kobo shelves as collections', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  const salt = byTitle(result, 'Salt Roads')
  const harbor = byTitle(result, 'Harbor Songs')
  assert.deepEqual(salt.collections.map(entry => entry.name), ['Favorites'])
  assert.deepEqual(new Set(harbor.collections.map(entry => entry.name)), new Set(['Favorites', 'Winter List']))
  const favorites = harbor.collections.find(entry => entry.name === 'Favorites')
  assert.deepEqual(salt.collections[0].id, favorites.id, 'the same shelf keeps one id')
  assert.notDeepEqual(harbor.collections.find(entry => entry.name === 'Winter List').id, favorites.id)
  for (const book of [byTitle(result, 'The Lighthouse Ledger'), byTitle(result, 'Drift Lines')]) {
    assert.ok(!book.collections || book.collections.length === 0)
  }
  assert.equal(byTitle(result, 'Wren Notes')?.readStatus, undefined)
  assert.ok(!byTitle(result, 'Wren Notes')?.collections?.length)
})

test('never exposes other people, secrets, paths, ratings, timestamps or positions', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  const json = JSON.stringify(result)
  for (const secret of [
    'reader-secret@example.invalid', 'lowercase-other@example.invalid', 'neighbor@example.invalid', 'example.invalid',
    'readerhash', 'pbkdf2', 'hc-token', 'private-vault', 'hidden-file', 'shelf-uuid', 'magic-uuid',
    'Shared Picks Public', 'Kobo Device Sync', 'Lowercase Private', 'Neighbor Private', 'Magic Recents',
    'Neighbor','2024-05-06', '2024-05-01', '2024-02-03', '2024-01-02',
  ]) assert.ok(!json.includes(secret), `leaked ${secret}`)
  const found = keys(result)
  for (const key of [
    'userId', 'user_id', 'user', 'users', 'username', 'email', 'password', 'path', 'paths', 'rating', 'ratings',
    'finishedDates', 'finishedAt', 'startedAt', 'lastModified', 'last_modified', 'positions', 'progress', 'locator',
    'sessions', 'uuid',
  ]) assert.ok(!found.has(key), `unexpected key ${key}`)
  for (const value of Object.values(result.skipped)) assert.equal(typeof value, 'number')
})

test('matches the username exactly and case-sensitively', () => {
  const { app, catalog } = fixture()
  const lower = calibreHistory(app, catalog, 'reader')
  assert.deepEqual(byTitle(lower, 'Harbor Songs').readStatus, { status: 'read' })
  assert.deepEqual(byTitle(lower, 'The Lighthouse Ledger')?.collections?.map(entry => entry.name) ?? [],
    ['Lowercase Private'])
  assert.equal(byTitle(lower, 'Drift Lines')?.readStatus, undefined)
  for (const name of ['READER', 'Reader ', ' Reader', 'Nobody', "Reader' OR '1'='1", 'Read%', 'Reade_']) {
    expectStatus(() => calibreHistory(app, catalog, name), 404)
  }
})

test('rejects invalid inputs with 400', () => {
  const { app, catalog } = fixture()
  for (const name of [undefined, null, 1, {}, [], '', 'x'.repeat(10000)]) {
    expectStatus(() => calibreHistory(app, catalog, name), 400)
  }
  expectStatus(() => calibreHistory(null, catalog, 'Reader'), 400)
  expectStatus(() => calibreHistory(app, null, 'Reader'), 400)
  expectStatus(() => calibreHistory({}, catalog, 'Reader'), 400)
})

test('is deterministic and does not write to either database', () => {
  const { app, catalog } = fixture()
  const changes = db => db.prepare('SELECT total_changes() AS n').get().n
  const before = [changes(app), changes(catalog)]
  const first = calibreHistory(app, catalog, 'Reader')
  assert.deepEqual(calibreHistory(app, catalog, 'Reader'), first)
  assert.deepEqual([changes(app), changes(catalog)], before)
})

test('rows produce stable, distinct import identities', () => {
  const { app, catalog } = fixture()
  const result = calibreHistory(app, catalog, 'Reader')
  const ledger = byTitle(result, 'The Lighthouse Ledger')
  const a = catalogRowIdentity(ledger, 0)
  const b = catalogRowIdentity(structuredClone(ledger), 1)
  assert.equal(a.title, 'The Lighthouse Ledger')
  assert.deepEqual(a.identity, b.identity)
  const identities = result.books.map((book, index) => JSON.stringify(catalogRowIdentity(book, index).identity))
  assert.equal(new Set(identities).size, identities.length)
})

test('omits each malformed record and counts it', async t => {
  const cases = {
    'conflicting duplicate statuses': ({ app, catalog }) => {
      addBook(catalog, 40, 'Quiet Tides', { authors: ['Wren Hale'] })
      status(app, 1, 40, READ)
      status(app, 1, 40, READING)
      return result => assert.equal(byTitle(result, 'Quiet Tides')?.readStatus, undefined)
    },
    'status for a missing book': ({ app }) => {
      status(app, 1, 999, READ)
      return () => {}
    },
    'shelf membership for a missing book': ({ app }) => {
      shelve(app, 10, 998)
      return () => {}
    },
    'unknown status value': ({ app, catalog }) => {
      addBook(catalog, 41, 'Odd Status', { authors: ['Wren Hale'] })
      status(app, 1, 41, 7)
      return result => assert.equal(byTitle(result, 'Odd Status')?.readStatus, undefined)
    },
    'blank title': ({ app, catalog }) => {
      addBook(catalog, 42, '   ', { authors: ['Wren Hale'] })
      status(app, 1, 42, READ)
      return result => assert.ok(result.books.every(book => book.title.trim()))
    },
    'control-character title': ({ app, catalog }) => {
      addBook(catalog, 43, '\u0000\u0007​', { authors: ['Wren Hale'] })
      status(app, 1, 43, READING)
      return result => assert.ok(result.books.every(book => !/[\u0000-\u001f]/.test(book.title)))
    },
  }
  const base = fixture()
  const baseline = calibreHistory(base.app, base.catalog, 'Reader')
  for (const [name, setup] of Object.entries(cases)) {
    await t.test(name, () => {
      const db = fixture()
      const verify = setup(db)
      const result = calibreHistory(db.app, db.catalog, 'Reader')
      assert.ok(total(result.skipped) > total(baseline.skipped), 'omission is counted')
      for (const value of Object.values(result.skipped)) assert.ok(Number.isSafeInteger(value) && value >= 0)
      for (const book of baseline.books) assert.deepEqual(byTitle(result, book.title), book)
      verify(result)
    })
  }
})

test('rejects an account with no usable books with 400', () => {
  const app = appDb()
  const catalog = catalogDb()
  addUser(app, 1, 'Reader')
  addBook(catalog, 1, '   ')
  addBook(catalog, 2, '\u0000')
  status(app, 1, 1, READ)
  status(app, 1, 2, READING)
  status(app, 1, 3, READ)
  expectStatus(() => calibreHistory(app, catalog, 'Reader'), 400)
})

function shelfFixture(count, perBook) {
  const app = appDb()
  const catalog = catalogDb()
  addUser(app, 1, 'Reader')
  addBook(catalog, 1, 'Crowded', { authors: ['Ada Marsh'] })
  status(app, 1, 1, READ)
  for (let id = 1; id <= count; id++) {
    shelf(app, id, 1, `Shelf ${id}`)
    if (id <= perBook) shelve(app, id, 1)
    else {
      addBook(catalog, 1000 + id, `Single ${id}`, { authors: ['Iris Vale'] })
      shelve(app, id, 1000 + id)
    }
  }
  return { app, catalog }
}

test('accepts exactly 100 shelves per book and 200 shelves in total', () => {
  const { app, catalog } = shelfFixture(200, 100)
  const result = calibreHistory(app, catalog, 'Reader')
  assert.equal(byTitle(result, 'Crowded').collections.length, 100)
  assert.equal(new Set(result.books.flatMap(book => book.collections ?? []).map(entry => entry.id)).size, 200)
})

test('refuses more than 100 shelves on one book with 413', () => {
  const { app, catalog } = shelfFixture(101, 101)
  expectStatus(() => calibreHistory(app, catalog, 'Reader'), 413)
})

test('refuses more than 200 shelves in total with 413', () => {
  const { app, catalog } = shelfFixture(201, 1)
  expectStatus(() => calibreHistory(app, catalog, 'Reader'), 413)
})

test('refuses more than 100,000 books with 413', () => {
  const app = appDb()
  const catalog = catalogDb()
  addUser(app, 1, 'Reader')
  const book = catalog.prepare('INSERT INTO books (id, title, path) VALUES (?, ?, \'\')')
  const read = app.prepare('INSERT INTO book_read_link (book_id, user_id, read_status) VALUES (?, 1, 1)')
  catalog.exec('BEGIN')
  app.exec('BEGIN')
  for (let id = 1; id <= 100001; id++) {
    book.run(id, `Book ${id}`)
    read.run(id)
  }
  catalog.exec('COMMIT')
  app.exec('COMMIT')
  expectStatus(() => calibreHistory(app, catalog, 'Reader'), 413)
})

test('refuses more than 200,000 shelf memberships with 413', () => {
  const app = appDb()
  const catalog = catalogDb()
  addUser(app, 1, 'Reader')
  const book = catalog.prepare('INSERT INTO books (id, title, path) VALUES (?, ?, \'\')')
  const link = app.prepare('INSERT INTO book_shelf_link (book_id, "order", shelf) VALUES (?, 1, ?)')
  catalog.exec('BEGIN')
  app.exec('BEGIN')
  for (let id = 1; id <= 2001; id++) book.run(id, `Book ${id}`)
  for (let id = 1; id <= 100; id++) {
    shelf(app, id, 1, `Shelf ${id}`)
    for (let bookId = 1; bookId <= 2001; bookId++) link.run(bookId, id)
  }
  catalog.exec('COMMIT')
  app.exec('COMMIT')
  expectStatus(() => calibreHistory(app, catalog, 'Reader'), 413)
})

const bookmarkTable = app => app.exec(`CREATE TABLE kobo_bookmark (id INTEGER PRIMARY KEY, kobo_reading_state_id INTEGER,
  last_modified DATETIME, progress_percent FLOAT, location_value TEXT)`)

const readingState = (app, id, userId, bookId) => run(app, `INSERT INTO kobo_reading_state
  (id, user_id, book_id, last_modified, priority_timestamp) VALUES (?, ?, ?, '2024-05-06 07:08:09', '2024-05-06 07:08:09')`,
id, userId, bookId)

const bookmark = (app, stateId, modified, progress, location = 'private location') => run(app,
  'INSERT INTO kobo_bookmark (kobo_reading_state_id, last_modified, progress_percent, location_value) VALUES (?, ?, ?, ?)',
  stateId, modified, progress, location)

function positionFixture({ formats = ['EPUB'], value = READING, modified = '2024-06-01 12:34:56', progress = 42.5 } = {}) {
  const db = fixture()
  bookmarkTable(db.app)
  addBook(db.catalog, 50, 'Open Water', { authors: ['Ada Marsh'], formats })
  if (value !== null) status(db.app, 1, 50, value)
  readingState(db.app, 100, 1, 50)
  bookmark(db.app, 100, modified, progress)
  return db
}

const position = (db, name = 'Reader') => byTitle(calibreHistory(db.app, db.catalog, name), 'Open Water')?.ebookPosition

test('transfers one reading EPUB bookmark as an ebook position', () => {
  assert.deepEqual(position(positionFixture()),
    { percentage: 42.5, format: 'epub', bytes: 1024, capturedAt: '2024-06-01T12:34:56.000Z' })
  assert.deepEqual(position(positionFixture({ modified: '2024-06-01 12:34:56.789000', progress: 0.5 })),
    { percentage: 0.5, format: 'epub', bytes: 1024, capturedAt: '2024-06-01T12:34:56.789Z' })
  assert.equal(position(positionFixture({ progress: 99.9 })).percentage, 99.9)
})

test('treats kobo_bookmark as optional', () => {
  const { app, catalog } = fixture()
  addBook(catalog, 50, 'Open Water', { authors: ['Ada Marsh'] })
  status(app, 1, 50, READING)
  readingState(app, 100, 1, 50)
  const book = byTitle(calibreHistory(app, catalog, 'Reader'), 'Open Water')
  assert.deepEqual(book.readStatus, { status: 'reading' })
  assert.equal(book.ebookPosition, undefined)
})

test('transfers positions only for books in reading status', () => {
  for (const value of [READ, UNREAD, null]) {
    const db = positionFixture({ value })
    assert.equal(position(db), undefined, `status ${value}`)
  }
  const db = positionFixture()
  status(db.app, 1, 50, READ)
  assert.equal(position(db), undefined, 'conflicting statuses')
})

test('transfers positions only for a single EPUB file', () => {
  for (const formats of [['EPUB', 'PDF'], ['PDF'], ['CBZ'], ['EPUB', 'MOBI'], []]) {
    const db = positionFixture({ formats })
    const book = byTitle(calibreHistory(db.app, db.catalog, 'Reader'), 'Open Water')
    assert.deepEqual(book.readStatus, { status: 'reading' }, formats.join())
    assert.equal(book.ebookPosition, undefined, formats.join())
  }
})

test('requires exactly one bookmark on exactly one reading state', () => {
  const twoMarks = positionFixture()
  bookmark(twoMarks.app, 100, '2024-06-02 00:00:00', 60)
  assert.equal(position(twoMarks), undefined)

  const twoStates = positionFixture()
  readingState(twoStates.app, 101, 1, 50)
  bookmark(twoStates.app, 101, '2024-06-02 00:00:00', 60)
  assert.equal(position(twoStates), undefined)

  const orphan = fixture()
  bookmarkTable(orphan.app)
  addBook(orphan.catalog, 50, 'Open Water', { authors: ['Ada Marsh'] })
  status(orphan.app, 1, 50, READING)
  bookmark(orphan.app, 999, '2024-06-01 12:34:56', 42.5)
  bookmark(orphan.app, null, '2024-06-01 12:34:56', 42.5)
  assert.equal(position(orphan), undefined)
})

test('omits invalid progress, date and byte counts without losing the status', () => {
  for (const options of [{ progress: 0 }, { progress: 100 }, { progress: -1 }, { progress: 'invalid' },
    { modified: '2024-02-30 12:00:00' }, { modified: '2024-06-01 12:34:56+02:00' }, { modified: null }]) {
    const { app, catalog } = positionFixture(options)
    const book = byTitle(calibreHistory(app, catalog, 'Reader'), 'Open Water')
    assert.equal(book.ebookPosition, undefined)
    assert.equal(book.readStatus.status, 'reading')
  }
  const db = positionFixture()
  db.catalog.exec('UPDATE data SET uncompressed_size = 0')
  assert.equal(position(db), undefined)
  db.catalog.exec('ALTER TABLE data DROP COLUMN uncompressed_size')
  assert.equal(position(db), undefined)
})

test('an ambiguous account link cannot attach another reader’s bookmark', () => {
  const db = positionFixture()
  db.app.exec(`
    CREATE TABLE ambiguous AS SELECT * FROM kobo_reading_state;
    DROP TABLE kobo_reading_state;
    ALTER TABLE ambiguous RENAME TO kobo_reading_state;
    INSERT INTO kobo_reading_state(id, user_id, book_id) VALUES (100, 2, 50);
  `)
  assert.equal(position(db), undefined)
})
