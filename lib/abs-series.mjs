import { absFilter, absFinished } from './abs-catalog.mjs'
import { check, integer } from './common.mjs'

const maximum = 200
const members = 5000
const changed = 'Series changed. Refresh the library.'
const label = "CASE WHEN s.label<>'' THEN s.name||' ('||s.label||')' ELSE s.name END"
const sorts = new Map([
  ['name', `abs_order(max(${label}))`],
  ['numBooks', 'count(DISTINCT s.book)'],
  ['addedAt', 'min(s.added)'],
  ['lastBookAdded', 'max(s.added)'],
  ['lastBookUpdated', 'max(s.added)'],
  ['totalDuration', "total(json_extract(b.info,'$.durationMs'))"],
])
const order = 's.sequence IS NULL,s.sequence,s.added,s.book'
const ignorePrefix = name => name.replace(/^(the|a)\s+(.+)$/is, '$2, $1')

export function absSeries(db, native, catalog) {
  const cache = new Map()
  const statement = sql => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql)
  const matches = `s.library=$library AND ($q IS NULL OR instr(enve_fold(${label}),enve_fold($q))>0)`
  const summary = `s.id,max(${label}) name,min(s.added) first,max(s.added) last`

  function scope(user, library) {
    const account = native.account(user)
    check(account, 401)
    const ids = account.assignedLibraries.map(row => row.id)
    if (library) check(ids.includes(library), 404)
    return ids
  }

  function describe(row, library) {
    return {
      id: row.id, name: row.name, nameIgnorePrefix: ignorePrefix(row.name), description: null,
      addedAt: Date.parse(row.first), updatedAt: Date.parse(row.last), libraryId: String(library),
    }
  }

  async function list(client, verify, libraryId, query, preview = false) {
    const library = integer(libraryId)
    scope(client.user, library)
    const limit = integer(+(query.get('limit') ?? 50), 0, maximum) || maximum
    const page = integer(+(query.get('page') ?? 0), 0, Math.floor(1000000 / limit))
    const sortBy = query.get('sort') || 'name'
    check(sorts.has(sortBy), 400, 'Unsupported series sort')
    const sortDesc = query.get('desc') === '1' || query.get('desc') === 'true'
    const filterBy = query.get('filter') || undefined
    const filter = absFilter(filterBy, client.user, library)
    const where = filter.condition ? `${matches} AND s.id IN (
      SELECT f.id FROM abs_series f JOIN catalog_books b ON b.id=f.book
      WHERE f.library=$library GROUP BY f.id HAVING ${filter.all ? 'min' : 'max'}(${filter.condition}))` : matches
    const q = query.get('q')?.trim() || null
    check(!q || q.length <= 256)
    const include = (query.get('include') ?? '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean)

    const args = { $library: library, $q: q, ...filter.args }
    const total = statement(`SELECT count(DISTINCT s.id) n FROM abs_series s WHERE ${where}`).get(args).n
    const join = ' JOIN catalog_books b ON b.id=s.book'
    const rows = statement(`SELECT ${summary},count(*) numBooks,${sorts.get('totalDuration')} duration FROM abs_series s${join} WHERE ${where} GROUP BY s.id
      ORDER BY ${sorts.get(sortBy)}${sortDesc ? ' DESC' : ''},s.id LIMIT $limit OFFSET $offset`)
      .all({ ...args, $limit: limit, $offset: page * limit })
    const books = new Map(rows.map(row => [row.id, []]))
    const selected = 'FROM abs_series s WHERE s.library=$library AND s.id IN (SELECT value FROM json_each($ids))'
    const entries = statement(preview
      ? `SELECT id,book FROM (SELECT s.id,s.book,row_number() OVER (PARTITION BY s.id ORDER BY ${order}) n ${selected})
          WHERE n<=10 ORDER BY id,n`
      : `SELECT s.id,s.book ${selected} ORDER BY s.id,${order} LIMIT ${members + 1}`)
      .all({ $library: library, $ids: JSON.stringify([...books.keys()]) })
    check(entries.length <= members, 413, 'Choose a smaller series page.')
    for (const entry of entries) books.get(entry.id).push(entry.book)

    const ids = [...new Set(entries.map(entry => entry.book))]
    const items = new Map()
    let budget = 16 * 1024 * 1024
    for (let n = 0; n < ids.length; n += 50) {
      if (preview && budget < 0) break
      verify()
      const batch = ids.slice(n, n + 50)
      for (const item of await catalog.items(client, batch.map(id => ({ id })))) {
        budget -= Buffer.byteLength(JSON.stringify(item))
        if (preview && budget < 0) break
        check(budget >= 0, 413, 'Choose a smaller series page.')
        items.set(+item.id, item)
      }
      if (budget >= 0) for (const id of batch) check(items.get(id)?.libraryId === String(library), 409, changed)
    }
    verify()
    scope(client.user, library)

    const results = rows.map(row => {
      const series = books.get(row.id).map(id => items.get(id)).filter(Boolean)
      return {
        ...describe(row, library), books: series, numBooks: row.numBooks,
        totalDuration: preview ? row.duration / 1000 : series.reduce((sum, item) => sum + item.media.duration, 0),
      }
    })
    return {
      results, total, limit, page, sortBy, sortDesc, filterBy,
      minified: query.get('minified') === '1', include: include.join(','),
    }
  }

  function detail(client, verify, id, query, libraryId) {
    verify()
    const library = libraryId == null ? null : integer(libraryId)
    const assigned = scope(client.user, library)
    check(typeof id === 'string' && /^[0-9a-f]{64}$/.test(id), 404)
    const row = statement(`SELECT ${summary},s.library FROM abs_series s
      WHERE s.id=$id AND s.library IN (SELECT value FROM json_each($libraries)) GROUP BY s.library LIMIT 1`)
      .get({ $id: id, $libraries: JSON.stringify(library ? [library] : assigned) })
    check(row, 404, 'Series unavailable')
    const series = describe(row, row.library)
    const include = (query.get('include') ?? '').split(',').map(v => v.trim().toLowerCase())
    if (!include.includes('progress')) return series
    const entries = statement(`SELECT s.book,${absFinished} finished FROM abs_series s JOIN catalog_books b ON b.id=s.book
      WHERE s.id=$id AND s.library=$library ORDER BY ${order} LIMIT ${members + 1}`)
      .all({ $id: id, $library: row.library, $user: client.user })
    check(entries.length <= members, 413, 'Series too large')
    const libraryItemIds = entries.map(entry => String(entry.book))
    const libraryItemIdsFinished = entries.filter(entry => entry.finished).map(entry => String(entry.book))
    return {
      ...series,
      progress: { libraryItemIds, libraryItemIdsFinished, isFinished: libraryItemIdsFinished.length >= libraryItemIds.length },
    }
  }

  return { list, detail }
}
