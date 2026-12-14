import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { audiobookshelfBackups } from '../lib/audiobookshelf-backup.mjs'
import { importRows } from '../lib/catalog-import-matches.mjs'
import { archive } from './epub-fixture.mjs'

const timeline = '2024-01-12T12:00:00.000Z'
const after = '2024-01-12T12:00:45.000Z'

async function fixture(t, history, playlists = true) {
  const dir = await mkdtemp(join(tmpdir(), 'enve-audiobookshelf-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE libraries (id TEXT PRIMARY KEY, name TEXT, mediaType TEXT);
    CREATE TABLE libraryItems (id TEXT, mediaId TEXT, mediaType TEXT, libraryId TEXT);
    CREATE TABLE books (id TEXT, title TEXT, subtitle TEXT, description TEXT, publisher TEXT, publishedDate TEXT, publishedYear TEXT,
      language TEXT,isbn TEXT,asin TEXT,tags TEXT,genres TEXT,narrators TEXT,audioFiles TEXT,ebookFile TEXT);
    CREATE TABLE bookAuthors (id TEXT,bookId TEXT,authorId TEXT,createdAt TEXT);
    CREATE TABLE authors (id TEXT,name TEXT);
    CREATE TABLE bookSeries (id TEXT,bookId TEXT,seriesId TEXT,sequence TEXT,createdAt TEXT);
    CREATE TABLE series (id TEXT,name TEXT);
    CREATE TABLE collections (id TEXT,name TEXT);
    CREATE TABLE collectionBooks (collectionId TEXT,bookId TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY,username TEXT,bookmarks TEXT,pash TEXT,token TEXT);
    CREATE TABLE mediaProgresses (mediaItemId TEXT,mediaItemType TEXT,userId TEXT,isFinished INTEGER,ebookProgress REAL,currentTime REAL,
      finishedAt TEXT,updatedAt TEXT);
    INSERT INTO libraries VALUES ('library1','Coastal Reads','book'),('library2','Feed','podcast');
    INSERT INTO libraryItems VALUES ('item1','book1','book','library1'),('item2','book2','podcast','library2');
    INSERT INTO authors VALUES ('author1','Harbor Lab');
    INSERT INTO bookAuthors VALUES ('credit1','book1','author1','2024-01-01');
    INSERT INTO series VALUES ('series1','Tidal Notes');
    INSERT INTO bookSeries VALUES ('seq1','book1','series1','2.5','2024-01-01');
    INSERT INTO collections VALUES ('collection1','For later');
    INSERT INTO collectionBooks VALUES ('collection1','book1');
    INSERT INTO mediaProgresses VALUES ('book1','book','listener1',1,0,48,'2024-01-12T12:00:45.000Z','2024-01-12T12:00:45.000Z'),
      ('book1','book','listener2',0,0,10,NULL,'2024-01-12T12:00:45.000Z');
  `)
  db.prepare(`INSERT INTO books (id,title,isbn,narrators,tags,genres,audioFiles)
    VALUES ('book1','Harbor Signals','9780140328721','["Ann Tide"]','["radio"]','["Navigation"]',?)`).run(JSON.stringify([
    { index: 2, duration: 20, metadata: { ext: '.mp3', size: 3004, path: '/private/books/side2.mp3' } },
    { index: 0, duration: 3, metadata: { ext: '.mp3', size: 123 }, exclude: true },
    { index: 1, duration: 40, metadata: { ext: '.mp3', size: 1252, path: '/private/books/side1.mp3' } },
  ]))
  db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run('listener1', 'Pat Reader',
    JSON.stringify([{ libraryItemId: 'item1', title: 'Docks', time: 42, createdAt: Date.parse(timeline) },
      { libraryItemId: 'item2', title: 'Podcast mark', time: 1 }]), 'private-hash', 'private-token')
  db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run('listener2', 'Other Reader',
    JSON.stringify([{ libraryItemId: 'item1', title: 'Other private mark', time: 10 }]), 'other-hash', 'other-token')
  if (history) {
    db.exec(`CREATE TABLE playbackSessions (id TEXT,userId TEXT,mediaItemType TEXT,mediaItemId TEXT,
      timeListening INTEGER,startTime REAL,currentTime REAL,duration REAL,createdAt TEXT,updatedAt TEXT)`)
    const add = db.prepare('INSERT INTO playbackSessions VALUES (?,?,?,?,?,?,?,?,?,?)')
    add.run('session1', 'listener1', 'book', 'book1', 38, 4, 43, 60, timeline, after)
    add.run('session2', 'listener1', 'book', 'book1', 150, 0, 39, 60, timeline, after)
    add.run('session3', 'listener2', 'book', 'book1', 15, 0, 20, 60, timeline, after)
  }
  if (playlists) {
    db.exec(`
      CREATE TABLE playlists (id UUID PRIMARY KEY, name VARCHAR(255), description TEXT, createdAt DATETIME, updatedAt DATETIME,
        libraryId UUID REFERENCES libraries (id), userId UUID REFERENCES users (id) ON DELETE CASCADE);
      CREATE TABLE playlistMediaItems (id UUID PRIMARY KEY, mediaItemId UUID, mediaItemType VARCHAR(255), \`order\` INTEGER,
        createdAt DATETIME, playlistId UUID REFERENCES playlists (id) ON DELETE CASCADE);
      INSERT INTO playlists VALUES ('collection1','Commute',NULL,'${timeline}','${timeline}','library1','listener1'),
        ('playlist2','Other private list',NULL,'${timeline}','${timeline}','library1','listener2'),
        ('playlist3','Wrong library list',NULL,'${timeline}','${timeline}','library2','listener1'),
        ('playlist4','Episode list',NULL,'${timeline}','${timeline}','library1','listener1');
      INSERT INTO playlistMediaItems VALUES ('pmi1','book1','book',0,'${timeline}','collection1'),
        ('pmi2','book1','book',0,'${timeline}','playlist2'),('pmi3','book1','book',0,'${timeline}','playlist3'),
        ('pmi4','book1','podcastEpisode',0,'${timeline}','playlist4'),('pmi5','book2','book',0,'${timeline}','playlist4');
    `)
  }
  db.close()
  const sqlite = await readFile(path)
  const backup = archive([['details', '{"serverVersion":"2.39.0"}'], ['absdatabase.sqlite', sqlite]])
  const client = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  const convert = audiobookshelfBackups(dir)
  function call(data = backup, user = 'Pat Reader', libraryName = 'Coastal Reads', requester = client, headers = {}) {
    const input = Readable.from([data])
    input.headers = { 'content-type': 'application/octet-stream', 'content-length': String(data.length),
      ...(user && { 'x-enve-source-user': encodeURIComponent(user) }),
      ...(libraryName && { 'x-enve-source-library': encodeURIComponent(libraryName) }), ...headers }
    return convert(requester, input, AbortSignal.timeout(5000))
  }
  return { call, dir, backup }
}

test('converts one account and library, orders included tracks, and removes the staged backup', async t => {
  const { call, dir } = await fixture(t, true)
  const { document, source } = await call()
  assert.deepEqual(source, { libraryName: 'Coastal Reads', username: 'Pat Reader', books: 1, sessions: 1,
    bookmarks: 1, missingSessions: false, skippedSessions: 1 })
  const [book] = document.books
  assert.equal(book.seriesIndex, 2.5)
  assert.deepEqual(book.formats, ['mp3'])
  assert.deepEqual(book.narrators, ['Ann Tide'])
  assert.deepEqual(new Set(book.collections.map(list => list.name)), new Set(['For later', 'Commute']))
  assert.equal(new Set(book.collections.map(list => list.id)).size, 2)
  assert.deepEqual(book.finishedDates, [after])
  assert.equal(book.readStatus.status, 'read')
  assert.equal(book.sessions[0].format, 'audiobook')
  assert.equal(book.sessions[0].durationSeconds, 38)
  assert.equal(book.marks[0].positionMs, 42000)
  assert.equal(book.audiobookPosition.globalPositionMs, 48000)
  assert.deepEqual(book.positionProof.audio.tracks.map(track => track.bytes), [1252, 3004])
  assert.doesNotMatch(JSON.stringify(document), /private|token|pash|dataset|item1|listener2|session2|Podcast|Wrong library|Episode list/)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('permits metadata-only conversion and reports an older backup without private session history', async t => {
  const { call } = await fixture(t, false)
  const { document, source } = await call(undefined, '')
  assert.equal(source.missingSessions, false)
  assert.deepEqual([document.books[0].sessions, document.books[0].marks, document.books[0].audiobookPosition],
    [undefined, undefined, undefined])
  assert.deepEqual(document.books[0].collections, [{ id: 1, name: 'For later' }])
  assert.doesNotMatch(JSON.stringify(document), /Commute|private list|Episode list/)
  const privateData = await call()
  assert.equal(privateData.source.missingSessions, true)
  assert.equal(privateData.source.bookmarks, 1)
  const filtered = await call(undefined, 'Pat Reader', 'Coastal Reads', undefined, { 'x-enve-activity-only': '1' })
  assert.equal(filtered.source.missingSessions, true)
  assert.deepEqual(filtered.document, privateData.document)
})

test('imports collections alone from backups without playlist tables', async t => {
  const { call } = await fixture(t, true, false)
  const { document } = await call()
  assert.deepEqual(document.books[0].collections, [{ id: 1, name: 'For later' }])
})

test('keeps every selected playlist occurrence in order and compacts excluded entries', async t => {
  const { call, dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    INSERT INTO books (id,title) VALUES ('book3','Lighthouse');
    INSERT INTO libraryItems VALUES ('item3','book3','book','library1');
    INSERT INTO playlists VALUES ('rotation','Rotation',NULL,NULL,NULL,'library1','listener1');
    INSERT INTO playlistMediaItems VALUES ('pmiG','book1','book',6,NULL,'rotation'),('pmiF','book1','book',5,NULL,'rotation'),
      ('pmiE','book3','book',5,NULL,'rotation'),('pmiD','book1','podcastEpisode',4,NULL,'rotation'),
      ('pmiC','book3','book',3,NULL,'rotation'),('pmiB','book2','book',2,NULL,'rotation'),('pmiA','book1','book',1,NULL,'rotation'),
      ('pmiH','book3','book',1,NULL,'playlist2');
  `)
  db.close()
  const { document } = await call(archive([['absdatabase.sqlite', await readFile(path)]]))
  const [first, second] = document.books
  assert.deepEqual(first.collections, [{ id: 1, name: 'For later' }, { id: 2, name: 'Commute', positions: [1] },
    { id: 3, name: 'Rotation', positions: [1, 4, 5] }])
  assert.deepEqual(second.collections, [{ id: 3, name: 'Rotation', positions: [2, 3] }])

  const metadata = await call(archive([['absdatabase.sqlite', await readFile(path)]]), '')
  assert.deepEqual(metadata.document.books.map(book => book.collections), [[{ id: 1, name: 'For later' }], []])
})

test('rejects playlist occurrences beyond the per-playlist and total limits', async t => {
  const { call, dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  async function withQueues(sizes) {
    const db = new DatabaseSync(path)
    db.exec("DELETE FROM playlistMediaItems WHERE playlistId LIKE 'queue%'; DELETE FROM playlists WHERE id LIKE 'queue%'; BEGIN")
    const playlist = db.prepare("INSERT INTO playlists VALUES (?,?,NULL,NULL,NULL,'library1','listener1')")
    const item = db.prepare("INSERT INTO playlistMediaItems VALUES (?,'book1','book',?,NULL,?)")
    for (const [index, size] of sizes.entries()) {
      playlist.run('queue' + index, 'Queue ' + index)
      for (let at = 0; at < size; at++) item.run('queue' + index + '-' + at, at, 'queue' + index)
    }
    db.exec('COMMIT')
    db.close()
    return call(archive([['absdatabase.sqlite', await readFile(path)]]))
  }
  await assert.rejects(withQueues([5001]), { status: 413, message: /5,000 books each/ })
  await assert.rejects(withQueues([5000, 5000, 5000, 5000]), { status: 413, message: /20,000 books in total/ })
  const { document } = await withQueues([5000, 4999])
  const queue = document.books[0].collections.find(list => list.name === 'Queue 0')
  assert.equal(queue.positions.length, 5000)
  assert.ok(queue.positions.every((position, index) => position === index + 1))
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('rejects combined collections and playlists beyond the list limits instead of dropping memberships', async t => {
  const { call, dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  async function withLists(collections, playlists) {
    const db = new DatabaseSync(path)
    db.exec("DELETE FROM collectionBooks; DELETE FROM collections; DELETE FROM playlistMediaItems WHERE playlistId LIKE 'bulk%'; DELETE FROM playlists WHERE id LIKE 'bulk%'")
    const collection = db.prepare('INSERT INTO collections VALUES (?,?)')
    const member = db.prepare("INSERT INTO collectionBooks VALUES (?,'book1')")
    const playlist = db.prepare("INSERT INTO playlists VALUES (?,?,NULL,NULL,NULL,'library1','listener1')")
    const item = db.prepare("INSERT INTO playlistMediaItems VALUES (?,'book1','book',0,NULL,?)")
    for (let index = 0; index < collections; index++) {
      collection.run('c' + index, 'Shelf ' + index)
      member.run('c' + index)
    }
    for (let index = 0; index < playlists; index++) {
      playlist.run('bulk' + index, 'Queue ' + index)
      item.run('bulkitem' + index, 'bulk' + index)
    }
    db.close()
    return call(archive([['absdatabase.sqlite', await readFile(path)]]))
  }
  await assert.rejects(withLists(100, 100), { status: 413, message: /200 collections and playlists/ })
  await assert.rejects(withLists(60, 40), { status: 413, message: /100 lists per book/ })
  const { document } = await withLists(60, 39)
  const ids = document.books[0].collections.map(list => list.id)
  assert.equal(new Set(ids).size, 100)
  assert.equal(new Set(document.books[0].collections.map(list => list.name)).size, 100)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('selects only books with the chosen account activity before the library row limit', async t => {
  const { call, dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec('BEGIN')
  const book = db.prepare('INSERT INTO books (id,title) VALUES (?,?)')
  const item = db.prepare("INSERT INTO libraryItems VALUES (?,?,'book','library1')")
  for (let index = 0; index < 5001; index++) {
    book.run('idle' + index, 'Unrelated idle ' + index)
    item.run('idleItem' + index, 'idle' + index)
  }
  for (const id of ['ebook', 'marked', 'listened', 'otherOnly', 'untouched']) {
    book.run(id, 'Activity ' + id)
    item.run(id + 'Item', id)
  }
  db.exec(`
    INSERT INTO books (id,title) VALUES ('episode','Activity episode');
    INSERT INTO libraryItems VALUES ('episodeItem','episode','podcast','library2');
    INSERT INTO mediaProgresses VALUES ('ebook','book','listener1',0,0.25,0,NULL,'${after}'),
      ('untouched','book','listener1',0,0,0,NULL,'${after}'),('otherOnly','book','listener2',1,1,90,'${after}','${after}'),
      ('episode','book','listener1',1,1,90,'${after}','${after}'),('idle7','podcastEpisode','listener1',1,1,90,'${after}','${after}');
    INSERT INTO playbackSessions VALUES ('session4','listener1','book','listened',25,0,25,60,'${timeline}','${after}'),
      ('session5','listener1','book','untouched',0,0,0,60,'${timeline}','${after}'),
      ('session6','listener2','book','otherOnly',90,0,90,60,'${timeline}','${after}');
    INSERT INTO collectionBooks VALUES ('collection1','idle3');
    INSERT INTO playlistMediaItems VALUES ('pmi6','idle4','book',1,'${timeline}','collection1');
    COMMIT;
  `)
  db.prepare("UPDATE users SET bookmarks=? WHERE id='listener1'").run(JSON.stringify([
    { libraryItemId: 'item1', title: 'Docks', time: 42 }, { libraryItemId: 'markedItem', title: 'Pier', time: 7 },
    { libraryItemId: 'episodeItem', title: 'Episode mark', time: 3 }]))
  db.prepare("UPDATE users SET bookmarks=? WHERE id='listener2'").run(JSON.stringify([
    { libraryItemId: 'untouchedItem', title: 'Other private mark', time: 10 }]))
  db.close()
  const data = archive([['absdatabase.sqlite', await readFile(path)]])
  const activity = { 'x-enve-activity-only': '1' }

  await assert.rejects(call(data), { status: 413, message: /5,000 books/ })
  const { document, source } = await call(data, undefined, undefined, undefined, activity)
  assert.equal(source.activityOnly, true)
  assert.equal(source.books, 4)
  assert.deepEqual(document.books.map(entry => entry.title).sort(),
    ['Activity ebook', 'Activity listened', 'Activity marked', 'Harbor Signals'])
  const harbor = document.books.find(entry => entry.title === 'Harbor Signals')
  assert.deepEqual(new Set(harbor.collections.map(list => list.name)), new Set(['For later', 'Commute']))
  assert.deepEqual(harbor.collections.find(list => list.name === 'Commute').positions, [1])
  assert.doesNotMatch(JSON.stringify(document), /Unrelated|otherOnly|untouched|episode|Episode|private|listener2|token|pash/)

  const all = await call(data, undefined, '', undefined, activity)
  assert.equal(all.source.books, 4)
  await assert.rejects(call(data, '', undefined, undefined, activity), { status: 400 })
  await assert.rejects(call(data, 'Other Reader', undefined, undefined, { ...activity, 'x-enve-include-covers': '1' }), { status: 400 })
  await assert.rejects(call(data, 'Unknown', undefined, undefined, activity), { status: 404 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('splits a mixed audiobook and ebook title into editions that keep listening state on the audio edition', async t => {
  const { dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  const itemId = 'e9cffd5a-094d-4cc4-9c68-bbdf86912672'
  const db = new DatabaseSync(path)
  db.exec(`ALTER TABLE books ADD COLUMN coverPath TEXT;
    UPDATE books SET ebookFile='{"ebookFormat":"epub"}', coverPath='/metadata/items/${itemId}/cover.jpg' WHERE id='book1';
    UPDATE mediaProgresses SET ebookProgress=0.25 WHERE userId='listener1';`)
  db.prepare("UPDATE libraryItems SET id=? WHERE id='item1'").run(itemId)
  db.prepare("UPDATE users SET bookmarks=? WHERE id='listener1'").run(JSON.stringify([
    { libraryItemId: itemId, title: 'Docks', time: 42, createdAt: Date.parse(timeline) }]))
  db.close()
  const database = await readFile(path)
  const seen = []
  const covers = { async normalize(bytes, key) {
    seen.push([bytes.toString(), key])
    return Buffer.from(key).toString('base64')
  } }
  const convert = audiobookshelfBackups(dir, covers)
  const client = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  function read(includeCovers) {
    const data = archive([['absdatabase.sqlite', database], ['metadata-items/' + itemId + '/cover.jpg', 'Shared Fixture']])
    const input = Readable.from([data])
    input.headers = { 'content-type': 'application/octet-stream', 'content-length': String(data.length),
      'x-enve-source-user': encodeURIComponent('Pat Reader'), 'x-enve-source-library': encodeURIComponent('Coastal Reads'),
      ...(includeCovers && { 'x-enve-include-covers': '1' }) }
    return convert(client, input, AbortSignal.timeout(5000))
  }
  const absent = value => value === undefined || (Array.isArray(value) && value.length === 0)

  const { document, source } = await read(false)
  assert.equal(source.books, 1)
  assert.equal(source.editions, 2)
  assert.equal(document.books.length, 2)
  assert.deepEqual(document.books.map(book => book.editionKind).sort(), ['audio', 'ebook'])
  const audio = document.books.find(book => book.editionKind === 'audio')
  const ebook = document.books.find(book => book.editionKind === 'ebook')
  assert.deepEqual(audio.formats, ['mp3'])
  assert.deepEqual(ebook.formats, ['epub'])
  assert.equal(audio.title, ebook.title)

  const shelf = { id: 1, name: 'For later' }
  assert.deepEqual(ebook.collections, [shelf])
  assert.deepEqual(audio.collections.find(list => list.name === 'For later'), shelf)
  assert.deepEqual(audio.collections.find(list => list.name === 'Commute').positions, [1])

  assert.equal(audio.sessions.length, 1)
  assert.equal(audio.sessions[0].durationSeconds, 38)
  assert.equal(audio.marks[0].positionMs, 42000)
  assert.equal(audio.audiobookPosition.globalPositionMs, 48000)
  assert.deepEqual(audio.positionProof.audio.tracks.map(track => track.bytes), [1252, 3004])
  assert.ok(absent(ebook.sessions) && absent(ebook.marks))
  assert.equal(ebook.audiobookPosition, undefined)
  assert.equal(ebook.positionProof, undefined)

  assert.equal(audio.readStatus.status, 'read')
  assert.equal(ebook.readStatus.status, 'reading')
  assert.deepEqual(audio.finishedDates, [after])
  assert.ok(absent(ebook.finishedDates))

  const rows = importRows(document)
  assert.equal(rows.length, 2)
  const positions = rows.flatMap(row => row.collections.filter(list => list.positions).flatMap(list => list.positions))
  assert.deepEqual(positions, [1])
  assert.equal(rows.filter(row => row.collections.some(list => list.id === shelf.id)).length, 2)

  const covered = await read(true)
  assert.equal(covered.source.books, 1)
  assert.equal(covered.source.editions, 2)
  assert.equal(covered.source.coverCount, 2)
  assert.deepEqual(seen.sort(), [['Shared Fixture', 'audiobookCover'], ['Shared Fixture', 'cover']])
  const coveredAudio = covered.document.books.find(book => book.editionKind === 'audio')
  const coveredEbook = covered.document.books.find(book => book.editionKind === 'ebook')
  assert.deepEqual(coveredAudio.covers, { audiobookCover: Buffer.from('audiobookCover').toString('base64') })
  assert.deepEqual(coveredEbook.covers, { cover: Buffer.from('cover').toString('base64') })
  assert.doesNotMatch(JSON.stringify(covered), /metadata-items|coverPath|private|token|listener2/)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('rejects unlisted accounts, nonadministrators and archives without the database', async t => {
  const { call, dir } = await fixture(t, true)
  await assert.rejects(call(undefined, 'Unknown'), { status: 404 })
  await assert.rejects(call(undefined, 'Pat Reader', 'Unlisted'), { status: 404 })
  await assert.rejects(call(undefined, '', '', { user: 2, get: async () => ({ id: 2, permissions: {} }) }), { status: 403 })
  await assert.rejects(call(archive([['metadata-items/path.txt', 'unrelated']])), { status: 400 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('matches archived cover entries to selected books and reports missing images without exposing paths', async t => {
  const { dir } = await fixture(t, false)
  const path = join(dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  const audioId = 'e9cffd5a-094d-4cc4-9c68-bbdf86912672'
  const ebookId = '65cede87-b374-4f0a-b6ec-1cadcb61bd70'
  const missingId = '52f5e5d4-61b8-4ffb-ad74-9bc04dc9cca2'
  db.exec('ALTER TABLE books ADD COLUMN coverPath TEXT')
  db.prepare("UPDATE libraryItems SET id=? WHERE id='item1'").run(audioId)
  db.prepare("UPDATE books SET coverPath=? WHERE id='book1'").run('D:/abs/metadata/items/' + audioId + '/cover.png')
  const addBook = db.prepare('INSERT INTO books(id,title,ebookFile,coverPath) VALUES(?,?,?,?)')
  addBook.run('ebook', 'Élan at sea', '{"ebookFormat":"epub"}', '/metadata/items/' + ebookId + '/cover.jpg')
  addBook.run('missing', 'Uncovered', '{"ebookFormat":"epub"}', '/library/books/Uncovered/cover.jpg')
  const addItem = db.prepare("INSERT INTO libraryItems VALUES (?,?,'book','library1')")
  addItem.run(ebookId, 'ebook')
  addItem.run(missingId, 'missing')
  db.close()
  const database = await readFile(path)
  const audioEntry = 'metadata-items/' + audioId + '/cover.png'
  const ebookEntry = 'metadata-items/' + ebookId + '/cover.jpg'
  const seen = []
  const covers = { async normalize(bytes, key) {
    seen.push([bytes.toString(), key])
    return Buffer.from(key).toString('base64')
  } }
  const convert = audiobookshelfBackups(dir, covers)
  const entries = [
    ['absdatabase.sqlite', database],
    [audioEntry, 'Audio Fixture'],
    [ebookEntry, 'Ebook Fixture'],
    ['metadata-items/' + missingId + '/cover.jpg', 'Old cached cover'],
    ['metadata-authors/' + audioId + '/cover.png', 'Author image'],
  ]
  const client = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  async function read(filter = '', overrides = entries) {
    const data = archive(overrides)
    const input = Readable.from([data])
    input.headers = { 'content-type': 'application/octet-stream', 'content-length': String(data.length),
      'x-enve-include-covers': '1', ...(filter && { 'x-enve-cover-query': encodeURIComponent(filter) }) }
    return convert(client, input, AbortSignal.timeout(5000))
  }

  const result = await read()
  assert.equal(result.source.coverCount, 2)
  assert.equal(result.source.missingCovers, 1)
  assert.deepEqual(seen, [['Audio Fixture', 'audiobookCover'], ['Ebook Fixture', 'cover']])
  assert.equal(result.document.books.find(book => book.title === 'Uncovered').covers, undefined)
  assert.ok(!result.coverCandidates)
  assert.doesNotMatch(JSON.stringify(result), /metadata-items|coverPath|library\/books/)
  seen.length = 0
  const filtered = await read('ÉLan')
  assert.equal(filtered.source.books, 1)
  assert.equal(filtered.source.missingCovers, 0)
  assert.deepEqual(seen, [['Ebook Fixture', 'cover']])
  await assert.rejects(read('', [...entries, [audioEntry, 'Duplicate']]), { status: 400 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

const omegaItem = '0a1b2c3d-0000-4000-8000-000000000001'
const batchHeaders = (size, number) => ({
  ...(size !== undefined && { 'x-enve-batch-size': size }),
  ...(number !== undefined && { 'x-enve-batch-number': number }),
})
const batchTitles = result => result.document.books.map(book => book.title)
const absentValue = value => value === undefined || (Array.isArray(value) && value.length === 0)

async function batchFixture(t) {
  const fx = await fixture(t, true)
  const path = join(fx.dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    INSERT INTO books (id,title) VALUES ('omega','Omega Shoal'),('alpha','Alpha Reef'),('quiet','Quiet Cove');
    INSERT INTO libraryItems VALUES ('${omegaItem}','omega','book','library1'),('item3','alpha','book','library1'),
      ('item4','quiet','book','library1');
    INSERT INTO mediaProgresses VALUES ('alpha','book','listener1',0,0.5,0,NULL,'${after}'),
      ('quiet','book','listener2',1,1,0,'${after}','${after}');
    UPDATE books SET audioFiles=(SELECT audioFiles FROM books WHERE id='book1') WHERE id='omega';
    INSERT INTO playbackSessions VALUES ('session9','listener1','book','omega',30,0,30,60,'${timeline}','${after}');
  `)
  db.close()
  const database = await readFile(path)
  return { ...fx, path, database, data: archive([['absdatabase.sqlite', database]]) }
}

test('splits the selected library into source-id ordered batches with a stable revision', async t => {
  const { call, data, dir } = await batchFixture(t)
  const whole = await call(data)
  assert.equal(whole.source.batch, undefined)
  assert.equal(whole.source.books, 4)

  const first = await call(data, undefined, undefined, undefined, batchHeaders('2', '1'))
  const second = await call(data, undefined, undefined, undefined, batchHeaders('2', '2'))
  assert.deepEqual(batchTitles(first), ['Omega Shoal', 'Harbor Signals'])
  assert.deepEqual(batchTitles(second), ['Alpha Reef', 'Quiet Cove'])
  assert.match(first.source.batch.revision, /^[0-9a-f]{64}$/)
  assert.deepEqual(first.source.batch, { number: 1, size: 2, total: 4, pages: 2, revision: first.source.batch.revision })
  assert.deepEqual(second.source.batch, { number: 2, size: 2, total: 4, pages: 2, revision: first.source.batch.revision })
  assert.equal(first.source.books, 2)
  assert.equal(second.source.books, 2)

  const repeat = await call(data, undefined, undefined, undefined, batchHeaders('2', '1'))
  assert.deepEqual(repeat.document, first.document)
  assert.equal(repeat.source.batch.revision, first.source.batch.revision)
  const single = await call(data, undefined, undefined, undefined, batchHeaders('4', '1'))
  assert.deepEqual(single.source.batch, { number: 1, size: 4, total: 4, pages: 1, revision: single.source.batch.revision })
  await assert.rejects(call(data, undefined, undefined, undefined, {
    ...batchHeaders('4', '1'), 'x-enve-batch-revision': first.source.batch.revision,
  }), { status: 409 })
  assert.deepEqual(batchTitles(single), ['Omega Shoal', 'Harbor Signals', 'Alpha Reef', 'Quiet Cove'])

  const strip = ({ collections, ...book }) => book
  for (const book of [...first.document.books, ...second.document.books]) {
    assert.deepEqual(strip(book), strip(whole.document.books.find(entry => entry.title === book.title)))
  }
  const harbor = first.document.books.find(book => book.title === 'Harbor Signals')
  assert.deepEqual(new Set(harbor.collections.map(list => list.name)), new Set(['For later', 'Commute']))
  assert.equal(harbor.marks[0].positionMs, 42000)
  assert.equal(harbor.audiobookPosition.globalPositionMs, 48000)
  assert.equal(first.document.books.find(book => book.title === 'Omega Shoal').sessions[0].durationSeconds, 30)
  const quiet = second.document.books.find(book => book.title === 'Quiet Cove')
  assert.ok(absentValue(quiet.finishedDates) && absentValue(quiet.sessions) && absentValue(quiet.marks))
  assert.notEqual(quiet.readStatus?.status, 'read')
  assert.doesNotMatch(JSON.stringify([first, second]), /private|token|pash|listener2|session3|Podcast|Wrong library|Episode list/)

  const metadata = await call(data, '', undefined, undefined, batchHeaders('3', '2'))
  assert.deepEqual(batchTitles(metadata), ['Quiet Cove'])
  assert.equal(metadata.source.batch.total, 4)
  assert.equal(metadata.source.batch.pages, 2)

  await assert.rejects(call(data, undefined, undefined, undefined, batchHeaders('2', '3')), { status: 404 })
  await assert.rejects(call(data, undefined, undefined, undefined, batchHeaders('4', '2')), { status: 404 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('batches only the chosen reader activity titles', async t => {
  const { call, data, dir } = await batchFixture(t)
  const activity = { 'x-enve-activity-only': '1' }

  const first = await call(data, undefined, undefined, undefined, { ...activity, ...batchHeaders('2', '1') })
  const second = await call(data, undefined, undefined, undefined, { ...activity, ...batchHeaders('2', '2') })
  assert.equal(first.source.activityOnly, true)
  assert.deepEqual(batchTitles(first), ['Omega Shoal', 'Harbor Signals'])
  assert.deepEqual(batchTitles(second), ['Alpha Reef'])
  assert.equal(first.source.batch.total, 3)
  assert.equal(first.source.batch.pages, 2)
  assert.equal(second.source.batch.number, 2)
  assert.equal(second.source.batch.revision, first.source.batch.revision)
  assert.doesNotMatch(JSON.stringify([first, second]), /Quiet Cove|private|token|listener2/)
  await assert.rejects(call(data, undefined, undefined, undefined, { ...activity, ...batchHeaders('2', '3') }), { status: 404 })

  const other = await call(data, 'Other Reader', undefined, undefined, { ...activity, ...batchHeaders('1', '2') })
  assert.deepEqual(batchTitles(other), ['Quiet Cove'])
  assert.deepEqual(other.source.batch, { number: 2, size: 1, total: 2, pages: 2, revision: other.source.batch.revision })
  assert.notEqual(other.source.batch.revision, first.source.batch.revision)
  const otherFirst = await call(data, 'Other Reader', undefined, undefined, { ...activity, ...batchHeaders('1', '1') })
  assert.deepEqual(batchTitles(otherFirst), ['Harbor Signals'])
  assert.deepEqual(otherFirst.document.books[0].marks.map(mark => mark.positionMs), [10000])
  assert.doesNotMatch(JSON.stringify([other, otherFirst]), /Docks|Omega|Alpha|Pat Reader|private-token|private-hash/)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('counts mixed audiobook and ebook titles once per batch', async t => {
  const { call, path, dir } = await batchFixture(t)
  const db = new DatabaseSync(path)
  db.exec(`UPDATE books SET ebookFile='{"ebookFormat":"epub"}' WHERE id='book1'`)
  db.close()
  const data = archive([['absdatabase.sqlite', await readFile(path)]])
  const first = await call(data, undefined, undefined, undefined, batchHeaders('2', '1'))
  assert.equal(first.source.books, 2)
  assert.equal(first.source.editions, 3)
  assert.equal(first.source.batch.total, 4)
  assert.equal(first.source.batch.pages, 2)
  assert.deepEqual(batchTitles(first), ['Omega Shoal', 'Harbor Signals', 'Harbor Signals'])
  const second = await call(data, undefined, undefined, undefined, batchHeaders('2', '2'))
  assert.deepEqual(batchTitles(second), ['Alpha Reef', 'Quiet Cove'])
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('rejects incomplete or malformed batch headers before conversion', async t => {
  const { call, data, dir } = await batchFixture(t)
  const invalid = [
    batchHeaders('2'), batchHeaders(undefined, '1'), batchHeaders('', '1'), batchHeaders('2', ''),
    batchHeaders('0', '1'), batchHeaders('2501', '1'), batchHeaders('-1', '1'), batchHeaders('1.5', '1'),
    batchHeaders('+2', '1'), batchHeaders(' 2', '1'), batchHeaders('2 ', '1'), batchHeaders('1e3', '1'),
    batchHeaders('0x10', '1'), batchHeaders('abc', '1'), batchHeaders('2', '0'), batchHeaders('2', '-1'),
    batchHeaders('2', '1.0'), batchHeaders('2', 'first'), batchHeaders('9'.repeat(400), '1'), batchHeaders('2', '9'.repeat(400)),
  ]
  for (const headers of invalid) {
    await assert.rejects(call(data, undefined, undefined, undefined, headers), { status: 400 }, JSON.stringify(headers))
  }
  const largest = await call(data, undefined, undefined, undefined, batchHeaders('2500', '1'))
  assert.deepEqual(largest.source.batch, { number: 1, size: 2500, total: 4, pages: 1, revision: largest.source.batch.revision })
  await assert.rejects(call(data, undefined, undefined, undefined, batchHeaders('2500', '2')), { status: 404 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('batches covered conversions after the cover query and limits their size', async t => {
  const { path, dir } = await batchFixture(t)
  const db = new DatabaseSync(path)
  db.exec('ALTER TABLE books ADD COLUMN coverPath TEXT')
  db.prepare("UPDATE books SET coverPath=? WHERE id='omega'").run('/metadata/items/' + omegaItem + '/cover.jpg')
  db.close()
  const database = await readFile(path)
  const seen = []
  const covers = { async normalize(bytes, key) {
    seen.push(bytes.toString())
    return Buffer.from(key).toString('base64')
  } }
  const convert = audiobookshelfBackups(dir, covers)
  const client = { user: 1, get: async () => ({ id: 1, permissions: { admin: true } }) }
  function read(headers, filter = '') {
    const data = archive([['absdatabase.sqlite', database], ['metadata-items/' + omegaItem + '/cover.jpg', 'Omega Fixture']])
    const input = Readable.from([data])
    input.headers = { 'content-type': 'application/octet-stream', 'content-length': String(data.length),
      'x-enve-source-library': encodeURIComponent('Coastal Reads'), 'x-enve-include-covers': '1',
      ...(filter && { 'x-enve-cover-query': encodeURIComponent(filter) }), ...headers }
    return convert(client, input, AbortSignal.timeout(5000))
  }

  await assert.rejects(read(batchHeaders('51', '1')), { status: 400 })
  const widest = await read(batchHeaders('50', '1'))
  assert.equal(widest.source.batch.total, 4)
  assert.equal(widest.source.batch.pages, 1)
  assert.equal(widest.source.coverCount, 1)

  seen.length = 0
  const second = await read(batchHeaders('2', '2'))
  assert.deepEqual(batchTitles(second), ['Alpha Reef', 'Quiet Cove'])
  assert.equal(second.source.coverCount, 0)
  assert.equal(second.source.missingCovers, 2)
  assert.deepEqual(seen, [])
  const first = await read(batchHeaders('2', '1'))
  assert.deepEqual(batchTitles(first), ['Omega Shoal', 'Harbor Signals'])
  assert.equal(first.source.coverCount, 1)
  assert.deepEqual(seen, ['Omega Fixture'])
  assert.equal(first.source.batch.revision, second.source.batch.revision)

  const filtered = await read(batchHeaders('1', '1'), 'SHOAL')
  assert.deepEqual(batchTitles(filtered), ['Omega Shoal'])
  assert.deepEqual(filtered.source.batch, { number: 1, size: 1, total: 1, pages: 1, revision: filtered.source.batch.revision })
  assert.notEqual(filtered.source.batch.revision, first.source.batch.revision)
  await assert.rejects(read(batchHeaders('1', '2'), 'SHOAL'), { status: 404 })
  assert.doesNotMatch(JSON.stringify([first, second, filtered]), /metadata-items|coverPath|private|token/)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

const playlistHeader = name => ({ 'x-enve-playlist-name': encodeURIComponent(name) })

async function playlistFixture(t, sql = '') {
  const fx = await fixture(t, true)
  const path = join(fx.dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    INSERT INTO books (id,title) VALUES ('book3','Lighthouse'),('book4','Idle Shelf');
    INSERT INTO libraryItems VALUES ('item3','book3','book','library1'),('item4','book4','book','library1');
    INSERT INTO collectionBooks VALUES ('collection1','book3'),('collection1','book4');
    INSERT INTO playlists VALUES ('rotation','Rotation',NULL,NULL,NULL,'library1','listener1'),
      ('otherRotation','Rotation',NULL,NULL,NULL,'library1','listener2'),
      ('libraryRotation','Rotation',NULL,NULL,NULL,'library2','listener1'),
      ('hollow','Hollow',NULL,NULL,NULL,'library1','listener1'),
      ('unicode','Café ✓ 夜/%',NULL,NULL,NULL,'library1','listener1');
    INSERT INTO playlistMediaItems VALUES ('pmiG','book1','book',6,NULL,'rotation'),('pmiF','book1','book',5,NULL,'rotation'),
      ('pmiE','book3','book',5,NULL,'rotation'),('pmiD','book1','podcastEpisode',4,NULL,'rotation'),
      ('pmiC','book3','book',3,NULL,'rotation'),('pmiB','book2','book',2,NULL,'rotation'),('pmiA','book1','book',1,NULL,'rotation'),
      ('pmiH','book4','book',0,NULL,'otherRotation'),('pmiI','book4','book',0,NULL,'libraryRotation'),
      ('pmiJ','book3','book',0,NULL,'unicode');
    ${sql}
  `)
  db.close()
  return { ...fx, data: archive([['absdatabase.sqlite', await readFile(path)]]) }
}

test('imports one named backup playlist in order with repeats and without history or other lists', async t => {
  const { call, data, dir } = await playlistFixture(t)
  const { document, source } = await call(data, undefined, undefined, undefined, playlistHeader('Rotation'))
  assert.equal(source.playlistName, 'Rotation')
  assert.equal(source.playlistEntries, 5)
  assert.equal(source.skippedPlaylistEntries, 2)
  assert.equal(source.books, 2)
  assert.deepEqual(document.books.map(book => book.title), ['Harbor Signals', 'Lighthouse'])
  assert.deepEqual(document.books.map(book => book.collections), [
    [{ id: 1, name: 'Rotation', positions: [1, 4, 5] }],
    [{ id: 1, name: 'Rotation', positions: [2, 3] }],
  ])
  for (const book of document.books) {
    assert.ok(absentValue(book.sessions) && absentValue(book.marks) && absentValue(book.finishedDates), book.title)
    assert.equal(book.audiobookPosition, undefined)
    assert.equal(book.readStatus, undefined)
  }
  assert.doesNotMatch(JSON.stringify(document),
    /For later|Commute|Idle Shelf|Docks|Podcast|private|token|pash|listener|session|Wrong library|Episode list|Hollow|Café/)

  const encoded = await call(data, undefined, undefined, undefined, playlistHeader('Café ✓ 夜/%'))
  assert.equal(encoded.source.playlistName, 'Café ✓ 夜/%')
  assert.equal(encoded.source.playlistEntries, 1)
  assert.deepEqual(encoded.document.books.map(book => [book.title, book.collections]),
    [['Lighthouse', [{ id: 1, name: 'Café ✓ 夜/%', positions: [1] }]]])
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('scopes backup playlist names to the chosen account and library', async t => {
  const { call, data, dir } = await playlistFixture(t)
  const other = await call(data, 'Other Reader', undefined, undefined, playlistHeader('Rotation'))
  assert.equal(other.source.playlistEntries, 1)
  assert.deepEqual(other.document.books.map(book => [book.title, book.collections]),
    [['Idle Shelf', [{ id: 1, name: 'Rotation', positions: [1] }]]])
  assert.doesNotMatch(JSON.stringify(other.document), /Harbor|Lighthouse|Docks|Pat Reader|For later|private/)

  const shared = await call(data, 'Other Reader', undefined, undefined, playlistHeader('Other private list'))
  assert.equal(shared.source.playlistEntries, 1)
  assert.deepEqual(shared.document.books.map(book => book.title), ['Harbor Signals'])
  assert.equal(shared.document.books[0].marks?.length ?? 0, 0)

  for (const name of ['Other private list', 'Wrong library list']) {
    await assert.rejects(call(data, undefined, undefined, undefined, playlistHeader(name)), { status: 404 }, name)
  }
  await assert.rejects(call(data, 'Unknown', undefined, undefined, playlistHeader('Rotation')), { status: 404 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('rejects invalid, unknown, empty, ambiguous and combined backup playlist selections', async t => {
  const { call, data, dir } = await playlistFixture(t, `
    INSERT INTO playlists VALUES ('twin1','Twins',NULL,NULL,NULL,'library1','listener1'),('twin2','Twins',NULL,NULL,NULL,'library1','listener1');
    INSERT INTO playlistMediaItems VALUES ('twinA','book1','book',0,NULL,'twin1'),('twinB','book3','book',0,NULL,'twin2');`)
  const read = (headers, user) => call(data, user, undefined, undefined, headers)

  for (const name of ['rotation', 'ROTATION', 'Rotatio', 'Missing', 'Hollow', 'Episode list', 'x'.repeat(100)]) {
    await assert.rejects(read(playlistHeader(name)), { status: 404 }, name)
  }
  await assert.rejects(read(playlistHeader('Twins')), { status: 409 })

  const invalid = [playlistHeader(''), playlistHeader('   '), playlistHeader('x'.repeat(101)),
    { 'x-enve-playlist-name': '%E0%A4%A' }, { 'x-enve-playlist-name': '%' }]
  for (const headers of invalid) await assert.rejects(read(headers), { status: 400 }, JSON.stringify(headers))

  await assert.rejects(read(playlistHeader('Rotation'), ''), { status: 400 })
  const rotation = playlistHeader('Rotation')
  for (const extra of [batchHeaders('2', '1'), { 'x-enve-activity-only': '1' }, { 'x-enve-include-covers': '1' }]) {
    await assert.rejects(read({ ...rotation, ...extra }), { status: 400 }, JSON.stringify(extra))
  }
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

const sessionWindow = value => ({ 'x-enve-session-window': value })
const sessionSeconds = (result, title) =>
  (result.document.books.find(book => book.title === title)?.sessions ?? []).map(session => session.durationSeconds).sort((a, b) => a - b)
const keptState = result => result.document.books.map(({ title, marks, audiobookPosition, finishedDates, readStatus }) =>
  ({ title, marks, audiobookPosition, finishedDates, readStatus }))

async function sessionFixture(t) {
  const fx = await batchFixture(t)
  const db = new DatabaseSync(fx.path)
  db.exec(`INSERT INTO playbackSessions VALUES
    ('session10','listener1','book','omega',20,0,20,60,'2024-01-13T00:00:00.000Z','2024-01-13T00:00:20.000Z'),
    ('session11','listener1','book','omega',10,0,10,60,'2024-01-11T23:59:59.999Z','2024-01-12T00:00:09.999Z')`)
  db.close()
  return { ...fx, data: archive([['absdatabase.sqlite', await readFile(fx.path)]]) }
}

test('filters backup session rows by inclusive UTC start days without touching progress, marks or finishes', async t => {
  const { call, data, dir } = await sessionFixture(t)
  const read = headers => call(data, undefined, undefined, undefined, headers)

  const whole = await read()
  assert.equal(whole.source.sessionWindow, undefined)
  assert.deepEqual(sessionSeconds(whole, 'Omega Shoal'), [10, 20, 30])
  assert.deepEqual(sessionSeconds(whole, 'Harbor Signals'), [38])

  const day = await read(sessionWindow('2024-01-12/2024-01-12'))
  assert.equal(day.source.sessionWindow, '2024-01-12/2024-01-12')
  assert.deepEqual(sessionSeconds(day, 'Omega Shoal'), [30])
  assert.deepEqual(sessionSeconds(day, 'Harbor Signals'), [38])

  const span = await read(sessionWindow('2024-01-11/2024-01-13'))
  assert.deepEqual(sessionSeconds(span, 'Omega Shoal'), [10, 20, 30])

  const later = await read(sessionWindow('2024-01-13/2024-01-13'))
  assert.deepEqual(sessionSeconds(later, 'Omega Shoal'), [20])
  assert.deepEqual(sessionSeconds(later, 'Harbor Signals'), [])

  const none = await read(sessionWindow('none'))
  assert.equal(none.source.sessionWindow, 'none')
  assert.ok(none.document.books.every(book => absentValue(book.sessions)))

  for (const result of [day, span, later, none]) assert.deepEqual(keptState(result), keptState(whole))
  const harbor = none.document.books.find(book => book.title === 'Harbor Signals')
  assert.equal(harbor.marks[0].positionMs, 42000)
  assert.equal(harbor.audiobookPosition.globalPositionMs, 48000)
  assert.deepEqual(harbor.finishedDates, [after])
  assert.equal(harbor.readStatus.status, 'read')
  assert.doesNotMatch(JSON.stringify([day, later, none]), /private|token|pash|listener2|session3/)
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('applies the session window to activity-only selection and rejects invalid or unsupported windows', async t => {
  const { call, data, dir } = await sessionFixture(t)
  const read = (headers, user) => call(data, user, undefined, undefined, headers)
  const activity = { 'x-enve-activity-only': '1' }
  const titles = result => batchTitles(result).sort()

  assert.deepEqual(titles(await read(activity)), ['Alpha Reef', 'Harbor Signals', 'Omega Shoal'])
  const none = await read({ ...activity, ...sessionWindow('none') })
  assert.equal(none.source.activityOnly, true)
  assert.equal(none.source.sessionWindow, 'none')
  assert.deepEqual(titles(none), ['Alpha Reef', 'Harbor Signals'])
  assert.deepEqual(titles(await read({ ...activity, ...sessionWindow('2024-01-14/2024-12-31') })), ['Alpha Reef', 'Harbor Signals'])
  const inside = await read({ ...activity, ...sessionWindow('2024-01-13/2024-01-13') })
  assert.deepEqual(titles(inside), ['Alpha Reef', 'Harbor Signals', 'Omega Shoal'])
  assert.deepEqual(sessionSeconds(inside, 'Omega Shoal'), [20])

  const invalid = ['', 'None', 'all', ' none', 'none ', '2024-01-12', '2024-01-12/', '/2024-01-12', '2024-1-12/2024-01-13',
    '2024-01-13/2024-01-12', '2024-02-30/2024-03-01', '2024-01-12T00:00Z/2024-01-13', '2024-01-12/2024-01-13/2024-01-14',
    '2024-01-12 / 2024-01-13', 'x'.repeat(400)]
  for (const value of invalid) {
    await assert.rejects(read(sessionWindow(value)), { status: 400 }, JSON.stringify(value))
  }
  await assert.rejects(read(sessionWindow('none'), ''), { status: 400 })
  await assert.rejects(read({ ...sessionWindow('none'), ...playlistHeader('Commute') }), { status: 400 })
  await assert.rejects(read({ ...sessionWindow('2024-01-12/2024-01-12'), 'x-enve-include-covers': '1' }), { status: 400 })
  assert.deepEqual(await readdir(join(dir, 'audiobookshelf-backups')), [])
})

test('session dates split a multi-track history above the per-import limit before counting rows', async t => {
  const { call, dir } = await fixture(t, true)
  const path = join(dir, 'seed.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`DELETE FROM playbackSessions;
    WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM numbers WHERE n<20000)
    INSERT INTO playbackSessions SELECT 'listen-'||n,'listener1','book','book1',15,0,15,60,
      datetime('2023-01-01',n||' minutes'),datetime('2023-01-01',n||' minutes','+15 seconds') FROM numbers`)
  db.close()
  const bytes = archive([['absdatabase.sqlite', await readFile(path)]])
  const convert = window => call(bytes, undefined, undefined, undefined, window && sessionWindow(window))
  await assert.rejects(convert(), { status: 413 })
  const first = await convert('2023-01-01/2023-01-07')
  const rest = await convert('2023-01-08/2023-01-14')
  assert.equal(first.source.sessions, 10080)
  assert.equal(rest.source.sessions, 9921)
  const starts = [first, rest].flatMap(part => part.document.books[0].sessions.map(row => row.startedAt))
  assert.equal(new Set(starts).size, 20001)
})
