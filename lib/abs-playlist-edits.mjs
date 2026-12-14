import { check, integer, transaction } from './common.mjs'
import { kinds } from './abs-items.mjs'

function identifier(value) {
  check(typeof value === 'number' || (typeof value === 'string' && /^[1-9]\d*$/.test(value)))
  return integer(+value)
}

function items(rows) {
  check(Array.isArray(rows))
  check(rows.length <= 5000, 413)
  return rows.map(row => {
    check(row && row.episodeId == null)
    return identifier(row.libraryItemId)
  })
}

function project(action, body, member, all, slice) {
  if (action === 'PATCH' || action === 'POST') {
    const requested = items(body.items === undefined ? [] : body.items)
    if (action === 'POST') return { books: requested, order: requested }
    if (!requested.length) return { books: slice, order: all }
    check(requested.toSorted().join() === slice.toSorted().join(), 400, 'Only reorder existing entries.')
    const current = new Set(slice)
    let i = 0
    return { books: requested, order: all.map(id => current.has(id) ? requested[i++] : id) }
  }
  const single = action.endsWith('/item')
  const selected = single ? (member ? [identifier(member)] : items([body])) : items(body.items)
  check(selected.length)
  if (action === 'POST/item' || action === 'POST/batch/add') {
    const current = new Set(slice)
    const added = [...new Set(selected)].filter(id => !current.has(id))
    check(!single || added.length)
    return { order: all.concat(added), books: slice.concat(added), selected }
  }
  const counts = new Map()
  for (const id of selected) counts.set(id, (counts.get(id) ?? 0) + 1)
  const current = new Set(slice)
  if (single) check(current.has(selected[0]), 404)
  const order = all.filter(id => {
    if (!current.has(id) || !counts.get(id)) return true
    counts.set(id, counts.get(id) - 1)
    return false
  })
  return { order, books: order.filter(id => current.has(id)), selected }
}

export function playlistEdits(db, { sequences, shelves, scope, expand }) {
  const info = db.prepare('SELECT * FROM abs_playlist_info WHERE collection=? AND library=?')
  const save = db.prepare('INSERT INTO abs_playlist_info VALUES(?,?,?,?,?,?) ON CONFLICT(collection,library) DO UPDATE SET description=excluded.description,updated=excluded.updated,draft=excluded.draft')
  const eligible = db.prepare(`SELECT b.id FROM visible_local_books b WHERE b.library=? AND ${kinds}
    AND b.id IN (SELECT value FROM json_each(?))`)
  const remove = db.prepare('DELETE FROM local_collection_books WHERE collection=? AND book=?')
  const add = db.prepare('INSERT INTO local_collection_books(collection,book) VALUES(?,?)')
  const edit = db.prepare('INSERT INTO collection_edits VALUES(?,?,1) ON CONFLICT(owner,collection) DO UPDATE SET generation=generation+1')

  return async function write(client, verify, method, path, body) {
    const route = /^\/api\/playlists(?:\/(\d+)-(\d+)(\/item|\/batch\/add|\/batch\/remove)?(?:\/(\d+))?)?$/.exec(path)
    const copy = method === 'POST' && /^\/api\/playlists\/collection\/(?:(\d+)-)?(\d+)$/.exec(path)
    check(route || copy, 404)
    const [, prefix, source, suffix = '', member] = copy || route
    const action = method + suffix
    check(source && !copy ? ['PATCH','DELETE','POST/item','DELETE/item','POST/batch/add','POST/batch/remove'].includes(action) : action === 'POST', 404)
    check(Boolean(member) === (action === 'DELETE/item'), 404)
    check(body && typeof body === 'object' && !Array.isArray(body))
    const user = client.user
    const id = source && identifier(source)
    const state = id && sequences.read(user, id)
    const library = identifier(prefix ?? state?.visible[0]?.library ?? body.libraryId)
    scope(user, library, id)
    const meta = id && info.get(id, library)
    const all = state?.visible.map(row => row.book) ?? []
    const available = new Set(eligible.all(library, JSON.stringify(all)).map(row => row.id))
    const slice = all.filter(book => available.has(book))
    const whole = all.length === slice.length
    function guard() {
      if (!id) return
      check(slice.length || (!all.length && meta?.draft), 404)
      check(copy || (state.editable && !state.shared && !shelves.hosted(id)), 409, 'Manage this collection in Enve Library.')
    }
    guard()
    if (action === 'DELETE') {
      check(whole, 409, 'Delete mixed collections in Enve Library.')
      db.prepare('DELETE FROM local_collections WHERE id=? AND owner=?').run(id, user)
      return { success: true }
    }
    if (copy) {
      check(slice.length && (prefix || (whole && state.editable)), 409)
      const title = state.name.slice(0, 89).replace(/[\uD800-\uDBFF]$/, '')
      body = { name: title + ' (playlist)', items: slice.map(libraryItemId => ({ libraryItemId })) }
    }
    check(body.libraryId === undefined || identifier(body.libraryId) === library)
    check(body.userId === undefined || identifier(body.userId) === user)
    const rename = action === 'PATCH' || action === 'POST'
    const label = rename && body.name !== undefined ? body.name : state?.name
    check(typeof label === 'string')
    const name = label.trim()
    check(name && name.length <= 100 && !/\p{Cc}/u.test(name))
    check(copy || whole || name === state.name, 409, 'Rename mixed collections in Enve Library.')
    const description = rename && body.description !== undefined ? body.description : meta?.description ?? null
    check(description === null || (typeof description === 'string' && description.length <= 4000))
    const { order, books, selected = books } = project(action, body, member, all, slice)
    check(order.length <= 5000, 413)
    const distinct = new Set([...selected, ...books])
    function validate() {
      check(eligible.all(library, JSON.stringify([...distinct])).length === distinct.size, 400, 'Choose books from this library.')
    }
    validate()
    const updated = Math.max(Date.now(), (meta?.updated ?? 0) + 1)
    const created = copy ? updated : meta?.created ?? updated
    const result = await expand(client, verify, { id, name, library, description, created, updated, books }, { bytes: 16 * 1024 * 1024 })
    verify()
    return transaction(db, () => {
      scope(user, library, id)
      if (id) check(sequences.read(user, id).revision === state.revision, 409, 'Playlist changed. Refresh and retry.')
      guard()
      validate()
      const members = new Set(order)
      let target = id
      if (!id || copy) {
        target = shelves.createImported(client, name, [...members])
      } else {
        if (name !== state.name) {
          shelves.privateName(client, name, id)
          db.prepare('UPDATE local_collections SET name=? WHERE id=?').run(name, id)
        }
        const before = new Set(all)
        for (const book of before) if (!members.has(book)) remove.run(id, book)
        for (const book of members) if (!before.has(book)) add.run(id, book)
        edit.run(user, id)
      }
      sequences.save(target, order)
      save.run(target, library, description, created, updated, Number(!order.length && (!id || meta?.draft)))
      return { ...result, id: library + '-' + target }
    })
  }
}
