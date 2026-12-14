import { listeningOffsets } from './activity.mjs'
import { check, digest } from './common.mjs'
import { fingerprint, isbn } from './duplicate-matches.mjs'
import { readingStatuses } from './reader-state.mjs'
import { readPositionTransfer } from './position-transfer.mjs'
import { readPortableMarks } from './mark-transfer.mjs'

const maxRows = 5000
const maxSuggestions = 12
const maxRecords = 20000
const strongFields = ['isbn', 'asin', 'audibleId', 'hardcoverId', 'googleId', 'applebooksId']
const strongLabels = { isbn: 'ISBN', asin: 'ASIN', audibleId: 'Audible ID', hardcoverId: 'Hardcover edition ID', googleId: 'Google Books ID',
  applebooksId: 'Apple Books ID' }
const editions = ['epub', 'kepub', 'pdf', 'cbz', 'cbr', 'cbx', 'cb7', 'mobi', 'azw', 'azw3', 'fb2',
  'txt', 'djvu', 'm4b', 'm4a', 'mp3', 'ogg', 'opus', 'flac', 'wav', 'aac', 'aax']
const audioFormats = new Set(['m4b', 'm4a', 'mp3', 'ogg', 'opus', 'flac', 'wav', 'aac', 'aax', 'audiobook'])

const object = value => value && typeof value === 'object' && !Array.isArray(value)
const bounded = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const array = value => Array.isArray(value) ? value : []
const credits = value => array(value).slice(0, 80).map(person => bounded(person, 300)).filter(Boolean)
const validRating = value => typeof value === 'number' && Number.isInteger(value * 2) && value >= 0.5 && value <= 5

function iso(value) {
  if (typeof value !== 'string' || value.length > 40 ||
      !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function catalogSession(value) {
  if (!object(value)) return null
  const startedAt = iso(value.startedAt)
  const endedAt = iso(value.endedAt)
  const { sessionType, durationSeconds } = value
  const format = bounded(value.format, 20).toLowerCase()
  if (!startedAt || !endedAt || !['read', 'listen'].includes(sessionType) || !(format === 'audiobook' || editions.includes(format)) ||
      (sessionType === 'listen') !== audioFormats.has(format) || !Number.isSafeInteger(durationSeconds) ||
      durationSeconds < 1 || durationSeconds > (Date.parse(endedAt) - Date.parse(startedAt)) / 1000 + 2)
    return null
  const source = bounded(value.source, 100).replace(/[\u0000-\u001f\u007f]/g, '').trim() || null
  const progressDelta = value.progressDelta
  const endProgress = value.endProgress
  return {
    startedAt, endedAt, sessionType, durationSeconds, format, source,
    ...(sessionType === 'listen' && { playback: listeningOffsets(value) }),
    progressDelta: Number.isFinite(progressDelta) && Math.abs(progressDelta) <= 100 ? progressDelta : undefined,
    endProgress: Number.isFinite(endProgress) && endProgress >= 0 && endProgress <= 100 ? endProgress : undefined,
  }
}

export function catalogRows(document) {
  check(object(document) && document.schema === 'enve-catalog-v1' && Array.isArray(document.books),
    400, 'Choose an Enve catalog JSON export')
  check(document.books.length > 0 && document.books.length <= maxRows, 413, 'Import between 1 and 5,000 books at a time')
  return document.books
}

export function catalogRowIdentity(raw, row, extraFormats = []) {
  const title = bounded(raw.title, 400)
  const authors = credits(raw.authors)
  const identifiers = object(raw.externalIds) ? raw.externalIds : {}
  const identity = fingerprint({
    title, authors, narrators: credits(raw.narrators), publisher: bounded(raw.publisher, 300),
    language: bounded(raw.language, 100), publishedYear: Number.isInteger(raw.publishedYear) ? raw.publishedYear : undefined,
    seriesIndex: typeof raw.seriesIndex === 'number' ? raw.seriesIndex : undefined,
    isbn13: bounded(raw.isbn13, 32), isbn10: bounded(raw.isbn10, 32), files: [],
    editionIds: Object.fromEntries(strongFields.slice(1).map(field => [field, bounded(identifiers[field], 100)])),
  })
  const files = array(raw.files).slice(0, 50).map(file => object(file) ? file.format : '')

  const formats = formatKeys([...array(raw.formats).slice(0, 50), ...files, ...extraFormats])
  const editionKind = ['audio', 'ebook'].includes(raw.editionKind) ? raw.editionKind : undefined
  return { row, title, authors, identity: audioIdentity(identity, formats), formats, ...(editionKind && { editionKind }) }
}

function editionRows(book) {
  const files = array(book?.files)
  if (files.length < 2 || book.mediaCopies) return [book]
  check(files.length <= 50 && files.every(file => Number.isSafeInteger(file?.id) && file.id > 0) &&
    new Set(files.map(file => file.id)).size === files.length, 400, 'Choose an export with distinct file IDs')
  const primary = files.find(file => file.role === 'primary') ?? files[0]
  const audioId = book.positionProof?.audio?.fileId ?? files.find(file => file.kind === 'AUDIOBOOK')?.id
  const sessions = new Map(files.map(file => [file.id, []]))
  for (const entry of array(book.sessions)) {
    const matches = entry?.bookFileId == null ? files.filter(file => file.format === entry?.format ||
      (entry?.format === 'audiobook' && file.kind === 'AUDIOBOOK')) : []
    const id = matches.length === 1 ? matches[0].id : entry?.bookFileId
    sessions.get(id)?.push(entry)
  }
  return files.map(file => {
    const isAudio = file.id === audioId
    const belongs = row => row?.fileId === file.id
    return {
      ...book, files: [file], formats: [file.format], sessions: sessions.get(file.id),
      collections: array(book.collections).filter(item => !item?.positions || file.id === (audioId ?? primary.id)),
      marks: array(book.marks).filter(belongs), positions: array(book.positions).filter(belongs),
      positionProof: { reading: array(book.positionProof?.reading).filter(belongs),
        audio: isAudio ? book.positionProof?.audio : undefined },
      audiobookPosition: isAudio ? book.audiobookPosition : undefined,
      ...(file !== primary && { rating: null, readStatus: null, finishedDates: [] }),
    }
  })
}

export function standaloneReadingDocument(document) {
  const books = []
  for (const book of catalogRows(document)) {
    books.push(...editionRows(book))
    check(books.length <= maxRows, 413, 'Choose up to 5,000 editions at a time')
  }
  return { ...document, books }
}

export function importRows(document) {
  let recordCount = 0
  let markCount = 0
  const collectionNames = new Map()
  const sequences = new Map()
  let entries = 0
  return catalogRows(document).map((value, row) => {
    const raw = object(value) ? value : {}
    const rawSessions = array(raw.sessions)
    const rawFinishes = array(raw.finishedDates)
    recordCount += rawSessions.length + rawFinishes.length
    check(recordCount <= maxRecords, 413, 'Choose an export containing up to 20,000 sessions and finish dates')
    const sessions = rawSessions.map(catalogSession).filter(Boolean)
    const finishes = [...new Set(rawFinishes.map(iso).filter(Boolean))].sort()
    const marks = readPortableMarks(raw.marks)
    markCount += marks.items.length + marks.rejected
    check(markCount <= 10000, 413, 'Choose an export containing up to 10,000 bookmarks and highlights')
    const identity = catalogRowIdentity(raw, row, [...sessions.map(item => item.format), ...marks.items.map(item => item.format)])
    const status = object(raw.readStatus) && readingStatuses.has(raw.readStatus.status) ? {
      status: raw.readStatus.status, updatedAt: iso(raw.readStatus.updatedAt),
    } : null
    const rating = validRating(raw.rating) ? raw.rating : null
    const collections = []
    for (const entry of array(raw.collections).slice(0, 100)) {
      if (!object(entry) || !Number.isSafeInteger(entry.id) || entry.id < 1) continue
      const name = bounded(entry.name, 100)
      if (!name) continue
      check(!collectionNames.has(entry.id) || collectionNames.get(entry.id) === name,
        400, 'A source collection has conflicting names')
      collectionNames.set(entry.id, name)
      if (entry.positions !== undefined) {
        check(Array.isArray(entry.positions) && entry.positions.length, 400, 'Invalid playlist positions')
        entries += entry.positions.length
        check(entries <= 20000, 413, 'Choose up to 20,000 playlist entries')
        if (!sequences.has(entry.id)) sequences.set(entry.id, new Set())
        const seen = sequences.get(entry.id)
        for (const index of entry.positions) {
          check(Number.isSafeInteger(index) && index > 0 && !seen.has(index), 400, 'Invalid or repeated playlist position')
          seen.add(index)
        }
        check(seen.size <= 5000, 413, 'Choose playlists with up to 5,000 entries each')
        check(!collections.some(item => item.id === entry.id), 400, 'Duplicate playlist membership')
        collections.push({ id: entry.id, name, positions: entry.positions })
      } else if (!collections.some(item => item.id === entry.id)) collections.push({ id: entry.id, name })
    }
    check(collectionNames.size <= 200, 413, 'Choose an export with up to 200 source collections')
    return { ...identity, status, rating, finishes, sessions, marks, collections,
      positions: readPositionTransfer(raw, marks.items) }
  })
}

function formatKeys(formats) {
  return new Set(formats.map(format => bounded(format, 20).replace(/^\./, '').toLowerCase())
    .filter(format => editions.includes(format) || format === 'audiobook'))
}

function audioIdentity(identity, formats) {
  if (!identity.audibleId && /^[a-z0-9]{10}$/.test(identity.asin) && [...formats].some(format => audioFormats.has(format)))
    return { ...identity, audibleId: identity.asin }
  return identity
}

function sameFormat(formats, other) {
  return [...formats].some(format => other.has(format) ||
    (format === 'audiobook' && [...other].some(value => audioFormats.has(value))) ||
    (audioFormats.has(format) && other.has('audiobook')))
}

function targetView(record) {
  const { id, title, authors, formats } = record
  const filename = record.files?.[0]?.filename?.split(/[\\/]/).pop()
  return { id, title, authors: authors.slice(0, 8), formats,
    year: record.publishedYear, publisher: bounded(record.publisher, 300) || undefined,
    language: bounded(record.language, 100) || undefined, isbn: isbn(record.isbn13) || isbn(record.isbn10) || undefined,
    filename: bounded(filename, 255) || undefined }
}

function titleKey(identity) {
  return identity.title && identity.authors.length ? JSON.stringify([identity.title, identity.authors]) : ''
}

export function destinationFilter(rows) {
  const ids = new Set()
  const keys = new Map()
  for (const row of rows) {
    if (row.matchedBookId !== undefined) {
      ids.add(row.matchedBookId)
      continue
    }
    for (const id of row.copyIds ?? []) ids.add(id)
    for (const field of strongFields) if (row.identity[field]) keys.set(field + ':' + row.identity[field], new Map())
    const title = titleKey(row.identity)
    if (title) keys.set('title:' + title, new Map())
  }

  // One extra per key and format distinguishes a full list from a truncated one.
  function retain(key, format) {
    const counts = keys.get(key)
    if (!counts) return false
    const count = counts.get(format) ?? 0
    if (count > maxSuggestions) return false
    counts.set(format, count + 1)
    return true
  }

  return row => {
    const data = JSON.parse(row.metadata)
    const formats = formatKeys([row.extension])
    const identity = audioIdentity(fingerprint({
      title: data.title || row.name, authors: data.authors ?? [], narrators: [], files: [],
      isbn10: data.isbn10, isbn13: data.isbn13, editionIds: data,
    }), formats)
    const format = formats.values().next().value
    let keep = ids.has(row.id)
    for (const field of strongFields) {
      if (identity[field] && retain(field + ':' + identity[field], format)) keep = true
    }
    const title = titleKey(identity)
    return Boolean(title && retain('title:' + title, format)) || keep
  }
}

function hasConflict(first, second) {
  return strongFields.some(field => first[field] && second[field] && first[field] !== second[field]) ||
    ['language', 'seriesIndex'].some(field => first[field] !== '' && second[field] !== '' && first[field] !== second[field])
}

export function matchImport(rows, books, purpose = 'reading') {
  const metadata = purpose === 'metadata'
  const lookup = new Map()
  const targets = new Map()
  function add(key, data) {
    if (!lookup.has(key)) lookup.set(key, [])
    lookup.get(key).push(data)
  }
  for (const book of books) {
    const formats = formatKeys(book.formats)
    const identity = audioIdentity(fingerprint(book), formats)
    const record = { book, identity, formats }
    targets.set(book.id, record)
    for (const field of strongFields) if (identity[field]) add(field + ':' + identity[field], record)
    const title = titleKey(identity)
    if (title) add('title:' + title, record)
  }

  const suggestions = rows.map(({ row, title, authors, identity, formats, editionKind, status, rating, finishes, sessions, positions, marks, collections, operations, matchedBookId, folderBookId, copyIds }) => {
    const fraction = positions?.reading.find(entry => entry.evidence === 'ebook-size-v1')
    const label = { row, ...(fraction && { ebookPercentage: fraction.writes[0].percentage }), title: title || 'Untitled book', authors, ...(editionKind && { editionKind }), ...(positions?.proven && { positionCount: positions.proven }),
      ...(purpose === 'reading' && status && { incomingStatus: status.status }),
      ...(marks?.items.length && { markCount: marks.items.length }),
      ...(positions?.audio?.evidence && { audioEvidence: positions.audio.evidence }) }
    if (metadata ? !operations.length : purpose === 'reading' &&
      !status && rating === null && !finishes.length && !sessions.length && !positions.proven && !marks.items.length && !collections.length)
      return { ...label, status: 'skipped', reason: metadata ? 'No supported metadata values' : 'This row has no supported reading data' }

    if (folderBookId !== undefined) {
      const target = targets.get(folderBookId)
      check(target, 409, 'Scanned editions changed. Check folders again.')
      return { ...label, status: 'review', reason: 'Metadata in this edition’s folder', candidates: [targetView(target.book)] }
    }
    if (matchedBookId !== undefined) {
      const exact = targets.get(matchedBookId)
      return exact && (metadata || sameFormat(formats, exact.formats)) ?
        { ...label, status: 'matched', reason: 'Matching file fingerprint', target: targetView(exact.book) }
        : { ...label, status: 'unmatched', reason: 'No file with this fingerprint in this library' }
    }
    if (copyIds) {
      const copies = copyIds.map(id => targets.get(id)).filter(record => record && sameFormat(formats, record.formats))
      if (copies.length === 1) return { ...label, status: 'matched', reason: 'Copied from Audiobookshelf', target: targetView(copies[0].book) }
      if (copies.length > 1) return { ...label, status: 'review', reason: 'Choose a copied edition',
        candidates: copies.map(record => targetView(record.book)) }
    }
    const strong = new Map()
    for (const field of strongFields) {
      if (!identity[field]) continue
      for (const record of lookup.get(field + ':' + identity[field]) ?? []) {
        if (!formats.size || !sameFormat(formats, record.formats)) continue
        if (!strong.has(record.book.id)) strong.set(record.book.id, { record, field })
      }
    }
    const titleId = titleKey(identity)
    const byTitle = titleId ? (lookup.get('title:' + titleId) ?? []).filter(record =>
      !formats.size || !record.formats.size || sameFormat(formats, record.formats)) : []
    const matches = [...strong.values(), ...byTitle.filter(record => !strong.has(record.book.id)).map(record => ({ record }))]
    const unique = strong.size === 1 ? strong.values().next().value : null
    if (unique && !hasConflict(identity, unique.record.identity))
      return { ...label, status: 'matched', reason: 'Matching ' + strongLabels[unique.field], target: targetView(unique.record.book) }
    if (!matches.length) return { ...label, status: 'unmatched', reason: 'No matching edition in this library' }
    return {
      ...label, status: 'review', reason: matches.length > 1 ? 'Several editions match' : 'Confirm the destination edition',
      ...(matches.length > maxSuggestions && { truncated: true }),
      candidates: matches.slice(0, maxSuggestions).map(({ record }) => targetView(record.book)),
    }
  })

  const selected = new Map()
  for (const item of suggestions) {
    for (const target of item.target ? [item.target] : item.candidates ?? [])
      selected.set(target.id, (selected.get(target.id) ?? 0) + 1)
  }
  for (const item of suggestions) {
    if (!item.target || selected.get(item.target.id) < 2) continue
    item.candidates = [item.target]
    delete item.target
    item.status = 'review'
    item.reason = 'More than one imported row points to this book'
  }

  const counts = { matched: 0, review: 0, unmatched: 0, skipped: 0 }
  for (const item of suggestions) counts[item.status]++
  return { items: suggestions, counts, targets }
}

export function targetStamp(book) {
  const identity = fingerprint(book)
  return digest(JSON.stringify([book.id, book.libraryId, identity, [...book.formats].sort()]))
}

