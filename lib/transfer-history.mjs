import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { check, digest, integer, transaction } from './common.mjs'
import { mediaFingerprint } from './local-audio.mjs'
import { hashFile, openSource, stamp } from './local-scans.mjs'

const hash = value => digest(JSON.stringify(value))
const changed = 'This transfer, its books or its audience changed. Review the transfer again.'
const privateUse = 'This edition is in use. Its files and access will stay in place.'
const maxBooks = 500

function useQuery(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  const references = ['progress', 'reader_state', 'playback', 'book_finishes', 'activity', 'marks', 'notebook', 'journal',
    'queue', 'local_collection_books', 'deliveries', 'koreader_documents', 'koreader_marks', 'acquisition_jobs',
    'local_series_labels', 'edition_groups', 'edition_labels', 'custom_field_revisions', 'local_file_originals',
    'metadata_import_rows', 'local_sources', 'kobo_deliveries', 'kobo_managed', 'kobo_status',
    'kobo_open_books', 'kobo_mark_ids', 'kobo_mark_versions', 'kobo_mark_books']
    .filter(name => tables.has(name)).map(name => 'SELECT book FROM ' + name + ' WHERE book IN batch')
  references.push('SELECT book FROM picks WHERE book IN batch AND club NOT IN (SELECT value FROM json_each(?))',
    'SELECT main FROM edition_groups WHERE main IN batch',
    'SELECT book FROM local_transfer_entries WHERE created=0 AND book IN batch',
    "SELECT i.book FROM local_refresh_items i JOIN local_refresh_jobs j ON i.job=j.id WHERE i.book IN batch AND (i.proposal IS NOT NULL OR j.status IN ('queued','running'))",
    "SELECT book FROM local_refresh_jobs WHERE book IN batch AND status IN ('queued','running')",
    "SELECT value->>'$.book' FROM catalog_imports,json_each(changes) WHERE undoneAt IS NULL AND value->>'$.book' IN batch")
  if (tables.has('local_record_merges')) references.push('SELECT book FROM local_record_merges WHERE book IN batch',
    'SELECT main FROM local_record_merges WHERE main IN batch')
  if (tables.has('local_contributor_credits'))
    references.push("SELECT book FROM local_contributor_credits WHERE book IN batch AND label<>''")
  if (tables.has('local_metadata_merges')) {
    for (const role of ['source', 'target']) references.push(`SELECT ${role} FROM local_metadata_merges m
      WHERE ${role} IN batch AND EXISTS (SELECT 1 FROM local_merge_fields WHERE mergeId=m.id AND state='ready')`)
  }
  if (tables.has('hosted_feeds')) references.push("SELECT sourceId FROM hosted_feeds WHERE kind='book' AND sourceId IN batch")
  return db.prepare('WITH batch AS (SELECT book FROM local_transfer_entries WHERE runId=?) ' + references.join(' UNION '))
}

export function transferHistory(db, directory, requireAdmin, notify) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_transfer_runs(
    runId TEXT PRIMARY KEY, owner INTEGER REFERENCES local_accounts(id) ON DELETE SET NULL,
    library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
    provider TEXT NOT NULL, scope TEXT NOT NULL, createdAt TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS local_transfer_owner ON local_transfer_runs(owner,createdAt DESC);
    CREATE TABLE IF NOT EXISTS local_transfer_entries(
      runId TEXT NOT NULL REFERENCES local_transfer_runs(runId) ON DELETE CASCADE,
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, baseline TEXT);
    CREATE INDEX IF NOT EXISTS local_transfer_run ON local_transfer_entries(runId);
    CREATE INDEX IF NOT EXISTS local_transfer_reuse ON local_transfer_entries(book) WHERE created=0`)
  const get = db.prepare('SELECT * FROM local_transfer_runs WHERE runId=?')
  const count = db.prepare('SELECT count(*) n FROM local_transfer_entries WHERE runId=?')
  const addition = db.prepare('INSERT INTO local_transfer_entries VALUES(?,?,?,?)')
  const book = db.prepare('SELECT id,library,name,extension,type,bytes,hash,metadata,info FROM local_books WHERE id=?')
  const tracks = db.prepare('SELECT hash,bytes FROM local_audio_tracks WHERE book=? ORDER BY position')
  const original = db.prepare('SELECT hash,bytes FROM local_file_originals WHERE book=?')
  const originalTracks = db.prepare('SELECT hash,bytes FROM local_track_originals WHERE book=? ORDER BY position')
  const ebookSource = db.prepare('SELECT hash,bytes FROM local_ebook_sources WHERE book=?')
  const cover = db.prepare('SELECT revision FROM local_cover_edits WHERE book=?')
  const visibility = db.prepare('SELECT 1 FROM local_hidden_media WHERE book=?')
  const ownership = '(r.owner=? OR (r.owner IS NULL AND EXISTS (SELECT 1 FROM local_transfer_entries e JOIN local_hidden_media h ON e.book=h.book WHERE e.runId=r.runId AND e.created=1)))'
  const total = db.prepare('SELECT count(*) n FROM local_transfer_runs r WHERE ' + ownership)
  const summary = db.prepare(`SELECT r.runId,r.createdAt,r.provider,l.name AS library,
    count(*) AS total,sum(1-e.created) AS existing,count(h.book) AS hidden
    FROM local_transfer_runs r JOIN local_libraries l ON l.id=r.library JOIN local_transfer_entries e ON e.runId=r.runId
    LEFT JOIN local_hidden_media h ON e.created=1 AND e.book=h.book WHERE r.runId=? GROUP BY r.runId`)
  const list = db.prepare('SELECT runId,owner,scope,library,provider FROM local_transfer_runs r WHERE ' + ownership + ' ORDER BY createdAt DESC,rowid DESC LIMIT 25 OFFSET ?')
  const entries = db.prepare('SELECT book,created,baseline FROM local_transfer_entries WHERE runId=? ORDER BY rowid')
  const active = new Set()
  let uses

  function baseline(row) {
    const chapters = db.prepare('SELECT media,generation,chapters FROM audio_chapters WHERE book=?').get(row.id)
    const fields = [row, chapters, tracks.all(row.id)]
    const edit = cover.get(row.id)
    if (edit) fields.push(edit.revision)
    return hash(fields)
  }

  function validate(runId, [owner, library, scope]) {
    const run = get.get(runId)
    check(run && run.owner === owner && run.library === library && run.scope === scope, 409, 'Start a new transfer for this library.')
    check(count.get(runId).n < maxBooks, 409, 'Start a new transfer after 500 editions.')
  }

  function record(runId, key, provider, bookId, created, first) {
    const [owner, library, scope] = key
    if (first) db.prepare('INSERT INTO local_transfer_runs(runId,owner,library,scope,provider,createdAt) VALUES(?,?,?,?,?,?)')
      .run(runId, owner, library, scope, provider, new Date().toISOString())
    else validate(runId, key)
    addition.run(runId, bookId, Number(created), created ? baseline(book.get(bookId)) : null)
  }

  function history(user, page) {
    requireAdmin(user)
    const n = total.get(user).n
    const pages = Math.max(1, Math.ceil(n / 25))
    page = Math.min(integer(page, 0), pages - 1)
    return { page, pages, total: n, items: list.all(user, page * 25).map(row => ({
      ...summary.get(row.runId),
      ...(row.owner === user && { rollbackGroup: hash([user, row.scope, row.library, row.provider]) }),
    })) }
  }

  function review(user, runId, restored = false, closing = []) {
    requireAdmin(user)
    check(typeof runId === 'string' && runId.length === 36)
    const run = get.get(runId)
    check(run && (run.owner === user || run.owner === null), 404)
    const data = summary.get(runId)
    check(data && (run.owner === user || data.hidden || restored), 404)
    uses ??= useQuery(db)
    const used = new Set(uses.all(runId, JSON.stringify(closing)).map(row => row.book))
    const items = entries.all(runId).map(entry => {
      const row = book.get(entry.book)
      const item = { bookId: entry.book, title: JSON.parse(row.metadata).title || row.name, format: row.extension.toUpperCase(), bytes: row.bytes }
      if (!entry.created) return { ...item, status: 'existing', reason: 'Already in this library when the transfer ran.' }
      if (row.library !== run.library || entry.baseline !== baseline(row))
        return { ...item, status: 'protected', reason: 'This edition was moved or edited after the transfer.' }
      if (visibility.get(entry.book)) return { ...item, status: 'hidden' }
      if (used.has(entry.book) || run.owner === null) return { ...item, status: 'protected', reason: privateUse }
      return { ...item, status: 'ready' }
    })
    const audience = db.prepare(`SELECT id,username FROM local_accounts WHERE admin=1 OR id IN
      (SELECT account FROM local_account_libraries WHERE library=?) ORDER BY id LIMIT 10001`).all(run.library)
    check(audience.length <= 10000, 413, 'Review transfers in a library with up to 10,000 readers.')
    const invitations = db.prepare(`SELECT id FROM local_invitations WHERE expires>? AND EXISTS
      (SELECT 1 FROM json_each(libraries) WHERE value=?) ORDER BY id`).all(Date.now(), run.library)
    const revision = hash([user, run, data, items, audience, invitations])
    return { ...data, revision, items }
  }

  async function verifyFiles(ids, signal, authorize) {
    const root = await realpath(join(directory, 'books', 'objects')).catch(() => null)
    if (!root) return 'unavailable'
    const verified = new Map()
    for (const id of ids) {
      const parts = tracks.all(id)
      const edition = book.get(id)
      if (!edition) return 'changed'
      if (parts.length && mediaFingerprint(parts) !== edition.hash) return 'damaged'
      const files = parts.length ? parts : [edition]
      const prior = original.get(id)
      if (prior) {
        const originals = originalTracks.all(id)
        if (originals.length && mediaFingerprint(originals) !== prior.hash) return 'damaged'
        files.push(...(originals.length ? originals : [prior]))
      }
      const source = ebookSource.get(id)
      if (source) files.push(source)
      for (const part of files) {
        signal.throwIfAborted()
        authorize()
        let file
        try {
          file = await openSource(root, part.hash)
        } catch (error) {
          return error.code === 'ENOENT' ? 'missing' : 'unavailable'
        }
        try {
          const valid = file.bytes === part.bytes && await hashFile(file, signal) === part.hash
          if (verified.has(file.path) && verified.get(file.path) !== file.stamp) return 'changed'
          verified.set(file.path, file.stamp)
          if (!valid) return 'damaged'
        } catch (error) {
          signal.throwIfAborted()
          if (error.code === 'EIO' || error.code === 'ESTALE') return 'unavailable'
          throw error
        } finally {
          await file.file.close()
        }
      }
    }
    for (const [path, expected] of verified) {
      signal.throwIfAborted()
      const current = await lstat(path, { bigint: true }).catch(() => null)
      if (!current || stamp(current) !== expected) return 'changed'
    }
    return 'verified'
  }

  function setHidden(runId, selected, hidden) {
    const write = db.prepare(hidden ? 'INSERT INTO local_hidden_media(book) VALUES(?)' : 'DELETE FROM local_hidden_media WHERE book=?')
    for (const id of selected) check(write.run(id).changes === 1, 409, changed)
    db.prepare('UPDATE local_transfer_runs SET generation=generation+1 WHERE runId=?').run(runId)
  }

  async function apply(user, { runId, action, revision, bookIds }, signal, verify) {
    requireAdmin(user)
    check(action === 'undo' || action === 'restore')
    check(Array.isArray(bookIds) && bookIds.length && bookIds.length <= maxBooks)
    const selected = new Set(bookIds.map(id => integer(id)))
    check(selected.size === bookIds.length)
    check(!active.has(user) && active.size < 2, 429, 'Another transfer review is running.')
    active.add(user)
    try {
      const restoring = action === 'restore'
      const before = review(user, runId)
      check(revision === before.revision, 409, changed)
      const eligible = new Set(before.items.filter(item => item.status === (restoring ? 'hidden' : 'ready')).map(item => item.bookId))
      check(bookIds.every(id => eligible.has(id)), 409, 'Choose only eligible editions from this transfer.')
      if (restoring) {
        const result = await verifyFiles(selected, signal, verify)
        check(result !== 'damaged', 422, 'A file failed verification. Restore managed storage from backup first.')
        check(result !== 'changed', 409, 'Managed storage changed during verification.')
        check(result === 'verified', 409, 'A file is unavailable. Check managed storage before restoring.')
      }
      signal.throwIfAborted()
      verify()
      const library = transaction(db, () => {
        check(review(user, runId).revision === revision, 409, changed)
        setHidden(runId, selected, !restoring)
        return get.get(runId).library
      })
      notify(library)
      return review(user, runId, restoring)
    } finally {
      active.delete(user)
    }
  }

  return { validate, record, history, review, apply, setHidden, verifyFiles, busy: user => active.has(user), available: user => total.get(user).n > 0 }
}
