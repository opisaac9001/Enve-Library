import { names, plainText, publicationDate } from './calibre-opf.mjs'
import { check } from './common.mjs'
import { calibreMetadata } from './calibre-history.mjs'

const maxBooks = 100000
const pageSize = 500
const maxTitle = 300
const maxList = 80
const maxLanguages = 10
const maxComment = 128 * 1024
const base = {
  books: ['id', 'title'], authors: ['id', 'name'], books_authors_link: ['book', 'author'],
  data: ['book', 'format'], identifiers: ['book', 'type', 'val'],
}
const optional = {
  publisher: { publishers: ['id', 'name'], books_publishers_link: ['id', 'book', 'publisher'] },
  series: { series: ['id', 'name'], books_series_link: ['id', 'book', 'series'] },
  language: { languages: ['id', 'lang_code'], books_languages_link: ['id', 'book', 'lang_code', 'item_order'] },
  tags: { tags: ['id', 'name'], books_tags_link: ['id', 'book', 'tag'] },
  pages: { books_pages_link: ['book', 'pages', 'needs_scan'] },
  comments: { comments: ['id', 'book', 'text'] },
}
const text = value => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().toWellFormed() : ''

function schema(db) {
  const wanted = [...Object.keys(base), ...Object.values(optional).flatMap(Object.keys)]
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(wanted)).map(row => row.name))
  const columns = table => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name))
  const has = group => Object.entries(group).every(([table, names]) => {
    if (!tables.has(table)) return false
    const present = columns(table)
    return names.every(name => present.has(name))
  })
  check(has(base), 400, 'Choose a complete Calibre metadata.db backup.')
  const books = columns('books')
  return {
    pubdate: books.has('pubdate'), seriesIndex: books.has('series_index'),
    ...Object.fromEntries(Object.entries(optional).map(([key, group]) => [key, has(group)])),
  }
}

const linked = (value, from, order, limit) => `SELECT book, value FROM (SELECT l.book AS book, ${value} AS value,
  row_number() OVER (PARTITION BY l.book ORDER BY ${order}) AS n FROM ${from} WHERE l.book IN (SELECT value FROM json_each(?)))
  WHERE n <= ${limit} ORDER BY book, n`

function statements(db, present) {
  const prepare = (key, ...query) => present[key] ? db.prepare(linked(...query)) : null
  return {
    page: db.prepare(`SELECT id, ${present.pubdate ? 'pubdate' : 'NULL AS pubdate'},
      ${present.seriesIndex ? 'series_index' : 'NULL AS series_index'} FROM books WHERE id > ? ORDER BY id LIMIT ${pageSize}`),
    publisher: prepare('publisher', 'p.name', 'books_publishers_link l JOIN publishers p ON p.id = l.publisher', 'l.id', 1),
    series: prepare('series', 's.name', 'books_series_link l JOIN series s ON s.id = l.series', 'l.id', 1),
    language: prepare('language', 'g.lang_code', 'books_languages_link l JOIN languages g ON g.id = l.lang_code',
      'l.item_order, l.id', maxLanguages),
    tags: prepare('tags', 't.name', 'books_tags_link l JOIN tags t ON t.id = l.tag', 'l.id', maxList),
    pages: prepare('pages', 'CASE WHEN l.needs_scan=0 THEN l.pages END', 'books_pages_link l', 'l.book', 1),
    comments: prepare('comments', `substr(l.text, 1, ${maxComment})`, 'comments l', 'l.id', 1),
  }
}

function grouped(statement, list) {
  const values = new Map()
  if (!statement) return values
  for (const { book, value } of statement.all(list)) (values.get(book) ?? values.set(book, []).get(book)).push(value)
  return values
}

function published(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]|$)/.exec(typeof value === 'string' ? value.trim() : '')
  return publicationDate(match)
}

function language(values = []) {
  return values.map(text).find(value =>
    value.length <= 10 && /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(value) && value.toLowerCase() !== 'und')
}

export function* calibreCatalog(db, skipped) {
  check(db !== null && typeof db === 'object' && typeof db.prepare === 'function')
  const present = schema(db)
  const { count } = db.prepare('SELECT count(*) AS count FROM books').get()
  check(count, 400, 'This Calibre library has no books.')
  check(count <= maxBooks, 413, 'Choose a Calibre library with up to 100,000 books.')
  const query = statements(db, present)
  let after = 0
  for (;;) {
    const rows = query.page.all(after)
    if (!rows.length) return
    check(rows.every(row => Number.isSafeInteger(row.id) && row.id > after), 400, 'Check the Calibre book numbers.')
    after = rows.at(-1).id
    const ids = rows.map(row => row.id)
    const list = JSON.stringify(ids)
    const { titles, authors, formats, identifiers } = calibreMetadata(db, ids)
    const publishers = grouped(query.publisher, list)
    const series = grouped(query.series, list)
    const languages = grouped(query.language, list)
    const tags = grouped(query.tags, list)
    const pages = grouped(query.pages, list)
    const comments = grouped(query.comments, list)
    for (const { id, pubdate, series_index: index } of rows) {
      const title = text(titles.get(id))
      if (!title || title.length > maxTitle) {
        skipped.titles++
        continue
      }
      const publisher = names((publishers.get(id) ?? []).map(text), 240)[0]
      const name = names((series.get(id) ?? []).map(text), 240)[0]
      const code = language(languages.get(id))
      const pageCount = pages.get(id)?.[0]
      const comment = comments.get(id)?.[0]
      const description = typeof comment === 'string' ? plainText(comment) : undefined
      const { isbn10, isbn13, externalIds = {} } = identifiers.get(id) ?? {}
      yield {
        title,
        authors: names((authors.get(id) ?? []).map(text), 120),
        formats: [...(formats.get(id) ?? [])],
        tags: names((tags.get(id) ?? []).map(text), 100, false),
        ...(Number.isSafeInteger(pageCount) && pageCount > 0 && pageCount <= 1000000 && { pageCount }),
        ...(publisher && { publisher }),
        ...(code && { language: code }),
        ...(description && { description }),
        ...published(pubdate),
        ...(name && { series: name,
          ...(typeof index === 'number' && Number.isFinite(index) && index >= 0 && index <= 100000 && { seriesIndex: index }) }),
        ...(isbn10 && { isbn10 }),
        ...(isbn13 && { isbn13 }),
        ...(Object.keys(externalIds).length && { externalIds }),
      }
    }
  }
}
