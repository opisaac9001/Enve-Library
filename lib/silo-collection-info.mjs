import { check } from './common.mjs'

const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const media = "b.type IN ('EPUB','PDF','AUDIOBOOK')"
const kinds = { ebook: "b.type IN ('EPUB','PDF')", audiobook: "b.type='AUDIOBOOK'" }
const columns = `c.id,c.owner,c.name,c.public,i.description,i.sort_order,i.created,i.updated,
  EXISTS(SELECT 1 FROM silo_personal_tabs WHERE collection=c.id) AS opted_in`
const limit = 1000

export function siloCollectionInfo(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS silo_collection_info(
      collection INTEGER PRIMARY KEY REFERENCES local_collections(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS silo_personal_tabs(
      collection INTEGER PRIMARY KEY REFERENCES local_collections(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS silo_member_dates(
      collection INTEGER NOT NULL, book INTEGER NOT NULL, added TEXT NOT NULL,
      PRIMARY KEY(collection,book),
      FOREIGN KEY(collection,book) REFERENCES local_collection_books(collection,book) ON DELETE CASCADE
    ) WITHOUT ROWID;
    INSERT OR IGNORE INTO silo_collection_info(collection,sort_order,created,updated)
      SELECT id,row_number() OVER (PARTITION BY owner ORDER BY id)-1,${now},${now} FROM local_collections;
    INSERT OR IGNORE INTO silo_member_dates SELECT collection,book,${now} FROM local_collection_books;
    CREATE TRIGGER IF NOT EXISTS silo_collection_renamed AFTER UPDATE OF name,public ON local_collections BEGIN
      UPDATE silo_collection_info SET updated=${now} WHERE collection=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS silo_member_added AFTER INSERT ON local_collection_books BEGIN
      INSERT OR REPLACE INTO silo_member_dates VALUES(new.collection,new.book,${now});
      UPDATE silo_collection_info SET updated=${now} WHERE collection=new.collection;
    END;
    CREATE TRIGGER IF NOT EXISTS silo_member_removed AFTER DELETE ON local_collection_books BEGIN
      DELETE FROM silo_member_dates WHERE collection=old.collection AND book=old.book;
      UPDATE silo_collection_info SET updated=${now} WHERE collection=old.collection;
    END;
    CREATE TRIGGER IF NOT EXISTS silo_playlist_added AFTER INSERT ON local_playlist_entries BEGIN
      UPDATE silo_collection_info SET updated=${now} WHERE collection=new.collection;
    END;
    CREATE TRIGGER IF NOT EXISTS silo_playlist_removed AFTER DELETE ON local_playlist_entries BEGIN
      UPDATE silo_collection_info SET updated=${now} WHERE collection=old.collection;
    END`)

  const visible = `FROM local_collection_books m JOIN catalog_books b ON b.id=m.book
    WHERE m.collection=c.id AND b.library IN (SELECT value FROM json_each($libraries)) AND ${media}`
  const contains = 'EXISTS(SELECT 1 FROM local_collection_books WHERE collection=c.id AND book=$book) AS contains'
  const ownedSql = `SELECT ${columns},(SELECT count(*) ${visible}) AS item_count,${contains}
    FROM local_collections c JOIN silo_collection_info i ON i.collection=c.id
    WHERE c.owner=$owner AND c.name!='Kobo'`
  const owned = db.prepare(`${ownedSql} ORDER BY i.sort_order,c.id LIMIT ${limit + 1}`)
  const single = db.prepare(`${ownedSql} AND c.id=$id`)
  const shared = Object.fromEntries(Object.entries(kinds).map(([type, kind]) => [type, db.prepare(
    `SELECT ${columns},count(*) AS item_count,${contains}
      FROM local_collections c JOIN silo_collection_info i ON i.collection=c.id
      JOIN local_collection_books m ON m.collection=c.id JOIN catalog_books b ON b.id=m.book
      WHERE (($personal=0 AND c.owner!=$owner AND c.public=1) OR ($personal=1 AND c.owner=$owner AND
        EXISTS(SELECT 1 FROM silo_personal_tabs WHERE collection=c.id))) AND c.name!='Kobo' AND b.library=$library AND ${kind}
      GROUP BY c.id ORDER BY c.name,c.id LIMIT ${limit + 1}`)]))
  const describeRow = db.prepare(`UPDATE silo_collection_info SET description=?,updated=${now} WHERE collection=?`)

  const scope = account => JSON.stringify(account.assignedLibraries.map(library => library.id))

  function response(account, row, withContains) {
    const item = {
      id: String(row.id), profile_id: String(account.id), creator_profile_id: String(row.owner),
      name: row.name, description: row.description, collection_type: 'manual', is_shared: row.public === 1,
      query_definition: {}, sort_config: {}, sort_order: row.sort_order, group_id: null,
      source_url: '', sync_schedule: '', sync_cadence: '', next_sync_at: null, last_sync_at: null,
      last_sync_status: '', last_sync_message: '', include_in_server_collections: row.opted_in === 1,
      item_count: row.item_count, poster_url: '', poster_thumbhash: '', poster_is_collage: false,
      created_at: row.created, updated_at: row.updated,
    }
    if (withContains) item.contains = row.contains === 1
    return item
  }

  function list(account, library = null, book, personal = false) {
    const withContains = book !== undefined && book !== null
    const $book = withContains ? book : -1
    const rows = library === null
      ? owned.all({ $owner: account.id, $libraries: scope(account), $book })
      : shared[library.type].all({ $owner: account.id, $library: library.id, $book, $personal: Number(personal) })
    check(rows.length <= limit, 413, 'Too many collections for this client')
    return rows.map(row => response(account, row, withContains))
  }

  function one(account, id) {
    const row = single.get({ $owner: account.id, $libraries: scope(account), $book: -1, $id: id })
    check(row, 404, 'Collection not found')
    return response(account, row, false)
  }

  function describe(id, description) {
    check(typeof description === 'string' && description.length <= 4000, 400, 'Invalid description')
    describeRow.run(description, id)
  }

  function include(id, enabled) {
    if (enabled) db.prepare('INSERT OR IGNORE INTO silo_personal_tabs VALUES(?)').run(id)
    else db.prepare('DELETE FROM silo_personal_tabs WHERE collection=?').run(id)
    db.prepare(`UPDATE silo_collection_info SET updated=${now} WHERE collection=?`).run(id)
  }

  return { list, one, response, describe, include }
}
