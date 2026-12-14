import { check, integer } from './common.mjs'

const views = { author: 'abs_authors', narrator: 'abs_narrators' }
const unpaged = 10000
const pageLimit = 200
const maxBooks = 2000
const maxBytes = 16 * 1024 * 1024
const changed = 'Library changed. Refresh the library.'
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const display = (name, label) => label ? `${name} (${label})` : name

function lastFirst(name) {
  const parts = name.trim().split(/\s+/)
  return parts.length < 2 || name.includes(',') ? name : `${parts.pop()}, ${parts.join(' ')}`
}

export function absPeople(db, native, catalog) {
  db.function('abs_last_first', { deterministic: true }, lastFirst)
  const sorts = new Map([
    ['name', 'abs_order(display)'], ['lastFirst', 'abs_order(abs_last_first(name))'],
    ['addedAt', 'earliest'], ['updatedAt', 'latest'], ['numBooks', 'books'],
  ])
  const counts = new Map()
  const pages = new Map()
  for (const [role, view] of Object.entries(views)) {
    const people = `WITH people AS (SELECT id,min(name) name,min(label) label,
        min(CASE WHEN label<>'' THEN name||' ('||label||')' ELSE name END) display,
        count(DISTINCT book) books,min(added) earliest,max(added) latest
      FROM ${view} WHERE library=$library GROUP BY id)
      SELECT %s FROM people WHERE $term IS NULL OR instr(enve_fold(display),enve_fold($term))>0`
    counts.set(role, db.prepare(people.replace('%s', 'count(*) n')))
    for (const [sort, field] of sorts) {
      for (const desc of [false, true]) pages.set(`${role} ${sort} ${desc}`, db.prepare(people.replace('%s', 'id,name,label,books,earliest,latest') +
        ` ORDER BY ${field}${desc ? ' DESC' : ''},enve_fold(display),id LIMIT $limit OFFSET $offset`))
    }
  }
  const person = db.prepare(`SELECT min(name) name,min(label) label,min(added) earliest,max(added) latest
    FROM abs_authors WHERE id=$id AND library IN (SELECT value FROM json_each($libraries))`)
  const books = db.prepare(`SELECT a.book,a.library FROM abs_authors a JOIN catalog_books b ON b.id=a.book
    WHERE a.id=$id AND a.library IN (SELECT value FROM json_each($libraries))
    GROUP BY a.book ORDER BY enve_fold(json_extract(b.metadata,'$.title')),a.book LIMIT ${maxBooks + 1}`)
  const series = db.prepare(`SELECT book,library,id,name,label,sequence FROM abs_series
    WHERE book IN (SELECT value FROM json_each($books)) AND library IN (SELECT value FROM json_each($libraries))
    ORDER BY id,book LIMIT ${maxBooks + 1}`)

  function assigned(client) {
    const account = native.account(client.user)
    check(account, 401)
    return account.assignedLibraries.map(row => row.id)
  }

  function list(client, verify, libraryId, query, role) {
    check(Object.hasOwn(views, role), 404)
    verify()
    const library = integer(libraryId)
    check(assigned(client).includes(library), 404)
    const term = query.get('q')?.trim() || null
    check(!term || term.length <= 256)
    const limit = query.get('limit') ? integer(+query.get('limit'), 0, pageLimit) : 0
    const page = limit ? integer(+(query.get('page') ?? 0), 0, Math.floor(1000000 / limit)) : 0
    const sort = sorts.has(query.get('sort')) ? query.get('sort') : 'name'
    const desc = query.get('desc') === '1' || query.get('desc') === 'true'
    const total = counts.get(role).get({ $library: library, $term: term }).n
    check(limit || total <= unpaged, 413, `Request a page of ${role}s.`)
    const rows = pages.get(`${role} ${sort} ${desc}`).all({ $library: library, $term: term, $limit: limit || unpaged, $offset: page * limit })
    const results = rows.map(row => {
      const name = display(row.name, row.label)
      if (role === 'narrator') return { id: row.id, name, numBooks: row.books }
      return {
        id: row.id, asin: null, name, description: null, imagePath: null, libraryId: String(library),
        addedAt: Date.parse(row.earliest) || 0, updatedAt: Date.parse(row.latest) || 0,
        numBooks: row.books, lastFirst: display(lastFirst(row.name), row.label),
      }
    })
    if (!limit) return { [role + 's']: results }
    return {
      results, total, limit, page, sortBy: query.get('sort') ?? undefined, sortDesc: desc,
      filterBy: query.get('filter') ?? undefined, minified: query.get('minified') === '1',
      include: query.get('include') ?? undefined,
    }
  }

  async function detail(client, verify, id, query) {
    check(typeof id === 'string' && /^[0-9a-f]{64}$/.test(id), 404)
    const include = new Set((query.get('include') ?? '').split(','))
    const items = include.has('items')
    const grouped = items && include.has('series')
    function snapshot() {
      verify()
      const libraries = assigned(client)
      const args = { $id: id, $libraries: JSON.stringify(libraries) }
      const author = person.get(args)
      check(author.name != null, 404)
      const rows = books.all(args)
      check(rows.length <= maxBooks, 413, 'This author has too many items to list.')
      return { libraries, author, rows }
    }
    const initial = snapshot()
    const { libraries, author, rows } = initial
    const home = libraries.find(library => rows.some(row => row.library === library)) ?? libraries[0]
    const result = {
      id, asin: null, name: display(author.name, author.label), description: null, imagePath: null,
      libraryId: String(home), addedAt: Date.parse(author.earliest) || 0, updatedAt: Date.parse(author.latest) || 0,
    }
    if (!items) return result

    const allowed = new Set(libraries.map(String))
    const found = []
    let budget = maxBytes
    for (let n = 0; n < rows.length; n += 50) {
      verify()
      for (const item of await catalog.items(client, rows.slice(n, n + 50).map(row => ({ id: row.book })))) {
        check(allowed.has(item.libraryId), 409, changed)
        budget -= Buffer.byteLength(JSON.stringify(item))
        check(budget >= 0, 413, 'This author has too many items to list.')
        found.push(item)
      }
    }
    let links = []
    if (grouped) {
      links = series.all({ $books: JSON.stringify(found.map(item => +item.id)), $libraries: JSON.stringify(libraries) })
      check(links.length <= maxBooks, 413, 'This author has too many series to list.')
    }
    check(JSON.stringify(initial) === JSON.stringify(snapshot()), 409, changed)
    result.libraryItems = found
    if (!grouped) return result

    const byId = new Map(found.map(item => [item.id, item]))
    const groups = new Map()
    for (const link of links) {
      const item = byId.get(String(link.book))
      if (!item || item.libraryId !== String(link.library)) continue
      const name = display(link.name, link.label)
      const sequence = link.sequence == null ? null : String(link.sequence)
      const entry = { ...item, media: { ...item.media, metadata: { ...item.media.metadata,
        series: { id: link.id, name, nameIgnorePrefix: name, sequence } } } }
      budget -= Buffer.byteLength(JSON.stringify(entry))
      check(budget >= 0, 413, 'This author has too many items to list.')
      if (!groups.has(link.id)) groups.set(link.id, { id: link.id, name, items: [] })
      groups.get(link.id).items.push(entry)
    }
    for (const group of groups.values()) {
      group.items.sort((a, b) => {
        const x = a.media.metadata.series.sequence
        const y = b.media.metadata.series.sequence
        return (x == null) - (y == null) || (x != null && Number(x) - Number(y)) ||
          collator.compare(a.media.metadata.title, b.media.metadata.title)
      })
    }
    result.series = [...groups.values()].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
    return result
  }

  return { list, detail }
}
