import { check, integer } from './common.mjs'
import { catalogFilters } from './catalog.mjs'
import { text } from '../vendor/club/http.mjs'

export function scopes(db, catalog) {
  db.exec(`CREATE TABLE IF NOT EXISTS smart_scopes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user INTEGER NOT NULL,
    name TEXT NOT NULL,
    rules TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS smart_scopes_user ON smart_scopes(user, id)`)
  const find = db.prepare('SELECT id,name,rules,revision FROM smart_scopes WHERE user=? AND id=?')

  function response(row) {
    return {
      ...row,
      rules: JSON.parse(row.rules),
      isOwner: true,
      isPublic: false,
      displayOrder: row.id,
    }
  }

  function list(client) {
    return db
      .prepare('SELECT id,name,rules,revision FROM smart_scopes WHERE user=? ORDER BY id')
      .all(client.user)
      .map(response)
  }

  function get(client, id) {
    const row = find.get(client.user, integer(id))
    check(row, 404, 'Smart shelf unavailable')
    return response(row)
  }

  function rules(value) {
    check(value && typeof value === 'object' && !Array.isArray(value))
    check(Object.keys(value).every((key) => ['tags', 'format'].includes(key)))
    const parsed = catalogFilters(value)
    check(parsed.format || parsed.tags.length, 400, 'Choose at least one tag or format')
    return { tags: parsed.tags, format: parsed.format }
  }

  function create(client, body) {
    check(list(client).length < 50, 409, 'You can save up to 50 smart shelves')
    const name = text(body.name, 100)
    const saved = db
      .prepare('INSERT INTO smart_scopes(user,name,rules) VALUES(?,?,?)')
      .run(client.user, name, JSON.stringify(rules(body.rules)))
    return get(client, Number(saved.lastInsertRowid))
  }

  function edit(client, id, body) {
    const existing = get(client, id)
    const revision = integer(body.revision)
    const name = 'name' in body ? text(body.name, 100) : existing.name
    const updatedRules = 'rules' in body ? rules(body.rules) : existing.rules
    const saved = db
      .prepare(
        `UPDATE smart_scopes SET name=?,rules=?,revision=revision+1
      WHERE user=? AND id=? AND revision=?`,
      )
      .run(name, JSON.stringify(updatedRules), client.user, id, revision)
    check(saved.changes, 409, 'This smart shelf changed. Reload it before editing.')
    return get(client, id)
  }

  function remove(client, id) {
    const removed = db.prepare('DELETE FROM smart_scopes WHERE user=? AND id=?').run(client.user, integer(id))
    check(removed.changes, 404, 'Smart shelf unavailable')
  }

  async function page(client, id, body) {
    const shelf = get(client, id)
    const page = await catalog.page(client, {
      ...shelf.rules,
      pagination: body.pagination,
      sort: body.sort,
      query: body.q ?? body.query,
    })
    return { ...page, scope: shelf }
  }

  return { list, get, create, edit, remove, page }
}
