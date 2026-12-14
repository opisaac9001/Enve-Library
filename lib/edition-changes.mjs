import { check, digest, integer, transaction } from './common.mjs'

const pageSize = 10
const changed = 'Editions changed. Refresh the folder list.'

function edition(row, prefix) {
  return {
    id: row[prefix + 'Id'], title: row[prefix + 'Title'], authors: JSON.parse(row[prefix + 'Authors']) ?? [],
    bytes: row[prefix + 'Bytes'], format: row[prefix + 'Format'], tracks: row[prefix + 'Tracks'],
  }
}

function comparison(row) {
  const previous = edition(row, 'previous')
  const current = edition(row, 'current')
  const revision = digest(JSON.stringify([row.root, row.location, previous, current, row.version, row.files]))
  return { folderKey: row.root, location: row.location, previous, current, revision, reviewed: Boolean(row.reviewed) }
}

export function editionChanges(db, verify) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS local_previous_sources ON local_sources(root,location) WHERE available=0;
    CREATE TABLE IF NOT EXISTS local_edition_reviews(
      previous INTEGER REFERENCES local_sources(book) ON DELETE CASCADE,
      current INTEGER REFERENCES local_sources(book) ON DELETE CASCADE,
      root TEXT NOT NULL, location TEXT NOT NULL, reviewed INTEGER NOT NULL, version INTEGER NOT NULL,
      PRIMARY KEY(previous,current,root,location)
    ) WITHOUT ROWID;
  `)
  const pairs = `FROM local_sources p
    JOIN local_sources c ON c.root=p.root AND c.location=p.location
    JOIN configured_roots r ON r.key=c.root
    JOIN local_books a ON a.id=p.book
    JOIN local_books b ON b.id=c.book AND b.library=a.library
    LEFT JOIN local_edition_reviews d ON d.previous=p.book AND d.current=c.book AND d.root=c.root AND d.location=c.location
    WHERE p.available=0 AND c.available=1 AND c.generation NOT LIKE 'unreadable-%' AND a.library=?`
  const fields = `SELECT c.location,c.root,c.files,d.reviewed,d.version,
    a.id AS previousId,a.bytes AS previousBytes,a.extension AS previousFormat,
    a.metadata->>'title' AS previousTitle,a.metadata->'authors' AS previousAuthors,json_array_length(p.files) AS previousTracks,
    b.id AS currentId,b.bytes AS currentBytes,b.extension AS currentFormat,
    b.metadata->>'title' AS currentTitle,b.metadata->'authors' AS currentAuthors,json_array_length(c.files) AS currentTracks`
  const pending = db.prepare(`SELECT count(*) AS total ${pairs} AND coalesce(d.reviewed,0)=0`)
  const pageRows = db.prepare(`${fields} ${pairs} AND coalesce(d.reviewed,0)=?
    ORDER BY c.book DESC,p.book DESC LIMIT ? OFFSET ?`)
  const find = db.prepare(`${fields} ${pairs} AND p.book=? AND c.book=?`)
  const update = db.prepare(`INSERT INTO local_edition_reviews VALUES(?,?,?,?,?,1)
    ON CONFLICT(previous,current,root,location) DO UPDATE SET reviewed=excluded.reviewed,version=version+1`)

  function count(id) {
    return pending.get(id).total
  }

  function list(id, query) {
    const page = integer(Number(query.get('page') ?? 0), 0, 1000000)
    const reviewed = query.get('reviewed') ?? 'false'
    check(reviewed === 'true' || reviewed === 'false')
    const rows = pageRows.all(id, Number(reviewed === 'true'), pageSize + 1, page * pageSize)
    return { page, pendingChanges: count(id), more: rows.length > pageSize, items: rows.slice(0, pageSize).map(comparison) }
  }

  async function review(id, body, authorize) {
    check(body)
    const { previousId, currentId, revision, reviewed } = body
    integer(previousId)
    integer(currentId)
    check(typeof reviewed === 'boolean' && typeof revision === 'string')
    function read() {
      const row = find.get(id, previousId, currentId)
      check(row && comparison(row).revision === revision && Boolean(row.reviewed) !== reviewed, 409, changed)
      return row
    }
    const row = read()
    await verify(row.root, JSON.parse(row.files))
    authorize()
    return transaction(db, () => {
      read()
      update.run(previousId, currentId, row.root, row.location, Number(reviewed))
      return { pendingChanges: count(id) }
    })
  }

  return { count, list, review }
}
