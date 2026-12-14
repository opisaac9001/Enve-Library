import { creditRoles } from './comic-credits.mjs'
import { check, csv, digest, integer } from './common.mjs'
import { exportPositionProof, mayVerifyPositions, positionFingerprintBudget, readPositionTransfer } from './position-transfer.mjs'

const pageSize = 100
const maxRows = 5000
const maxBytes = 16 * 1024 * 1024
const maxSessions = 20000
const formatTypes = { csv: 'text/csv', json: 'application/json' }
const sources = ['all', 'library', 'collection', 'smart']
const queryFields = ['query', 'q', 'format', 'tags', 'facets', 'exclude', 'ranges', 'customField', 'contributor', 'seriesGroup', 'sort']

const columns = new Map([
  ['id', book => book.id],
  ['title', book => book.title],
  ['subtitle', book => book.subtitle],
  ['authors', book => book.authors],
  ['narrators', book => book.narrators],
  ...Object.keys(creditRoles).map(key => [key, book => book[key] ?? []]),
  ['formats', book => book.formats],
  ['series', book => book.seriesName],
  ['seriesIndex', book => book.seriesIndex],
  ['seriesTotal', book => book.seriesTotal],
  ['publishedYear', book => book.publishedYear],
  ['publishedDate', book => book.publishedDate],
  ['publisher', book => book.publisher],
  ['language', book => book.language],
  ['pageCount', book => book.pageCount],
  ['description', book => book.description],
  ['genres', book => book.genres],
  ['tags', book => book.tags],
  ['moods', book => book.moods],
  ['ageRating', book => book.ageRating],
  ['contentRating', book => book.contentRating],
  ['isbn10', book => book.isbn10],
  ['isbn13', book => book.isbn13],
  ['externalIds', book => Object.fromEntries(Object.entries({
    ...book.editionIds, hardcoverBookId: book.hardcoverBookId, openlibraryId: book.openlibraryId, applebooksId: book.applebooksId,
  }).filter(([, value]) => value != null && value !== ''))],
  ['libraryId', book => book.libraryId],
  ['library', book => book.libraryName],
  ['addedAt', book => book.addedAt],
  ['files', book => book.files],
])

const readingColumns = ['readStatus', 'rating', 'lastReadAt', 'finishedDates', 'positions', 'audiobookPosition', 'sessions']
const contextColumns = ['collections', 'smartShelf']
const revisionPattern = /^[0-9a-f]{64}$/

function parse(body, download, standalone) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  const { source, ids, format, includeReading, includeContext, includeMarks, includeCovers, includeLabels, verifyPositions, revision } = body
  check(source && sources.includes(source.kind))
  const scope = source.kind === 'all' ? { kind: 'all' } : { kind: source.kind, id: integer(source.id) }
  check(typeof format === 'string' && Object.hasOwn(formatTypes, format))
  check([includeReading, includeContext, includeMarks, includeCovers, includeLabels, verifyPositions].every(flag => flag === undefined || typeof flag === 'boolean'))
  check(!includeLabels || (standalone && format === 'json'), 400, 'Choose JSON to export series and contributor labels')
  check(!includeCovers || format === 'json', 400, 'Choose JSON to export cover art')
  check(!includeMarks || format === 'json', 400, 'Choose JSON to export highlights and bookmarks')
  check(!verifyPositions || (format === 'json' && (includeReading || includeMarks)), 400,
    'Choose JSON with reading data or marks to verify files')
  const filters = body.filters ?? {}
  check(filters && typeof filters === 'object' && !Array.isArray(filters) &&
    Object.keys(filters).every(key => queryFields.includes(key)))
  const fields = body.columns === undefined ? [...columns.keys()].filter(key => standalone || !Object.hasOwn(creditRoles, key)) : body.columns
  check(Array.isArray(fields) && fields.length && fields.length <= columns.size &&
    new Set(fields).size === fields.length && fields.every(field => columns.has(field) && (standalone || !Object.hasOwn(creditRoles, field))))
  if (ids !== undefined) {
    check(Array.isArray(ids) && ids.length && ids.length <= 50 && new Set(ids).size === ids.length)
    ids.forEach(id => integer(id))
  }
  if (download) check(typeof revision === 'string' && revisionPattern.test(revision), 400, 'Preview the export before downloading')
  return { source: scope, filters, ids, format, fields, reading: includeReading === true, context: includeContext === true,
    marks: includeMarks === true, labels: includeLabels === true, covers: includeCovers === true, verifyPositions: verifyPositions === true, revision }
}

function header(options, scope, names) {
  return options.format === 'json' ?
    '{"schema":"enve-catalog-v1","source":' + JSON.stringify(scope) + ',"columns":' + JSON.stringify(names) + ',"books":[' :
    '\uFEFF' + names.join(',') + '\r\n'
}

function line(row, fields, format) {
  if (format === 'json') return JSON.stringify(row)
  return fields.map(field => csv(row[field] != null && typeof row[field] === 'object' ? JSON.stringify(row[field]) : row[field]))
    .join(',') + '\r\n'
}

export function catalogExport({ books, labels, editions, smart, shelves, playlists, reader, activity, goals, player, marks, covers }) {
  const busy = new Set()

  async function view(client, scope) {
    if (scope.kind === 'all') return { ...scope, title: 'Discover' }
    if (scope.kind === 'smart') {
      const { name, revision } = smart.get(client, scope.id)
      return { ...scope, title: name, revision }
    }
    if (scope.kind === 'collection') {
      const { name } = await shelves.detail(client, scope.id)
      return { ...scope, title: name }
    }
    const rows = await client.get('libraries')
    check(Array.isArray(rows), 502)
    const library = rows.find(row => row.id === scope.id)
    check(library, 404, 'Library unavailable')
    return { ...scope, title: library.name }
  }

  async function* groups(client, options, scope, signal) {
    if (options.ids) {
      yield options.ids
      return
    }
    let total
    const seen = new Set()
    for (let page = 0; total === undefined || page * pageSize < total; page++) {
      check(!signal.aborted, 408, 'The export did not finish. Narrow the filters and try again.')
      const input = { ...options.filters, pagination: { page, size: pageSize }, groupEditions: false }
      const result = scope.kind === 'smart' ? await smart.page(client, scope.id, input) : await editions.page(client,
        scope.kind === 'collection' ? { ...input, shelf: scope.id } : input, scope.kind === 'library' ? scope.id : undefined)
      check(Number.isSafeInteger(result.total) && result.total >= 0 && Array.isArray(result.items), 502)
      check(result.total <= maxRows, 413, 'Narrow the filters to export up to 5,000 books')
      total ??= result.total
      check(result.total === total && result.items.length === Math.min(pageSize, total - page * pageSize),
        409, 'The catalog changed. Preview the export again.')
      if (scope.kind === 'smart') check(result.scope.revision === scope.revision, 409, 'The smart shelf changed')
      const ids = result.items.map(book => integer(book.id))
      check(ids.every(id => !seen.has(id)) && new Set(ids).size === ids.length, 409, 'The catalog changed. Preview the export again.')
      ids.forEach(id => seen.add(id))
      for (let at = 0; at < ids.length; at += 50) yield ids.slice(at, at + 50)
    }
  }

  async function build(client, options, signal) {
    const scope = await view(client, options.source)
    if (options.labels) check(labels, 400, 'Label export is unavailable')
    if (options.covers) check(covers, 400, 'Cover export is unavailable')
    if (options.verifyPositions) check(await mayVerifyPositions(client), 403, 'Download permission is needed to verify media files')
    const hash = options.verifyPositions ? positionFingerprintBudget(client, signal) : null
    const collections = new Map(options.context ? (await client.get('shelves')).map(({ id, name }) => [id, name]) : [])
    const fields = [...options.fields, ...(options.reading ? readingColumns : []), ...(options.context ? contextColumns : []),
      ...(options.labels ? ['catalogLabels'] : []), ...(options.marks ? ['marks'] : []), ...(options.covers ? ['covers'] : []), ...(hash ? ['positionProof'] : [])]
    const parts = [header(options, scope, fields)]
    let bytes = Buffer.byteLength(parts[0])
    let rows = 0
    let sessionLimit = maxSessions
    let playlistLimit = 20000
    let markLimit = 10000
    let coverCount = 0
    const positionSummary = { fingerprinted: 0, unavailable: 0 }
    for await (const ids of groups(client, options, scope, signal)) {
      check(!signal.aborted, 408, 'The export did not finish. Narrow the filters and try again.')
      const available = await books.exportBatch(client, ids, scope.kind === 'collection' ? scope.id : undefined)
      const matches = ids.map(id => available.get(id))
      check(matches.every(book => book && (scope.kind !== 'library' || book.libraryId === scope.id)),
        409, 'A book is no longer available in this selection. Refresh the catalog and preview again.')
      const sessions = new Map()
      const finished = new Map()
      if (options.reading) {
        const history = activity.exportSessions(client.user, ids, sessionLimit + 1)
        sessionLimit -= history.length
        check(sessionLimit >= 0, 413, 'Choose fewer books to export their reading history')
        const dates = goals.exportFinishes(client.user, ids, sessionLimit + 1)
        sessionLimit -= dates.length
        check(sessionLimit >= 0, 413, 'Choose fewer books to export their reading history')
        for (const { book, finishedAt } of dates) {
          if (!finished.has(book)) finished.set(book, new Set())
          finished.get(book).add(finishedAt)
        }
        for (const { book, session } of history) {
          if (!sessions.has(book)) sessions.set(book, [])
          sessions.get(book).push(session)
        }
      }
      check(!options.covers || rows + matches.length <= 50, 413, 'Choose up to 50 books for a cover export')
      for (const book of matches) {
        const row = Object.fromEntries(options.fields.map(key => [key, columns.get(key)(book) ?? null]))
        const saved = options.reading ? reader.snapshot(client.user, book) : { positions: [], audioPosition: null }
        if (options.reading) {
          const { positions, audioPosition } = saved
          row.readStatus = book.readStatus ?? null
          row.rating = book.rating ?? null
          const bookSessions = sessions.get(book.id) ?? []
          const readTimes = [book.lastReadAt, ...positions.map(position => position.textUpdatedAt),
            ...bookSessions.filter(session => session.sessionType === 'read').map(session => session.endedAt)]
          row.lastReadAt = readTimes.filter(Boolean).sort().at(-1) ?? null
          const dates = finished.get(book.id) ?? new Set()
          if (book.dateFinished) dates.add(book.dateFinished)
          row.finishedDates = [...dates].sort()
          row.positions = positions
          row.audiobookPosition = audioPosition
          row.sessions = bookSessions
        }
        if (options.marks) {
          row.marks = marks.exported(client.user, book, markLimit + 1)
          markLimit -= row.marks.length
          check(markLimit >= 0, 413, 'Choose fewer books to export up to 10,000 highlights and bookmarks')
        }
        if (hash) {
          const proof = await exportPositionProof(client, book, saved, player, hash, row.marks)
          if (proof.reading.length || proof.audio) {
            const recheck = await books.exportBatch(client, [book.id], scope.kind === 'collection' ? scope.id : undefined)
            check(recheck.has(book.id) && JSON.stringify(recheck.get(book.id).files) === JSON.stringify(book.files),
              409, 'A media file changed. Preview again.')
          }
          row.positionProof = proof
          const transfer = readPositionTransfer(row)
          positionSummary.fingerprinted += transfer.proven
          positionSummary.unavailable += transfer.unverified
        }
        if (options.labels) row.catalogLabels = labels.exported(book.id)
        if (options.covers) {
          row.covers = await covers.exported(client, book, signal)
          coverCount += Object.keys(row.covers).length
        }
        if (options.context) {
          row.collections = book.collectionIds.filter(id => collections.has(id))
            .map(id => {
              const positions = options.format === 'json' && playlists ? playlists.positions(client.user, id, book.id) : []
              playlistLimit -= positions.length
              check(playlistLimit >= 0, 413, 'Choose up to 20,000 playlist entries per export.')
              return { id, name: collections.get(id), ...(positions.length && { positions }) }
            }).sort((a, b) => a.id - b.id)
          row.smartShelf = scope.kind === 'smart' ? { id: scope.id, name: scope.title } : null
        }
        const part = (options.format === 'json' && rows ? ',' : '') + line(row, fields, options.format)
        bytes += Buffer.byteLength(part)
        check(bytes + 3 <= maxBytes, 413, 'Narrow the filters to export a file under 16 MiB')
        parts.push(part)
        rows++
      }
    }
    if (scope.kind === 'smart') check(smart.revision(client, scope.id) === scope.revision, 409, 'The smart shelf changed')
    if (hash) check(await mayVerifyPositions(client), 403, 'Download access changed')
    if (options.format === 'json') parts.push(']}\n')
    const content = parts.join('')
    const revision = digest(JSON.stringify([client.user, scope, options.filters, options.ids, options.fields, options.reading, options.context, options.marks, options.verifyPositions, ...(options.covers ? [true] : [])]) + '\n' + content)
    return { rows, bytes: Buffer.byteLength(content), revision, content, ...(options.covers && { coverCount }), ...(hash && { positionSummary }) }
  }

  return async (client, body, signal, res) => {
    const options = parse(body, !!res, Boolean(client.applyMetadata))
    const deadline = AbortSignal.timeout(options.verifyPositions || options.covers ? 120000 : 45000)
    const stop = signal ? AbortSignal.any([deadline, signal]) : deadline
    const requestClient = {
      ...client,
      get: path => client.get(path, stop),
      request: (path, range, localSignal, ...rest) =>
        client.request(path, range, localSignal ? AbortSignal.any([stop, localSignal]) : stop, ...rest),
    }
    check(!busy.has(client.user) && busy.size < 3, 429, 'Another catalog export is running')
    busy.add(client.user)
    try {
      const result = await build(requestClient, options, stop)
      check(!stop.aborted, 408, 'The export did not finish. Narrow the filters and try again.')
      if (!res) {
        const { rows, bytes, revision, positionSummary, coverCount } = result
        return { rows, bytes, revision, ...(positionSummary && { positionSummary }), ...(options.covers && { coverCount }) }
      }
      check(result.revision === options.revision, 409, 'The catalog changed. Preview the export again.')
      res.setHeader('Content-Type', formatTypes[options.format] + '; charset=utf-8')
      res.setHeader('Content-Disposition', 'attachment; filename="enve-catalog.' + options.format + '"')
      res.end(result.content)
    } catch (error) {
      check(!deadline.aborted, 408, 'The export did not finish. Narrow the filters and try again.')
      throw error
    } finally {
      busy.delete(client.user)
    }
  }
}

