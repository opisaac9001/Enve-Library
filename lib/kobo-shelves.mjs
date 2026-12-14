import { check, digest, integer, transaction } from './common.mjs'

function selection(ids, choices) {
  check(Array.isArray(ids) && ids.length <= 50 && new Set(ids).size === ids.length)
  const allowed = new Set(choices.map((row) => row.id))
  for (const id of ids) check(allowed.has(integer(id)), 404, 'Shelf unavailable')
  return ids
}

function options(rows, selected) {
  const ids = new Set(selected)
  return rows.map(({ id, name }) => ({ id, name, selected: ids.has(id) }))
}

export function koboShelves(db, catalog, scopes) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kobo_sources(
      user INTEGER PRIMARY KEY, revision INTEGER NOT NULL, collections TEXT NOT NULL, scopes TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kobo_managed(
      user INTEGER NOT NULL, shelf INTEGER NOT NULL, book INTEGER NOT NULL, PRIMARY KEY(user, shelf, book)
    );
    CREATE TABLE IF NOT EXISTS kobo_shelf_receipts(
      device INTEGER PRIMARY KEY REFERENCES device_keys(id) ON DELETE CASCADE,
      cursor TEXT, sent TEXT NOT NULL, removed TEXT NOT NULL
    );
  `)
  const settings = db.prepare('SELECT * FROM kobo_sources WHERE user=?')
  const save = db.prepare('INSERT OR REPLACE INTO kobo_sources VALUES(?,?,?,?)')
  const receipt = db.prepare('SELECT * FROM kobo_shelf_receipts WHERE device=?')
  const offer = db.prepare('INSERT OR REPLACE INTO kobo_shelf_receipts VALUES(?,?,?,?)')
  const managed = db.prepare('SELECT book FROM kobo_managed WHERE user=? AND shelf=?')
  const claim = db.prepare('INSERT OR IGNORE INTO kobo_managed VALUES(?,?,?)')
  const release = db.prepare('DELETE FROM kobo_managed WHERE user=? AND shelf=? AND book=?')
  const syncing = new Map()

  function choices(user, shelves) {
    const saved = settings.get(user)
    const collections = shelves.filter((item) => item.userId === user && item.name !== 'Kobo')
    return {
      revision: saved?.revision ?? 0,
      collections: options(collections, JSON.parse(saved?.collections ?? '[]')),
      smartScopes: options(scopes.list({ user }), JSON.parse(saved?.scopes ?? '[]')),
    }
  }

  async function configure(client, body) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    check(account.permissions?.admin || account.permissions?.canSyncKobo, 403)
    const shelves = await client.get('shelves')
    const current = choices(client.user, shelves)
    if (body === undefined) return current
    check(body && Object.keys(body).every((field) => ['revision', 'collections', 'smartScopes'].includes(field)))
    check(integer(body.revision, 0) === current.revision, 409, 'Kobo choices changed. Reopen reader connections.')
    const collections = selection(body.collections, current.collections)
    const smart = selection(body.smartScopes, current.smartScopes)
    save.run(client.user, current.revision + 1, JSON.stringify(collections), JSON.stringify(smart))
    return choices(client.user, shelves)
  }

  async function reconcile(client) {
    const user = client.user
    const shelves = await client.get('shelves')
    const target = shelves.find((row) => row.userId === user && row.name === 'Kobo')
    check(target, 409, 'Set up the Kobo shelf in Grimmory')
    const sources = choices(user, shelves)
    const savedRules = sources.smartScopes.filter(scope => scope.selected).map(scope => scopes.get(client, scope.id))
    const wanted = new Set()
    let pages = 0
    async function members(input) {
      const ids = new Set()
      const seen = new Set()
      let total
      for (let page = 0; ; page++) {
        check(++pages <= 250, 422, 'Kobo selection exceeds the sync page limit')
        const result = await catalog.page(client, { ...input, pagination: { page, size: 100 } })
        total ??= result.total
        check(Number.isSafeInteger(total) && total >= 0 && total === result.total, 502)
        for (const book of result.items) {
          seen.add(book.id)
          const primary = book.files.find((file) => file.role === 'primary')
          if (primary?.kind === 'EPUB' && !primary.folder) ids.add(book.id)
        }
        if ((page + 1) * 100 >= total) {
          check(seen.size === total, 502, 'Shelf changed while syncing. Sync again.')
          return ids
        }
        check(result.items.length === 100, 502)
      }
    }
    const groups = new Map()
    async function include(tag, name, input) {
      const ids = await members(input)
      for (const id of ids) wanted.add(id)
      groups.set(tag, { name, ids })
    }
    for (const shelf of sources.collections) {
      if (shelf.selected) await include('BL-S-' + shelf.id, shelf.name, { shelf: shelf.id })
    }
    for (const scope of savedRules) await include('ENVE-S-' + scope.id, scope.name, scope.rules)
    const native = await members({ shelf: target.id })
    const owned = managed.all(user, target.id).map(({ book }) => book)
    const add = [...wanted].filter((id) => !native.has(id))
    const remove = owned.filter((id) => native.has(id) && !wanted.has(id))
    function unchanged() {
      check(settings.get(user)?.revision === sources.revision, 409, 'Kobo choices changed. Sync again.')
      for (const scope of savedRules)
        check(scopes.revision(client, scope.id) === scope.revision, 409, 'Smart shelf changed. Sync again.')
    }
    unchanged()
    for (const id of owned) if (!native.has(id) && !wanted.has(id)) release.run(user, target.id, id)
    for (const [ids, assign] of [[add, true], [remove, false]]) {
      for (let start = 0; start < ids.length; start += 50) {
        unchanged()
        const bookIds = ids.slice(start, start + 50)
        // Persist ownership before a request that may succeed even if its response is lost.
        if (assign) transaction(db, () => {
          for (const id of bookIds) claim.run(user, target.id, id)
        })
        const response = await client.post('books/shelves', {
          bookIds, shelvesToAssign: assign ? [target.id] : [], shelvesToUnassign: assign ? [] : [target.id],
        })
        check(Array.isArray(response) && bookIds.every((id) => {
          const row = response.find((book) => book.id === id)
          return row && !!row.shelves?.some((shelf) => shelf.id === target.id) === assign
        }), 502, 'Kobo shelf update incomplete')
        if (!assign) for (const id of bookIds) release.run(user, target.id, id)
      }
    }
    unchanged()
    return [...groups].filter(([, group]) => group.ids.size).map(([Id, group]) => {
      const Items = Array.from(group.ids, (id) => ({ Type: 'ProductRevisionTagItem', RevisionId: String(id) }))
      return { ChangedTag: { Tag: { Id, Name: group.name, Type: 'UserTag', Items } } }
    })
  }

  function prepare(client) {
    if (!settings.get(client.user)) return null
    if (!syncing.has(client.user))
      syncing.set(client.user, reconcile(client).finally(() => syncing.delete(client.user)))
    return syncing.get(client.user)
  }

  function render(secret, page, tags, cursor, next, lastPage) {
    const key = db.prepare("SELECT id FROM device_keys WHERE secret=? AND kind='kobo' AND expires>?")
      .get(digest(secret), Date.now())
    check(key, 401)
    const prior = receipt.get(key.id)
    const confirmed = Boolean(cursor && prior?.cursor === digest(cursor))
    const sent = new Map(JSON.parse(prior?.sent ?? '[]'))
    const removed = new Set(confirmed ? [] : JSON.parse(prior?.removed ?? '[]'))
    const entries = []
    for (const entry of page) {
      const id = entry.ChangedTag?.Tag?.Id ?? entry.DeletedTag?.Tag?.Id
      if (!/^BL-S-\d+$/.test(id)) entries.push(entry)
      else if (!prior) removed.add(id)
    }

    // Carry the last acknowledged snapshot through intermediate pages.
    const token = next && digest(next)
    if (!lastPage) {
      offer.run(key.id, confirmed ? token : null, JSON.stringify([...sent]), JSON.stringify([...removed]))
      return entries
    }
    const current = new Map()
    for (const entry of tags) {
      const id = entry.ChangedTag.Tag.Id
      const hash = digest(JSON.stringify(entry))
      current.set(id, hash)
      removed.delete(id)
      if (!confirmed || sent.get(id) !== hash) entries.push(entry)
    }
    for (const id of sent.keys()) if (!current.has(id)) removed.add(id)
    for (const Id of removed) entries.push({ DeletedTag: { Tag: { Id } } })
    offer.run(key.id, token, JSON.stringify([...current]), JSON.stringify([...removed]))
    return entries
  }

  return { configure, prepare, render }
}
