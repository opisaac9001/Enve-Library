import { check, digest, integer } from './common.mjs'
import { decode, encode, siloScope } from './silo-catalog.mjs'
import { fold } from './contributors.mjs'

const vocabulary = { authors: 'authors', narrators: 'narrator', series: 'seriesName', genres: 'categories', tags: 'tags',
  languages: 'language' }
const facets = { author: 'authors', narrator: 'narrator', series: 'seriesName', genre: 'categories', tag: 'tags',
  language: 'language', original_language: 'language' }
const groupings = { author: 'authors', narrator: 'narrator', series: 'seriesName' }
const common = ['library_id', 'type', 'scope', 'source', 'skip_technical', 'image_size']
const accepted = {
  '/catalog/filters': new Set(common),
  '/catalog/filters/search': new Set([...common, 'facet', 'q', 'limit']),
  '/catalog/audiobook-groups': new Set([...common, 'group_by', 'sort', 'order', 'q', 'limit', 'cursor', 'skip_total']),
}
const vocabularyLimit = 1000

export function siloFacets(db) {
  return function (account, path, query) {
    const allowed = accepted[path]
    check(allowed, 404, 'Not found')
    for (const key of new Set(query.keys())) {
      check(allowed.has(key), 400, 'Unsupported catalog parameter: ' + key)
      check(query.getAll(key).length === 1 && query.get(key).length <= (key === 'cursor' ? 2048 : 256), 400,
        'Invalid catalog parameter')
    }
    const given = key => query.get(key) ?? undefined
    if (given('scope') !== undefined) check(['home', 'library'].includes(given('scope')), 400, 'Unsupported catalog scope')
    if (given('source') !== undefined) check(given('source') === 'query', 400, 'Unsupported catalog source')
    for (const key of ['skip_technical', 'skip_total'])
      if (given(key) !== undefined) check(['true', 'false'].includes(given(key)), 400, 'Invalid ' + key)

    const { args, bind, where } = siloScope(account, given)
    if (path === '/catalog/audiobook-groups') where.push("b.type='AUDIOBOOK'")

    const limit = (fallback, max) => {
      const raw = given('limit')
      if (raw === undefined) return fallback
      check(/^\d{1,4}$/.test(raw), 400, 'Invalid limit')
      return integer(Number(raw), 1, max)
    }
    const search = () => {
      const q = given('q')
      return q === undefined ? '' : fold(q).trim()
    }
    // One row per distinct folded value per book, so repeated credits on a book count once.
    const values = field => `SELECT k, min(name) name, count(DISTINCT book) n FROM (
      SELECT b.id book, trim(e.value) name, enve_fold(trim(e.value)) k
      FROM catalog_books b, json_each(b.metadata,'$.${field}') e WHERE ${where.join(' AND ')} AND e.type='text')
      WHERE k<>'' GROUP BY k`
    const wordStart = q => `(substr(k,1,length(${q}))=${q} OR instr(k,' '||${q})>0)`

    if (path === '/catalog/filters') {
      const result = { genres: [], studios: [], networks: [], countries: [], original_languages: [], content_ratings: [],
        authors: [], narrators: [], series: [], tags: [], languages: [] }
      for (const [key, field] of Object.entries(vocabulary))
        result[key] = db.prepare(`${values(field)} ORDER BY k LIMIT ${vocabularyLimit}`).all(args).map(row => row.name)
      result.original_languages = result.languages
      return result
    }

    if (path === '/catalog/filters/search') {
      const facet = given('facet')
      check(facet !== undefined && Object.hasOwn(facets, facet), 400, 'Unsupported facet')
      const size = limit(50, 200)
      const q = search()
      const filter = q ? 'WHERE ' + wordStart(bind(q)) : ''
      const rank = q ? `substr(k,1,length(${bind(q)}))<>${bind(q)},` : ''
      const rows = db.prepare(`SELECT name, n FROM (${values(facets[facet])}) ${filter}
        ORDER BY ${rank} n DESC, k LIMIT ${bind(size + 1)}`).all(args)
      return { values: rows.slice(0, size).map(row => ({ value: row.name, count: row.n })), values_has_more: rows.length > size }
    }

    const groupBy = given('group_by') ?? 'author'
    check(Object.hasOwn(groupings, groupBy), 400, 'Unsupported group_by')
    check((given('sort') ?? 'name') === 'name', 400, 'Unsupported sort')
    const order = given('order') ?? 'asc'
    check(order === 'asc' || order === 'desc', 400, 'Unsupported order')
    const size = limit(50, 200)
    const q = search()
    const fingerprint = digest(JSON.stringify([account.id, groupBy, where, args, q, order])).slice(0, 24)
    const filters = q ? [wordStart(bind(q))] : []
    const source = values(groupings[groupBy])
    const total = given('skip_total') === 'true' ? undefined
      : db.prepare(`SELECT count(*) total FROM (${source}) ${filters.length ? 'WHERE ' + filters[0] : ''}`).get(args).total
    const cursor = given('cursor')
    if (cursor !== undefined) {
      const state = decode(cursor)
      check(state.f === fingerprint && typeof state.k === 'string', 400, 'Cursor does not match this query')
      filters.push(`k${order === 'asc' ? '>' : '<'}${bind(state.k)}`)
    }
    const rows = db.prepare(`SELECT k, name, n FROM (${source}) ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
      ORDER BY k ${order.toUpperCase()} LIMIT ${bind(size + 1)}`).all(args)
    const shown = rows.slice(0, size)
    return {
      items: shown.map(row => ({ name: row.name, count: row.n, item_count: row.n })),
      page: rows.length > size ? { has_more: true, next_cursor: encode({ f: fingerprint, k: shown.at(-1).k }) } : { has_more: false },
      total,
    }
  }
}
