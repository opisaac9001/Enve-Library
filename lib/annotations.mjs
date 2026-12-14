import { check, integer, timestamp, transaction } from './common.mjs'
import { editTime, markIdentity, trashAnnotation } from './marks.mjs'
import { annotationPassages } from './annotation-passages.mjs'
import { sendAnnotations } from './annotation-export.mjs'

const order = new Map([
  ['createdAt', 'createdAt'], ['book', 'bookTitle COLLATE NOCASE'], ['color', 'color'],
  ['origin', 'origin'], ['updatedAt', 'updatedAt'],
])
const styles = ['highlight', 'underline', 'strikethrough', 'squiggly', 'invert']
const fold = (input) => (input ?? '').normalize('NFC').toLowerCase()

function queryScope(query, facets) {
  const status = query.get('status') ?? 'active'
  const page = integer(+(query.get('page') ?? 1), 1, 1000000)
  const pageSize = integer(+(query.get('pageSize') ?? 25), 1, 100)
  const book = query.has('bookId') ? integer(+query.get('bookId')) : null
  const by = order.get(query.get('sortBy') ?? 'createdAt')
  const dir = query.get('sortDir') ?? 'desc'
  check(['active', 'trashed'].includes(status) && by && ['asc', 'desc'].includes(dir))
  const clauses = [status === 'trashed' ? 'deletedAt IS NOT NULL' : 'deletedAt IS NULL']
  const args = []
  const term = (query.get(facets ? 'q' : 'search') ?? '').trim()
  check(term.length <= 200)
  if (term) {
    const fields = facets ? ['bookTitle', 'author'] : ['text', 'note', 'chapterTitle', 'bookTitle', 'author']
    const match = fields.map((field) => 'instr(enve_fold(' + field + '),?) > 0')
    args.push(...fields.map(() => fold(term)))
    if (facets && query.has('selectedId')) {
      match.push('bookId=?')
      args.push(integer(+query.get('selectedId')))
    }
    clauses.push('(' + match.join(' OR ') + ')')
  }
  if (query.has('chapter')) {
    const chapter = query.get('chapter')
    check(chapter.length <= 500)
    clauses.push('instr(enve_fold(chapterTitle),?) > 0')
    args.push(fold(chapter))
  }
  for (const [key, field] of [['origins', 'origin'], ['colors', 'color'], ['styles', 'style']]) {
    if (!query.get(key)) continue
    const values = query.get(key).split(',').map((value) => fold(value.trim()))
    check(values.length <= 30 && values.every((value) => value && value.length <= 60))
    clauses.push('lower(' + field + ') IN (' + values.map(() => '?').join(',') + ')')
    args.push(...values)
  }
  for (const [key, field] of [['hasNote', 'note'], ['starred', 'starredAt']]) {
    if (!query.has(key)) continue
    check(['true', 'false'].includes(query.get(key)))
    clauses.push(field + (query.get(key) === 'true' ? ' IS NOT NULL' : ' IS NULL'))
  }
  if (query.get('needsReview') === 'true') clauses.push("positionStatus <> 'exact'")
  for (const key of ['dateFrom', 'dateTo']) {
    if (!query.get(key)) continue
    const raw = query.get(key)
    const start = key === 'dateFrom'
    const value = /^\d{4}-\d\d-\d\d$/.test(raw) ? raw + (start ? 'T00:00:00Z' : 'T23:59:59.999Z') : raw
    clauses.push(start ? 'createdAt >= ?' : 'createdAt <= ?')
    args.push(timestamp(value))
  }
  const sort = ' ORDER BY ' + by + ' ' + dir + ', id ' + dir
  return { where: clauses.join(' AND '), args, sort, page, pageSize, book }
}

function item(row) {
  const data = JSON.parse(row.data)
  return {
    ...data, id: row.id, bookId: row.bookId, bookTitle: row.bookTitle, author: row.author,
    jumpFileId: data.bookFileId, jumpFileFormat: row.format, highlightedAt: data.createdAt,
    deletedAt: data.deletedAt ?? null, starredAt: data.starredAt ?? null,
    origin: row.origin, positionStatus: row.positionStatus,
  }
}

const source = `WITH visible AS (
  SELECT json_extract(value,'$[0]') AS bookId, json_extract(value,'$[1]') AS edition,
    json_extract(value,'$[2]') AS bookTitle, json_extract(value,'$[3]') AS author,
    json_extract(value,'$[4]') AS format
  FROM json_each(?)
), records AS (
  SELECT m.id, m.data, v.bookId, v.bookTitle, v.author, v.format,
    m.data->>'text' AS text, m.data->>'note' AS note, m.data->>'chapterTitle' AS chapterTitle,
    m.data->>'color' AS color, m.data->>'style' AS style, coalesce(m.data->>'origin','enve') AS origin,
    m.data->>'createdAt' AS createdAt, m.data->>'deletedAt' AS deletedAt,
    m.data->>'starredAt' AS starredAt, m.data->>'updatedAt' AS updatedAt,
    CASE WHEN m.data->>'page' IS NOT NULL OR m.data->>'$.locator.text.highlight' IS NOT NULL
      OR m.data->>'$.locator.locations.cssSelector' IS NOT NULL OR m.data->>'$.locator.locations.fragments[0]' IS NOT NULL
      THEN 'exact' ELSE 'approximate' END AS positionStatus
  FROM visible v CROSS JOIN marks m
  WHERE m.user=? AND m.book=v.bookId AND m.edition=v.edition AND m.kind='annotations'
)`

export function annotations(db, catalog) {
  db.function('enve_fold', { deterministic: true }, fold)
  const find = db.prepare("SELECT * FROM marks WHERE user=? AND kind='annotations' AND id=?")
  const save = db.prepare('UPDATE marks SET identity=?, data=? WHERE id=?')
  const conflict = db.prepare("SELECT id FROM marks WHERE user=? AND book=? AND kind='annotations' AND edition=? AND identity=?")
  const books = db.prepare("SELECT DISTINCT book FROM marks WHERE user=? AND kind='annotations' LIMIT 2501")

  async function visible(client, ids) {
    check(ids.length <= 2500, 413, 'Filter your highlights by book')
    const editions = []
    for (let i = 0; i < ids.length; i += 50) {
      const batch = await catalog.batch(client, ids.slice(i, i + 50))
      for (const book of batch.values()) {
        const author = book.authors.join(', ')
        for (const file of book.files) {
          if (file.kind !== 'AUDIOBOOK') editions.push([book.id, file.version, book.title, author, file.format])
        }
      }
    }
    return JSON.stringify(editions)
  }

  function change(user, row, action, body) {
    const data = JSON.parse(row.data)
    if (action === 'purge') {
      check(data.deletedAt, 409, 'Move this highlight to trash first')
      db.prepare('DELETE FROM marks WHERE id=?').run(row.id)
      return true
    }
    if (action === 'trash') {
      if (data.deletedAt) return false
      trashAnnotation(db, row.id, data)
      return true
    }
    if (!!data.deletedAt !== (action === 'restore')) return false
    let identity = row.identity
    const at = editTime(data)
    if (action === 'restore') {
      identity = markIdentity(data)
      check(!conflict.get(user, row.book, row.edition, identity), 409, 'This passage already has a highlight')
      delete data.deletedAt
    } else if (action === 'restyle') {
      if (body.style) data.style = body.style
      if (body.color) data.color = body.color
    } else {
      if (!!data.starredAt === (action === 'star')) return false
      data.starredAt = action === 'star' ? at : null
    }
    data.updatedAt = at
    save.run(identity, JSON.stringify(data), row.id)
    return true
  }

  async function mutate(client, body, single) {
    const { ids, action, style, color } = body
    check(Array.isArray(ids) && ids.length && ids.length <= 500)
    check(['trash', 'restore', 'restyle', 'star', 'unstar'].includes(action) || (single && action === 'purge'))
    if (action === 'restyle') {
      check((style || color) && (style == null || styles.includes(style)) &&
        (color == null || (typeof color === 'string' && /^#[a-f0-9]{6}$/i.test(color))))
    }
    const selected = [...new Set(ids.map((id) => integer(id)))]
    const targets = selected.map((id) => find.get(client.user, id))
    check(targets.every(Boolean), 404)
    const editions = await visible(client, [...new Set(targets.map((row) => row.book))])
    const allowed = new Set(JSON.parse(editions).map((row) => row[1]))
    check(targets.every((row) => allowed.has(row.edition)), 404)
    return transaction(db, () => {
      let affected = 0
      for (const target of targets) {
        const row = find.get(client.user, target.id)
        check(row && row.edition === target.edition && row.data === target.data, 409, 'Highlights changed during this request')
        if (change(client.user, row, action, body)) affected++
      }
      if (!single) return { affected }
      if (action === 'restore') return item(db.prepare(source + ' SELECT * FROM records WHERE id=?')
        .get(editions, client.user, selected[0]))
    })
  }

  async function get(client, id) {
    const row = find.get(client.user, id)
    check(row, 404)
    const editions = await visible(client, [row.book])
    const result = db.prepare(source + ' SELECT * FROM records WHERE id=? AND deletedAt IS NULL')
      .get(editions, client.user, id)
    check(result, 404)
    return item(result)
  }

  async function list(client, query, path, res) {
    const facets = path === 'annotations/books'
    const { where, args, sort, page, pageSize, book } = queryScope(query, facets)
    const ids = book ? [book] : books.all(client.user).map((row) => row.book)
    const editions = await visible(client, ids)
    const sql = source + ', matches AS (SELECT * FROM records WHERE ' + where + ') '
    const values = [editions, client.user, ...args]
    if (facets) {
      const limit = integer(+(query.get('limit') ?? 50), 1, 50)
      const selected = query.has('selectedId') ? integer(+query.get('selectedId')) : null
      return db.prepare(sql + `SELECT bookId,bookTitle,author,count(*) AS count FROM matches
        GROUP BY bookId ORDER BY bookId=? DESC, max(createdAt) DESC, bookId LIMIT ?`).all(...values, selected, limit)
    }
    if (path === 'annotations/export') {
      const rows = db.prepare(sql + 'SELECT * FROM matches' + sort + ' LIMIT 10001').iterate(...values)
      return sendAnnotations(res, query.get('format') ?? 'md', rows.map(item))
    }
    const { total, books: count, withNotes } = db.prepare(sql +
      'SELECT count(*) total,count(DISTINCT bookId) books,count(note) withNotes FROM matches').get(...values)
    const originBreakdown = db.prepare(sql + 'SELECT origin,count(*) count FROM matches GROUP BY origin ORDER BY count DESC, origin').all(...values)
    const stats = { books: count, withNotes, originBreakdown }
    const items = db.prepare(sql + 'SELECT * FROM matches' + sort + ' LIMIT ? OFFSET ?')
      .all(...values, pageSize, (page - 1) * pageSize).map(item)
    return { items, total, page, pageSize, stats }
  }

  const active = db.prepare(source + ' SELECT * FROM records WHERE id=? AND deletedAt IS NULL')
  async function activeEdition(client, id) {
    const row = find.get(client.user, id)
    check(row, 404)
    const book = (await catalog.batch(client, [row.book])).get(row.book)
    check(book, 404)
    const data = JSON.parse(row.data)
    const file = book.files.find(f => f.version === row.edition && f.id === data.bookFileId)
    check(file, 404)
    const currentEdition = JSON.stringify([[book.id, file.version, book.title, book.authors.join(', '), file.format]])
    const record = active.get(currentEdition, client.user, id)
    check(record, 404)
    check(record.data === row.data, 409, 'This highlight has changed')
    return { row, book, file, data, mark: item(record) }
  }

  async function passages(client, id, cursor, selection) {
    const { row, book, file, data, mark } = await activeEdition(client, id)
    check(mark.positionStatus === 'approximate' && (!selection || selection.expectedUpdatedAt === data.updatedAt),
      409, 'This highlight has changed')
    const result = await annotationPassages(client, book, file, mark, cursor, selection)
    const editions = await visible(client, [row.book])
    check(JSON.parse(editions).some(entry => entry[1] === row.edition), 404)
    return transaction(db, () => {
      const current = find.get(client.user, id)
      check(current?.data === row.data && current.edition === row.edition, 409, 'This highlight has changed')
      if (!selection) return result
      const updated = { ...data, ...result, updatedAt: editTime(data) }
      const identity = markIdentity(updated)
      check(!conflict.get(client.user, row.book, row.edition, identity), 409, 'This passage already has a highlight')
      save.run(identity, JSON.stringify(updated), id)
      return item(active.get(editions, client.user, id))
    })
  }

  return { get, list, mutate, passages, activeEdition }
}
