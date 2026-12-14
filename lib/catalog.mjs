import { catalogRatings } from './provider-ratings.mjs'
import { contributorRoles } from './contributors.mjs'
import { creditFacets, contributorCredits, rolesFor } from './comic-credits.mjs'
import { check, digest, groupLabel, integer, transaction } from './common.mjs'

export function card(raw) {
  const m = raw.metadata ?? {}
  const files = [raw.primaryFile, ...(raw.alternativeFormats ?? [])].filter(Boolean).map((file, index) => {
    const filename = file.fileName?.split(/[\\/]/).pop() || 'Book'
    const extension = file.extension || (file.folderBased ? 'mp3' : filename.split('.').pop())
    const format = extension.replace(/^\./, '').toLowerCase()
    const version = digest(
      JSON.stringify([raw.id, file.id, file.bookType, filename, file.identitySizeKb ?? file.fileSizeKb, file.addedOn]),
    )
    return {
      id: file.id,
      format,
      filename,
      role: index ? 'content' : 'primary',
      version,
      sizeKiB: file.fileSizeKb,
      ...(file.sourceFormat && { sourceFormat: file.sourceFormat, sourceFilename: file.sourceFilename }),
      kind: file.bookType,
      ...(file.bookType === 'CBX' && Number.isSafeInteger(file.comic?.count) && {
        comic: { count: integer(file.comic.count, 1, 20000), direction: file.comic.direction === 'rtl' ? 'rtl' : 'ltr' },
      }),
      folder: !!file.folderBased,
    }
  })
  return {
    id: raw.id,
    libraryId: raw.libraryId,
    libraryName: raw.libraryName ?? '',
    formats: files.map((f) => f.format),
    ...(typeof raw.coverAvailable === 'boolean' && { hasCover: raw.coverAvailable }),
    title: m.title || raw.title || files[0]?.filename,
    subtitle: m.subtitle,
    ...catalogRatings(m),
    authors: m.authors ?? [],
    ...contributorCredits(m, rolesFor(files[0]?.kind)),
    narrators: Array.isArray(m.narrator) ? m.narrator : m.narrator ? [m.narrator] : [],
    seriesName: m.seriesName,
    seriesIndex: m.seriesNumber,
    seriesTotal: m.seriesTotal,
    language: m.language,
    genres: m.categories ?? [],
    tags: m.tags ?? [],
    publisher: m.publisher,
    isbn13: m.isbn13,
    hardcoverBookId: m.hardcoverBookId,
    openlibraryId: m.openlibraryId,
    ...(m.applebooksId && { applebooksId: m.applebooksId }),
    ...(m.googleId && { googleId: m.googleId }),
    ...(m.audibleId && { audibleId: m.audibleId }),
    pageCount: m.pageCount,
    publishedYear: Number(m.publishedDate?.slice(0, 4)) || undefined,
    addedAt: raw.addedOn,
    files,
    readStatus: raw.readStatus ? { status: raw.readStatus.toLowerCase() } : undefined,
    description: m.description
      ?.replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  }
}

function duplicateCard(raw) {
  const { isbn10, hardcoverId, googleId, asin, audibleId } = raw.metadata ?? {}
  return { ...card(raw), isbn10, editionIds: { hardcoverId, googleId, asin, audibleId } }
}

export const catalogFields = ['author', 'series', 'genre', 'narrator', 'publisher', 'language', 'mood', ...Object.keys(creditFacets)]
const sorts = new Set(['title', 'addedOn', 'seriesName', 'seriesNumber', 'authorName', 'publishedDate', 'pageCount', 'publisher', 'language', 'narrator'])

const numericFields = {
  publishedYear: ['published_year', 1, 9999],
  pageCount: ['page_count', 1, 2147483647],
  fileSizeKiB: ['file_size', 0, Number.MAX_SAFE_INTEGER],
  ageRating: ['age_rating', 0, 255],
}

export function facetConstraints(params) {
  const ranges = {}
  const exclude = {}
  for (const [name, value] of params) {
    if (!/^(min|max|exclude)\./.test(name)) continue
    const [mode, key, ...extra] = name.split('.')
    check(!extra.length)
    if (mode === 'exclude') {
      check(key === 'tag' || catalogFields.includes(key))
      const values = exclude[key] ??= []
      values.push(value)
    } else {
      check(Object.hasOwn(numericFields, key) && /^\d+$/.test(value))
      const range = ranges[key] ??= {}
      check(!Object.hasOwn(range, mode))
      range[mode] = Number(value)
    }
  }
  return { ranges, exclude }
}

function excludedValues(exclude, names, facets) {
  check(exclude && typeof exclude === 'object' && !Array.isArray(exclude))
  const result = {}
  let total = 0
  for (const [field, values] of Object.entries(exclude)) {
    check(field === 'tag' || catalogFields.includes(field))
    check(Array.isArray(values) && values.length > 0)
    total += values.length
    check(total <= 10, 400, 'Choose up to 10 exclusions')
    const included = field === 'tag' ? names : facets[field] ? [facets[field]] : []
    const seen = new Set(included.map((name) => name.trim().toLowerCase()))
    result[field] = values.map((value) => {
      check(typeof value === 'string' && value.trim() && value.length <= (field === 'tag' ? 100 : 512))
      const key = value.trim().toLowerCase()
      check(!seen.has(key), 400, 'Choose each filter value once')
      seen.add(key)
      return value.trim()
    })
  }
  return result
}

export function catalogFilters({ query, tag, tags = [], format, contributor, seriesGroup, facets = {}, ranges = {}, exclude = {} }, client) {
  check(query == null || (typeof query === 'string' && query.length <= 300))
  check(!format || ['EPUB', 'AUDIOBOOK', 'PDF', 'CBX'].includes(format))
  check(Array.isArray(tags))
  const names = tag == null || tag === '' ? tags : [...tags, tag]
  check(
    names.length <= 10 && names.every(name => typeof name === 'string' && name.trim() && name.length <= 100),
    400,
    'Choose up to 10 tag names',
  )
  if (contributor !== undefined) {
    check(client?.applyMetadata || client?.apiKey, 400, 'Contributor filters require standalone mode.')
    check(typeof contributor?.id === 'string' && /^[a-f0-9]{64}$/.test(contributor.id))
    check(Object.keys(contributor).every(key => ['id', 'role', 'libraryId'].includes(key)))
    if (contributor.role !== undefined) check(typeof contributor.role === 'string' && Object.hasOwn(contributorRoles, contributor.role))
    if (contributor.libraryId !== undefined) integer(contributor.libraryId)
  }
  check(facets && typeof facets === 'object' && !Array.isArray(facets))
  for (const [key, value] of Object.entries(facets)) {
    check(catalogFields.includes(key) && typeof value === 'string' && value.trim() && value.length <= 512)
  }
  check(ranges && typeof ranges === 'object' && !Array.isArray(ranges))
  for (const [field, range] of Object.entries(ranges)) {
    check(Object.hasOwn(numericFields, field) && range && typeof range === 'object' && !Array.isArray(range))
    const [, low, high] = numericFields[field]
    const sides = Object.keys(range)
    check(sides.length && sides.every((key) => key === 'min' || key === 'max'))
    for (const key of sides) integer(range[key], low, high)
    check((range.min ?? low) <= (range.max ?? high), 400, 'Minimum exceeds maximum')
  }
  if (seriesGroup !== undefined) {
    check((client?.applyMetadata || client?.apiKey) && facets.series && seriesGroup)
    check(Object.keys(seriesGroup).every(key => ['label', 'libraryId'].includes(key)))
    if (seriesGroup.libraryId !== undefined) integer(seriesGroup.libraryId)
    seriesGroup = { ...seriesGroup, label: groupLabel(seriesGroup.label) }
  }
  const exclusions = excludedValues(exclude, names, facets)
  if (!client?.applyMetadata && !client?.apiKey)
    check(![...Object.keys(facets), ...Object.keys(exclusions)].some(key => Object.hasOwn(creditFacets, key)))
  return {
    ...(contributor && { contributor }),
    ...(seriesGroup && { seriesGroup }),
    exclude: exclusions,
    ranges,
    query: query?.trim(),
    format: format || null,
    tags: [...new Set(names.map((name) => name.trim()))],
    facets,
  }
}

export function queryParameters(filters, library, shelf) {
  const params = new URLSearchParams()
  if (library) params.append('facet', 'library:' + integer(library))
  if (filters.seriesGroup) {
    params.set('seriesLabel', filters.seriesGroup.label)
    if (filters.seriesGroup.libraryId) params.append('facet', 'library:' + filters.seriesGroup.libraryId)
  }
  if (filters.contributor) {
    const { id, role, libraryId } = filters.contributor
    params.set('contributor', id)
    if (role) params.set('creditRole', role)
    if (libraryId) params.append('facet', 'library:' + libraryId)
  }
  if (filters.format) params.append('facet', 'file_type:' + filters.format)
  if (shelf) params.append('facet', 'shelf:' + integer(shelf))
  for (const name of filters.tags) params.append('facet', '+tag:' + name)
  for (const [key, value] of Object.entries(filters.facets)) params.append('facet', key + ':' + value)
  for (const [key, values] of Object.entries(filters.exclude))
    for (const value of values) params.append('facet', '-' + key + ':' + value)
  for (const [key, { min, max }] of Object.entries(filters.ranges))
    params.append('facet', numericFields[key][0] + ':' + (min ?? '*') + '..' + (max ?? '*'))
  // Spring splits a lone list parameter at commas, including those in a name.
  if (params.getAll('facet').length === 1 && params.get('facet').includes(',')) params.append('facet', '')
  if (filters.query) params.set('query', filters.query)
  return params
}

export function catalog(db, readerState) {
  db.exec(`CREATE TABLE IF NOT EXISTS editions (
    user INTEGER, file INTEGER, book INTEGER, version TEXT, PRIMARY KEY(user,file)
  )`)
  const record = db.prepare('INSERT OR IGNORE INTO editions VALUES(?,?,?,?)')
  const find = db.prepare('SELECT book,version FROM editions WHERE user=? AND file=?')

  function remember(client, rows) {
    if (client.apiKey) return rows.map(card)
    const cards = transaction(db, () =>
      rows.map((row) => {
        const book = card(row)
        for (const file of book.files) record.run(client.user, file.id, book.id, file.version)
        return book
      }),
    )
    return readerState.apply(client.user, cards)
  }

  async function detail(client, id) {
    const row = await client.get('books/' + integer(id) + '?withDescription=true')
    check(row.id === id, 502)
    const result = remember(client, [row])[0]
    if ((client.applyMetadata || client.apiKey) && row.recordMerge) result.recordMerge = row.recordMerge
    return client.applyMetadata && row.metadataLocks ? {
      ...result, metadataLocks: row.metadataLocks, coverArt: row.coverArt, canEmbedMetadata: row.canEmbedMetadata,
    } : result
  }

  async function batchRows(client, ids) {
    if (!ids.length) return []
    check(ids.length <= 50)
    return client.get('books/batch?ids=' + ids.map((id) => integer(id)).join(','))
  }

  async function batch(client, ids, shelfId) {
    const rows = await batchRows(client, ids)
    const visible = shelfId === undefined ? rows : rows.filter(row => row.shelves?.some(shelf => shelf.id === shelfId))
    return new Map(remember(client, visible).map((book) => [book.id, book]))
  }

  async function koboBooks(client, ids) {
    const shelves = await client.get('shelves')
    const shelf = shelves.find((item) => item.userId === client.user && item.name === 'Kobo')
    check(Number.isSafeInteger(shelf?.id), 404, 'Kobo shelf unavailable')
    return batch(client, ids, shelf.id)
  }

  async function byFiles(client, ids, { download = false } = {}) {
    // A direct link to a standalone copy may precede the reader’s first catalog visit.
    const unvisited = download && client.applyMetadata && ids.length === 1 && !find.get(client.user, integer(ids[0]))
    if (client.apiKey || unvisited) {
      const available = await batch(client, ids)
      return ids.map(id => {
        const book = available.get(id)
        const file = book?.files.find(item => item.id === id)
        check(file, 404)
        return { book, file }
      })
    }
    const entries = ids.map((id) => {
      const row = find.get(client.user, integer(id))
      check(row, 404, 'Refresh your library to locate this file')
      return row
    })
    const books = await batch(client, [...new Set(entries.map((row) => row.book))])
    return ids.map((id, i) => {
      const book = books.get(entries[i].book)
      const file = book?.files.find((item) => item.id === id)
      check(file, 404, 'Edition unavailable')
      check(file.version === entries[i].version, 412, 'File changed. Import it as a new edition.')
      return { book, file }
    })
  }

  async function values(client, field, input, library, size = 25) {
    check(field === 'tag' || catalogFields.includes(field))
    check(!Object.hasOwn(creditFacets, field) || client.applyMetadata || client.apiKey, 404)
    const page = integer(input.page ?? 0, 0, 40000)
    const search = input.search
    check(search == null || (typeof search === 'string' && search.length <= 100))
    const filters = catalogFilters(input, client)
    const params = queryParameters(filters, library, input.shelf)
    params.set('page', page)
    params.set('size', size)
    if (search) params.set('search', search)
    const result = await client.get('books/facets/' + field + '?' + params)
    const facets = result.facets?.find((group) => group.metadata?.key === field)?.links ?? []
    check(Array.isArray(facets) && facets.length <= size, 502)
    return {
      items: facets
        .filter(
          (link) =>
            typeof link.value === 'string' && link.value.trim() && link.value.length <= (field === 'tag' ? 100 : 512) &&
            (field !== 'tag' || !filters.tags.includes(link.value)) && !filters.exclude[field]?.includes(link.value),
        )
        .map((link) => ({ name: link.value, bookCount: link.properties.numberOfItems })),
      hasMore:
        result.links?.some(
          (link) => link.rel === 'next' || (Array.isArray(link.rel) && link.rel.includes('next')),
        ) ?? false,
    }
  }

  async function page(client, input, library, grouped) {
    const page = integer(input.pagination?.page ?? 0, 0)
    const size = integer(input.pagination?.size ?? 24, 1, 200)
    check(page * size <= 1000000)
    const filters = catalogFilters(input, client)
    const params = queryParameters(filters, library, input.shelf)
    if (input.queryDefinition !== undefined) {
      check(client.applyMetadata, 400, 'Advanced shelves require standalone mode')
      params.set('smartQuery', JSON.stringify(input.queryDefinition))
    }
    const order = input.sort?.[0]
    const field = sorts.has(order?.field) ? order.field : 'addedOn'
    const sort = (order?.dir === 'asc' ? '' : '-') + field
    params.set('sort', !order && filters.facets.series ? 'seriesNumber,title'
      : field === 'seriesName' ? sort + ',seriesNumber,title' : sort)
    if (input.queryDefinition && !order) params.delete('sort')
    if (grouped) return grouped(params, page, size)
    const limit = Math.min(100, size)
    const offset = page * size
    const start = Math.floor(offset / limit)
    const skip = offset % limit
    params.set('size', limit)
    const content = []
    let total
    for (let n = start; content.length < skip + size; n++) {
      params.set('page', n)
      const result = await client.get('books/page?' + params)
      check(result.page?.number === n && result.content?.length <= limit, 502)
      total = result.page.totalElements
      content.push(...result.content)
      if (result.content.length < limit || (n + 1) * limit >= total) break
    }
    const rows = content.slice(skip, skip + size)
    if (library)
      check(
        rows.every((book) => book.libraryId === library),
        502,
      )
    return { page, size, total, items: remember(client, rows) }
  }
  async function seriesPage(client, names, format, library, page, label) {
    const params = queryParameters(catalogFilters({ format }), library)
    if (label !== undefined) params.set('seriesLabel', label)
    for (const name of names) params.append('facet', 'series:' + name)
    if (params.getAll('facet').length === 1 && names[0].includes(',')) params.append('facet', '')
    params.set('sort', 'seriesName,seriesNumber,title')
    params.set('page', page)
    params.set('size', 100)
    const result = await client.get('books/page?' + params)
    const total = result.page?.totalElements
    check(result.page?.number === page && Number.isSafeInteger(total) && total >= 0 &&
      Array.isArray(result.content) && result.content.length <= 100, 502)
    check(!library || result.content.every(row => row.libraryId === library), 502)
    return { total, items: result.content.map(card) }
  }

  async function duplicatePage(client, { query, library, page, signal }) {
    const params = queryParameters(catalogFilters({ query }), library)
    params.set('sort', 'addedOn')
    params.set('size', 100)
    params.set('page', page)
    const response = await client.request('books/page?' + params, undefined, signal)
    if (!response.ok) {
      await response.body?.cancel()
      check(false, [401, 403, 404, 429].includes(response.status) ? response.status : 502, 'The catalog could not be read')
    }
    const result = await response.json()
    const total = result.page?.totalElements
    check(result.page?.number === page && Number.isSafeInteger(total) && total >= 0 &&
      Array.isArray(result.content) && result.content.length <= 100, 502)
    check(!library || result.content.every(row => row.libraryId === library), 502)
    return { total, items: result.content.map(duplicateCard) }
  }

  async function duplicateBatch(client, ids) {
    const rows = await batchRows(client, ids)
    return new Map(rows.map(row => [row.id, duplicateCard(row)]))
  }

  async function exportBatch(client, ids, shelf) {
    const rows = await batchRows(client, ids)
    const visible = rows.filter(row => ids.includes(row.id) &&
      (shelf === undefined || row.shelves?.some(member => member.id === shelf)))
    const extras = new Map(visible.map(row => [row.id, row]))
    const cards = visible.map(row => ({ ...duplicateCard(row), rating: row.personalRating }))
    return new Map(readerState.apply(client.user, cards).map(book => {
      const raw = extras.get(book.id)
      const { moods = [], publishedDate, ageRating, contentRating } = raw.metadata ?? {}
      const existingProgress = {
        EPUB: { text: Boolean(raw.epubProgress?.cfi || raw.epubProgress?.href || raw.epubProgress?.percentage > 0),
          narration: Boolean(raw.epubProgress?.ttsPositionCfi) },
        PDF: { text: Boolean(raw.pdfProgress?.page > 0 || raw.pdfProgress?.percentage > 0) },
        CBX: { text: Boolean(raw.cbxProgress?.page > 0 || raw.cbxProgress?.percentage > 0) },
        AUDIOBOOK: Boolean(raw.audiobookProgress?.positionMs > 0 || raw.audiobookProgress?.percentage > 0),
      }
      return [book.id, { ...book, moods, publishedDate, ageRating, contentRating, lastReadAt: raw.lastReadTime, dateFinished: raw.dateFinished,
        existingProgress, collectionIds: (raw.shelves ?? []).map(member => member.id) }]
    }))
  }

  return { page, detail, batch, byFiles, values, koboBooks, seriesPage, duplicatePage, duplicateBatch, exportBatch }
}
