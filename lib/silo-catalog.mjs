import { check, digest, integer } from './common.mjs'
import { fold } from './contributors.mjs'
import { siloCard } from './silo-items.mjs'

const kinds = { ebook: "b.type IN ('EPUB','PDF')", audiobook: "b.type='AUDIOBOOK'" }
const shelves = { ebooks: 'ebook', audiobooks: 'audiobook' }
const accepted = new Set(['library_id', 'type', 'q', 'sort', 'order', 'limit', 'cursor', 'groups', 'match',
  'name_prefix', 'skip_total', 'image_size', 'scope', 'source'])
const year = "nullif(CAST(substr(coalesce(b.metadata->>'$.publishedDate',''),1,4) AS INTEGER),0)"
const author = "CAST(json_extract(b.metadata,'$.authors[0]') AS TEXT)"
const sorts = {
  title: { empty: "b.metadata->>'$.title' IS NULL", key: "enve_fold(coalesce(b.metadata->>'$.title',''))", text: true },
  added_at: { empty: '0', key: 'b.added', text: true },
  year: { empty: year + ' IS NULL', key: `coalesce(${year},0)`, text: false },
  author: { empty: `coalesce(${author},'')=''`, key: `enve_fold(coalesce(${author},''))`, text: true },
}
const sortAliases = { sort_title: 'title', recently_added: 'added_at' }
const textOps = new Set(['is', 'is_not', 'contains', 'not_contains'])
const fields = {
  genre: ['categories', textOps], author: ['authors', textOps], narrator: ['narrator', textOps],
  series: ['seriesName', textOps], tag: ['tags', textOps], language: ['language', new Set(['is', 'is_not'])],
  title: ['title', new Set([...textOps, 'begins_with', 'ends_with'])],
}
const fieldAliases = { genres: 'genre', authors: 'author', narrators: 'narrator', tags: 'tag', languages: 'language',
  original_language: 'language', sort_title: 'title' }
const comparisons = { gt: '>', gte: '>=', lt: '<', lte: '<=' }
const textTests = {
  is: 'enve_fold(v.value)=w.value', contains: 'instr(enve_fold(v.value),w.value)>0',
  begins_with: 'substr(enve_fold(v.value),1,length(w.value))=w.value',
  ends_with: 'substr(enve_fold(v.value),-length(w.value))=w.value',
}

const text = (value, max = 256) => {
  check(typeof value === 'string' && value.length <= max, 400, 'Invalid catalog parameter')
  return value
}
export const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

export function decode(cursor) {
  text(cursor, 16384)
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString())
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  check(false, 400, 'Invalid cursor')
}

function list(value, max = 50) {
  const values = Array.isArray(value) ? value : [value]
  check(values.length >= 1 && values.length <= max, 400, 'Invalid rule value')
  return values
}

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function siloScope(account, given) {
  const args = {}
  let count = 0
  const bind = value => {
    const name = '$p' + count++
    args[name] = value
    return name
  }
  const where = [`b.library IN (SELECT value FROM json_each(${bind(JSON.stringify(account.assignedLibraries.map(l => l.id)))}))`,
    `b.type IN ('EPUB','PDF','AUDIOBOOK')`]

  const library = given('library_id')
  if (library !== undefined) {
    const match = /^(ebooks|audiobooks)-(\d{1,15})$/.exec(text(library))
    check(match && account.assignedLibraries.some(l => String(l.id) === match[2]), 404, 'Library not found')
    where.push(`b.library=${bind(Number(match[2]))}`, kinds[shelves[match[1]]])
  }

  const type = given('type')
  if (type !== undefined) {
    const types = [...new Set(text(type).split(',').map(value => value.trim()))]
    check(types.every(value => Object.hasOwn(kinds, value)), 400, 'Unsupported catalog type')
    where.push('(' + types.map(value => kinds[value]).join(' OR ') + ')')
  }
  return { args, bind, where }
}

function compile(account, params, collection) {
  check(plain(params), 400, 'Invalid catalog query')
  for (const [key, value] of Object.entries(params))
    check(value == null || accepted.has(key), 400, 'Unsupported catalog parameter: ' + key)
  const given = key => params[key] ?? undefined
  if (given('scope') !== undefined) check(['home', 'library'].includes(given('scope')), 400, 'Unsupported catalog scope')
  if (given('source') !== undefined) check(given('source') === 'query', 400, 'Unsupported catalog source')
  if (given('skip_total') !== undefined) check([true, false, 'true', 'false'].includes(given('skip_total')), 400, 'Invalid skip_total')

  const { args, bind, where } = siloScope(account, given)
  const user = bind(account.id)
  if (collection?.selection) {
    const { where: clause, values } = collection.selection
    let index = 0
    where.push(clause.replaceAll('?', () => bind(values[index++])))
  }
  const members = collection && !collection.selection ? `JOIN local_collection_books m ON m.book=b.id AND m.collection=${bind(collection.id)}
    LEFT JOIN (SELECT book,min(position) position FROM local_playlist_entries WHERE collection=${bind(collection.id)} GROUP BY book)
      sequence ON sequence.book=b.id` : ''
  const from = `FROM catalog_books b ${members}
    LEFT JOIN local_file_originals o ON o.book=b.id
    LEFT JOIN playback p ON b.type='AUDIOBOOK' AND p.user=${user} AND p.book=b.id
      AND p.version=silo_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)
    LEFT JOIN reader_state r ON r.user=${user} AND r.book=b.id AND b.type!='AUDIOBOOK'
    LEFT JOIN progress e ON e.user=${user} AND e.book=b.id AND b.type!='AUDIOBOOK'
      AND e.version=silo_version(b.id,b.type,b.name,coalesce(o.bytes,b.bytes),b.added)`
  const watched = "coalesce(p.state->>'$.completed',r.status='read' OR e.data->>'$.text.percentage'>=100,0)"
  const started = "coalesce(p.state->>'$.globalPositionMs',e.data->>'$.text.percentage',0)>0"
  const q = given('q')
  if (q !== undefined && text(q).trim()) {
    where.push(`EXISTS (SELECT 1 FROM json_tree(b.metadata) v WHERE v.type='text' AND instr(enve_fold(v.value),${bind(fold(q))})>0)`)
  }

  const prefix = given('name_prefix')
  if (prefix !== undefined && text(prefix).trim()) {
    where.push(textRule('title', 'begins_with', fold(prefix)))
  }

  function textRule(field, op, values) {
    const negated = op === 'is_not' || op === 'not_contains'
    const test = textTests[op === 'is_not' ? 'is' : op.replace(/^not_/, '')]
    const clause = `EXISTS (SELECT 1 FROM json_each(b.metadata,'$.${fields[field][0]}') v, json_each(${bind(JSON.stringify([values].flat()))}) w
      WHERE v.type='text' AND ${test})`
    return negated ? 'NOT ' + clause : clause
  }

  function yearRule(op, value) {
    const number = entry => {
      const parsed = typeof entry === 'string' && /^\d{1,4}$/.test(entry) ? Number(entry) : entry
      return integer(parsed, 0, 9999)
    }
    if (op === 'is' || op === 'is_not') {
      const years = bind(JSON.stringify(list(value).map(number)))
      return op === 'is' ? `${year} IN (SELECT value FROM json_each(${years}))`
        : `(${year} IS NULL OR ${year} NOT IN (SELECT value FROM json_each(${years})))`
    }
    if (op === 'between') {
      check(Array.isArray(value) && value.length === 2, 400, 'Invalid rule value')
      const [low, high] = value.map(number)
      check(low <= high, 400, 'Invalid rule value')
      return `${year} BETWEEN ${bind(low)} AND ${bind(high)}`
    }
    check(Object.hasOwn(comparisons, op), 400, 'Unsupported rule operator')
    return `${year} ${comparisons[op]} ${bind(number(value))}`
  }

  let ruleCount = 0
  function rule(entry) {
    check(++ruleCount <= 50, 400, 'Too many catalog rules')
    check(plain(entry) && Object.keys(entry).every(key => ['field', 'op', 'value'].includes(key)), 400, 'Invalid catalog rule')
    const field = Object.hasOwn(fieldAliases, text(entry.field)) ? fieldAliases[entry.field] : entry.field
    const op = text(entry.op)
    if (field === 'watched' || field === 'in_progress') {
      check((op === 'is' || op === 'is_not') && typeof entry.value === 'boolean', 400, 'Invalid status filter')
      const condition = field === 'watched' ? watched : '(' + started + ' AND NOT ' + watched + ')'
      return (entry.value === (op === 'is') ? '' : 'NOT ') + condition
    }
    if (field === 'year') return yearRule(op, entry.value)
    if (field === 'type') {
      check(op === 'is' || op === 'is_not', 400, 'Unsupported rule operator')
      const types = list(entry.value, 2)
      check(types.every(value => typeof value === 'string' && Object.hasOwn(kinds, value)), 400, 'Unsupported catalog type')
      const clause = '(' + types.map(value => kinds[value]).join(' OR ') + ')'
      return op === 'is' ? clause : 'NOT ' + clause
    }
    check(Object.hasOwn(fields, field), 400, 'Unsupported rule field: ' + field)
    check(fields[field][1].has(op), 400, 'Unsupported rule operator')
    const values = list(entry.value).map(value => fold(text(value)))
    check(values.every(Boolean), 400, 'Invalid rule value')
    return textRule(field, op, values)
  }

  const combine = (match, clauses) => {
    check(match === undefined || match === 'all' || match === 'any', 400, 'Invalid match')
    return clauses.length ? '(' + clauses.join(match === 'any' ? ' OR ' : ' AND ') + ')' : null
  }

  let groups = given('groups')
  if (typeof groups === 'string') {
    text(groups, 16384)
    try {
      groups = JSON.parse(groups)
    } catch {
      check(false, 400, 'Invalid catalog groups')
    }
  }
  if (groups !== undefined) {
    check(Array.isArray(groups) && groups.length <= 20, 400, 'Invalid catalog groups')
    const clauses = groups.map(group => {
      check(plain(group) && Array.isArray(group.rules) && group.rules.length <= 50 &&
        Object.keys(group).every(key => key === 'match' || key === 'rules'), 400, 'Invalid catalog group')
      return combine(group.match, group.rules.map(rule))
    }).filter(Boolean)
    const clause = combine(given('match'), clauses)
    if (clause) where.push(clause)
  } else combine(given('match'), [])

  const requested = text(given('sort') ?? collection?.sort ?? (collection ? 'position' : '-added_at'))
  const sortName = requested.replace(/^-/, '')
  const sortKey = Object.hasOwn(sortAliases, sortName) ? sortAliases[sortName] : sortName
  const sort = collection && sortKey === 'position'
    ? collection.selection ? { empty: '0', key: 'b.id', text: false }
      : { empty: 'sequence.position IS NULL', key: 'coalesce(sequence.position,b.id)', text: false }
    : Object.hasOwn(sorts, sortKey) && sorts[sortKey]
  check(sort, 400, 'Unsupported catalog sort')
  const order = given('order') ?? (given('sort') ? undefined : collection?.order) ?? (requested.startsWith('-') || sortName === 'recently_added' ? 'desc' : 'asc')
  check(order === 'asc' || order === 'desc', 400, 'Unsupported catalog order')

  return { args, bind, where, from, sort, sortKey, order, given, watched }
}

export function siloCatalog(db) {
  const shelf = db.prepare(`SELECT EXISTS(SELECT 1 FROM catalog_books b WHERE b.library=$library AND ${kinds.ebook}) ebook,
    EXISTS(SELECT 1 FROM catalog_books b WHERE b.library=$library AND ${kinds.audiobook}) audiobook`)
  const newest = db.prepare('SELECT coalesce(max(id),0) id FROM local_books')

  function libraries(account) {
    const items = []
    for (const { id, name } of account.assignedLibraries) {
      const present = shelf.get({ $library: id })
      if (present.ebook) items.push({ id: `ebooks-${id}`, type: 'ebooks', name: `${name} Ebooks` })
      if (present.audiobook) items.push({ id: `audiobooks-${id}`, type: 'audiobooks', name: `${name} Audiobooks` })
    }
    return { items, page: { has_more: false } }
  }

  function page(account, params, collection) {
    const { args, bind, where, from, sort, sortKey, order, given, watched } = compile(account, params, collection)
    const rawLimit = given('limit') ?? 50
    const limit = integer(typeof rawLimit === 'string' && /^\d{1,4}$/.test(rawLimit) ? Number(rawLimit) : rawLimit, 1, 500)

    const filter = where.join(' AND ')
    const fingerprint = digest(JSON.stringify([account.id, collection, filter, args, sortKey, order])).slice(0, 24)
    let fence = newest.get().id
    let at = null
    const cursor = given('cursor')
    if (cursor !== undefined) {
      const state = decode(cursor)
      check(state.f === fingerprint && Number.isSafeInteger(state.fence) && state.fence >= 0, 400, 'Cursor does not match this query')
      fence = state.fence
      if (state.at !== undefined) {
        const [empty, key, id] = Array.isArray(state.at) && state.at.length === 3 ? state.at : []
        check((empty === 0 || empty === 1) && typeof key === (sort.text ? 'string' : 'number') &&
          Number.isSafeInteger(id), 400, 'Invalid cursor')
        at = { empty, key, id }
      }
    }
    const fenced = `${filter} AND b.id<=${bind(fence)}`
    const total = db.prepare('SELECT count(*) total ' + from + ' WHERE ' + fenced).get(args).total

    let seek = ''
    if (at) {
      const direction = order === 'asc' ? '>' : '<'
      const [empty, key, id] = [bind(at.empty), bind(at.key), bind(at.id)]
      seek = `WHERE silo_empty>${empty} OR (silo_empty=${empty} AND (silo_key${direction}${key}
        OR (silo_key=${key} AND id${direction}${id})))`
    }
    const rows = db.prepare(`SELECT * FROM (SELECT b.*, p.state silo_state, e.data->>'$.text.percentage' silo_percentage,
      ${watched} silo_finished, (${sort.empty})+0 silo_empty, ${sort.key} silo_key
      ${from} WHERE ${fenced}) ${seek}
      ORDER BY silo_empty, silo_key ${order.toUpperCase()}, id ${order.toUpperCase()} LIMIT ${bind(limit + 1)}`).all(args)

    const more = rows.length > limit
    const shown = rows.slice(0, limit)
    const last = shown.at(-1)
    const items = shown.map(row => {
      const item = siloCard(row)
      const state = row.silo_state && JSON.parse(row.silo_state)
      if (state && !state.resetAt) {
        item.user_state = { position_seconds: state.globalPositionMs / 1000, duration_seconds: state.totalDurationMs / 1000, played: state.completed }
        item.sort_metrics.progress_ratio = state.percentage / 100
      } else if (item.type === 'ebook' && (row.silo_percentage != null || row.silo_finished)) {
        item.user_state = { played: !!row.silo_finished }
        item.sort_metrics.progress_ratio = (row.silo_percentage ?? 100) / 100
      }
      return item
    })
    return {
      items,
      page: more ? { has_more: true, next_cursor: encode({ f: fingerprint, fence, at: [last.silo_empty, last.silo_key, last.id] }) }
        : { has_more: false },
      total, total_exact: true, window_cursor: encode({ f: fingerprint, fence }),
    }
  }

  return { libraries, page }
}

export function smartSelection(account, definition, writing = false) {
  check(plain(definition) && JSON.stringify(definition).length <= 16384 &&
    Object.keys(definition).every(key => ['match', 'groups', 'media_scope', 'library_ids', 'sort', 'limit'].includes(key)),
    400, 'Invalid smart query')
  const { groups = [], match, media_scope: type, library_ids: libraries = [], sort = {}, limit } = definition
  check(Array.isArray(groups) && plain(sort) && Object.keys(sort).every(key => ['field', 'order'].includes(key)))
  check(type === undefined || ['', 'ebook', 'audiobook'].includes(type))
  check(Object.values(sort).every(value => typeof value === 'string'))
  check(Array.isArray(libraries) && libraries.length <= 100)
  if (limit != null) integer(limit, 1, 1000000)
  const query = compile(account, { groups, match, type: type || undefined, sort: sort.field || undefined, order: sort.order || undefined })
  const { args, from, where, bind, sortKey, order } = query
  if (libraries.length) {
    const ids = libraries.map(id => {
      const parts = /^(?:(ebooks|audiobooks)-)?([1-9]\d{0,14})$/.exec(String(id))
      check(parts && ['string', 'number'].includes(typeof id), 400, 'Invalid library')
      if (writing) check(account.assignedLibraries.some(row => row.id === +parts[2]), 404, 'Unknown library')
      return { kind: parts[1] ?? '', id: +parts[2] }
    })
    where.push(`EXISTS (SELECT 1 FROM json_each(${bind(JSON.stringify(ids))}) l
      WHERE l.value->>'$.id'=b.library AND (l.value->>'$.kind'='' OR l.value->>'$.kind'=
        CASE WHEN b.type='AUDIOBOOK' THEN 'audiobooks' ELSE 'ebooks' END))`)
  }
  const direction = order.toUpperCase()
  const ordering = `(${query.sort.empty}),${query.sort.key} ${direction},b.id ${direction}`
  const sql = `SELECT b.id ${from} WHERE ${where.join(' AND ')}` +
    (limit == null ? '' : ` ORDER BY ${ordering} LIMIT ${bind(limit)}`)
  const values = []
  const ids = sql.replace(/\$p\d+/g, key => {
    values.push(args[key])
    return '?'
  })
  return { selection: { where: 'b.id IN (' + ids + ')', values }, sort: sortKey, order, ordering }
}
