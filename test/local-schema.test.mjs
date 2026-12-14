import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openLibraryDatabase, schemaVersion, supportedSchema } from '../lib/local-schema.mjs'
import { fixture, password, epub, managedEdition } from './standalone-fixture.mjs'

async function previousLibrary(t) {
  const env = await fixture(t)
  await env.start({ username: 'admin', password })
  const token = await env.login('admin')
  const id = await managedEdition(env.url(), token, 'Coast.epub', epub)
  await env.stop()
  const path = join(env.data, 'native.sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA user_version=0;
      DROP TABLE clubs;
      DROP TABLE picks;
      CREATE TABLE clubs(id INTEGER PRIMARY KEY,name TEXT,owner INTEGER,invite TEXT UNIQUE,expires INTEGER);
      CREATE TABLE picks(id INTEGER PRIMARY KEY,club INTEGER,book INTEGER,stage TEXT,finishBy TEXT,closedAt TEXT);
      CREATE INDEX ballot ON picks(club,stage,id);
      CREATE UNIQUE INDEX current_pick ON picks(club) WHERE stage='reading';
      INSERT INTO clubs VALUES(8,'Coastal readers',1,NULL,NULL);
      INSERT INTO members VALUES(8,1,'admin');
      INSERT INTO picks VALUES(11,8,${id},'reading',NULL,NULL);
      INSERT INTO posts VALUES(1,11,1,'admin','Private discussion',50,'2026-12-13T00:00:00Z');
      INSERT INTO checkpoints VALUES(11,1,50);
      INSERT INTO meetings VALUES(3,11,'2030-01-01T15:00:00Z',50);
      INSERT INTO attendance VALUES(3,1);`)
  } finally {
    db.close()
  }
  return { ...env, path, token }
}

test('offline rehearsal upgrades a private copy and preserves the version-zero database byte for byte', async t => {
  const { path, data } = await previousLibrary(t)
  const source = join(data, 'library-native.sqlite')
  const original = new DatabaseSync(path, { readOnly: true })
  try {
    original.prepare('VACUUM INTO ?').run(source)
  } finally {
    original.close()
  }
  const before = await readFile(source)
  const result = spawnSync(process.execPath, ['tools/upgrade.mjs', data], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Schema 0 → 1 verified/)
  assert.match(result.stdout, /Clubs 1 · Club reads 1 · Posts 1/)
  assert.doesNotMatch(result.stdout, /Private discussion/)
  assert.deepEqual(await readFile(source), before)
})

test('interruption before commit keeps the previous schema, then restart upgrades once with reading history intact', async t => {
  const { path, start, stop, api, token } = await previousLibrary(t)
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    import { openLibraryDatabase } from './lib/local-schema.mjs'
    const exec = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function(sql) {
      if (sql === 'COMMIT') process.exit(73)
      return exec.call(this, sql)
    }
    openLibraryDatabase(process.argv[1])
  `, path])
  assert.equal(child.status, 73, child.stderr.toString())
  const before = new DatabaseSync(path)
  try {
    assert.equal(supportedSchema(before), 0)
    assert.doesNotMatch(before.prepare("SELECT sql FROM sqlite_schema WHERE name='clubs'").get().sql, /AUTOINCREMENT/)
    assert.equal(before.prepare('SELECT count(*) n FROM picks').get().n, 1)
  } finally {
    before.close()
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    await start()
    const { current, host } = await api('clubs/8', { token })
    assert.equal(host, true)
    assert.equal(current.id, 11)
    assert.equal(current.progress, 50)
    assert.equal(current.posts[0].body, 'Private discussion')
    assert.equal(current.meeting.going, 1)
    await stop()
  }
  const db = new DatabaseSync(path)
  try {
    assert.equal(supportedSchema(db), schemaVersion)
    assert.throws(() => db.exec("INSERT INTO picks(club,stage) VALUES(8,'reading')"), /UNIQUE/)
    db.exec('DELETE FROM clubs; DELETE FROM picks')
    assert.ok(db.prepare("INSERT INTO clubs(name) VALUES('New')").run().lastInsertRowid > 8)
    assert.ok(db.prepare("INSERT INTO picks(club,stage) VALUES(9,'reading')").run().lastInsertRowid > 11)
  } finally {
    db.close()
  }
})

test('a newer standalone database is rejected before journal or schema changes', async t => {
  const { data } = await fixture(t)
  const path = join(data, 'library-native.sqlite')
  const db = new DatabaseSync(path)
  db.exec('PRAGMA user_version=999; CREATE TABLE future(title TEXT)')
  db.close()
  const before = await readFile(path)
  assert.throws(() => openLibraryDatabase(path), /Unsupported Enve Library database version 999/)
  assert.deepEqual(await readFile(path), before)
})

test('custom schema and other installations cannot be silently rewritten', async t => {
  const { path } = await previousLibrary(t)
  const db = new DatabaseSync(path)
  db.exec('ALTER TABLE picks ADD COLUMN extra TEXT DEFAULT \'preserved\'')
  db.close()
  assert.throws(() => openLibraryDatabase(path), /Unexpected club columns/)
  assert.throws(() => openLibraryDatabase(path, 'https://example.invalid/'), /separate database/)
  const original = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(supportedSchema(original), 0)
    assert.equal(original.prepare('SELECT extra FROM picks').get().extra, 'preserved')
  } finally {
    original.close()
  }
})
