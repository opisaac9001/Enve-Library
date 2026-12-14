import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fixture, managedEdition, epub, password } from './standalone-fixture.mjs'

function backups(t) {
  const root = mkdtempSync(join(tmpdir(), 'enve-calibre-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = new DatabaseSync(join(root, 'app.db'))
  app.exec(`
    CREATE TABLE user(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, email TEXT, password TEXT);
    INSERT INTO user VALUES(1,'Avery','private@example.invalid','never-export'),(2,'Alex','other@example.invalid','hidden');
    CREATE TABLE shelf(id INTEGER PRIMARY KEY, name TEXT, user_id INTEGER, is_public INTEGER, kobo_sync INTEGER);
    INSERT INTO shelf VALUES(8,'Coastal reads',1,0,0),(9,'Foreign',2,0,0),(10,'Public test list',1,1,0);
    CREATE TABLE book_shelf_link(id INTEGER PRIMARY KEY, book_id INTEGER, shelf INTEGER, "order" INTEGER);
    INSERT INTO book_shelf_link VALUES(1,7,8,0),(2,7,9,0),(3,7,10,0);
    CREATE TABLE book_read_link(id INTEGER PRIMARY KEY, book_id INTEGER, user_id INTEGER, read_status INTEGER, last_modified TEXT);
    INSERT INTO book_read_link VALUES(1,7,1,1,'2026-10-01 12:00:00'),(2,7,2,2,'2026-11-01 17:00:00');
  `)
  app.close()
  const db = new DatabaseSync(join(root, 'metadata.db'))
  db.exec(`
    CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT, path TEXT);
    INSERT INTO books VALUES(7,'Coastal Almanac','never-export');
    CREATE TABLE authors(id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO authors VALUES(6,'Avery Lane');
    CREATE TABLE books_authors_link(id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
    INSERT INTO books_authors_link VALUES(1,7,6);
    CREATE TABLE identifiers(id INTEGER PRIMARY KEY, book INTEGER, type TEXT, val TEXT);
    CREATE TABLE data(id INTEGER PRIMARY KEY, book INTEGER, format TEXT COLLATE NOCASE);
    INSERT INTO data VALUES(1,7,'EPUB');
  `)
  db.close()
  const files = ['app.db', 'metadata.db'].map(name => join(root, name))
  const out = join(root, 'export')
  const run = (user = 'Avery') => spawnSync(process.execPath, ['tools/calibre-history.mjs', ...files, user, out], { encoding: 'utf8' })
  return { files, run, out }
}

test('offline conversion imports one reader’s history and private shelves with undo', async t => {
  const { files, run, out } = backups(t)
  const before = files.map(path => readFileSync(path))
  assert.equal(run('avery').status, 1)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(run().status, 1)
  assert.deepEqual(files.map(path => readFileSync(path)), before)
  assert.equal(statSync(out).mode & 0o077, 0)
  const path = join(out, 'calibre-history-001.json')
  assert.equal(statSync(path).mode & 0o077, 0)
  const text = readFileSync(path, 'utf8')
  assert.doesNotMatch(text + result.stdout + result.stderr, /Foreign|Public test list|example.invalid|never-export|Alex|password|2026-10-01/)
  const document = JSON.parse(text)
  assert.equal(document.books.length, 1)
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const token = await f.login('admin')
  const bookId = await managedEdition(f.url(), token, 'Coastal.epub', epub)
  await f.api('enve/admin/accounts', { token, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1] } })
  const reader = await f.login('reader')
  const post = (action, body) => f.api('enve/catalog-import/' + action, { token: reader, method: 'POST', body })
  const preview = await post('preview', { libraryId: 1, document })
  assert.equal(preview.items[0].incomingStatus, 'read')
  assert.equal(preview.items[0].candidates[0].id, bookId)
  assert.deepEqual(preview.collectionSources.map(s => s.name), ['Coastal reads'])
  const request = { plan: preview.plan, choices: [{ row: 0, bookId }],
    collectionMappings: [{ sourceId: preview.collectionSources[0].id, createName: 'Coastal reads' }] }
  const imported = await post('apply', request)
  assert.equal(imported.counts.statuses, 1)
  assert.equal(imported.counts.finishes, 0)
  assert.equal(imported.counts.collectionMemberships, 1)
  assert.deepEqual(await post('apply', request), imported)
  const status = async user => (await f.query(user)).items[0].readStatus?.status
  assert.equal(await status(reader), 'read')
  assert.notEqual(await status(token), 'read')
  assert.deepEqual(await f.api('collections', { token }), [])
  await post(imported.run + '/undo', {})
  assert.notEqual(await status(reader), 'read')
  assert.deepEqual(await f.api('collections', { token: reader }), [])
})

test('offline conversion requires snapshots and splits by collection memberships', t => {
  const { files, run, out } = backups(t)
  const db = new DatabaseSync(files[0])
  db.exec(`INSERT INTO shelf VALUES(11,'Second shelf',1,0,0);
    WITH RECURSIVE seq(n) AS (SELECT 8 UNION ALL SELECT n+1 FROM seq WHERE n<2508)
    INSERT INTO book_shelf_link(book_id,shelf) SELECT n,s.id FROM seq CROSS JOIN shelf s WHERE s.id IN (8,11)`)
  db.close()
  const catalog = new DatabaseSync(files[1])
  catalog.exec(`WITH RECURSIVE seq(n) AS (SELECT 8 UNION ALL SELECT n+1 FROM seq WHERE n<2508)
    INSERT INTO books(id,title) SELECT n,'Ocean '||n FROM seq;
    INSERT INTO books_authors_link(book,author) SELECT id,6 FROM books WHERE id>7;
    INSERT INTO data(book,format) SELECT id,'EPUB' FROM books WHERE id>7`)
  catalog.close()
  writeFileSync(files[0] + '-wal', 'pending')
  assert.equal(run().status, 1)
  rmSync(files[0] + '-wal')
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const parts = readdirSync(out).map(name => JSON.parse(readFileSync(join(out, name))))
  assert.equal(parts.length, 2)
  assert.equal(new Set(parts.flatMap(doc => doc.books.map(book => book.title))).size, 2502)
  assert.ok(parts.every(doc => doc.books.flatMap(book => book.collections).length <= 5000))
})

test('offline Calibre percentages require matching bytes, stay private and undo cleanly', async t => {
  const { files, run, out } = backups(t)
  const app = new DatabaseSync(files[0])
  app.exec(`
    UPDATE book_read_link SET read_status=2 WHERE user_id=1;
    CREATE TABLE kobo_reading_state(id INTEGER PRIMARY KEY, user_id INTEGER, book_id INTEGER);
    CREATE TABLE kobo_bookmark(id INTEGER PRIMARY KEY, kobo_reading_state_id INTEGER, progress_percent FLOAT,
      last_modified DATETIME, location_value TEXT);
    INSERT INTO kobo_reading_state VALUES(1,1,7),(2,2,7);
    INSERT INTO kobo_bookmark VALUES(1,1,37.5,'2026-01-05 18:10:00.123456','private-anchor'),
      (2,2,86,'2026-01-06 18:10:00','foreign-anchor');
  `)
  app.close()
  const catalog = new DatabaseSync(files[1])
  catalog.exec('ALTER TABLE data ADD COLUMN uncompressed_size INTEGER DEFAULT ' + epub.length)
  catalog.close()
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const raw = readFileSync(join(out, 'calibre-history-001.json'), 'utf8')
  assert.doesNotMatch(raw, /anchor|2026-01-06/)
  const document = JSON.parse(raw)
  const f = await fixture(t)
  await f.start({ username: 'admin', password })
  const admin = await f.login('admin')
  const bookId = await managedEdition(f.url(), admin, 'Coastal.epub', epub)
  await f.api('enve/admin/accounts', { token: admin, method: 'POST', status: 201,
    body: { username: 'reader', password, email: 'reader@example.invalid', libraryIds: [1], permissions: { canDownload: true } } })
  const token = await f.login('reader')
  const post = (action, body) => f.api('enve/catalog-import/' + action, { token, method: 'POST', body })
  const progress = async token => (await f.api('reading-progress?bookId=' + bookId, { token })).items[0].text
  async function apply() {
    const preview = await post('preview', { libraryId: 1, document })
    assert.equal(preview.items[0].ebookPercentage, 37.5)
    return post('apply', { plan: preview.plan, choices: [{ row: 0, bookId }] })
  }
  const saved = await apply()
  assert.equal(saved.counts.textPositions, 1)
  const text = await progress(token)
  assert.equal(text.percentage, 37.5)
  assert.equal(text.locator, undefined)
  assert.equal(new Date(text.updatedAt).toISOString(), '2026-01-05T18:10:00.123Z')
  assert.deepEqual(await progress(admin), {})
  await post(saved.run + '/undo', {})
  assert.deepEqual(await progress(token), {})
  document.books[0].ebookPosition.bytes++
  assert.equal((await apply()).counts.rejectedPositions, 1)
  assert.deepEqual(await progress(token), {})
})
