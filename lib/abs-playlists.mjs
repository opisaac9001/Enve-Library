import { check, integer } from './common.mjs'
import { kinds } from './abs-items.mjs'
import { playlistEdits } from './abs-playlist-edits.mjs'

const maximum = 200
const changed = 'Playlists changed. Refresh the library.'

export function absPlaylists(db, native, catalog, shelves, sequences) {
  db.exec(`CREATE TABLE IF NOT EXISTS abs_playlist_info(
    collection INTEGER NOT NULL REFERENCES local_collections(id) ON DELETE CASCADE,
    library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
    description TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, draft INTEGER NOT NULL,
    PRIMARY KEY(collection, library)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS close_playlist_draft AFTER INSERT ON local_collection_books
      BEGIN UPDATE abs_playlist_info SET draft=0 WHERE collection=new.collection AND draft=1; END`)
  const source = `FROM local_collections c JOIN (
    SELECT m.collection,b.library FROM local_collection_books m JOIN visible_local_books b ON b.id=m.book
      JOIN local_collections owned ON owned.id=m.collection
      WHERE owned.owner=$owner AND ${kinds}
      AND ($id IS NULL OR m.collection=$id) AND b.library IN (SELECT value FROM json_each($libraries))
    UNION
    SELECT i.collection,i.library FROM abs_playlist_info i
      WHERE i.draft=1 AND i.library IN (SELECT value FROM json_each($libraries))
      AND NOT EXISTS(SELECT 1 FROM local_collection_books m WHERE m.collection=i.collection)
    ) l ON c.id=l.collection
    LEFT JOIN abs_playlist_info info ON info.collection=c.id AND info.library=l.library
    WHERE c.owner=$owner AND c.name!='Kobo' COLLATE NOCASE AND ($id IS NULL OR c.id=$id)`
  const total = db.prepare('SELECT count(*) n ' + source)
  const list = db.prepare(`SELECT c.id,c.name,l.library,info.description,info.created,info.updated ${source}
    ORDER BY c.name COLLATE NOCASE,c.id,l.library LIMIT $limit OFFSET $offset`)
  const members = db.prepare(`SELECT b.id FROM local_collection_books m
    JOIN visible_local_books b ON b.id=m.book
    LEFT JOIN local_playlist_entries p ON p.collection=m.collection AND p.book=m.book
    WHERE m.collection=? AND b.library=? AND ${kinds}
    ORDER BY p.position IS NULL,p.position,m.book LIMIT 5001`)

  function scope(user, library, id) {
    const account = native.account(user)
    check(account, 401)
    const ids = account.assignedLibraries.map(row => row.id)
    if (library) check(ids.includes(library), 404)
    return { $owner: user, $libraries: JSON.stringify(library ? [library] : ids), $id: id ?? null }
  }

  async function expand(client, verify, row, budget) {
    const items = []
    const cache = new Map()
    for (let i = 0; i < row.books.length; i += 50) {
      verify()
      const batch = row.books.slice(i, i + 50)
      const needed = [...new Set(batch)].filter(book => !cache.has(book)).map(id => ({ id }))
      for (const book of await catalog.items(client, needed, true)) {
        check(+book.libraryId === row.library, 409, changed)
        cache.set(+book.id, { book, bytes: Buffer.byteLength(JSON.stringify(book)) + 64 })
      }
      for (const book of batch) {
        const entry = cache.get(book)
        check(entry, 409, changed)
        budget.bytes -= entry.bytes
        check(budget.bytes >= 0, 413, 'Choose a smaller playlist page.')
        items.push({ libraryItemId: String(book), libraryItem: entry.book })
      }
    }
    return { id: row.library + '-' + row.id, name: row.name, libraryId: String(row.library),
      userId: String(client.user), description: row.description, createdAt: row.created ?? 0, lastUpdate: row.updated ?? 0, items }
  }

  async function read(client, verify, query, library, id) {
    const limit = library && !id ? integer(+(query.get('limit') ?? 0), 0, maximum) : 0
    const page = limit ? integer(+(query.get('page') ?? 0), 0, Math.floor(1000000 / limit)) : 0
    function snapshot() {
      const args = scope(client.user, library, id)
      const count = total.get(args).n
      if (id) check(count, 404, 'Playlist unavailable')
      check(limit || count <= maximum, 413, 'Request a page of playlists.')
      let remaining = 20000
      const rows = list.all({ ...args, $limit: limit || maximum, $offset: limit * page }).map(row => {
        const books = members.all(row.id, row.library).map(item => item.id)
        remaining -= books.length
        check(books.length <= 5000 && remaining >= 0, 413, 'Choose a smaller playlist page.')
        return { ...row, books }
      })
      return { count, rows }
    }
    const initial = snapshot()
    const results = []
    const budget = { bytes: 16 * 1024 * 1024 }
    for (const row of initial.rows) results.push(await expand(client, verify, row, budget))
    verify()
    check(JSON.stringify(initial) === JSON.stringify(snapshot()), 409, changed)
    if (id) return results[0]
    return library ? { results, total: initial.count, limit, page } : { playlists: results }
  }

  const write = playlistEdits(db, { sequences, shelves, scope, expand })
  return { read, write, count: (user, library) => total.get(scope(user, library)).n }
}
