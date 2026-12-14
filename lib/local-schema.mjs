import { DatabaseSync } from 'node:sqlite'
import { check, transaction } from './common.mjs'

export const schemaVersion = 1

export function supportedSchema(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  check(version >= 0 && version <= schemaVersion, 500,
    'Unsupported Enve Library database version ' + version + '. Use a matching server or restore a compatible backup.')
  return version
}

function preserveClubIds(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('clubs','picks')").all()
  if (!tables.length) return
  check(tables.length === 2, 500, 'Incomplete club schema. Recover the previous database before upgrading.')
  for (const [table, columns] of [['clubs', 'id,name,owner,invite,expires'], ['picks', 'id,club,book,stage,finishBy,closedAt']]) {
    const fields = db.prepare('PRAGMA table_xinfo(' + table + ')').all()
    check(fields.map(field => field.name).join(',') === columns, 500, 'Unexpected club columns. Review the database before upgrading.')
  }
  const custom = db.prepare(`SELECT 1 FROM sqlite_schema WHERE tbl_name IN ('clubs','picks')
    AND (type='trigger' OR (type='index' AND sql IS NOT NULL AND name NOT IN ('ballot','current_pick')))`).get()
  check(!custom, 500, 'Review custom club indexes or triggers before upgrading.')
  // A closed club or read can still be referenced by a saved link or a delayed client action.
  db.exec(`
    CREATE TABLE clubs_v1(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,owner INTEGER,invite TEXT UNIQUE,expires INTEGER);
    INSERT INTO clubs_v1 SELECT * FROM clubs;
    DROP TABLE clubs;
    ALTER TABLE clubs_v1 RENAME TO clubs;
    CREATE TABLE picks_v1(id INTEGER PRIMARY KEY AUTOINCREMENT,club INTEGER,book INTEGER,stage TEXT,finishBy TEXT,closedAt TEXT);
    INSERT INTO picks_v1 SELECT * FROM picks;
    DROP TABLE picks;
    ALTER TABLE picks_v1 RENAME TO picks;
    UPDATE sqlite_sequence SET seq=max(seq,
      coalesce((SELECT max(club) FROM members),0),coalesce((SELECT max(club) FROM picks),0)) WHERE name='clubs';
    UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT max(pick) FROM votes),0),
      coalesce((SELECT max(pick) FROM checkpoints),0),coalesce((SELECT max(pick) FROM posts),0),
      coalesce((SELECT max(pick) FROM meetings),0)) WHERE name='picks';
    CREATE INDEX ballot ON picks(club,stage,id);
    CREATE UNIQUE INDEX current_pick ON picks(club) WHERE stage='reading';
  `)
}

export function openLibraryDatabase(path, upstream) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=3000')
    if (!upstream) supportedSchema(db)
    const source = upstream ?? 'local'
    const hasSource = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='source'").get()
    if (hasSource) {
      check(db.prepare('SELECT url FROM source WHERE id=1').get()?.url === source,
        500, 'Use a separate database for this library')
    } else {
      check(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get(),
        500, 'Use a new database or an Enve Library backup')
    }
    db.exec('PRAGMA journal_mode=WAL')
    transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS source (id INTEGER PRIMARY KEY,url TEXT)')
      db.prepare('INSERT OR IGNORE INTO source VALUES(1,?)').run(source)
      check(db.prepare('SELECT url FROM source WHERE id=1').get().url === source, 500, 'Use a separate database for this library')
      if (upstream) return
      if (supportedSchema(db) < 1) {
        preserveClubIds(db)
        db.exec('PRAGMA user_version=1')
      }
    })
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
