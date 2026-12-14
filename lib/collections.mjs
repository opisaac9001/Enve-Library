import { check, digest, integer } from './common.mjs'

const koboName = 'Kobo'
const editable = new Set(['name', 'icon', 'iconType', 'public', 'syncToKobo', 'description'])
const iconTypes = ['LUCIDE', 'CUSTOM_SVG']
const declined = { 400: 'Grimmory rejected the collection', 403: 'Grimmory declined the request', 409: 'A collection with this name already exists' }

function input(body) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  check(Object.keys(body).every((key) => editable.has(key)), 400, 'Unsupported collection field')
  const fields = {}
  if (body.name !== undefined) {
    check(typeof body.name === 'string', 400, 'Name the collection')
    fields.name = body.name.trim()
    check(fields.name && fields.name.length <= 100 && !/[\p{Cc}]/u.test(fields.name), 400, 'Name the collection in up to 100 characters')
  }
  if (body.icon !== undefined) {
    check(body.icon === null || (typeof body.icon === 'string' && /^[\w.-]{1,64}$/.test(body.icon)), 400, 'Choose a valid icon')
    fields.icon = body.icon
  }
  if (body.iconType !== undefined) {
    check(iconTypes.includes(body.iconType), 400, 'Choose a valid icon type')
    fields.iconType = body.iconType
  }
  if (body.public !== undefined) {
    check(typeof body.public === 'boolean')
    fields.public = body.public
  }
  if (body.syncToKobo !== undefined) {
    check(typeof body.syncToKobo === 'boolean')
    fields.syncToKobo = body.syncToKobo
  }
  check(body.description == null || body.description === '', 400, 'Grimmory collections do not store descriptions')
  return fields
}

function bookList(bookIds) {
  check(Array.isArray(bookIds) && bookIds.length && bookIds.length <= 50, 400, 'Choose up to 50 books')
  return [...new Set(bookIds.map((id) => integer(id)))]
}

const nameOrder = new Intl.Collator(undefined, { sensitivity: 'accent' })
const sameName = (a, b) => nameOrder.compare(a, b) === 0
const isKobo = (client, shelf) => shelf.userId === client.user && shelf.name === koboName

export const collectionSnapshot = (name, ids, generation = 0) => digest(JSON.stringify([name, generation, [...ids].sort((a, b) => a - b)]))

export function collections(catalog, db) {
  db?.exec(`CREATE TABLE IF NOT EXISTS collection_edits (owner INTEGER, collection INTEGER, generation INTEGER,
    PRIMARY KEY(owner,collection))`)
  const edits = db?.prepare(`INSERT INTO collection_edits VALUES(?,?,1)
    ON CONFLICT(owner,collection) DO UPDATE SET generation=generation+1`)
  const editGeneration = db?.prepare('SELECT generation FROM collection_edits WHERE owner=? AND collection=?')
  async function call(client, method, path, body) {
    const response = await client.request(path, undefined, undefined, method, body)
    if (!response.ok) {
      await response.body?.cancel()
      const status = response.status
      if (status === 404 || (status === 403 && method === 'GET')) check(false, 404, 'Collection unavailable')
      check(false, declined[status] ? status : status === 401 ? 401 : 502, declined[status] ?? 'Grimmory declined the request')
    }
    const content = await response.text()
    return content ? JSON.parse(content) : undefined
  }

  async function read(client, id) {
    const shelf = await call(client, 'GET', 'shelves/' + integer(id))
    check(shelf?.id === id, 502)
    return shelf
  }

  async function requireAdmin(client) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin, 403, 'Only administrators can publish collections')
  }

  async function visibleCount(client, id) {
    return (await catalog.page(client, { shelf: id, pagination: { page: 0, size: 1 } })).total
  }

  function view(client, shelf, displayOrder, bookCount) {
    return {
      id: shelf.id,
      name: shelf.name,
      icon: shelf.icon ?? null,
      iconType: shelf.iconType ?? null,
      displayOrder,
      bookCount,
      syncToKobo: isKobo(client, shelf),
      isOwner: shelf.userId === client.user,
      public: !!shelf.publicShelf,
    }
  }

  function checkName(client, shelves, name, id) {
    check(!sameName(name, koboName), 409, 'Kobo is reserved for the Grimmory Kobo collection')
    check(
      !shelves.some((shelf) => shelf.userId === client.user && shelf.id !== id && sameName(shelf.name, name)),
      409,
      declined[409],
    )
  }

  async function list(client, bookIds) {
    const ids = bookIds === undefined ? undefined : bookList(bookIds)
    const [shelves, facets, rows] = await Promise.all([
      client.get('shelves'),
      client.get('books/facets/shelf'),
      ids && client.get('books/batch?ids=' + ids.join(',')),
    ])
    check(Array.isArray(shelves), 502)
    if (ids) check(rows.length === ids.length && rows.every((row) => ids.includes(row.id)), 404, 'Book unavailable')
    const links = facets.facets?.find((group) => group.metadata?.key === 'shelf')?.links ?? []
    const counts = new Map(
      links.filter((link) => /^\d+$/.test(link.value)).map((link) => [+link.value, link.properties?.numberOfItems ?? 0]),
    )
    return shelves.map((shelf, displayOrder) => {
      const item = view(client, shelf, displayOrder, counts.get(shelf.id) ?? 0)
      if (ids) item.memberCount = rows.filter((row) => row.shelves?.some((member) => member.id === shelf.id)).length
      return item
    })
  }

  async function detail(client, id) {
    const [shelf, shelves] = await Promise.all([read(client, id), client.get('shelves')])
    const order = shelves.findIndex((item) => item.id === id)
    return view(client, shelf, order < 0 ? shelves.length : order, await visibleCount(client, id))
  }

  async function create(client, body) {
    const fields = input(body)
    check(fields.name, 400, 'Name the collection')
    check(!fields.syncToKobo, 409, 'Kobo sync follows the Grimmory Kobo collection')
    check(fields.iconType === undefined || fields.icon, 400, 'Choose an icon')
    const shelves = await client.get('shelves')
    checkName(client, shelves, fields.name)
    if (fields.public) await requireAdmin(client)
    const shelf = await call(client, 'POST', 'shelves', {
      name: fields.name,
      icon: fields.icon ?? null,
      iconType: fields.icon ? (fields.iconType ?? 'LUCIDE') : null,
      publicShelf: !!fields.public,
    })
    check(Number.isSafeInteger(shelf?.id) && shelf.userId === client.user, 502)
    return view(client, shelf, shelves.length, 0)
  }

  async function owned(client, id, message) {
    const [shelf, shelves] = await Promise.all([read(client, id), client.get('shelves')])
    check(shelf.userId === client.user, 403, message)
    return { shelf, shelves }
  }

  async function change(client, id, body) {
    const fields = input(body)
    const { shelf, shelves } = await owned(client, id, 'Only the owner can edit this collection')
    const kobo = isKobo(client, shelf)
    const name = fields.name ?? shelf.name
    if (name !== shelf.name) {
      check(!kobo, 403, 'The Kobo collection cannot be renamed')
      checkName(client, shelves, name, id)
    }
    check(fields.syncToKobo === undefined || fields.syncToKobo === kobo, 409, 'Kobo sync follows the Grimmory Kobo collection')
    const icon = 'icon' in fields ? fields.icon : (shelf.icon ?? null)
    const iconType = icon ? (fields.iconType ?? (icon === shelf.icon ? shelf.iconType : null) ?? 'LUCIDE') : null
    check(icon || fields.iconType === undefined, 400, 'Choose an icon')
    const publicShelf = fields.public ?? !!shelf.publicShelf
    if (publicShelf) await requireAdmin(client)
    edits?.run(client.user, id)
    const saved = await call(client, 'PUT', 'shelves/' + id, { name, icon, iconType, publicShelf })
    check(saved?.id === id, 502)
    return view(client, saved, shelves.findIndex((item) => item.id === id), await visibleCount(client, id))
  }

  async function remove(client, id) {
    const { shelf } = await owned(client, id, 'Only the owner can delete this collection')
    check(!isKobo(client, shelf), 403, 'The Kobo collection is managed by Grimmory')
    await call(client, 'DELETE', 'shelves/' + id)
    return { id }
  }

  async function membership(client, id, bookIds, method, migration) {
    check(method === 'POST' || method === 'DELETE', 405, 'Method not allowed')
    const ids = bookList(bookIds)
    const { shelf, shelves } = await owned(client, id, 'Only the owner can change this collection')
    if (migration) check(eligible(client, shelf), 403, 'The destination is no longer an owned private collection')
    const books = await catalog.batch(client, ids)
    check(ids.every((book) => books.has(book)), 404, 'Book unavailable')
    const assign = method === 'POST'
    if (migration) check(migration.generation === generation(client, id) && migration.name === shelf.name,
      409, 'The destination collection changed')
    else edits?.run(client.user, id)
    const rows = await call(client, 'POST', 'books/shelves', {
      bookIds: ids,
      shelvesToAssign: assign ? [id] : [],
      shelvesToUnassign: assign ? [] : [id],
    })
    check(
      Array.isArray(rows) &&
        rows.length === ids.length &&
        rows.every((row) => ids.includes(row.id) && !!row.shelves?.some((member) => member.id === id) === assign),
      502,
    )
    if (!migration) return view(client, shelf, shelves.findIndex((item) => item.id === id), await visibleCount(client, id))
  }

  function eligible(client, shelf) {
    return shelf.userId === client.user && shelf.publicShelf === false && !sameName(shelf.name, koboName)
  }

  function privateName(client, name, except) {
    const owned = db.prepare('SELECT id,name FROM local_collections WHERE owner=?').all(client.user)
    check(!sameName(name, koboName) && !owned.some(row => row.id !== except && sameName(row.name, name)),
      400, 'Choose an unused collection name other than Kobo for “' + name + '”.')
  }

  function createImported(client, name, ids) {
    privateName(client, name)
    const target = Number(db.prepare('INSERT INTO local_collections(owner,name,public) VALUES(?,?,0)')
      .run(client.user, name).lastInsertRowid)
    const result = db.prepare(`INSERT INTO local_collection_books(collection,book)
      SELECT ?, b.id FROM json_each(?) selected JOIN visible_local_books b ON b.id=selected.value
      JOIN local_accounts a ON a.id=? WHERE a.admin=1 OR EXISTS (
        SELECT 1 FROM local_account_libraries WHERE account=a.id AND library=b.library)`)
      .run(target, JSON.stringify(ids), client.user)
    check(result.changes === ids.length, 409, 'Library access changed. Preview again.')
    return target
  }

  function hosted(target) {
    return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hosted_feeds'").get() &&
      db.prepare("SELECT 1 FROM hosted_feeds WHERE kind='collection' AND sourceId=?").get(target)
  }

  function undoImported(client, { target, name, added }) {
    if (!client.ingest || generation(client, target) || hosted(target)) return false
    const current = db.prepare('SELECT name FROM local_collections WHERE owner=? AND id=? AND public=0 AND icon IS NULL')
      .get(client.user, target)
    if (current?.name !== name) return false
    const ids = db.prepare('SELECT book FROM local_collection_books WHERE collection=? LIMIT 5001').all(target)
    const expected = new Set(added)
    if (ids.length !== expected.size || !ids.every(row => expected.has(row.book))) return false
    return db.prepare('DELETE FROM local_collections WHERE id=? AND owner=?').run(target, client.user).changes === 1
  }

  async function migrationTargets(client) {
    const shelves = await client.get('shelves')
    check(Array.isArray(shelves), 502)
    return shelves.filter(shelf => eligible(client, shelf)).map(({ id, name }) => ({ id, name }))
  }

  function generation(client, id) {
    return editGeneration?.get(client.user, id)?.generation ?? 0
  }

  async function migrationSnapshot(client, id) {
    const before = generation(client, id)
    const shelf = await read(client, id)
    check(eligible(client, shelf), 403, 'The destination is no longer an owned private collection')
    const response = await client.request('books/ids?' + new URLSearchParams({ facet: 'shelf:' + id }))
    if (!response.ok) {
      await response.body?.cancel()
      check(false, [401, 403, 404, 429].includes(response.status) ? response.status : 502, 'Collection unavailable')
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      check(bytes <= 512 * 1024, 413, 'Choose a smaller destination collection')
      chunks.push(chunk)
    }
    let ids
    try {
      ids = JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      check(false, 502, 'Collection membership unavailable')
    }
    check(Array.isArray(ids) && ids.length <= 20000 &&
      ids.every(book => Number.isSafeInteger(book) && book > 0) && ids.length === new Set(ids).size,
      502, 'Collection membership unavailable')
    const latest = await read(client, id)
    check(eligible(client, latest), 403, 'The destination is no longer an owned private collection')
    check(latest.name === shelf.name && latest.bookCount === ids.length,
      409, 'The full collection membership is unavailable or changed')
    check(before === generation(client, id), 409, 'The destination collection changed')
    return { name: latest.name, ids, generation: before, stamp: collectionSnapshot(latest.name, ids, before) }
  }

  return { list, detail, create, change, remove, membership, migrationTargets, migrationSnapshot, createImported, undoImported, privateName, hosted }
}
