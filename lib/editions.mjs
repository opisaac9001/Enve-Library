import { randomUUID } from 'node:crypto'
import { customFields, fieldFilter } from './custom-fields.mjs'
import { check, digest, integer, transaction } from './common.mjs'

export function editionIndex(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS edition_groups(
    book INTEGER PRIMARY KEY, main INTEGER NOT NULL, revision TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS edition_main ON edition_groups(main)`)
  const lookup = db.prepare('SELECT main FROM edition_groups WHERE book=?')
  return (book) => lookup.get(book)?.main ?? book
}

function matchReason(current, other) {
  const normal = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const names = (book) => [...book.authors, ...book.narrators].map(normal).filter(Boolean)
  const sameTitle = normal(current.title) === normal(other.title)
  const credits = names(other)
  const shared = names(current).some((name) => credits.includes(name))
  if (current.hardcoverBookId && current.hardcoverBookId === other.hardcoverBookId) return 'Same work on Hardcover'
  if (/(?:^|\/)OL\d+W$/.test(current.openlibraryId) && current.openlibraryId === other.openlibraryId)
    return 'Same work on Open Library'
  if (current.isbn13 && current.isbn13 === other.isbn13) return 'Same ISBN'
  if (sameTitle && shared) return 'Same title and author or narrator'
  if (sameTitle) return 'Same title'
}

export function bookEditions(db, catalog, reader) {
  const work = editionIndex(db)
  const combined = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='local_record_merges'").get() &&
    db.prepare('SELECT 1 FROM local_record_merges WHERE book=? OR main=?')
  const fields = customFields(db)
  db.exec(`CREATE TABLE IF NOT EXISTS edition_labels(
    book INTEGER PRIMARY KEY, editionName TEXT, firstPublished INTEGER, revision TEXT NOT NULL
  )`)
  const label = db.prepare('SELECT editionName, firstPublished FROM edition_labels WHERE book=?')
  const single = db.prepare('SELECT revision FROM edition_labels WHERE book=?')
  const members = db.prepare('SELECT book,revision FROM edition_groups WHERE main=? ORDER BY book')
  const save = db.prepare('INSERT OR REPLACE INTO edition_groups VALUES(?,?,?)')
  const any = db.prepare('SELECT 1 FROM edition_groups LIMIT 1')

  function group(id) {
    const main = work(integer(id))
    const rows = members.all(main)
    return {
      main,
      ids: rows.length ? rows.map((row) => row.book) : [id],
      revision: rows[0]?.revision ?? single.get(id)?.revision ?? digest('single:' + id),
    }
  }

  async function permissions(client) {
    const account = await client.get('users/me')
    check(account.id === client.user, 401)
    const p = account.permissions
    return {
      admin: p?.admin === true && !p.demoUser,
      editor: !!(p && !p.demoUser && (p.admin || p.canEditMetadata)),
    }
  }

  async function metadataFields(client, id, method, body) {
    check(method === 'GET' || method === 'PUT', 405)
    await catalog.detail(client, id)
    const { editor } = await permissions(client)
    if (method === 'GET') return fields.read(id, editor)
    check(editor, 403)
    return fields.replace(id, body)
  }

  function activity(user, book) {
    const { positions, audioPosition } = reader.snapshot(user, book)
    const recent = [positions[0]?.updatedAt, audioPosition?.updatedAt,
      book.readStatus?.status === 'read' && book.readStatus.updatedAt].filter(Boolean).sort().at(-1)
    return {
      recent, readingPercent: positions[0]?.percentage ?? null,
      listeningPercent: audioPosition?.percentage ?? null,
    }
  }

  function describe(user, book) {
    const { id, title, authors, formats, libraryName, publisher, publishedYear, narrators, language, readStatus } = book
    return { id, title, authors, formats, libraryName, publisher, publishedYear, narrators, language, readStatus,
      ...label.get(id), ...activity(user, book) }
  }

  async function repairOffer(client, current, visible) {
    const missing = current.ids.filter((key) => !visible.has(key))
    if (!missing.length) return
    // Grimmory omits both deleted and restricted records from batch results.
    const absent = await Promise.all(missing.map(async (key) => {
      const res = await client.request('books/' + key)
      await res.body?.cancel()
      return res.status === 404
    }))
    if (absent.every(Boolean))
      return { count: missing.length, revision: digest(current.revision + ':' + missing.join(',')) }
  }

  async function detail(client, id) {
    const current = group(id)
    const [visible, rights] = await Promise.all([catalog.batch(client, current.ids), permissions(client)])
    check(visible.has(id), 404)
    const repair = rights.admin ? await repairOffer(client, current, visible) : undefined
    check(current.revision === group(id).revision, 409, 'Editions changed')
    return { ...response(client, current, visible, rights.editor), repair }
  }

  function response(client, current, visible, permitted) {
    const items = current.ids.filter((key) => visible.has(key)).map((key) => describe(client.user, visible.get(key)))
    const mainId = visible.has(current.main) ? current.main : null
    items.sort((a, b) => Number(b.id === mainId) - Number(a.id === mainId) ||
      (b.recent ?? '').localeCompare(a.recent ?? '') || (b.publishedYear ?? 0) - (a.publishedYear ?? 0))
    const canEdit = permitted && items.length === current.ids.length && !combined?.get(current.main, current.main)
    return { items, mainId, canEdit, revision: canEdit ? current.revision : null }
  }

  async function search(client, id, body) {
    const current = await detail(client, id)
    check(current.canEdit, 403)
    const book = await catalog.detail(client, id)
    const page = integer(body.page ?? 0, 0, 100000)
    check(typeof body.query === 'string' && body.query.length <= 300)
    const query = body.query.trim()
    const size = query ? 10 : 25
    const result = await catalog.page(client, { query: query || book.title.slice(0, 300), pagination: { page, size } })
    if (!query && book.authors[0] && (book.hardcoverBookId || book.openlibraryId)) {
      const related = await catalog.page(client, { facets: { author: book.authors[0] }, pagination: { size: 50 } })
      result.items.push(...related.items)
    }
    const candidates = new Map()
    for (const candidate of result.items) {
      if (current.items.some((item) => item.id === candidate.id)) continue
      const reason = matchReason(book, candidate)
      if (!query && (!reason || reason === 'Same ISBN')) continue
      const target = group(candidate.id)
      if (target.ids.length + current.items.length > 10 || candidates.has(target.main)) continue
      candidates.set(target.main, { candidate, target, reason })
      if (!query && candidates.size === 8) break
    }
    const extra = [...candidates.values()].flatMap(({ target, candidate }) => target.ids.filter((key) => key !== candidate.id))
    const allowed = new Map()
    for (let i = 0; i < extra.length; i += 50)
      for (const [key, card] of await catalog.batch(client, extra.slice(i, i + 50))) allowed.set(key, card)
    const items = []
    for (const { candidate, target, reason } of candidates.values()) {
      if (!target.ids.every((key) => key === candidate.id || allowed.has(key))) continue
      if (group(candidate.id).revision !== target.revision) continue
      items.push({ ...describe(client.user, candidate), matchReason: reason,
        groupSize: target.ids.length, revision: target.revision,
        otherTitles: target.ids.filter((key) => key !== candidate.id).map((key) => allowed.get(key).title) })
    }
    return { page, hasMore: !!query && (page + 1) * size < result.total, items }
  }

  async function change(client, id, body) {
    const { action } = body
    const rights = await permissions(client)
    check(action === 'repair' ? rights.admin : rights.editor, 403)
    const current = group(id)
    const groups = [current]
    const ids = new Set(current.ids)
    if (action === 'add') {
      check(Array.isArray(body.picks) && body.picks.length >= 1 && body.picks.length < 10)
      for (const pick of body.picks) {
        const other = group(integer(pick?.id))
        for (const key of other.ids) ids.add(key)
        groups.push(other)
      }
    } else if (action !== 'repair') {
      check(['main', 'remove', 'describe'].includes(action))
      integer(body.id)
    }
    const all = [...ids]
    check(all.length <= 50, 400)
    const visible = await catalog.batch(client, all)
    check(visible.has(id), 404, 'Edition unavailable')
    if (action === 'repair') {
      const offer = await repairOffer(client, current, visible)
      check(offer && offer.revision === body.revision, 409, 'Reload editions')
    } else check(all.every((key) => visible.has(key)), 404, 'Edition unavailable')
    transaction(db, () => {
      for (const [i, target] of groups.entries()) {
        const expected = i ? body.picks[i - 1].revision : action === 'repair' ? current.revision : body.revision
        check(target.revision === expected && group(target.main).revision === expected, 409, 'Reload editions')
      }
      check(new Set(groups.map((item) => item.main)).size === groups.length, 400, 'Choose each group once')
      check(!all.some(key => combined?.get(key, key)), 409, 'Undo the duplicate combination before grouping editions.')
      check(ids.size <= 10, 400, 'A book can have up to ten editions')
      if (action !== 'add' && action !== 'repair') check(ids.has(body.id))
      if (action === 'describe') {
        const { editionName, firstPublished } = body
        check(typeof editionName === 'string' && editionName.length <= 100 && !/[\x00-\x1f\x7f]/.test(editionName))
        if (firstPublished !== null) integer(firstPublished, 1, visible.get(body.id).publishedYear ?? 9999)
        db.prepare('INSERT OR REPLACE INTO edition_labels VALUES(?,?,?,?)')
          .run(body.id, editionName.trim() || null, firstPublished, randomUUID())
      } else check(ids.size > 1)
      if (action === 'add' && body.mainId !== undefined) check(ids.has(integer(body.mainId)), 400, 'Choose a main edition in this group')
      if (action === 'remove' || action === 'repair') {
        const detach = db.prepare('DELETE FROM edition_groups WHERE book=?')
        for (const key of all) {
          if (action === 'remove' ? key !== body.id : visible.has(key)) continue
          ids.delete(key)
          detach.run(key)
        }
      }
      if (ids.size === 1) db.prepare('DELETE FROM edition_groups WHERE book=?').run([...ids][0])
      else {
        const main = action === 'main' ? body.id : action === 'add' && body.mainId !== undefined ? body.mainId
          : ids.has(current.main) ? current.main : Math.min(...ids)
        const revision = randomUUID()
        for (const key of ids) save.run(key, main, revision)
      }
    })
    return response(client, group(id), visible, true)
  }

  const memberships = db.prepare(`SELECT book,main FROM json_each(?) AS ids
    JOIN edition_groups ON book=ids.value`)

  async function page(client, input, library) {
    check(input.groupEditions === undefined || typeof input.groupEditions === 'boolean')
    const groupMatches = input.groupEditions && any.get()
    const rule = input.customField === undefined ? null : fieldFilter(input.customField)
    if (!groupMatches && !rule) return catalog.page(client, input, library)
    return catalog.page(client, input, library, async (params, page, size) => {
      const response = await client.request('books/ids?' + params)
      if (!response.ok) {
        await response.body?.cancel()
        check(false, [401, 403, 404, 429].includes(response.status) ? response.status : 502)
      }
      const chunks = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.length
        check(length <= 18 * 1024 * 1024, 422, 'Use a narrower filter')
        chunks.push(chunk)
      }
      let ids
      try {
        ids = JSON.parse(Buffer.concat(chunks).toString())
      } catch {
        check(false, 502)
      }
      check(Array.isArray(ids) && ids.every((id) => Number.isSafeInteger(id) && id > 0), 502)
      check(ids.length <= 1000000, 422, 'Use a narrower filter')
      if (rule) ids = fields.filter(ids, rule)
      const linked = new Map()
      if (groupMatches) {
        for (const row of memberships.iterate(JSON.stringify(ids))) linked.set(row.book, row.main)
      }
      const seen = new Set()
      const selected = new Map()
      let total = 0
      for (const id of ids) {
        const main = linked.get(id) ?? id
        if (!seen.has(main)) {
          if (total >= page * size && selected.size < size) selected.set(main, [])
          total++
          if (linked.has(id)) seen.add(main)
        }
        selected.get(main)?.push(id)
      }
      const batchIds = [...selected.values()].flat()
      const cards = new Map()
      for (let i = 0; i < batchIds.length; i += 50) {
        const batch = await catalog.batch(client, batchIds.slice(i, i + 50), input.shelf)
        for (const [id, card] of batch) if (!library || card.libraryId === library) cards.set(id, card)
      }
      const items = []
      for (const [main, groupIds] of selected) {
        const options = groupIds.map((id) => cards.get(id)).filter(Boolean)
        if (!options.length) continue
        if (options.length === 1) {
          items.push(options[0])
          continue
        }
        let preferred = options.find((book) => book.id === main) ?? options[0]
        let latest = ''
        for (const book of options) {
          const { recent } = activity(client.user, book)
          if (recent && recent > latest) {
            preferred = book
            latest = recent
          }
        }
        items.push({ ...preferred, editionCount: options.length })
      }
      return { page, size, total, items }
    })
  }

  return { detail, search, change, page, metadataFields, work }
}
