import { check } from './common.mjs'
import { conversion } from './ebook-conversion.mjs'

const pageSize = 100
const maxBooks = 5000
const maxBytes = 16 * 1024 ** 2
const maxShelves = 200
const changed = 'The source library changed. Preview it again.'
const invalid = 'Unexpected library response. Check the configured server and its version.'
const statuses = {
  UNREAD: 'unread', READING: 'reading', RE_READING: 'rereading', READ: 'read', PAUSED: 'on_hold', ABANDONED: 'abandoned',
}
const fileTypes = { EPUB: 'epub', PDF: 'pdf', MOBI: 'mobi', AZW3: 'azw3', FB2: 'fb2', AUDIOBOOK: 'audiobook' }

const id = value => Number.isSafeInteger(value) && value > 0
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clean = (value, limit) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, limit).toWellFormed() : ''

export function grimmoryInstant(value) {
  if (typeof value !== 'string' || value.length > 40 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined
  // Jackson writes Instant with up to nanosecond precision.
  const ms = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'))
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

function format(file) {
  if (!object(file)) return ''
  const extension = clean(file.extension, 12).toLowerCase().replace(/^\./, '')
  const value = /^[a-z0-9]+$/.test(extension) ? extension : Object.hasOwn(fileTypes, file.bookType) ? fileTypes[file.bookType] : ''
  return conversion.formats.includes(value) ? 'epub' : value
}

function privateShelves(book, userId, names) {
  if (!Array.isArray(book.shelves)) return []
  const result = []
  for (const shelf of book.shelves) {
    if (!object(shelf) || shelf.userId !== userId || shelf.publicShelf !== false || !id(shelf.id)) continue
    const name = clean(shelf.name, 100)
    if (!name || name.toLowerCase() === 'kobo' || result.some(entry => entry.id === shelf.id)) continue
    check(!names.has(shelf.id) || names.get(shelf.id) === name, 409, changed)
    check(result.length < 100, 413, 'Choose up to 100 private shelves per book.')
    names.set(shelf.id, name)
    result.push({ id: shelf.id, name })
  }
  check(names.size <= maxShelves, 413, 'Choose a source account with up to 200 private shelves.')
  return result
}

function historyRow(book, userId, names) {
  const metadata = object(book.metadata) ? book.metadata : {}
  const editions = [book.primaryFile, ...(Array.isArray(book.alternativeFormats) ? book.alternativeFormats : [])].filter(Boolean)
  check(editions.length <= 50 && editions.every(file => id(file.id)) &&
    new Set(editions.map(file => file.id)).size === editions.length, 502, invalid)
  const files = editions.map(file => ({
    id: file.id, format: format(file), kind: file.bookType, role: file === book.primaryFile ? 'primary' : 'alternative',
  }))
  const authors = Array.isArray(metadata.authors)
    ? [...new Set(metadata.authors.slice(0, 80).map(name => clean(name, 300)).filter(Boolean))] : []
  const narrator = clean(metadata.narrator, 300)
  const year = typeof metadata.publishedDate === 'string' && /^(\d{4})-\d{2}-\d{2}$/.exec(metadata.publishedDate)?.[1]
  const status = Object.hasOwn(statuses, book.readStatus) ? statuses[book.readStatus] : undefined
  const rating = Number.isInteger(book.personalRating) && book.personalRating >= 1 && book.personalRating <= 10
    ? book.personalRating / 2 : undefined
  const finished = grimmoryInstant(book.dateFinished)
  const collections = privateShelves(book, userId, names)
  const row = {
    id: book.id,
    title: clean(metadata.title, 400) || clean(book.title, 400),
    authors,
    narrators: narrator ? [narrator] : [],
    publisher: clean(metadata.publisher, 300),
    language: clean(metadata.language, 100),
    publishedYear: year ? Number(year) : undefined,
    seriesIndex: Number.isFinite(metadata.seriesNumber) ? metadata.seriesNumber : undefined,
    isbn13: clean(metadata.isbn13, 32),
    isbn10: clean(metadata.isbn10, 32),
    files,
    formats: [...new Set(files.map(file => file.format).filter(Boolean))],
    readStatus: status && { status },
    rating,
    finishedDates: finished && [finished],
    collections: collections.length ? collections : undefined,
  }
  for (const key of Object.keys(row)) if (row[key] === undefined || row[key] === '') delete row[key]
  return row
}

export async function grimmoryHistory(get, libraryId, userId, locations) {
  check(id(libraryId) && id(userId), 400)
  const books = []
  let editions = 0
  const skipped = { statuses: 0, sessions: 0, ...(locations && { marks: 0, positions: 0 }) }
  const seen = new Set()
  const names = new Map()
  let bytes = 64
  let total
  for (let page = 0; total === undefined || page * pageSize < total; page++) {
    const data = await get('books/page?facet=library:' + libraryId + '&sort=addedOn&size=' + pageSize + '&page=' + page)
    const count = data?.page?.totalElements
    check(Number.isSafeInteger(count) && count >= 0 && data.page.number === page && data.page.size === pageSize &&
      Array.isArray(data.content), 502, invalid)
    if (total === undefined) {
      check(count, 404, 'This source library is empty.')
      check(count <= maxBooks, 413, 'Choose a source library with up to 5,000 books.')
      total = count
    }
    check(count === total && data.content.length === Math.min(pageSize, total - page * pageSize), 409, changed)
    for (const book of data.content) {
      check(object(book) && id(book.id) && book.libraryId === libraryId, 502, invalid)
      check(!seen.has(book.id), 409, changed)
      seen.add(book.id)
      const row = historyRow(book, userId, names)
      if (book.readStatus && book.readStatus !== 'UNSET' && !row.readStatus) skipped.statuses++
      editions += Math.max(1, row.files.length)
      check(editions <= maxBooks, 413, 'Choose up to 5,000 editions.')
      if (locations) await locations(book, row, skipped)
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1
      check(bytes <= maxBytes, 413, 'Choose a source library with less than 16 MiB of reading history.')
      books.push(row)
    }
  }
  return { schema: 'enve-catalog-v1', books, skipped }
}
