import { check } from './common.mjs'

function identifiers({ isbn13, audibleId, applebooksId, googleId, publisher, narrator }) {
  return { isbn13, audibleId, applebooksId, googleId, publisher, ...(Array.isArray(narrator) && { narrator: narrator.slice(0, 10) }) }
}

export function migrationComparison(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_media_skips(
      owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      source TEXT NOT NULL, revision TEXT NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY(owner,library,source)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS local_skip_expiry ON local_media_skips(expires);
    CREATE TABLE IF NOT EXISTS local_media_prior(
      library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      source TEXT NOT NULL, version TEXT NOT NULL, book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      hash TEXT NOT NULL, PRIMARY KEY(library,source,version)) WITHOUT ROWID;
    CREATE TEMP VIEW media_versions AS
      SELECT library,source,version,book,hash FROM local_media_imports
      UNION ALL SELECT library,source,version,book,hash FROM local_media_prior;
  `)
  const archive = db.prepare('INSERT OR REPLACE INTO local_media_prior SELECT library,source,version,book,hash ' +
    'FROM local_media_imports WHERE library=? AND source=? AND version<>?')
  const forget = db.prepare('DELETE FROM local_media_prior WHERE library=? AND source=? AND version=?')
  const exact = db.prepare(`SELECT m.book, b.hash AS currentHash, s.book IS NOT NULL AS external, h.book IS NOT NULL AS hidden FROM media_versions m
    JOIN local_books b ON b.id=m.book
    JOIN local_book_fingerprints f ON f.id=m.book AND f.library=m.library AND f.hash=m.hash
    LEFT JOIN local_sources s ON s.book=m.book
    LEFT JOIN local_hidden_media h ON h.book=m.book
    WHERE m.library=? AND m.source=? AND m.version=? AND (h.book IS NOT NULL OR
      EXISTS (SELECT 1 FROM visible_local_books WHERE id=m.book))`)
  const candidates = db.prepare(`WITH hits AS (
      SELECT id FROM local_books WHERE library=$library AND type=$type AND json_extract(metadata,'$.title')=$title COLLATE NOCASE
      UNION SELECT id FROM local_books WHERE library=$library AND type=$type AND json_extract(metadata,'$.isbn13')=$isbn
      UNION SELECT id FROM local_books WHERE library=$library AND type=$type AND json_extract(metadata,'$.audibleId')=$asin
      UNION SELECT id FROM local_books WHERE library=$library AND type=$type AND json_extract(metadata,'$.applebooksId')=$apple
      UNION SELECT id FROM local_books WHERE library=$library AND type=$type AND json_extract(metadata,'$.googleId')=$google
      UNION SELECT book FROM local_media_imports WHERE library=$library AND source=$source
    ), ranked AS (
      SELECT b.id, h.book IS NOT NULL AS hidden, count(*) OVER () AS total,
        b.id IS $last AS prior, json_extract(b.metadata,'$.title')=$title COLLATE NOCASE AS titleMatch,
        json_extract(b.metadata,'$.isbn13')=$isbn AS isbnMatch, json_extract(b.metadata,'$.audibleId')=$asin AS asinMatch,
        json_extract(b.metadata,'$.applebooksId')=$apple AS appleMatch, json_extract(b.metadata,'$.googleId')=$google AS googleMatch
      FROM hits JOIN local_books b ON b.id=hits.id LEFT JOIN local_hidden_media h ON h.book=b.id
      WHERE b.library=$library AND (h.book IS NOT NULL OR EXISTS (SELECT 1 FROM visible_local_books WHERE id=b.id))
      ORDER BY prior DESC, hidden DESC, asinMatch DESC, appleMatch DESC, googleMatch DESC, isbnMatch DESC, b.id LIMIT 5
    )
    SELECT ranked.*, b.metadata,b.hash,b.extension,b.bytes,
      max(1,(SELECT count(*) FROM local_audio_tracks WHERE book=b.id)) AS files
    FROM ranked JOIN local_books b ON b.id=ranked.id
    ORDER BY prior DESC, hidden DESC, asinMatch DESC, appleMatch DESC, googleMatch DESC, isbnMatch DESC, ranked.id`)
  const last = db.prepare('SELECT book FROM local_media_imports WHERE library=? AND source=?')
  const skipped = db.prepare('SELECT 1 FROM local_media_skips WHERE owner=? AND library=? AND source=? AND revision=? AND expires>?')
  const forgetSkip = db.prepare('DELETE FROM local_media_skips WHERE owner=? AND library=? AND source=?')
  const save = db.prepare('INSERT OR REPLACE INTO local_media_skips VALUES(?,?,?,?,?)')
  const purge = db.prepare('DELETE FROM local_media_skips WHERE expires<=?')
  purge.run(Date.now())

  function compare(library, source, type, metadata) {
    const rows = candidates.all({ $library: library, $source: source, $type: type, $title: metadata.title,
      $isbn: metadata.isbn13 || null, $asin: metadata.audibleId || null,
      $apple: metadata.applebooksId || null, $google: metadata.googleId || null, $last: last.get(library, source)?.book ?? null })
    if (!rows.length) return
    const matches = rows.map(row => {
      const data = JSON.parse(row.metadata)
      const reasons = [row.prior && 'Previous copy', row.titleMatch && 'Same title',
        row.isbnMatch && 'Same ISBN', row.asinMatch && 'Same ASIN',
        row.appleMatch && 'Same Apple Books ID', row.googleMatch && 'Same Google Books ID'].filter(Boolean)
      return { bookId: row.id, title: data.title, authors: (data.authors ?? []).slice(0, 10), format: row.extension.toUpperCase(),
        files: row.files, bytes: row.bytes, ...identifiers(data), hidden: Boolean(row.hidden), reasons }
    })
    return { hashes: rows.map(row => row.hash), comparison: { total: rows[0].total, source: identifiers(metadata), matches } }
  }

  function decide(user, library, source, revision, skip) {
    purge.run(Date.now())
    forgetSkip.run(user, library, source)
    if (!skip) return
    check(db.prepare('SELECT count(*) n FROM local_media_skips WHERE owner=?').get(user).n < 10000,
      409, 'Undo an older skip before skipping another edition.')
    save.run(user, library, source, revision, Date.now() + 30 * 86400000)
  }

  function remember(user, library, source, version) {
    archive.run(library, source, version)
    forget.run(library, source, version)
    forgetSkip.run(user, library, source)
  }

  return { exact, compare, decide, skipped, remember }
}
