import { check, digest, integer, transaction } from './common.mjs'
import { decode, encode, smartSelection } from './silo-catalog.mjs'
import { siloSmart } from './silo-smart.mjs'
import { siloCollectionInfo } from './silo-collection-info.mjs'
import { siloCollectionEdits } from './silo-collection-edits.mjs'

const capabilities = {
  state: 'available', allowed: true, revision: '1', item_reorder: true, contains_item: true, create_description: true,
  groups: false, login_sharing: false, imports: false, import_sources: [], artwork: false, display_filter_fields: [],
  display_filter_presets: { watched: [], media: [] }, collection_default_sort: false, collection_sort_preferences: false,
  effective_collection_sort: false, sort_preference_kinds: [], mdblist_search: false, sync_schedule_editable: false,
  schedule_time_zone: { name: 'UTC', abbreviation: 'UTC', utc_offset: '+00:00' }, preview_posters: false, poster_collages: false,
}

function curated(row, library) {
  return {
    id: library + '-' + row.id, library_id: library, library_ids: [library], slug: 'collection-' + row.id,
    title: row.name, description: row.description, collection_type: 'manual', visibility: 'visible',
    sort_order: row.sort_order, group_id: null, featured: false, poster_url: '', backdrop_url: '', source_url: '',
    query_definition: null, sort_config: null, source_config: null, management_mode: 'manual', management_source: '',
    management_key: '', last_sync_status: '', last_sync_message: '', item_count: row.item_count,
    created_at: row.created_at, updated_at: row.updated_at, poster_is_collage: false,
  }
}

const mediaId = row => (row.type === 'AUDIOBOOK' ? 'audiobook:' : 'ebook:') + row.id

export function siloCollections(db, { shelves, playlists, catalog, native, updates, smart }) {
  const info = siloCollectionInfo(db)
  const dynamic = siloSmart(db, smart, native, info, updates)
  const edit = siloCollectionEdits(db, playlists, native.account)
  const bump = db.prepare(`INSERT INTO collection_edits VALUES(?,?,1)
    ON CONFLICT(owner,collection) DO UPDATE SET generation=generation+1`)
  const lookup = db.prepare("SELECT id,type,library FROM catalog_books WHERE id=? AND type IN ('EPUB','PDF','AUDIOBOOK')")
  const versions = db.prepare(`SELECT c.public,coalesce(e.generation,0) generation FROM local_collections c
    LEFT JOIN collection_edits e ON e.owner=c.owner AND e.collection=c.id WHERE c.id=?`)
  const members = db.prepare(`SELECT * FROM (
    SELECT b.id,b.type,b.metadata->>'$.title' title,d.added,
      row_number() OVER (ORDER BY min(p.position) IS NULL,min(p.position),b.id)-1 position
    FROM local_collection_books m JOIN catalog_books b ON b.id=m.book
    JOIN silo_member_dates d ON d.book=m.book AND d.collection=m.collection
    LEFT JOIN local_playlist_entries p ON p.book=m.book AND p.collection=m.collection
    WHERE m.collection=? AND b.type IN ('EPUB','PDF','AUDIOBOOK')
      AND b.library IN (SELECT value FROM json_each(?)) GROUP BY b.id
    ) WHERE position>=? ORDER BY position LIMIT ?`)

  function items(account, id, query, order) {
    const libraries = JSON.stringify(account.assignedLibraries.map(library => library.id))
    const limit = order ? 5000 : integer(+(query.get('limit') ?? 50), 1, 500)
    const fingerprint = digest(JSON.stringify([account.id, id, libraries, versions.get(id).generation]))
    let start = 0
    if (!order && query.has('cursor')) {
      const cursor = decode(query.get('cursor'))
      check(cursor.f === fingerprint, 400, 'Reload the collection')
      start = integer(cursor.at)
    }
    const rows = members.all(id, libraries, start, limit + 1)
    const more = rows.length > limit
    if (more) rows.pop()
    if (order) return { ordered_ids: rows.map(mediaId), has_more: more }
    return {
      items: rows.map(row => ({
        collection_id: String(id), media_item_id: mediaId(row), position: row.position, added_at: row.added, title: row.title,
      })),
      page: more ? { has_more: true, next_cursor: encode({ f: fingerprint, at: start + limit }) } : { has_more: false },
    }
  }

  function browse(account, params) {
    const { source, collection_id, ...filters } = params
    check(source === 'user_collection' && typeof collection_id === 'string')
    const scope = /^smart-([1-9]\d*)$/.exec(collection_id)
    if (scope) return catalog.page(account, filters, dynamic.browse(account, scope[1]))
    check(/^[1-9]\d*$/.test(collection_id))
    const id = integer(+collection_id)
    info.one(account, id)
    return catalog.page(account, filters, { id, generation: versions.get(id).generation })
  }

  function libraryTab(account, match, query) {
    const [, library, type, number, personal, collection] = match
    const id = integer(+number)
    check(account.assignedLibraries.some(row => row.id === id), 404)
    const rows = info.list(account, { id, type }, undefined, !!personal)
    if (personal) {
      check(!collection, 404)
      return { items: rows.map(({ id, creator_profile_id, name, description, collection_type, item_count,
        poster_is_collage, created_at, updated_at }) => ({
        id, creator_profile_id, name, description, collection_type, item_count, poster_is_collage, created_at, updated_at,
      })) }
    }
    if (!collection) return { library_id: library, groups: [], collections: rows.map(row => curated(row, library)) }
    const found = rows.find(row => library + '-' + row.id === collection)
    check(found, 404)
    const target = +found.id
    return catalog.page(account, { ...Object.fromEntries(query), library_id: library },
      { id: target, generation: versions.get(target).generation })
  }

  function properties(client, id, body) {
    check(Object.keys(body).every(key => ['name','description','collection_type','is_shared','include_in_server_collections'].includes(key)))
    check(body.collection_type === undefined || body.collection_type === 'manual', 422, 'Choose a manual collection')
    check(body.is_shared === undefined || body.is_shared === false, 403, 'Share collections from Enve Library')
    check(body.include_in_server_collections === undefined || typeof body.include_in_server_collections === 'boolean', 422)
    if (body.description !== undefined) check(typeof body.description === 'string' && body.description.length <= 4000)
    if (!id || body.name !== undefined) {
      check(typeof body.name === 'string')
      const name = body.name.trim()
      check(name && name.length <= 100 && !/\p{Cc}/u.test(name))
      if (!id) id = shelves.createImported(client, name, [])
      else {
        shelves.privateName(client, name, id)
        db.prepare('UPDATE local_collections SET name=? WHERE id=? AND owner=?').run(name, id, client.user)
      }
    }
    if (body.description !== undefined) info.describe(id, body.description)
    if (body.include_in_server_collections !== undefined) info.include(id, body.include_in_server_collections)
    bump.run(client.user, id)
    return id
  }

  function handle(client, account, method, path, query, body, res) {
    const tab = /^\/library\/((ebook|audiobook)s-([1-9]\d*))\/(user-)?collections(?:\/([\w-]+)\/items)?$/.exec(path)
    if (tab && method === 'GET') return libraryTab(account, tab, query)
    if (path === '/collections/server' && method === 'GET') {
      const libraries = catalog.libraries(account).items.map(library => {
        const [type, id] = library.id.split('-')
        const rows = info.list(account, { id: +id, type: type.slice(0, -1) })
        return {
          library_id: library.id, library_name: library.name, total_count: rows.length,
          collections: rows.map(row => ({
            id: library.id + '-' + row.id, title: row.name, item_count: row.item_count, poster_url: '', poster_is_collage: false,
          })),
        }
      })
      return { libraries: libraries.filter(library => library.total_count) }
    }
    if (path === '/collections/capabilities' && method === 'GET') return capabilities
    if (path === '/collections/order') {
      check(method === 'GET' || method === 'PUT', 405)
      if (method === 'PUT') {
        check(Array.isArray(body.ordered_ids) && body.group_id == null)
        dynamic.order(account, body.ordered_ids)
        updates.publish(client.user, 'book')
      }
      return { ordered_ids: dynamic.list(account).map(row => row.id), group_id: null }
    }
    if (path === '/collections/preview' && method === 'POST') {
      const limit = integer(body.limit ?? 20, 1, 100)
      const filter = smartSelection(account, body.query_definition, true)
      const { items, total } = catalog.page(account, { limit }, filter)
      return { items: items.map(({ content_id, title, type, poster_url }) => ({ content_id, title, type, poster_url })), total }
    }
    if (path === '/collections') {
      if (method === 'GET') {
        let contains
        if (query.has('contains_item')) {
          const requested = query.get('contains_item')
          const match = /^(?:ebook|audiobook):([1-9]\d*)$/.exec(requested)
          const row = match && lookup.get(integer(+match[1]))
          check(row && mediaId(row) === requested && account.assignedLibraries.some(l => l.id === row.library), 404)
          contains = row.id
        }
        return { items: dynamic.list(account, contains), groups: [] }
      }
      check(method === 'POST', 405)
      if (body.collection_type === 'smart') {
        const result = dynamic.write(client, account, body)
        res.statusCode = 201
        return result
      }
      const created = transaction(db, () => {
        const id = properties(client, null, body)
        return info.one(account, id)
      })
      updates.publish(client.user, 'book')
      res.statusCode = 201
      return created
    }

    const scope = /^\/collections\/smart-([1-9]\d*)(\/items(?:\/[^/]+)?)?$/.exec(path)
    if (scope) return dynamic.handle(client, account, scope, method, query, body)
    const target = /^\/collections\/([1-9]\d*)(\/items(?:\/(order|(?:ebook|audiobook)(?::|%3[Aa])\d+))?)?$/.exec(path)
    check(target, 404)
    const id = integer(+target[1])
    const entry = info.one(account, id)
    const member = target[3]?.replace(/%3a/i, ':')
    if (method === 'GET') {
      if (!target[2]) return entry
      check(!member || member === 'order', 404)
      return items(account, id, query, member === 'order')
    }

    check(!versions.get(id).public && !shelves.hosted(id), 409, 'Manage shared collections in Enve Library')
    if (target[2]) {
      check(member && (method === 'PUT' || (method === 'DELETE' && member !== 'order')), 405)
      edit(client.user, id, method, member === 'order' ? null : member, body)
      updates.publish(client.user, 'book')
      if (member === 'order') return items(account, id, query, true)
      return
    }
    const state = playlists.read(client.user, id)
    check(state.editable && state.visible.every(row => ['AUDIOBOOK', 'EPUB', 'PDF'].includes(row.type)) &&
      new Set(state.visible.map(row => row.book)).size === entry.item_count, 409, 'Manage mixed collections in Enve Library')
    if (method === 'DELETE') {
      db.prepare('DELETE FROM local_collections WHERE owner=? AND id=?').run(client.user, id)
      updates.publish(client.user, 'book')
      return
    }
    check(method === 'PATCH', 405)
    transaction(db, () => properties(client, id, body))
    updates.publish(client.user, 'book')
    return info.one(account, id)
  }

  return { handle, browse }
}
