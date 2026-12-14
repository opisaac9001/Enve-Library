import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { epub, fixture, managedEdition, password } from './standalone-fixture.mjs'

const secrets = /never-export|personal-only|secret highlight|c0ffee00|Lane, Avery|2020-02-02|2021-03-03|goodreads|private\.invalid/
const readingKeys = ['readStatus', 'rating', 'collections', 'sessions', 'finishedDates', 'marks', 'positions', 'positionProof', 'audiobookPosition']

function calibre(t) {
  const root = mkdtempSync(join(tmpdir(), 'enve-calibre-catalog-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'metadata.db')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE books(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT 'Unknown', sort TEXT,
      timestamp TIMESTAMP, pubdate TIMESTAMP, series_index REAL NOT NULL DEFAULT 1.0, author_sort TEXT, isbn TEXT DEFAULT '',
      lccn TEXT DEFAULT '', path TEXT NOT NULL DEFAULT '', flags INTEGER NOT NULL DEFAULT 1, uuid TEXT, has_cover BOOL DEFAULT 0,
      last_modified TIMESTAMP NOT NULL DEFAULT '2000-01-01 00:00:00+00:00');
    CREATE TABLE authors(id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_authors_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, author INTEGER NOT NULL, UNIQUE(book, author));
    CREATE TABLE data(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL COLLATE NOCASE,
      uncompressed_size INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(book, format));
    CREATE TABLE identifiers(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'isbn' COLLATE NOCASE,
      val TEXT NOT NULL COLLATE NOCASE, UNIQUE(book, type));
    CREATE TABLE series(id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_series_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, series INTEGER NOT NULL, UNIQUE(book));
    CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_tags_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, tag INTEGER NOT NULL, UNIQUE(book, tag));
    CREATE TABLE publishers(id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_publishers_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, publisher INTEGER NOT NULL, UNIQUE(book));
    CREATE TABLE comments(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, text TEXT NOT NULL COLLATE NOCASE, UNIQUE(book));
    CREATE TABLE languages(id INTEGER PRIMARY KEY, lang_code TEXT NOT NULL COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(lang_code));
    CREATE TABLE books_languages_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, lang_code INTEGER NOT NULL,
      item_order INTEGER NOT NULL DEFAULT 0, UNIQUE(book, lang_code));
    CREATE TABLE books_pages_link(book INTEGER PRIMARY KEY, pages INTEGER NOT NULL, needs_scan INTEGER NOT NULL);
    INSERT INTO books_pages_link VALUES(7, 278, 0), (8, 321, 1);
    CREATE TABLE ratings(id INTEGER PRIMARY KEY, rating INTEGER, link TEXT NOT NULL DEFAULT '', UNIQUE(rating));
    CREATE TABLE books_ratings_link(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, rating INTEGER NOT NULL, UNIQUE(book, rating));
    CREATE TABLE custom_columns(id INTEGER PRIMARY KEY, label TEXT NOT NULL, name TEXT NOT NULL, datatype TEXT NOT NULL);
    CREATE TABLE custom_column_1(id INTEGER PRIMARY KEY, book INTEGER, value TEXT);
    CREATE TABLE annotations(id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL, user_type TEXT NOT NULL,
      user TEXT NOT NULL, timestamp REAL NOT NULL, annot_id TEXT NOT NULL, annot_type TEXT NOT NULL, annot_data TEXT NOT NULL, searchable_text TEXT NOT NULL DEFAULT '');

    INSERT INTO books(id, title, sort, timestamp, pubdate, series_index, author_sort, path, uuid, has_cover, last_modified) VALUES
      (7, 'Coastal Almanac', 'Coastal Almanac', '2020-02-02 02:02:02+00:00', '2019-06-04 00:00:00+00:00', 1.5,
        'Lane, Avery', 'never-export/Coastal Almanac (7)', 'c0ffee00-0000-4000-8000-000000000007', 1, '2021-03-03 03:03:03+00:00'),
      (8, 'Tide Tables', 'Tide Tables', '2020-02-02 02:02:02+00:00', '0101-01-01 00:00:00+00:00', 2.5,
        'Hale, Rowan & Lane, Avery', 'never-export/Tide Tables (8)', 'c0ffee00-0000-4000-8000-000000000008', 0, '2021-03-03 03:03:03+00:00'),
      (9, 'Lantern Notes', 'Lantern Notes', '2020-02-02 02:02:02+00:00', '0101-01-01 00:00:00+00:00', 1.0,
        'Unknown', 'never-export/Lantern Notes (9)', 'c0ffee00-0000-4000-8000-000000000009', 0, '2021-03-03 03:03:03+00:00'),
      (10, '   ', '', '2020-02-02 02:02:02+00:00', '0101-01-01 00:00:00+00:00', 1.0,
        'Unknown', 'never-export/blank (10)', 'c0ffee00-0000-4000-8000-000000000010', 0, '2021-03-03 03:03:03+00:00');

    INSERT INTO authors VALUES(6, 'Avery Lane', 'Lane, Avery', 'https://never-export.private.invalid'),
      (9, 'Rowan Hale', 'Hale, Rowan', ''), (11, 'Unknown', 'Unknown', '');
    INSERT INTO books_authors_link VALUES(1, 7, 6), (2, 8, 9), (3, 8, 6), (4, 9, 11), (5, 10, 11);

    INSERT INTO data VALUES(1, 7, 'EPUB', 1000, 'never-export-file'), (2, 7, 'AZW3', 1000, 'never-export-file'),
      (3, 7, 'PDF', 1000, 'never-export-file'), (4, 8, 'epub', 1000, 'never-export-file');

    INSERT INTO identifiers VALUES(1, 7, 'isbn', '978-0-306-40615-7'), (2, 7, 'google', 'abc_DEF-12'),
      (3, 7, 'amazon', 'b00abcdefg'), (4, 7, 'openlibrary', 'OL123M'), (5, 7, 'goodreads', '424242'),
      (6, 8, 'isbn', 'not-an-isbn');

    INSERT INTO series VALUES(3, 'Harbor Guides', 'Harbor Guides', '');
    INSERT INTO books_series_link VALUES(1, 7, 3), (2, 8, 3);

    INSERT INTO tags VALUES(1, 'Travel', ''), (2, 'Maps', ''), (3, 'Tides', '');
    INSERT INTO books_tags_link VALUES(1, 7, 1), (2, 7, 2), (3, 8, 3);

    INSERT INTO publishers VALUES(4, 'Harbor House', 'Harbor House', '');
    INSERT INTO books_publishers_link VALUES(1, 7, 4);

    INSERT INTO comments VALUES(1, 7, '<div><p>Tide tables &amp; <b>harbor</b> notes.</p><script>alert(1)</script></div>');

    INSERT INTO languages VALUES(1, 'fra', ''), (2, 'eng', '');
    INSERT INTO books_languages_link VALUES(1, 7, 1, 1), (2, 7, 2, 0);

    INSERT INTO ratings VALUES(1, 10, '');
    INSERT INTO books_ratings_link VALUES(1, 7, 1);
    INSERT INTO custom_columns VALUES(1, 'read', 'Read', 'text');
    INSERT INTO custom_column_1 VALUES(1, 7, 'personal-only');
    INSERT INTO annotations VALUES(1, 7, 'EPUB', 'local', 'viewer', 1.0, 'a1', 'highlight',
      '{"highlighted_text":"secret highlight"}', 'secret highlight');
  `)
  db.close()
  const out = join(root, 'export')
  const run = (source = path, directory = out, ...extra) =>
    spawnSync(process.execPath, ['tools/calibre-catalog.mjs', source, directory, ...extra], { encoding: 'utf8' })
  return { root, path, out, run }
}

function parts(directory) {
  return readdirSync(directory).sort().map(name => ({ name, path: join(directory, name),
    document: JSON.parse(readFileSync(join(directory, name), 'utf8')) }))
}

test('offline Calibre catalog conversion writes private shared metadata without reading data', t => {
  const { root, path, out, run } = calibre(t)
  const before = readFileSync(path)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path), before)
  assert.ok(!existsSync(path + '-wal') && !existsSync(path + '-journal'))
  assert.equal(statSync(out).mode & 0o077, 0)

  const [file, ...rest] = parts(out)
  assert.deepEqual(rest, [])
  assert.equal(file.name, 'calibre-catalog-001.json')
  assert.equal(statSync(file.path).mode & 0o077, 0)
  const text = readFileSync(file.path, 'utf8')
  assert.doesNotMatch(text + result.stdout + result.stderr, secrets)
  const { schema, source, part, books, ...extra } = file.document
  assert.deepEqual([schema, source, part, extra], ['enve-catalog-v1', 'calibre', 1, {}])
  assert.deepEqual(books.map(book => book.title), ['Coastal Almanac', 'Tide Tables', 'Lantern Notes'])
  for (const book of books) for (const key of readingKeys) assert.ok(!Object.hasOwn(book, key), key)

  const [coastal, tide, lantern] = books
  assert.deepEqual(coastal.authors, ['Avery Lane'])
  assert.deepEqual(coastal.formats, ['epub', 'pdf'])
  assert.equal(coastal.isbn13, '9780306406157')
  assert.deepEqual(coastal.externalIds, { googleId: 'abc_DEF-12', asin: 'B00ABCDEFG', openlibraryId: 'OL123M' })
  assert.equal(coastal.series, 'Harbor Guides')
  assert.equal(coastal.seriesIndex, 1.5)
  assert.deepEqual(coastal.tags.toSorted(), ['Maps', 'Travel'])
  assert.equal(coastal.publisher, 'Harbor House')
  assert.equal(coastal.description, 'Tide tables & harbor notes.')
  assert.equal(coastal.language, 'eng')
  assert.equal(coastal.publishedDate, '2019-06-04')
  assert.equal(coastal.publishedYear, 2019)
  assert.equal(coastal.pageCount, 278)
  assert.ok(!Object.hasOwn(tide, 'pageCount'))

  assert.deepEqual(tide.authors, ['Rowan Hale', 'Avery Lane'])
  assert.deepEqual(tide.formats, ['epub'])
  assert.equal(tide.series, 'Harbor Guides')
  assert.equal(tide.seriesIndex, 2.5)
  assert.deepEqual(tide.tags, ['Tides'])
  assert.ok(!Object.hasOwn(tide, 'isbn13') && !Object.hasOwn(tide, 'publishedDate') && !Object.hasOwn(tide, 'publishedYear'))

  assert.deepEqual(lantern.authors, [])
  assert.deepEqual(lantern.formats, [])
  for (const key of ['series', 'seriesIndex', 'publisher', 'description', 'language', 'isbn13'])
    assert.ok(!Object.hasOwn(lantern, key), key)
  assert.ok(!lantern.tags?.length)

  const app = new DatabaseSync(join(root, 'app.db'))
  app.exec(`
    CREATE TABLE user(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, email TEXT, password TEXT);
    INSERT INTO user VALUES(1, 'Avery', 'avery@example.invalid', 'hidden');
    CREATE TABLE shelf(id INTEGER PRIMARY KEY, name TEXT, user_id INTEGER, is_public INTEGER, kobo_sync INTEGER);
    CREATE TABLE book_shelf_link(id INTEGER PRIMARY KEY, book_id INTEGER, shelf INTEGER, "order" INTEGER);
    CREATE TABLE book_read_link(id INTEGER PRIMARY KEY, book_id INTEGER, user_id INTEGER, read_status INTEGER, last_modified TEXT);
    INSERT INTO book_read_link(book_id, user_id, read_status) VALUES(7, 1, 1), (8, 1, 1), (9, 1, 1);
  `)
  app.close()
  const historyOut = join(root, 'history')
  const history = spawnSync(process.execPath, ['tools/calibre-history.mjs', join(root, 'app.db'), path, 'Avery', historyOut], { encoding: 'utf8' })
  assert.equal(history.status, 0, history.stderr)
  const shared = book => ({ title: book.title, authors: book.authors, formats: book.formats,
    isbn13: book.isbn13, externalIds: book.externalIds })
  assert.deepEqual(books.map(shared), parts(historyOut)[0].document.books.map(shared))
})

test('offline Calibre catalog conversion rejects invalid or live databases and never overwrites', t => {
  const { root, path, out, run } = calibre(t)
  assert.equal(spawnSync(process.execPath, ['tools/calibre-catalog.mjs', path], { encoding: 'utf8' }).status, 2)
  assert.equal(run(path, out, 'extra').status, 2)

  const failed = source => {
    const result = run(source)
    assert.equal(result.status, 1, result.stdout)
    assert.doesNotMatch(result.stdout + result.stderr, secrets)
    assert.ok(!existsSync(out), 'output directory created after a failure')
  }
  failed(join(root, 'missing.db'))
  failed(root)
  const garbage = join(root, 'garbage.db')
  writeFileSync(garbage, 'not a SQLite database, never-export')
  failed(garbage)
  const other = join(root, 'other.db')
  const app = new DatabaseSync(other)
  app.exec('CREATE TABLE user(id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT)')
  app.close()
  failed(other)
  for (const suffix of ['-wal', '-journal']) {
    writeFileSync(path + suffix, 'pending')
    failed(path)
    rmSync(path + suffix)
  }

  const taken = join(root, 'taken')
  mkdirSync(taken)
  assert.equal(run(path, taken).status, 1)
  assert.deepEqual(readdirSync(taken), [])

  assert.equal(run().status, 0)
  const written = parts(out).map(({ path: file }) => [file, readFileSync(file)])
  const again = run()
  assert.equal(again.status, 1)
  assert.doesNotMatch(again.stdout + again.stderr, secrets)
  assert.deepEqual(parts(out).map(({ path: file }) => [file, readFileSync(file)]), written)
})

test('offline Calibre catalog conversion splits large catalogs into bounded parts', t => {
  const { path, out, run } = calibre(t)
  const db = new DatabaseSync(path)
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 11 UNION ALL SELECT n + 1 FROM seq WHERE n < 5010)
    INSERT INTO books(id, title, path) SELECT n, 'Ocean ' || n, 'never-export/' || n FROM seq;
    INSERT INTO books_authors_link(book, author) SELECT id, 6 FROM books WHERE id > 10;
    INSERT INTO data(book, format, uncompressed_size, name) SELECT id, 'EPUB', 1, 'never-export' FROM books WHERE id > 10`)
  db.close()
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const files = parts(out)
  assert.deepEqual(files.map(file => file.name), ['calibre-catalog-001.json', 'calibre-catalog-002.json'])
  assert.deepEqual(files.map(file => [file.document.source, file.document.part]), [['calibre', 1], ['calibre', 2]])
  assert.ok(files.every(file => file.document.books.length <= 5000 && (statSync(file.path).mode & 0o077) === 0))
  const titles = files.flatMap(file => file.document.books.map(book => book.title))
  assert.equal(titles.length, 5003)
  assert.equal(new Set(titles).size, 5003)
})

test('converted Calibre catalogs use opt-in metadata review, apply and undo', async t => {
  const { out, run } = calibre(t)
  assert.equal(run().status, 0)
  const [{ document }] = parts(out)

  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  assert.ok((await f.api('enve')).features.includes('calibre-catalog-v1'))
  const token = await f.login('admin')
  const bookId = await managedEdition(f.url(), token, 'Coastal.epub', epub)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1], permissions: { canDownload: true } } })
  const reader = await f.login('reader')
  const book = () => f.api('books/' + bookId, { token })
  const post = (action, body, status = 200, user = token) =>
    f.api('enve/metadata-import/' + action, { token: user, method: 'POST', body, status })
  const original = await book()

  await post('match', { libraryId: 1, document }, 403, reader)
  await post('match', { libraryId: 999, document }, 404)
  await post('match', { libraryId: 1, document: { ...document, schema: undefined } }, 400)
  const matched = await post('match', { libraryId: 1, document })
  assert.deepEqual(matched.items.map(item => item.row), [0, 1, 2])
  const coastal = matched.items[0]
  assert.equal(coastal.target?.id ?? coastal.candidates?.[0]?.id, bookId)
  assert.ok(matched.items.slice(1).every(item => item.status !== 'matched' && !item.candidates?.some(c => c.id === bookId)))
  assert.ok(matched.fields.length && matched.fields.every(field => field.optIn), 'every Calibre field is opt-in')
  const keys = matched.fields.map(field => field.key)
  for (const key of ['title', 'authors', 'tags', 'publisher', 'description', 'seriesName', 'seriesNumber', 'language', 'publishedDate', 'isbn13'])
    assert.ok(keys.includes(key), key)
  for (const key of ['genres', 'moods', 'cover', 'audiobookCover', 'catalogLabels']) assert.ok(!keys.includes(key), key)
  assert.doesNotMatch(JSON.stringify(matched), secrets)

  const wanted = ['tags', 'publisher', 'pageCount', 'description', 'seriesName', 'seriesNumber', 'publishedDate', 'isbn13']
  const request = { plan: matched.plan, choices: [{ row: 0, bookId }], fields: wanted, mode: 'replace' }
  await post('review', request, 403, reader)
  const review = await post('review', request)
  const changes = Object.fromEntries(review.items[0].fields.map(field => [field.key, field]))
  assert.deepEqual(Object.keys(changes).toSorted(), wanted.toSorted())
  assert.ok(Object.values(changes).every(field => field.status === 'change'))
  assert.equal(changes.seriesNumber.after, 1.5)
  assert.equal(changes.publishedDate.after, '2019-06-04')
  assert.equal(changes.isbn13.after, '9780306406157')

  const applied = await post('apply', { review: review.review, allowReplace: true })
  assert.equal(applied.items[0].status, 'updated')
  assert.equal(applied.pending, false)
  assert.equal(applied.canUndo, true)
  const updated = await book()
  assert.deepEqual([updated.title, updated.authors, updated.language], [original.title, original.authors, original.language])
  assert.deepEqual([updated.publisher, updated.seriesName, updated.seriesIndex, updated.description],
    ['Harbor House', 'Harbor Guides', 1.5, 'Tide tables & harbor notes.'])
  assert.equal(updated.pageCount, 278)
  assert.deepEqual(updated.tags.toSorted(), ['Maps', 'Travel'])
  assert.ok(updated.rating == null)
  assert.ok((await f.query(token)).items.every(item => item.readStatus?.status !== 'read'))
  const repeat = await post('review', { ...request, plan: (await post('match', { libraryId: 1, document })).plan, mode: 'fill' })
  assert.ok(repeat.items[0].fields.every(field => field.status !== 'change'))

  await post(applied.run + '/undo-preview', {}, 403, reader)
  const preview = await post(applied.run + '/undo-preview', {})
  assert.equal(preview.unavailable, 0)
  assert.equal(preview.items[0].id, bookId)
  assert.ok(preview.items[0].fields.every(field => field.status === 'restore'))
  assert.deepEqual(await post(applied.run + '/undo', { revision: preview.revision }),
    { run: applied.run, restored: wanted.length, kept: 0, unavailable: 0 })
  const restored = await book()
  for (const key of ['title', 'authors', 'tags', 'publisher', 'pageCount', 'seriesName', 'seriesIndex', 'description', 'language'])
    assert.deepEqual(restored[key] ?? null, original[key] ?? null, key)
  await post(applied.run + '/undo', { revision: preview.revision }, 404)
})
