import { randomUUID } from 'node:crypto'
import { importMetadataValue } from './bulk-metadata.mjs'
import { check, digest, integer, transaction } from './common.mjs'

const labels = { authors: 'Authors', subtitle: 'Subtitle', description: 'Description', categories: 'Genres', tags: 'Tags', moods: 'Moods' }
const append = new Set(['categories', 'tags', 'moods'])
const stale = 'The books or metadata changed. Review the current values again.'
const revision = data => digest(JSON.stringify(data))
const locked = (data, key) => data.allMetadataLocked || data[key + 'Locked']
const identity = row => ({ id: row.id, title: JSON.parse(row.metadata).title || row.name })

function propose(source, target) {
  const fields = []
  for (const [key, label] of Object.entries(labels)) {
    const name = key === 'categories' ? 'genres' : key
    const before = target[key] ?? null
    let after = importMetadataValue(name, source[key])?.value
    if (!after) continue
    if (append.has(key)) {
      if (before != null && !Array.isArray(before)) continue
      const current = before ?? []
      const seen = new Set(current.map(value => value.trim().toLowerCase()))
      const extra = after.filter(value => !seen.has(value.toLowerCase()))
      if (!extra.length) continue
      after = [...current, ...extra]
      if (!importMetadataValue(name, after)) continue
    } else if (before != null && before !== '' && !(Array.isArray(before) && !before.length)) continue
    fields.push({ key, label, before, after, status: locked(target, key) ? 'locked' : 'ready' })
  }
  return fields
}

export function duplicateMerges(db, accounts, editableBook, changed) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_metadata_merges(
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      library INTEGER NOT NULL REFERENCES local_libraries(id) ON DELETE CASCADE,
      source INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      target INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, createdAt TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS local_merge_history ON local_metadata_merges(owner,createdAt DESC);
    CREATE INDEX IF NOT EXISTS local_merge_target ON local_metadata_merges(target);
    CREATE TABLE IF NOT EXISTS local_merge_fields(
      mergeId TEXT NOT NULL REFERENCES local_metadata_merges(id) ON DELETE CASCADE,
      key TEXT NOT NULL, before TEXT, after TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(mergeId,key));
    CREATE TEMP TRIGGER local_merge_edits AFTER UPDATE OF metadata ON local_books
    WHEN OLD.metadata<>NEW.metadata BEGIN
      UPDATE local_merge_fields SET state='changed'
        WHERE mergeId IN (SELECT id FROM local_metadata_merges WHERE target=NEW.id)
        AND state='ready' AND json_extract(OLD.metadata,'$.'||key) IS NOT json_extract(NEW.metadata,'$.'||key);
    END;
  `)
  const available = `FROM local_metadata_merges m
    JOIN visible_local_books s ON s.id=m.source AND s.library=m.library
    JOIN visible_local_books t ON t.id=m.target AND t.library=m.library
    JOIN local_libraries l ON l.id=m.library
    WHERE m.owner=? AND (EXISTS (SELECT 1 FROM local_accounts a WHERE a.id=m.owner AND a.admin=1)
      OR EXISTS (SELECT 1 FROM local_account_libraries g WHERE g.account=m.owner AND g.library=m.library))`
  const total = db.prepare('SELECT count(*) n ' + available)
  const select = 'SELECT m.*,l.name AS name ' + available
  const list = db.prepare(select + ' ORDER BY m.createdAt DESC,m.rowid DESC LIMIT 10 OFFSET ?')
  const find = db.prepare(select + ' AND m.id=?')
  const fields = db.prepare('SELECT key,before,after,state FROM local_merge_fields WHERE mergeId=? ORDER BY rowid')
  const insert = db.prepare('INSERT INTO local_metadata_merges VALUES(?,?,?,?,?,?)')
  const save = db.prepare("INSERT INTO local_merge_fields VALUES(?,?,?,?,'ready')")
  const restore = db.prepare("UPDATE local_merge_fields SET state='undone' WHERE mergeId=? AND key=?")
  const write = db.prepare('UPDATE local_books SET metadata=? WHERE id=?')

  function permitted(user) {
    const p = accounts.get(user)?.permissions
    return !!(p && !p.demoUser && (p.admin || p.canEditMetadata))
  }

  function describe(row) {
    const source = editableBook(row.owner, row.source)
    const target = editableBook(row.owner, row.target)
    const data = JSON.parse(target.metadata)
    const changes = fields.all(row.id).map(({ key, before, after, state }) => {
      let status = state
      if (status === 'ready') {
        if (JSON.stringify(data[key]) !== after) status = 'changed'
        else if (locked(data, key)) status = 'locked'
      }
      return { key, label: labels[key], before: JSON.parse(before), after: JSON.parse(after), status }
    })
    return { id: row.id, createdAt: row.createdAt, library: row.name, source: identity(source), target: identity(target),
      fields: changes, revision: revision([row, source.hash, target.hash, target.metadata, changes]) }
  }

  function history(user, page) {
    check(permitted(user), 403)
    const n = total.get(user).n
    const pages = Math.max(1, Math.ceil(n / 10))
    page = Math.min(integer(page, 0), pages - 1)
    return { total: n, pages, page, items: list.all(user, page * 10).map(describe) }
  }

  function preview(user, pair, mainId) {
    check(pair.ids.includes(mainId), 400, 'Choose a destination from the pair.')
    const source = editableBook(user, pair.ids.find(id => id !== mainId))
    const target = editableBook(user, mainId)
    check(source.library === target.library, 409, stale)
    const fields = propose(JSON.parse(source.metadata), JSON.parse(target.metadata))
    const stamp = [user, pair.stamp, source.library, source.id, source.hash, source.metadata, target.id, target.hash, target.metadata]
    return { source: identity(source), target: identity(target), revision: revision(stamp), fields }
  }

  function apply(user, pair, body) {
    const result = transaction(db, () => {
      const plan = preview(user, pair, body.mainId)
      check(plan.revision === body.revision, 409, stale)
      const keys = body.fields
      check(Array.isArray(keys) && keys.length && keys.length <= plan.fields.length && new Set(keys).size === keys.length)
      const selected = plan.fields.filter(field => keys.includes(field.key) && field.status === 'ready')
      check(selected.length === keys.length, 400, 'Choose only unlocked fields in this preview.')
      const target = editableBook(user, plan.target.id)
      const data = JSON.parse(target.metadata)
      const id = randomUUID()
      const original = new Map(selected.map(({ key }) => [key, JSON.stringify(data[key]) ?? null]))
      for (const field of selected) data[field.key] = field.after
      write.run(JSON.stringify(data), target.id)
      insert.run(id, user, target.library, plan.source.id, target.id, new Date().toISOString())
      for (const field of selected) save.run(id, field.key, original.get(field.key), JSON.stringify(field.after))
      return find.get(user, id)
    })
    changed(result.library)
    return describe(result)
  }

  function undo(user, { id, revision }) {
    check(permitted(user), 403)
    check(typeof id === 'string' && id.length === 36)
    const result = transaction(db, () => {
      const row = find.get(user, id)
      check(row, 404, 'Merge unavailable.')
      const plan = describe(row)
      check(plan.revision === revision, 409, stale)
      const ready = new Set(plan.fields.filter(field => field.status === 'ready').map(field => field.key))
      check(ready.size, 409, 'No unchanged, unlocked fields remain.')
      const data = JSON.parse(editableBook(user, row.target).metadata)
      for (const field of fields.all(id)) {
        if (!ready.has(field.key)) continue
        if (field.before == null) delete data[field.key]
        else data[field.key] = JSON.parse(field.before)
        restore.run(id, field.key)
      }
      write.run(JSON.stringify(data), row.target)
      return row
    })
    changed(result.library)
    return describe(result)
  }

  return { permitted, preview, apply, history, undo }
}
