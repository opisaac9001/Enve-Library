import { check, integer, transaction } from './common.mjs'

const kinds = { EPUB: 'ebook', PDF: 'ebook', AUDIOBOOK: 'audiobook' }

function parse(value, status) {
  const match = typeof value === 'string' && /^(ebook|audiobook):([1-9]\d{0,14})$/.exec(value)
  check(match, status, status === 404 ? 'Item not found' : 'Invalid item')
  return { kind: match[1], book: Number(match[2]) }
}

// Keep repeats in place unless they would precede their first occurrence.
function arrange(entries, order) {
  const slots = new Set(), placed = new Set(), waiting = new Map(), result = []
  for (const book of entries) {
    if (!slots.has(book)) {
      slots.add(book)
      const next = order[placed.size]
      placed.add(next)
      result.push(next, ...Array(waiting.get(next) ?? 0).fill(next))
    } else if (placed.has(book)) result.push(book)
    else waiting.set(book, (waiting.get(book) ?? 0) + 1)
  }
  return result
}

export function siloCollectionEdits(db, playlists, account) {
  const eligible = db.prepare(`SELECT id,type FROM catalog_books WHERE type IN ('EPUB','PDF','AUDIOBOOK')
    AND id IN (SELECT value FROM json_each(?)) AND library IN (SELECT value FROM json_each(?))`)
  const add = db.prepare('INSERT INTO local_collection_books(collection,book) VALUES(?,?)')
  const remove = db.prepare('DELETE FROM local_collection_books WHERE collection=? AND book=?')
  const edit = db.prepare(`INSERT INTO collection_edits VALUES(?,?,1)
    ON CONFLICT(owner,collection) DO UPDATE SET generation=generation+1`)

  return function change(user, id, method, member, body) {
    const reorder = member === null
    check(method === 'PUT' || (method === 'DELETE' && !reorder), 405, 'Method not allowed')
    const target = reorder ? null : parse(member, 404)
    if (method === 'PUT') check(Object.keys(body).every(key => key === (reorder ? 'ordered_ids' : 'position')))
    let requested, position
    if (reorder) {
      check(Array.isArray(body.ordered_ids))
      check(body.ordered_ids.length <= 5000, 413, 'Choose a collection with up to 5,000 entries.')
      requested = body.ordered_ids.map(value => parse(value, 400))
    } else if (method === 'PUT') {
      position = integer(body.position, 0)
    }

    transaction(db, () => {
      const state = playlists.read(user, id)
      const reader = account(user)
      check(reader, 404, 'Collection not found')
      check(state.editable, 409, 'Manage this collection in Enve Library.')
      const entries = state.visible.map(row => row.book)
      const current = [...new Set(entries)]
      const ids = target ? [...current, target.book] : current
      const libraries = reader.assignedLibraries.map(library => library.id)
      const known = new Map(eligible.all(JSON.stringify(ids), JSON.stringify(libraries)).map(row => [row.id, kinds[row.type]]))
      check(current.every(book => known.has(book)), 409, 'Manage this collection in Enve Library.')
      if (target) check(known.get(target.book) === target.kind, 404, 'Item not found')

      if (method === 'DELETE') {
        check(current.includes(target.book), 404, 'Item not found')
        playlists.save(id, entries.filter(book => book !== target.book))
        remove.run(id, target.book)
      } else {
        let next = entries
        let order
        if (reorder) {
          order = requested.map(item => {
            check(known.get(item.book) === item.kind, 400, 'Include every collection item once.')
            return item.book
          })
          check(order.length === current.length && new Set(order).size === order.length, 400, 'Include every collection item once.')
        } else {
          if (!current.includes(target.book)) {
            add.run(id, target.book)
            next = [...entries, target.book]
          }
          order = current.filter(book => book !== target.book)
          order.splice(Math.min(position, order.length), 0, target.book)
        }
        playlists.save(id, arrange(next, order))
      }
      edit.run(user, id)
    })
  }
}
