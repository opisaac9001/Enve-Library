import { check, integer } from './common.mjs'
import { smartSelection } from './silo-catalog.mjs'
import { catalogFilters } from './catalog.mjs'
import { fieldFilter } from './custom-fields.mjs'
import { text } from '../vendor/club/http.mjs'

export function scopes(db, catalog, account) {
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

  function rules(client, value) {
    check(value && typeof value === 'object' && !Array.isArray(value))
    if (value.queryDefinition !== undefined) {
      check(account && Object.keys(value).every(key => key === 'queryDefinition' || key === 'description'))
      smartSelection(account(client.user), value.queryDefinition, true)
      const description = value.description ?? ''
      check(typeof description === 'string' && description.length <= 4000)
      return { queryDefinition: value.queryDefinition, description }
    }
    check(Object.keys(value).every((key) => ['tags', 'format', 'facets', 'ranges', 'exclude', 'customField', 'contributor', 'seriesGroup'].includes(key)))
    const parsed = catalogFilters(value, client)
    const filters = {}
    if (parsed.seriesGroup) filters.seriesGroup = parsed.seriesGroup
    if (parsed.contributor) filters.contributor = parsed.contributor
    if (value.customField !== undefined) filters.customField = fieldFilter(value.customField)
    for (const key of ['facets', 'ranges', 'exclude'])
      if (Object.keys(parsed[key]).length) filters[key] = parsed[key]
    check(parsed.format || parsed.tags.length || Object.keys(filters).length, 400, 'Choose at least one filter')
    return { tags: parsed.tags, format: parsed.format, ...filters }
  }

  function create(client, body) {
    check(list(client).length < 50, 409, 'You can save up to 50 smart shelves')
    const name = text(body.name, 100)
    const saved = db
      .prepare('INSERT INTO smart_scopes(user,name,rules) VALUES(?,?,?)')
      .run(client.user, name, JSON.stringify(rules(client, body.rules)))
    return get(client, Number(saved.lastInsertRowid))
  }

  function edit(client, id, body) {
    const existing = get(client, id)
    const revision = integer(body.revision)
    const name = 'name' in body ? text(body.name, 100) : existing.name
    const updatedRules = 'rules' in body ? rules(client, body.rules) : existing.rules
    if (updatedRules.queryDefinition && existing.rules.queryDefinition && body.rules && !('description' in body.rules))
      updatedRules.description = existing.rules.description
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
      groupEditions: body.groupEditions,
      sort: body.sort,
      query: body.q ?? body.query,
    })
    return { ...page, scope: shelf }
  }

  const version = db.prepare('SELECT revision FROM smart_scopes WHERE user=? AND id=?')
  function revision(client, id) {
    return version.get(client.user, id)?.revision
  }

  return { list, get, create, edit, remove, page, revision }
}
