import { check, digest, integer, transaction } from './common.mjs'

const size = 25
const limit = 5000

export function collectionPlaylists(db, account) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_playlist_entries(
    collection INTEGER NOT NULL, position INTEGER NOT NULL, book INTEGER NOT NULL,
    PRIMARY KEY(collection,position),
    FOREIGN KEY(collection,book) REFERENCES local_collection_books(collection,book) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS local_playlist_books ON local_playlist_entries(collection,book);
  CREATE TRIGGER IF NOT EXISTS append_playlist_member AFTER INSERT ON local_collection_books
    WHEN EXISTS (SELECT 1 FROM local_playlist_entries WHERE collection=new.collection)
      OR NOT EXISTS (SELECT 1 FROM local_collection_books WHERE collection=new.collection AND book<>new.book)
    BEGIN
      INSERT INTO local_playlist_entries SELECT new.collection,coalesce(max(position),0)+1,new.book
        FROM local_playlist_entries WHERE collection=new.collection;
    END`)
  const owned = db.prepare(`SELECT c.name,c.public,coalesce(e.generation,0) AS generation FROM local_collections c
    LEFT JOIN collection_edits e ON e.owner=c.owner AND e.collection=c.id
    WHERE c.id=? AND c.owner=? AND c.name!='Kobo' COLLATE NOCASE`)
  const members = db.prepare(`SELECT m.book,b.library,b.type FROM local_collection_books m
    LEFT JOIN local_playlist_entries p ON p.collection=m.collection AND p.book=m.book
    LEFT JOIN visible_local_books b ON b.id=m.book WHERE m.collection=?
    ORDER BY p.position IS NULL,p.position,m.book LIMIT ?`)
  const title = db.prepare("SELECT json_extract(metadata,'$.title') AS name FROM visible_local_books WHERE id=?")
  const positions = db.prepare(`SELECT p.position FROM local_playlist_entries p JOIN local_collections c ON c.id=p.collection
    WHERE c.owner=? AND c.id=? AND p.book=? ORDER BY p.position LIMIT ?`)
  const clear = db.prepare('DELETE FROM local_playlist_entries WHERE collection=?')
  const append = db.prepare('INSERT INTO local_playlist_entries(collection,position,book) VALUES(?,?,?)')
  const remove = db.prepare('DELETE FROM local_collection_books WHERE collection=? AND book=?')
  const edit = db.prepare(`INSERT INTO collection_edits VALUES(?,?,1)
    ON CONFLICT(owner,collection) DO UPDATE SET generation=generation+1`)

  function save(id, ids) {
    check(ids.length <= limit, 413, 'Choose a playlist with up to 5,000 entries.')
    clear.run(id)
    ids.forEach((book, index) => append.run(id, index + 1, book))
  }

  function read(user, id) {
    const collection = owned.get(id, user)
    const reader = account(user)
    check(reader && collection, 404, 'Playlist unavailable')
    const all = members.all(id, limit + 1)
    check(all.length <= limit, 413, 'Choose a collection with up to 5,000 entries.')
    const libraries = new Set(reader.assignedLibraries?.map(row => row.id ?? row))
    const visible = all.filter(row => row.library != null && (reader.permissions.admin ||
      reader.permissions.canAccessAllLibraries || libraries.has(row.library)))
    const revision = digest(JSON.stringify([user, id, collection, visible, all.length]))
    return { name: collection.name, shared: Boolean(collection.public), revision, editable: visible.length === all.length, visible }
  }

  function page(state, number) {
    const { name, revision, editable, visible } = state
    const pages = Math.max(1, Math.ceil(visible.length / size))
    const page = Math.min(number, pages - 1)
    const start = page * size
    const items = []
    let nextAudio = null
    for (let i = visible.length - 1; i >= start; i--) {
      const { book, type } = visible[i]
      const audio = type === 'AUDIOBOOK'
      if (i < start + size) items.unshift({ index: i, bookId: book, title: title.get(book).name, audio, nextAudio })
      if (audio) nextAudio = i
    }
    return { name, revision, editable, page, pages, total: visible.length, items }
  }

  function change(user, id, body) {
    return transaction(db, () => {
      const state = read(user, id)
      check(state.editable && body?.revision === state.revision, 409, 'Playlist changed. Open it again.')
      const ids = state.visible.map(row => row.book)
      const index = integer(body.index, 0, ids.length - 1)
      let at = index
      if (body.action === 'move') {
        at = integer(body.to, 0, ids.length - 1)
        ids.splice(at, 0, ids.splice(index, 1)[0])
      } else if (body.action === 'repeat') {
        at++
        ids.splice(at, 0, ids[index])
      } else {
        check(body.action === 'remove')
        const [book] = ids.splice(index, 1)
        if (!ids.includes(book)) remove.run(id, book)
      }
      save(id, ids)
      edit.run(user, id)
      return page(read(user, id), Math.floor(at / size))
    })
  }

  return { save, change, read,
    page: (user, id, number) => page(read(user, id), integer(number, 0)),
    positions: (user, id, book) => positions.all(user, id, book, limit + 1).map(row => row.position),
  }
}
