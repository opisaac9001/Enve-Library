import { setImmediate } from 'node:timers/promises'
import { destinationFilter } from './catalog-import-matches.mjs'
import { check, integer } from './common.mjs'

const maxTargets = 20000
const pageSize = 100

export async function destinationLibrary(client, id) {
  const libraries = await client.get('libraries')
  check(Array.isArray(libraries), 502)
  const match = libraries.find(row => row.id === id)
  check(match && typeof match.name === 'string', 404, 'Destination library unavailable')
  return match
}

async function scanLocal(books, client, library, signal, source) {
  const keep = destinationFilter(source)
  const ids = []
  let seen = 0
  let page = client.importPage(library, 0)
  const { total, last } = page
  const changed = 'The destination catalog changed. Preview again.'
  while (true) {
    check(!signal.aborted, 408, 'The library scan timed out')
    for (const row of page.rows) if (keep(row)) ids.push(row.id)
    check(ids.length <= maxTargets, 413, 'Too many possible matches. Choose a smaller export.')
    seen += page.rows.length
    check(seen <= total, 409, changed)
    if (page.done) {
      check(seen === total && page.total === total && page.last === last, 409, changed)
      break
    }
    await setImmediate()
    page = client.importPage(library, page.rows.at(-1).id)
  }
  const rows = new Map()
  for (let start = 0; start < ids.length; start += 50) {
    if (start) await setImmediate()
    check(!signal.aborted, 408, 'The library scan timed out')
    const batch = ids.slice(start, start + 50)
    const booksById = await books.duplicateBatch(client, batch)
    for (const id of batch) {
      const book = booksById.get(id)
      check(book?.libraryId === library, 409, changed)
      rows.set(id, book)
    }
  }
  return rows
}

export async function scanDestination(books, client, id, signal, source) {
  if (client.importPage) return scanLocal(books, client, id, signal, source)
  const rows = new Map()
  let total
  for (let page = 0; total === undefined || page * pageSize < total; page++) {
    check(!signal.aborted, 408, 'The library scan timed out')
    const result = await books.duplicatePage(client, { library: id, page, signal })
    check(result.total <= maxTargets, 413, 'Choose a destination library with up to 20,000 books')
    total ??= result.total
    check(total === result.total && result.items.length === Math.min(pageSize, total - page * pageSize),
      409, 'The destination catalog changed. Preview again.')
    for (const book of result.items) {
      check(!rows.has(book.id), 409, 'The destination catalog changed. Preview again.')
      rows.set(book.id, book)
    }
  }
  return rows
}

export function importSelections(value, limit = 5000) {
  check(Array.isArray(value) && value.length > 0 && value.length <= limit, 400, 'Choose at least one matched book')
  const seenRows = new Set()
  const seenBooks = new Set()
  return value.map(entry => {
    check(entry && typeof entry === 'object')
    const row = integer(entry.row, 0, 4999)
    const bookId = integer(entry.bookId)
    check(!seenRows.has(row) && !seenBooks.has(bookId), 400, 'Map each destination book once')
    seenRows.add(row)
    seenBooks.add(bookId)
    return { row, bookId }
  }).sort((a, b) => a.row - b.row)
}

export function canChoose(item, id) {
  return item && (item.target?.id === id || item.candidates?.some(candidate => candidate.id === id))
}
