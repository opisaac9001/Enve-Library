import { check, digest, integer, transaction } from './common.mjs'

function card(raw) {
  const m = raw.metadata ?? {}
  const files = [raw.primaryFile, ...(raw.alternativeFormats ?? [])].filter(Boolean).map((file, index) => {
    const filename = file.fileName?.split(/[\\/]/).pop() || 'Book'
    const format = file.folderBased
      ? 'mp3'
      : (file.extension || filename.split('.').pop()).replace(/^\./, '').toLowerCase()
    const version = digest(
      JSON.stringify([raw.id, file.id, file.bookType, filename, file.fileSizeKb, file.addedOn]),
    )
    return {
      id: file.id,
      format,
      filename,
      role: index ? 'content' : 'primary',
      version,
      kind: file.bookType,
      folder: !!file.folderBased,
    }
  })
  return {
    id: raw.id,
    libraryId: raw.libraryId,
    libraryName: raw.libraryName ?? '',
    formats: files.map((f) => f.format),
    title: m.title || raw.title || files[0]?.filename,
    subtitle: m.subtitle,
    authors: m.authors ?? [],
    narrators: m.narrator ? [m.narrator] : [],
    seriesName: m.seriesName,
    seriesIndex: m.seriesNumber,
    language: m.language,
    genres: m.categories ?? [],
    tags: m.tags ?? [],
    publisher: m.publisher,
    isbn13: m.isbn13,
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

export function catalogFilters({ query, tag, tags = [], format }) {
  check(query == null || (typeof query === 'string' && query.length <= 300))
  check(!format || ['EPUB', 'AUDIOBOOK', 'PDF', 'CBX'].includes(format))
  check(Array.isArray(tags))
  const names = tag == null || tag === '' ? tags : [...tags, tag]
  check(
    names.length <= 10 &&
      names.every(
        (name) => typeof name === 'string' && name.trim() && name.length <= 100 && !name.includes(','),
      ),
    400,
    'Choose up to 10 tag names',
  )
  return {
    query: query?.trim(),
    format: format || null,
    tags: [...new Set(names.map((name) => name.trim()))],
  }
}

function queryParameters(filters, library, shelf) {
  const params = new URLSearchParams()
  if (library) params.append('facet', 'library:' + integer(library))
  if (filters.format) params.append('facet', 'file_type:' + filters.format)
  if (shelf) params.append('facet', 'shelf:' + integer(shelf))
  for (const name of filters.tags) params.append('facet', '+tag:' + name)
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
    return remember(client, [row])[0]
  }

  async function batch(client, ids) {
    if (!ids.length) return new Map()
    check(ids.length <= 50)
    const rows = await client.get('books/batch?ids=' + ids.map((id) => integer(id)).join(','))
    return new Map(remember(client, rows).map((book) => [book.id, book]))
  }

  async function byFiles(client, ids) {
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

  async function tags(client, input, library) {
    const page = integer(input.page ?? 0, 0, 1000)
    const search = input.search
    check(search == null || (typeof search === 'string' && search.length <= 100))
    const filters = catalogFilters(input)
    const params = queryParameters(filters, library)
    params.set('page', page)
    params.set('size', 25)
    if (search) params.set('search', search)
    const result = await client.get('books/facets/tag?' + params)
    const facets = result.facets?.find((group) => group.metadata?.key === 'tag')?.links ?? []
    return {
      items: facets
        .filter(
          (link) =>
            typeof link.value === 'string' && !link.value.includes(',') && !filters.tags.includes(link.value),
        )
        .map((link) => ({ name: link.value, bookCount: link.properties.numberOfItems })),
      hasMore:
        result.links?.some(
          (link) => link.rel === 'next' || (Array.isArray(link.rel) && link.rel.includes('next')),
        ) ?? false,
    }
  }

  async function page(client, input, library) {
    const page = integer(input.pagination?.page ?? 0, 0)
    const size = integer(input.pagination?.size ?? 24, 1, 200)
    check(page * size <= 1000000)
    const field = input.sort?.[0]?.field === 'title' ? 'title' : 'addedOn'
    const params = queryParameters(catalogFilters(input), library, input.shelf)
    params.set('sort', (input.sort?.[0]?.dir === 'asc' ? '' : '-') + field)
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
  return { page, detail, batch, byFiles, tags }
}
