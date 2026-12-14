import { check, digest, transaction } from './common.mjs'
import { canImportCovers, coverKeys } from './cover-transfer.mjs'

export function metadataImportUndo(db, fieldLabels, changed, artwork, labels) {
  db.exec(`CREATE TABLE IF NOT EXISTS metadata_import_undo (
    run TEXT NOT NULL REFERENCES metadata_imports(id) ON DELETE CASCADE,
    owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
    book INTEGER NOT NULL, hash TEXT NOT NULL, fields TEXT NOT NULL, PRIMARY KEY(run, book)
  );
  CREATE TABLE IF NOT EXISTS metadata_undo_artwork (
    run TEXT NOT NULL, book INTEGER NOT NULL, jpeg BLOB NOT NULL, PRIMARY KEY(run, book),
    FOREIGN KEY(run, book) REFERENCES metadata_import_undo(run, book) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS metadata_undo_results (
    run TEXT PRIMARY KEY REFERENCES metadata_imports(id) ON DELETE CASCADE,
    restored INTEGER NOT NULL, kept INTEGER NOT NULL, unavailable INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS metadata_undo_owner ON metadata_import_undo(owner,run)`)
  const prune = db.prepare(`DELETE FROM metadata_import_undo WHERE owner=? AND run NOT IN (
    SELECT id FROM metadata_imports WHERE owner=? ORDER BY createdAt DESC,id DESC LIMIT 30
  )`)
  const store = db.prepare('INSERT INTO metadata_import_undo VALUES(?,?,?,?,?)')
  const storeCover = db.prepare('INSERT INTO metadata_undo_artwork VALUES(?,?,?)')
  const priorCover = db.prepare('SELECT jpeg FROM metadata_undo_artwork WHERE run=? AND book=?')
  const exists = db.prepare('SELECT 1 FROM metadata_import_undo WHERE run=? LIMIT 1')
  const rows = db.prepare(`SELECT u.book,u.fields,b.metadata,b.id,b.type,b.hash,b.library,b.info FROM metadata_import_undo u
    LEFT JOIN visible_local_books b ON b.id=u.book AND b.hash=u.hash AND b.library=?
    WHERE u.run=? AND u.owner=? ORDER BY u.book`)
  const save = db.prepare('UPDATE local_books SET metadata=? WHERE id=?')
  const finish = db.prepare('INSERT INTO metadata_undo_results VALUES(?,?,?,?)')
  const completed = db.prepare('SELECT restored,kept,unavailable FROM metadata_undo_results WHERE run=?')
  const clear = db.prepare('DELETE FROM metadata_import_undo WHERE run=?')

  function capture(run, row, metadata, fields, previousCover) {
    const original = JSON.parse(row.metadata)
    const values = []
    for (const { key, status } of fields) {
      if (status !== 'change') continue
      if (coverKeys.includes(key)) {
        values.push({ key, revision: artwork.state(row).revision, custom: previousCover != null })
        continue
      }
      if (!fieldLabels.has(key)) continue
      const name = key === 'genres' ? 'categories' : key
      values.push({ key, name, original: original[name], imported: metadata[name] })
    }
    if (values.length) store.run(run.id, run.owner, row.id, row.hash, JSON.stringify(values))
    if (previousCover) storeCover.run(run.id, row.id, previousCover)
  }

  function captureLabels(id, owner, item) {
    const { hash, fields } = labels.snapshot(item)
    if (fields.length) store.run(id, owner, item.id, hash, JSON.stringify(fields))
  }

  function coverPreview(row, data, field, revisions) {
    const { key, custom, revision } = field
    const current = artwork.state(row)
    revisions.push(current.revision)
    const source = current.source === 'folder' ? 'Folder cover' : current.source ? 'Embedded cover' : 'No cover'
    const before = current.revision === revision ? 'Imported cover' : current.custom ? 'Current custom cover' : source
    const after = custom ? 'Previous custom cover' : source
    const status = data.allMetadataLocked || data[key + 'Locked'] ? 'locked'
      : current.revision === revision ? 'restore' : 'changed'
    return { key, label: key === 'cover' ? 'Book cover' : 'Audiobook cover', before, after, status }
  }

  function undo(run, account, revision) {
    const result = transaction(db, () => {
      const records = rows.all(run.library, run.id, run.owner)
      check(records.length, 404, 'No undo is available for this import')
      const items = []
      const writes = []
      const revisions = []
      let restored = 0
      let kept = 0
      for (const row of records) {
        const saved = JSON.parse(row.fields)
        if (saved.some(field => field.key === 'catalogLabels')) check(account.permissions.admin, 403)
        if (saved.some(field => coverKeys.includes(field.key))) check(canImportCovers(account), 403)
        if (row.metadata == null) continue
        const data = JSON.parse(row.metadata)
        const title = data.title || 'Book ' + row.book
        const fields = []
        let modified = false
        for (const field of saved) {
          const { key, name, original, imported } = field
          if (key === 'catalogLabels' || coverKeys.includes(key)) {
            const preview = key === 'catalogLabels' ? labels.previewUndo(row.book, data, field)
              : coverPreview(row, data, field, revisions)
            fields.push(preview)
            if (preview.status !== 'restore') {
              kept++
              continue
            }
            restored++
            writes.push(() => {
              if (key === 'catalogLabels') return labels.restore(row.book, field)
              const jpeg = field.custom ? priorCover.get(run.id, row.book)?.jpeg : null
              check(jpeg !== undefined, 409, 'Original cover unavailable')
              artwork.replace(row, field.revision, jpeg)
            })
            continue
          }
          const value = data[name]
          const status = data.allMetadataLocked || data[name + 'Locked'] ? 'locked'
            : JSON.stringify(value) === JSON.stringify(imported) ? 'restore' : 'changed'
          fields.push({ key, label: fieldLabels.get(key), before: value ?? null, after: original ?? null, status })
          if (status !== 'restore') {
            kept++
            continue
          }
          if (original === undefined) delete data[name]
          else data[name] = original
          restored++
          modified = true
        }
        items.push({ id: row.book, title, fields })
        if (modified) writes.push(() => save.run(JSON.stringify(data), row.book))
      }
      const unavailable = records.length - items.length
      const version = digest(JSON.stringify([run.id, items, unavailable, revisions]))
      if (revision === undefined) return { run: run.id, libraryName: run.libraryName, revision: version, items, unavailable }
      check(revision === version, 409, 'Metadata changed. Review undo again.')
      check(restored, 409, 'No fields can be restored')
      for (const write of writes) write()
      clear.run(run.id)
      finish.run(run.id, restored, kept, unavailable)
      return { run: run.id, restored, kept, unavailable }
    })
    if (result.restored) changed(run.library)
    return result
  }

  return { capture, captureLabels, undo, result: id => completed.get(id), available: id => Boolean(exists.get(id)), prune: owner => prune.run(owner, owner) }
}
