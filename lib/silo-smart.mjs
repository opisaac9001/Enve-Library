import { check, digest, integer, transaction } from './common.mjs'
import { queryParameters } from './catalog.mjs'
import { fieldKey } from './custom-fields.mjs'
import { decode, encode, smartSelection } from './silo-catalog.mjs'
import { siloSmartInfo } from './silo-smart-info.mjs'

export function siloSmart(db, smart, native, info, updates) {
  const { dates, order } = siloSmartInfo(db)

  function selection(account, shelf) {
    const rules = shelf.rules
    if (rules.queryDefinition) return {
      id: 'smart-' + shelf.id, generation: shelf.revision, ...smartSelection(account, rules.queryDefinition),
    }
    const params = queryParameters({ facets: {}, ranges: {}, exclude: {}, ...rules })
    const { conditions, values } = native.selection(account, params)
    conditions.push("b.type IN ('EPUB','PDF','AUDIOBOOK')")
    if (account.permissions.admin || account.permissions.canAccessAllLibraries) {
      conditions.push('b.library IN (SELECT value FROM json_each(?))')
      values.push(JSON.stringify(account.assignedLibraries.map(library => library.id)))
    }
    if (rules.customField) {
      const { name, value, match } = rules.customField
      conditions.push('EXISTS (SELECT 1 FROM custom_fields f WHERE f.book=b.id AND f.name_key=? AND ' +
        (match === 'exact' ? 'f.value_key=?)' : 'instr(f.value_key,?)>0)'))
      values.push(fieldKey(name), fieldKey(value))
    }
    return { id: 'smart-' + shelf.id, generation: shelf.revision, selection: { where: conditions.join(' AND '), values } }
  }

  function describe(account, shelf, book) {
    const { id, selection: { where, values } } = selection(account, shelf)
    const counts = db.prepare(`SELECT count(*) item_count,coalesce(max(b.id=?),0) AS contains
      FROM catalog_books b WHERE ${where}`).get(book ?? -1, ...values)
    const row = { ...dates(shelf.id), ...counts, id, owner: account.id, name: shelf.name, description: shelf.rules.description ?? '' }
    return { ...info.response(account, row, book != null), collection_type: 'smart',
      query_definition: shelf.rules.queryDefinition ?? {}, revision: shelf.revision }
  }

  function list(account, book) {
    const personal = smart.list({ user: account.id }).map(shelf => describe(account, shelf, book))
    return info.list(account, null, book).concat(personal).sort((a, b) => a.sort_order - b.sort_order)
  }

  function find(account, id) {
    return smart.get({ user: account.id }, integer(+id))
  }

  function write(client, account, body, shelf) {
    check(Object.keys(body).every(key => ['name','description','collection_type','is_shared','query_definition',
      'revision','include_in_server_collections'].includes(key)))
    check(body.collection_type === undefined || body.collection_type === 'smart')
    check((body.is_shared ?? false) === false && (body.include_in_server_collections ?? false) === false, 403)
    const input = { revision: body.revision ?? shelf?.revision }
    if ('name' in body) input.name = body.name
    if (!shelf || 'query_definition' in body || 'description' in body) {
      input.rules = {
        queryDefinition: 'query_definition' in body ? body.query_definition : shelf?.rules.queryDefinition,
        description: body.description ?? shelf?.rules.description ?? '',
      }
    }
    const result = transaction(db, () => {
      const saved = shelf ? smart.edit(client, shelf.id, input) : smart.create(client, input)
      return describe(account, saved)
    })
    updates.publish(client.user, 'book')
    return result
  }

  function handle(client, account, match, method, query, body) {
    const shelf = find(account, match[1])
    if (method !== 'GET') {
      check(!match[2] && shelf.rules.queryDefinition, 409, 'Edit smart shelf rules in Enve Library')
      if (method === 'PATCH') return write(client, account, body, shelf)
      check(method === 'DELETE', 405)
      smart.remove(client, shelf.id)
      updates.publish(client.user, 'book')
      return
    }
    if (!match[2]) return describe(account, shelf)
    const orderOnly = match[2] === '/items/order'
    check(orderOnly || match[2] === '/items', 404)
    const limit = orderOnly ? 5000 : integer(+(query.get('limit') ?? 50), 1, 500)
    const collection = selection(account, shelf)
    const { where, values } = collection.selection
    const fingerprint = digest(JSON.stringify([account.id, collection]))
    let after = 0
    let position = 0
    if (!orderOnly && query.has('cursor')) {
      const cursor = decode(query.get('cursor'))
      check(cursor.f === fingerprint, 400, 'Reload the collection')
      position = integer(cursor.position)
      if (!collection.ordering) after = integer(cursor.after)
    }
    const rows = db.prepare(`SELECT b.id,b.type,b.added,b.metadata->>'$.title' title
      FROM catalog_books b WHERE ${where} AND b.id>? ORDER BY ${collection.ordering ?? 'b.id'} LIMIT ? OFFSET ?`)
      .all(...values, after, limit + 1, collection.ordering ? position : 0)
    const more = rows.length > limit
    if (more) rows.pop()
    const items = rows.map(row => ({
      collection_id: collection.id, media_item_id: (row.type === 'AUDIOBOOK' ? 'audiobook:' : 'ebook:') + row.id,
      title: row.title, added_at: row.added, position: position++,
    }))
    if (orderOnly) return { ordered_ids: items.map(item => item.media_item_id), has_more: more }
    return { items, page: more
      ? { has_more: true, next_cursor: encode({ f: fingerprint, position, after: rows.at(-1).id }) }
      : { has_more: false } }
  }

  return { order, list, handle, write, browse: (account, id) => selection(account, find(account, id)) }
}
