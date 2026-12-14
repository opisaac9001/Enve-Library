import { digest } from './common.mjs'

const modes = ['strict', 'balanced', 'wide']
const maximumPairs = 5000
const maximumBucket = 36
const identifiers = [
  ['isbn', 'Same ISBN'],
  ['hardcoverId', 'Same Hardcover edition'],
  ['googleId', 'Same Google Books volume'],
  ['applebooksId', 'Same Apple Books edition'],
  ['asin', 'Same ASIN'],
  ['audibleId', 'Same Audible edition'],
]
const metadata = [
  ['isbn', 'Different ISBNs'],
  ['language', 'Different languages'],
  ['publisher', 'Different publishers'],
  ['publishedYear', 'Different publication years'],
  ['hardcoverId', 'Different Hardcover editions'],
  ['audibleId', 'Different Audible editions'],
  ['googleId', 'Different Google Books volumes'],
  ['applebooksId', 'Different Apple Books editions'],
  ['seriesIndex', 'Different volume numbers'],
]

function normal(value) {
  return typeof value === 'string' ? value.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : ''
}

export function isbn(value) {
  const key = typeof value === 'string' ? value.replace(/[\s-]+/g, '').toUpperCase() : ''
  const checkDigit = (digits) =>
    (10 - [...digits].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10) % 10
  if (/^97[89]\d{10}$/.test(key)) {
    return checkDigit(key.slice(0, 12)) === Number(key[12]) ? key : ''
  }
  if (!/^\d{9}[\dX]$/.test(key)) return ''
  const sum = [...key].reduce((total, digit, index) => total + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0)
  if (sum % 11) return ''
  const digits = '978' + key.slice(0, 9)
  return digits + checkDigit(digits)
}

function credits(values) {
  return [...new Set(values.map(normal).filter(Boolean))].sort()
}

function filename(file) {
  const stem = normal(file.filename.replace(/\.[^.]+$/, ''))
  return stem.length >= 8 && !/^(book|ebook|audiobook|cover|readme|download|untitled|chapter|part|track|volume)( ?\d+)?$/.test(stem)
    ? stem : ''
}

export function fingerprint(book) {
  const editionIds = book.editionIds ?? {}
  const google = book.googleId ?? editionIds.googleId
  const apple = book.applebooksId ?? editionIds.applebooksId
  const openlibrary = book.openlibraryId ?? ''
  return {
    isbn: isbn(book.isbn13) || isbn(book.isbn10),
    title: normal(book.title),
    authors: credits(book.authors),
    narrators: credits(book.narrators),
    publisher: normal(book.publisher),
    publishedYear: book.publishedYear || '',
    seriesIndex: Number.isFinite(book.seriesIndex) ? book.seriesIndex : '',
    language: normal(book.language).split(' ')[0],
    hardcoverId: normal(editionIds.hardcoverId),
    googleId: typeof google === 'string' && /^[\w-]{1,80}$/.test(google.trim()) ? google.trim() : '',
    ...(typeof apple === 'string' && /^[1-9]\d{0,17}$/.test(apple) && { applebooksId: apple }),
    asin: normal(editionIds.asin),
    audibleId: normal(editionIds.audibleId),
    work: [book.hardcoverBookId && 'hc:' + book.hardcoverBookId,
      /(?:^|\/)OL\d+W$/.test(openlibrary) && 'ol:' + openlibrary.split('/').at(-1)].filter(Boolean),
    formats: [...new Set(book.files.map(file => file.kind))].sort(),
    filenames: [...new Set(book.files.map(filename).filter(Boolean))].sort(),
    versions: book.files.map(file => file.version).sort(),
    libraryId: book.libraryId,
  }
}

export function assess(left, right, mode) {
  const reasons = []
  let weight = 0
  for (const [key, label] of identifiers) {
    if (!left[key] || left[key] !== right[key]) continue
    reasons.push(label)
    weight += 4
  }
  if (mode !== 'strict' && left.title && left.title === right.title &&
      left.authors.some(author => right.authors.includes(author))) {
    reasons.push('Same title and author')
    weight += 2
  }
  if (mode !== 'strict' && left.work.some(key => right.work.includes(key))) {
    reasons.push('Same work identifier')
    weight += 2
  }
  if (mode === 'wide' && left.filenames.some(file => right.filenames.includes(file))) {
    reasons.push('Matching filenames')
    weight++
  }
  if (!reasons.length) return
  const audioOnly = value => value.formats.length === 1 && value.formats[0] === 'AUDIOBOOK'
  const ebookOnly = value => value.formats.length && !value.formats.includes('AUDIOBOOK')
  const split = (audioOnly(left) && ebookOnly(right)) || (audioOnly(right) && ebookOnly(left))
  const differences = metadata.filter(([key]) => left[key] && right[key] && left[key] !== right[key]).map(([, label]) => label)
  if (left.narrators.length && right.narrators.length && !left.narrators.some(name => right.narrators.includes(name)))
    differences.push('Different narrators')
  if (split) return { category: 'formats', reasons: [...reasons, 'Ebook and audiobook', ...differences], weight }
  const category = differences.length ? 'editions' : 'duplicates'
  return { category, reasons: [...reasons, ...differences], weight }
}

export function reviewStamp(left, right) {
  return digest(JSON.stringify([left, right]))
}

export function findPairs(books, mode, work) {
  const groups = new Map()
  const matching = mode !== 'strict'
  const wide = mode === 'wide'
  function add(key, record) {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(record)
  }
  for (const book of books) {
    const value = fingerprint(book)
    const record = { id: book.id, work: work(book.id), value }
    for (const [key] of identifiers) if (value[key]) add('1/' + key + '/' + value[key], record)
    if (matching) {
      if (value.title) for (const author of value.authors) add('2/' + JSON.stringify([value.title, author]), record)
      for (const key of value.work) add('2/' + key, record)
    }
    if (wide) for (const file of value.filenames) add('3/' + file, record)
  }
  const pairs = new Map()
  let truncated = false
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key)
    if (group.length > maximumBucket) truncated = true
    const records = group.sort((a, b) => a.id - b.id).slice(0, maximumBucket)
    for (let i = 0; i < records.length; i++) {
      for (let j = i + 1; j < records.length; j++) {
        const left = records[i], right = records[j]
        const id = left.id + ':' + right.id
        if (left.work === right.work || pairs.has(id)) continue
        if (pairs.size >= maximumPairs) return { pairs: order(pairs), truncated: true }
        pairs.set(id, { ids: [left.id, right.id], stamp: reviewStamp(left.value, right.value), ...assess(left.value, right.value, mode) })
      }
    }
  }
  return { pairs: order(pairs), truncated }
}

function order(pairs) {
  return Array.from(pairs.values()).sort((a, b) => b.weight - a.weight || a.ids[0] - b.ids[0] || a.ids[1] - b.ids[1])
}

export const supportedModes = new Set(modes)

