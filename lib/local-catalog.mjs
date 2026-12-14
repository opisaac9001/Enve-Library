import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, linkSync, unlinkSync } from 'node:fs'
import { copyFile, lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { conversion, stageEbook } from './ebook-conversion.mjs'
import { Readable } from 'node:stream'
import { basename, extname, join, resolve } from 'node:path'
import { contributorCredits, creditFacets, creditRoles, rolesFor } from './comic-credits.mjs'
import { canBulkEdit } from './bulk-metadata.mjs'
import { smartSelection } from './silo-catalog.mjs'
import { card } from './catalog.mjs'
import { audioTagging, taggable } from './audio-tags.mjs'
import { importChapters } from './audio.mjs'
import { albumCredits, readAudioCredits, audioAlbum, mediaFingerprint, recordingFingerprint, audioInfo, checkTrackDuration } from './local-audio.mjs'
import { descriptorPath, localKinds } from './local-formats.mjs'
import { check, digest, integer, transaction } from './common.mjs'
import { HTTPError, text } from '../vendor/club/http.mjs'
import { metadataLocks, updateLocks } from './local-metadata.mjs'
import { coverResponse, maxCoverBytes } from './cover-transfer.mjs'
import { providerArtwork } from './provider-artwork.mjs'
import { coverImages, coverSearch } from './cover-search.mjs'
import { localCovers } from './local-covers.mjs'
import { mediaTypes } from './media.mjs'
import { issueRack } from './issue-rack.mjs'
import { localSeries } from './local-series.mjs'
import { hashFile, localScans, openSource, stamp } from './local-scans.mjs'
import { pdfCover, pdfFingerprint, pdfTools } from './pdf-fingerprint.mjs'
import { comicFingerprint, inspectComic, comicPage, comicIssues, readComicCredits } from './local-comic.mjs'
import { recordMerges } from './record-merges.mjs'
import { epubEntry, epubFingerprint, inspectEpub } from './local-epub.mjs'

const maxUploadMb = 8192
const scalarFacets = {
  series: 'seriesName', publisher: 'publisher', language: 'language',
}
const listFacets = { ...creditFacets, author: 'authors', narrator: 'narrator', tag: 'tags', genre: 'categories', mood: 'moods' }
const numericFacets = {
  file_size: 'CAST(b.bytes / 1024 AS INTEGER)',
  published_year: "CAST(substr(json_extract(b.metadata, '$.publishedDate'), 1, 4) AS INTEGER)",
  page_count: "json_extract(b.metadata, '$.pageCount')",
  age_rating: "json_extract(b.metadata, '$.ageRating')",
}
const orders = {
  title: "json_extract(b.metadata, '$.title') COLLATE NOCASE",
  addedOn: 'b.added',
  seriesName: "json_extract(b.metadata, '$.seriesName') COLLATE NOCASE",
  seriesNumber: "json_extract(b.metadata, '$.seriesNumber')",
  authorName: "json_extract(b.metadata, '$.authors[0]') COLLATE NOCASE",
  publishedDate: "json_extract(b.metadata, '$.publishedDate')",
  pageCount: "json_extract(b.metadata, '$.pageCount')",
  publisher: "json_extract(b.metadata, '$.publisher') COLLATE NOCASE",
  language: "json_extract(b.metadata, '$.language') COLLATE NOCASE",
  narrator: "CASE json_type(b.metadata, '$.narrator') WHEN 'text' THEN json_extract(b.metadata, '$.narrator') ELSE json_extract(b.metadata, '$.narrator[0]') END COLLATE NOCASE",
}
const ok = (value) => value === undefined ? new Response(null, { status: 204 }) : Response.json(value)
const fold = (value) => typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : ''

async function fileResponse(row, path, range, signal, file) {
  const headers = { 'Content-Type': mediaTypes[row.extension] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes',
    ETag: '"' + row.hash + '"' }
  let start = 0
  let end = row.bytes - 1
  if (range) {
    const parts = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (parts && (parts[1] || parts[2])) {
      start = parts[1] ? Number(parts[1]) : Math.max(0, row.bytes - Number(parts[2]))
      if (parts[1] && parts[2]) end = Math.min(end, Number(parts[2]))
    }
    if (!parts || (!parts[1] && !parts[2]) || !(start <= end)) {
      await file?.close()
      headers['Content-Range'] = 'bytes */' + row.bytes
      return new Response(null, { status: 416, headers })
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + row.bytes
  }
  headers['Content-Length'] = String(end - start + 1)
  if (signal?.aborted) {
    await file?.close()
    signal.throwIfAborted()
  }
  const options = { start, end, signal }
  const stream = file ? file.createReadStream(options) : createReadStream(path, options)
  const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } })
  return new Response(body, { status: range ? 206 : 200, headers })
}

export async function inspect(source, entry, signal, includeCover) {
  const { type, extension } = entry
  const name = basename(entry.name)
  let publication
  if (conversion.formats.includes(extension))
    return stageEbook(source.file, name, source.bytes, null, tmpdir(), signal, ({ metadata }) => ({ metadata }))
  if (type === 'EPUB') publication = await inspectEpub(descriptorPath(source.file))
  else if (type === 'CBX') publication = await inspectComic(source.file, extension, signal)
  else if (type === 'AUDIOBOOK') publication = await audioInfo(source.file, signal, includeCover)
  else {
    const header = Buffer.alloc(1024)
    await source.file.read(header, 0, header.length, 0)
    check(header.includes('%PDF-'), 422, 'This PDF could not be read')
    publication = { metadata: {} }
  }
  publication.metadata.title ||= basename(name, extname(name))
  return { ...publication, type, name, extension }
}

export function localCatalog(db, directory, accounts, options = {}) {
  const root = resolve(directory, 'books')
  const blobs = join(root, 'objects')
  db.function('silo_version', { deterministic: true }, (id, type, name, bytes, added) =>
    card({ id, primaryFile: { id, bookType: type, fileName: name, fileSizeKb: Math.floor(bytes / 1024), addedOn: added } }).files[0].version)
  db.function('enve_fold', { deterministic: true }, fold)
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_libraries(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    INSERT INTO local_libraries(id,name) SELECT 1,'Library'
      WHERE NOT EXISTS (SELECT 1 FROM local_libraries);
    CREATE TABLE IF NOT EXISTS local_books(
      id INTEGER PRIMARY KEY AUTOINCREMENT, library INTEGER NOT NULL REFERENCES local_libraries(id),
      name TEXT NOT NULL, extension TEXT NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL,
      hash TEXT NOT NULL, metadata TEXT NOT NULL, info TEXT, added TEXT NOT NULL,
      UNIQUE(library,name), UNIQUE(library,hash)
    );
    CREATE TABLE IF NOT EXISTS local_ebook_sources(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, hash TEXT NOT NULL, bytes INTEGER NOT NULL,
      name TEXT NOT NULL, format TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ebook_source_hash ON local_ebook_sources(hash);
    CREATE TABLE IF NOT EXISTS local_file_originals(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, hash TEXT NOT NULL, bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_track_originals(
      book INTEGER NOT NULL REFERENCES local_file_originals(book) ON DELETE CASCADE, position INTEGER NOT NULL,
      hash TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(book,position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS local_original_hash ON local_file_originals(hash);
    CREATE TEMP VIEW local_book_fingerprints AS
      SELECT id,library,hash FROM local_books
      UNION ALL SELECT b.id,b.library,e.hash FROM local_books b JOIN local_ebook_sources e ON e.book=b.id
      UNION ALL SELECT b.id,b.library,o.hash FROM local_books b JOIN local_file_originals o ON o.book=b.id;
    CREATE INDEX IF NOT EXISTS local_books_by_library ON local_books(library,id);
    CREATE INDEX IF NOT EXISTS local_books_newest ON local_books(library,added DESC,id);
    CREATE INDEX IF NOT EXISTS local_comic_issues ON local_books(library, json_extract(metadata,'$.seriesName'),
      json_extract(info,'$.volume'), json_extract(metadata,'$.seriesNumber')) WHERE type='CBX';
    CREATE TABLE IF NOT EXISTS local_audio_tracks(
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, position INTEGER NOT NULL,
      hash TEXT NOT NULL, bytes INTEGER NOT NULL, extension TEXT NOT NULL, PRIMARY KEY(book,position)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS local_audio_covers(
      book INTEGER PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, jpeg BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_collections(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES local_accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE, icon TEXT, icon_type TEXT, public INTEGER NOT NULL,
      UNIQUE(owner,name)
    );
    CREATE TABLE IF NOT EXISTS local_collection_books(
      collection INTEGER NOT NULL REFERENCES local_collections(id) ON DELETE CASCADE,
      book INTEGER NOT NULL REFERENCES local_books(id) ON DELETE CASCADE,
      PRIMARY KEY(collection,book)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS local_collection_books_lookup ON local_collection_books(book,collection);
  `)
  const libraryRow = db.prepare('SELECT id,name FROM local_libraries WHERE id=?')
  const originalSize = db.prepare('SELECT bytes FROM local_file_originals WHERE book=?')
  const originalTracks = db.prepare('SELECT bytes FROM local_track_originals WHERE book=? ORDER BY position')
  const selectBook = db.prepare('SELECT * FROM local_books WHERE id=?')
  const selectByHash = db.prepare('SELECT id FROM local_book_fingerprints WHERE library=? AND hash=?')
  const addBook = db.prepare(`INSERT INTO local_books(library,name,extension,type,bytes,hash,metadata,info,added)
    VALUES(?,?,?,?,?,?,?,?,?)`)

  const addTrack = db.prepare('INSERT INTO local_audio_tracks(book,position,hash,bytes,extension) VALUES(?,?,?,?,?)')
  const managedTrack = db.prepare('SELECT hash,bytes,extension FROM local_audio_tracks WHERE book=? AND position=?')
  const addCover = db.prepare('INSERT INTO local_audio_covers(book,jpeg) VALUES(?,?)')
  const ebookSource = db.prepare('SELECT hash,bytes,name,format FROM local_ebook_sources WHERE book=?')
  const addSource = db.prepare('INSERT INTO local_ebook_sources(book,hash,bytes,name,format) VALUES(?,?,?,?,?)')
  function insert(library, name, extension, type, bytes, hash, metadata, info, cover, source) {
    const result = addBook.run(library, name, extension, type, bytes, hash, JSON.stringify(metadata),
      info ? JSON.stringify(info) : null, new Date().toISOString())
    const id = Number(result.lastInsertRowid)
    if (source) addSource.run(id, source.hash, source.bytes, source.name, source.format)
    if (cover) addCover.run(id, cover)
    options.added?.(library, id)
    return id
  }

  const scans = localScans(db, { ...options, directory, insert, inspect })
  const records = recordMerges(db, accounts, options.changed, async (row, signal, verify) => {
    const tracks = row.type === 'AUDIOBOOK' && JSON.parse(row.info).tracks
    const hashes = []
    for (let i = 0; i < (tracks ? tracks.length : 1); i++) {
      signal.throwIfAborted()
      verify()
      let source = await scans.media(row, i)
      try {
        if (row.type === 'PDF' || row.type === 'CBX') {
          source ??= await openSource(await realpath(blobs), row.hash)
          check(source.bytes <= (row.type === 'PDF' ? 2 ** 30 : 2 ** 31), 413, 'File is too large to compare.')
          check(source.bytes === row.bytes && await hashFile(source, signal) === row.hash, 412, 'The file changed.')
          const result = row.type === 'PDF' ? await pdfFingerprint(source.file, signal, verify)
            : await comicFingerprint(source.file, row.extension, signal, verify)
          return { ...result, recheck: async () => {
            const stat = await lstat(source.path, { bigint: true }).catch(() => null)
            check(stat && stamp(stat) === source.stamp, 412, 'The file changed during comparison.')
          } }
        }
        if (row.type === 'EPUB') {
          const path = source ? descriptorPath(source.file) : join(blobs, row.hash)
          return { hash: await epubFingerprint(path, signal) }
        }
        const file = source?.file ?? join(blobs, tracks ? managedTrack.get(row.id, i).hash : row.hash)
        hashes.push(await recordingFingerprint(file, signal))
      } finally {
        await source?.file.close()
      }
    }
    return { hash: mediaFingerprint(hashes.map(hash => ({ hash }))) }
  })
  const visibleBook = db.prepare('SELECT * FROM visible_local_books WHERE id=?')

  function maySee(account, library) {
    const { permissions, assignedLibraries } = account
    return permissions.admin || permissions.canAccessAllLibraries || assignedLibraries?.some(value => (value?.id ?? value) === library)
  }

  function libraryView(row) {
    return { ...row, managed: true, sourceFolders: scans.counts.get(row.id) ?? 0,
      revision: digest(JSON.stringify(row)), available: true,
      allowedFormats: localKinds, paths: [{ id: row.id }] }
  }

  function details(account, id) {
    const row = visibleBook.get(integer(Number(id)))
    check(row && maySee(account, row.library), 404, 'Book unavailable')
    return row
  }

  const artwork = localCovers(db, { ...options, accounts, details })

  const image = coverImages(options.fetcher, options.encoder)
  const discovery = options.encoder && coverSearch({ ...options, accounts, details, artwork, image })
  const fetchArtwork = options.encoder && providerArtwork(options.encoder, image, options.fetcher)

  function bookMetadata(row) {
    const data = JSON.parse(row.metadata)
    if (typeof data.narrator === 'string') data.narrator = [data.narrator]
    return data
  }

  function view(row, account) {
    const info = JSON.parse(row.info)
    const metadata = bookMetadata(row)
    const ebook = row.type === 'EPUB' && ebookSource.get(row.id)
    const shelves = db.prepare(`SELECT c.id FROM local_collections c
      JOIN local_collection_books cb ON c.id=cb.collection WHERE cb.book=? AND (c.owner=? OR c.public=1)`).all(row.id, account.id)
    return {
      id: row.id, libraryId: row.library, libraryName: libraryRow.get(row.library).name,
      libraryPath: { id: row.library }, addedOn: row.added, metadata, shelves,
      coverAvailable: Boolean(info?.coverPath || info?.coverPage || (row.type === 'PDF' && pdfTools && magazine.get(row.id))) || artwork.available(row.id),
      primaryFile: { id: row.id, bookType: row.type, extension: row.extension, fileName: row.name,
        ...(row.type === 'CBX' && { comic: { count: info.count, direction: info.direction } }),
        ...(ebook && { sourceFormat: ebook.format, sourceFilename: ebook.name }),
        identitySizeKb: Math.floor((originalSize.get(row.id)?.bytes ?? row.bytes) / 1024),
        fileSizeKb: Math.floor(row.bytes / 1024), addedOn: row.added, folderBased: row.type === 'AUDIOBOOK' && Boolean(info?.folderBased) },
    }
  }

  function selection(account, query) {
    const conditions = []
    const values = []
    if (!(account.permissions.admin || account.permissions.canAccessAllLibraries)) {
      const assigned = (account.assignedLibraries ?? []).map(item => item?.id ?? item)
      conditions.push('b.library IN (SELECT value FROM json_each(?))')
      values.push(JSON.stringify(assigned))
    }
    let ordering
    if (query.has('smartQuery')) {
      const result = smartSelection(account, JSON.parse(query.get('smartQuery')))
      conditions.push(result.selection.where)
      values.push(...result.selection.values)
      ordering = result.ordering
    }
    if (query.has('contributor')) {
      const role = query.get('creditRole')
      conditions.push('b.id IN (SELECT book FROM local_contributor_credits WHERE person=?' + (role ? ' AND role=?' : '') + ')')
      values.push(query.get('contributor'))
      if (role) values.push(role)
    }
    const search = fold(query.get('query')?.trim())
    if (search) {
      conditions.push("EXISTS (SELECT 1 FROM json_tree(b.metadata) WHERE type='text' AND instr(enve_fold(value),?)>0)")
      values.push(search)
    }
    const series = []
    for (const facet of query.getAll('facet').filter(Boolean)) {
      const colon = facet.indexOf(':')
      const sign = facet[0]
      const field = facet.slice(['-', '+'].includes(sign) ? 1 : 0, colon)
      const value = facet.slice(colon + 1)
      if (field === 'series' && sign !== '-') {
        series.push(fold(value))
        continue
      }
      if (Object.hasOwn(numericFacets, field)) {
        const limits = /^(\d+|\*)\.\.(\d+|\*)$/.exec(value)
        check(limits)
        const expression = numericFacets[field]
        conditions.push(expression + ' BETWEEN ? AND ?')
        values.push(limits[1] === '*' ? 0 : Number(limits[1]), limits[2] === '*' ? Number.MAX_SAFE_INTEGER : Number(limits[2]))
      } else if (Object.hasOwn(listFacets, field)) {
        conditions.push((sign === '-' ? 'NOT ' : '') +
          "EXISTS (SELECT 1 FROM json_each(b.metadata, '$." + listFacets[field] + "') WHERE enve_fold(value)=?)")
        values.push(fold(value))
      } else if (Object.hasOwn(scalarFacets, field)) {
        conditions.push("enve_fold(json_extract(b.metadata, '$." + scalarFacets[field] + "'))" +
          (sign === '-' ? ' <> ?' : ' = ?'))
        values.push(fold(value))
      } else if (field === 'library' || field === 'file_type') {
        conditions.push(field === 'library' ? 'b.library=?' : 'b.type=?')
        values.push(field === 'library' ? integer(Number(value)) : value)
      } else if (field === 'shelf') {
        conditions.push(`EXISTS (SELECT 1 FROM local_collection_books cb JOIN local_collections c ON c.id=cb.collection
          WHERE cb.book=b.id AND c.id=? AND (c.owner=? OR c.public=1))`)
        values.push(integer(Number(value)), account.id)
      } else check(false, 400, 'Unsupported catalog filter')
    }
    if (query.has('seriesLabel')) {
      conditions.push("coalesce((SELECT enve_fold(label) FROM local_series_labels WHERE book=b.id),'')=?")
      values.push(fold(query.get('seriesLabel')))
    }
    if (series.length) {
      conditions.push("enve_fold(json_extract(b.metadata, '$.seriesName')) IN (SELECT value FROM json_each(?))")
      values.push(JSON.stringify(series))
    }
    // Explicit shelves, including Kobo, select the exact file their owner chose.
    const table = query.getAll('facet').some(facet => /^[+-]?shelf:/.test(facet)) ? 'visible_local_books' : 'catalog_books'
    return { table, conditions, ordering, where: conditions.length ? ' WHERE ' + conditions.join(' AND ') : '', values }
  }

  function sortOrder(query, ordering) {
    if (ordering && !query.has('sort')) return ' ORDER BY ' + ordering
    const sort = (query.get('sort') ?? '-addedOn').split(',').slice(0, 3).map(term => {
      const descending = term.startsWith('-')
      const key = descending ? term.slice(1) : term
      check(Object.hasOwn(orders, key))
      return orders[key] + (descending ? ' DESC' : ' ASC')
    })
    return ' ORDER BY ' + sort.join(',') + ', b.id'
  }

  function page(account, query) {
    const { table, where, values, ordering } = selection(account, query)
    const number = integer(Number(query.get('page') ?? 0), 0, 1000000)
    const size = integer(Number(query.get('size') ?? 24), 1, 100)
    const { total } = db.prepare('SELECT count(*) AS total FROM ' + table + ' b' + where).get(...values)
    // Keep EPUB manifests out of the sort and offset scan.
    const ids = db.prepare('SELECT b.id FROM ' + table + ' b' + where +
      sortOrder(query, ordering) + ' LIMIT ? OFFSET ?').all(...values, size, number * size)
    const content = ids.map(({ id }) => view(details(account, id), account))
    return { page: { totalElements: total, number, size }, content }
  }

  const importRows = db.prepare(`SELECT id,name,extension,metadata FROM visible_local_books
    WHERE library=? AND id>? ORDER BY id LIMIT 200`)
  const importSize = db.prepare('SELECT count(*) AS total, max(id) AS last FROM visible_local_books WHERE library=?')
  function importPage(user, library, after) {
    const account = accounts.get(user)
    check(account && maySee(account, library) && libraryRow.get(library), 404, 'Destination library unavailable')
    const rows = importRows.all(library, after)
    const done = rows.length < 200
    return { rows, done, ...((!after || done) && importSize.get(library)) }
  }

  function facets(account, query, field) {
    if (field === 'shelf') {
      const links = collections(account).map(({ id, bookCount }) => ({ value: String(id), properties: { numberOfItems: bookCount } }))
      return { facets: [{ metadata: { key: field }, links }], links: [] }
    }
    const list = Object.hasOwn(listFacets, field)
    const key = list ? listFacets[field] : Object.hasOwn(scalarFacets, field) ? scalarFacets[field] : null
    check(key, 404)
    const { table, where, values } = selection(account, query)
    const size = integer(Number(query.get('size') ?? 25), 1, 100)
    const page = integer(Number(query.get('page') ?? 0), 0, 40000)
    const search = fold(query.get('search'))
    const scanned = db.prepare(`SELECT value, count(DISTINCT id) AS total FROM (
      SELECT b.id, ${list ? 'f.value' : "json_extract(b.metadata,'$." + key + "')"} AS value FROM ${table} b
      ${list ? "JOIN json_each(b.metadata, '$." + key + "') f" : ''}${where}
    ) WHERE typeof(value)='text' AND value<>'' AND instr(enve_fold(value),?)>0
      GROUP BY enve_fold(value) ORDER BY enve_fold(value) LIMIT ? OFFSET ?`).all(...values, search, size + 1, page * size)
    return { facets: [{ metadata: { key: field }, links: scanned.slice(0, size).map(({ value, total }) => ({
      value, properties: { numberOfItems: total },
    })) }], links: scanned.length > size ? [{ rel: 'next' }] : [] }
  }

  function collections(account, id) {
    const { where, values } = selection(account, new URLSearchParams())
    return db.prepare(`SELECT c.id,c.owner AS userId,c.name,c.icon,c.icon_type AS iconType,c.public AS publicShelf,
      (SELECT count(*) FROM local_collection_books cb JOIN visible_local_books b ON b.id=cb.book
        ${where || ' WHERE 1=1'} AND cb.collection=c.id) AS bookCount FROM local_collections c
      WHERE (c.owner=? OR c.public=1) ${id === undefined ? '' : 'AND c.id=?'} ORDER BY c.id`)
      .all(...values, account.id, ...(id === undefined ? [] : [id]))
      .map(row => ({ ...row, publicShelf: Boolean(row.publicShelf) }))
  }

  function manageCollection(account, method, id, body) {
    const prior = id === undefined ? undefined : collections(account, id)[0]
    if (id !== undefined) check(prior, 404, 'Collection unavailable')
    if (method === 'GET') return ok(prior ?? collections(account))
    if (prior) check(prior.userId === account.id, 403, 'Only the owner can change this collection')
    if (method === 'DELETE' && prior) {
      db.prepare('DELETE FROM local_collections WHERE id=?').run(id)
      return ok()
    }
    check((method === 'POST' && !prior) || (method === 'PUT' && prior), 405)
    check(!body.publicShelf || account.permissions.admin, 403)
    const name = text(body.name, 100)
    const existing = db.prepare('SELECT id FROM local_collections WHERE owner=? AND name=?').get(account.id, name)
    check(!existing || existing.id === id, 409, 'A collection with this name already exists')
    const columns = [name, body.icon ?? null, body.iconType ?? null, Number(Boolean(body.publicShelf))]
    if (prior) db.prepare('UPDATE local_collections SET name=?,icon=?,icon_type=?,public=? WHERE id=?').run(...columns, id)
    else id = Number(db.prepare('INSERT INTO local_collections(owner,name,icon,icon_type,public) VALUES(?,?,?,?,?)')
      .run(account.id, ...columns).lastInsertRowid)
    return ok(collections(account, id)[0])
  }

  async function ingest(user, { libraryId, pathId, name, type, staged, length, inbox, parts, title, expectedHash, signal = inbox?.signal, verify }) {
    signal?.throwIfAborted()
    verify?.()
    const account = accounts.get(user)
    check(account, 401, 'Sign in required')
    const { permissions } = account
    check(!permissions.demoUser && (permissions.admin || permissions.canUpload), 403, 'Upload permission required')
    check(pathId === libraryId && maySee(account, libraryId) && libraryRow.get(libraryId), 404, 'Library unavailable')
    check(localKinds.includes(type), 415, 'This library does not accept this file type')
    const files = parts ?? [{ name, staged, bytes: length, expectedHash }]
    for (const file of files) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(file.staged, { signal })) hash.update(chunk)
      file.hash = hash.digest('hex')
      check(!file.expectedHash || file.hash === file.expectedHash, 409, 'A staged track changed. Discard this upload and start again.')
    }
    const sha256 = mediaFingerprint(files)
    function verifyDestination() {
      signal?.throwIfAborted()
      verify?.()
      const current = accounts.get(user)
      const library = libraryRow.get(libraryId)
      check(current && !current.permissions.demoUser && (current.permissions.admin || current.permissions.canUpload) &&
        maySee(current, libraryId) && library, 403, 'Upload destination unavailable')
      if (inbox) check(libraryView(library).revision === inbox.revision, 409, 'Review the updated library before importing')
    }

    function duplicate(known) {
      check(!db.prepare('SELECT 1 FROM local_hidden_media WHERE book=?').get(known.id),
        409, 'This edition is hidden. An administrator can restore it from transfer history.')
      check(visibleBook.get(known.id), 409, 'Rescan the library before importing this book')
      inbox?.accept(known.id, false)
      return { bookId: known.id, filename: selectBook.get(known.id).name, ...(inbox && { duplicate: true }) }
    }

    const existing = selectByHash.get(libraryId, sha256)
    if (existing && (inbox || !scans.sourceByBook.get(existing.id))) {
      if (parts?.some(file => file.expectedDurationMs)) {
        const info = JSON.parse(selectBook.get(existing.id).info)
        parts.forEach((file, i) => checkTrackDuration(file.expectedDurationMs, info.tracks[i].durationMs, i))
      }
      await inbox?.verify?.()
      return transaction(db, () => {
        verifyDestination()
        return duplicate(existing)
      })
    }
    const extension = extname(name).slice(1).toLowerCase()
    if (conversion.formats.includes(extension)) {
      check(!parts && type === 'EPUB', 415)
      return stageEbook(staged, name, length, sha256, blobs, signal, publication => {
        files.push(publication.rendition)
        return savePublication(publication)
      })
    }
    let publication
    if (parts) {
      const items = []
      let needCover = true
      for (const file of parts) {
        let item
        try {
          item = await audioInfo(file.staged, signal, needCover)
        } catch (error) {
          if (error.code === 'incomplete_audio')
            throw new HTTPError(422, 'Track ' + (items.length + 1) + ' is incomplete. Finish copying or replace the track.', error.code)
          throw error
        }
        checkTrackDuration(file.expectedDurationMs, item.info.durationMs, items.length)
        if (item.cover) needCover = false
        item.metadata.title ||= basename(file.name, extname(file.name))
        items.push({ ...item, name: file.name, bytes: file.bytes })
      }
      publication = audioAlbum(basename(name, extname(name)), items)
    } else if (type === 'EPUB') publication = await inspectEpub(staged)
    else if (type === 'CBX') publication = await inspectComic(staged, extension, inbox?.signal)
    else if (type === 'AUDIOBOOK') publication = await audioInfo(staged, signal)
    else publication = { metadata: {} }
    return savePublication(publication)

    async function savePublication(publication) {
      const { metadata: embedded, info, cover, rendition, source } = publication
      const filename = publication.name ?? name
      const custom = await inbox?.loadCover?.()
      const metadata = { ...embedded, title: title || embedded.title || basename(name, extname(name)) }
      if (inbox) {
        if (inbox.metadata.seriesName && embedded.seriesName !== inbox.metadata.seriesName) {
          delete metadata.seriesNumber
          delete metadata.seriesTotal
        }
        for (const [key, value] of Object.entries(inbox.metadata)) {
          if (value === null || (Array.isArray(value) && !value.length)) delete metadata[key]
          else metadata[key] = value
        }
      }
      await mkdir(blobs, { recursive: true, mode: 0o700 })
      function commit(objects) {
        const linked = []
        try {
          return transaction(db, () => {
            verifyDestination()
            const known = selectByHash.get(libraryId, sha256)
            if (known && (inbox || !scans.sourceByBook.get(known.id))) return duplicate(known)
            if (known && !source && ebookSource.get(known.id)) return duplicate(known)
            if (rendition && !known) check(!selectByHash.get(libraryId, rendition.hash),
              409, 'This converted EPUB is already in the library')
            if (!known) check(!db.prepare('SELECT 1 FROM local_books WHERE library=? AND name=?').get(libraryId, filename),
              409, 'A different book already uses this file name')
            for (const file of objects) {
              const object = join(blobs, file.hash)
              try {
                linkSync(file.staged, object)
                linked.push(object)
              } catch (error) {
                if (error.code !== 'EEXIST') throw error
              }
            }
            if (known) db.prepare('DELETE FROM local_sources WHERE book=?').run(known.id)
            const bookId = known?.id ?? insert(libraryId, filename, publication.extension ?? extension, type,
              rendition?.bytes ?? length, rendition?.hash ?? sha256, metadata, info, cover, source)
            if (parts) {
              for (const [index, part] of parts.entries()) {
                addTrack.run(bookId, index, part.hash, part.bytes, extname(part.name).slice(1).toLowerCase())
              }
            }
            const chapterCount = inbox?.chapters && importChapters(db, card(view(selectBook.get(bookId), account)),
              { ...info, totalSizeBytes: length }, inbox.chapters)
            if (!known && custom) {
              const row = selectBook.get(bookId)
              artwork.replace(row, artwork.state(row).revision, custom)
            }
            inbox?.accept(bookId, !known)
            if (!known) options.scanned?.(bookId)
            return { bookId, filename: known ? selectBook.get(bookId).name : filename,
              ...(chapterCount != null && { chapterCount }) }
          })
        } catch (error) {
          for (const object of linked) unlinkSync(object)
          throw error
        }
      }

      await inbox?.verify?.()
      try {
        return commit(files)
      } catch (error) {
        if (error.code !== 'EXDEV') throw error
        const copies = files.map(file => ({ ...file, staged: join(blobs, '.' + randomUUID()) }))
        try {
          for (const [index, copy] of copies.entries()) {
            await copyFile(files[index].staged, copy.staged, constants.COPYFILE_EXCL)
          }
          await inbox?.verify?.()
          return commit(copies)
        } finally {
          for (const copy of copies) await rm(copy.staged, { force: true })
        }
      }
    }
  }

  function applyMetadata(user, rows, capture) {
    const account = accounts.get(user)
    check(canBulkEdit(account?.permissions), 403)
    const save = db.prepare('UPDATE local_books SET metadata=? WHERE id=?')
    const libraries = new Set()
    transaction(db, () => {
      for (const item of rows) {
        const row = details(account, item.id)
        const metadata = bookMetadata(row)
        let previousCover
        for (const field of item.fields) {
          if (field.status !== 'change') continue
          const key = field.key === 'genres' ? 'categories' : field.key
          check(!metadata.allMetadataLocked && !metadata[key + 'Locked'], 409, 'A metadata lock changed')
          if (key === 'cover' || key === 'audiobookCover') {
            check(account.permissions.admin || account.permissions.canEditMetadata, 403)
            check((key === 'audiobookCover') === (row.type === 'AUDIOBOOK'), 409)
            if (capture) previousCover = artwork.custom(row.id)
            artwork.replace(row, field.revision, Buffer.from(field.after.jpeg, 'base64'))
            continue
          }
          let before = metadata[key] ?? (Array.isArray(field.before) ? [] : null)
          const credit = Object.hasOwn(creditRoles, key)
          if (credit) check(Object.hasOwn(rolesFor(row.type), key), 409)
          if (Array.isArray(before) && !credit && !['authors', 'narrator'].includes(key)) before = [...before].sort()
          check(JSON.stringify(before) === JSON.stringify(field.before), 409, 'The book changed during review')
          if (field.after === null) delete metadata[key]
          else metadata[key] = field.after
        }
        save.run(JSON.stringify(metadata), row.id)
        capture?.(row, metadata, item.fields, previousCover)
        libraries.add(row.library)
      }
    })
    for (const id of libraries) options.changed(id)
  }

  async function deliverySource(row, index, multipart = false) {
    const source = await scans.media(row, index)
    if (source) return source
    const part = multipart ? managedTrack.get(row.id, index) : row
    check(part, 404, 'Track unavailable')
    return await options.filedMedia?.(row, index, part) ?? part
  }

  async function resourceFor(row, resource, signal) {
    const source = await deliverySource(row, 0)
    try {
      if (row.type === 'CBX')
        return await comicPage(source.file ?? join(blobs, row.hash), row.extension, row.hash, resource, signal)
      return await epubEntry(source.file ? descriptorPath(source.file) : join(blobs, row.hash), resource)
    } finally {
      await source.file?.close()
    }
  }

  const rack = issueRack(db, selection)
  const magazine = db.prepare('SELECT 1 FROM issue_index WHERE book=? AND issue IS NOT NULL')
  const previews = new Map()
  const renderers = [Promise.resolve(), Promise.resolve()]
  let queued = 0

  async function magazineCover(account, row, signal) {
    if (previews.has(row.hash)) return previews.get(row.hash)
    check(queued < 48, 503, 'Cover queue is full')
    queued++
    const next = renderers.shift().then(async () => {
      signal?.throwIfAborted()
      check(details(account, row.id).hash === row.hash, 404)
      if (previews.has(row.hash)) return previews.get(row.hash)
      const source = await deliverySource(row, 0)
      const opened = source.file ? source : await openSource(await realpath(blobs), row.hash)
      try {
        const timeout = AbortSignal.timeout(8000)
        const jpeg = await pdfCover(opened.file, signal ? AbortSignal.any([signal, timeout]) : timeout)
        check(details(account, row.id).hash === row.hash, 404)
        previews.set(row.hash, jpeg)
        if (previews.size > 48) previews.delete(previews.keys().next().value)
        return jpeg
      } finally {
        await opened.file.close()
      }
    }).finally(() => { queued-- })
    renderers.push(next.catch(() => {}))
    return next
  }

  async function comicJpeg(source, signal) {
    const jpeg = await options.encoder?.comicCover(Buffer.from(await source.arrayBuffer()), signal)
    check(jpeg, 422, 'Cannot convert comic cover')
    return jpeg
  }

  async function sidecarCover(row, signal) {
    const image = artwork.image(row.id)
    if (image) return Buffer.from(image)
    if (row.type === 'CBX') return comicJpeg(await resourceFor(row, JSON.parse(row.info).coverPage, signal), signal)
    if (row.type !== 'EPUB') return null
    const resource = JSON.parse(row.info)?.coverPath?.split('/').map(encodeURIComponent).join('/')
    if (!resource) return null
    const bytes = await coverResponse(await resourceFor(row, resource, signal), true)
    const jpeg = await options.encoder?.artwork(bytes, false, signal)
    check(jpeg, 422, 'Cannot convert cover')
    return jpeg
  }

  async function handle(account, method, path, body, range, signal) {
    const { permissions } = account
    const { pathname, searchParams: query } = new URL('http://enve.local/' + path)
    const route = method + ' ' + pathname
    if (route === 'GET /app/users/me') return ok({ maxFileUploadSizeMb: maxUploadMb })
    if (route === 'GET /enve/libraries/scans') {
      check(!permissions.demoUser && (permissions.admin || permissions.canManageLibrary), 403)
      return ok({ scans: [...scans.ids].filter(id => maySee(account, id) && libraryRow.get(id)).map(scans.status) })
    }
    const administration = /^\/enve\/admin\/libraries(?:\/(\d+)(\/remove)?)?$/.exec(pathname)
    if (administration) {
      check(permissions.admin, 403)
      const id = administration[1] ? integer(+administration[1]) : undefined
      const current = id && libraryRow.get(id)
      if (method === 'GET' && !id) return ok(db.prepare('SELECT id,name FROM local_libraries ORDER BY id').all().map(libraryView))
      if (id) {
        check(current, 404, 'Library unavailable')
        check(body?.revision === libraryView(current).revision, 409, 'Reload the library before saving changes')
      }
      if (method === 'POST' && id && administration[2]) {
        check(!options.inboxes?.has(id), 409, 'Remove the BookDrop folder assignment before removing this library')
        check(!scans.ids.has(id) && !db.prepare('SELECT 1 FROM local_folder_links WHERE library=?').get(id),
          409, 'Remove the configured source folders before removing this library')
        check(body.name === current.name, 400, 'Enter the library name to remove it')
        check(!db.prepare('SELECT 1 FROM local_books WHERE library=? LIMIT 1').get(id), 409, 'Remove the books from this library first')
        check(db.prepare('SELECT count(*) AS total FROM local_libraries').get().total > 1, 409, 'Keep at least one library')
        db.prepare('DELETE FROM local_libraries WHERE id=?').run(id)
        return ok()
      }
      check((method === 'POST' && !id) || (method === 'PATCH' && id && !administration[2]), 405)
      check(Object.keys(body).every(key => key === 'name' || key === 'revision'))
      const name = text(body.name, 120)
      check(!/[\r\n\t]/.test(name))
      const duplicate = db.prepare('SELECT id FROM local_libraries WHERE name=? COLLATE NOCASE').get(name)
      check(!duplicate || duplicate.id === id, 409, 'A library with this name already exists')
      if (id) {
        db.prepare('UPDATE local_libraries SET name=? WHERE id=?').run(name, id)
        return ok(libraryView(libraryRow.get(id)))
      }
      const created = db.prepare('INSERT INTO local_libraries(name) VALUES(?)').run(name)
      return Response.json(libraryView(libraryRow.get(created.lastInsertRowid)), { status: 201 })
    }
    if (route === 'GET /libraries') return ok(db.prepare('SELECT id,name FROM local_libraries ORDER BY id').all()
      .filter(row => maySee(account, row.id)).map(libraryView))
    if (route === 'GET /libraries/health') return ok(Object.fromEntries(db.prepare('SELECT id FROM local_libraries').all()
      .filter(row => maySee(account, row.id)).map(({ id }) => [id, true])))
    const library = /^\/libraries\/(\d+)(\/refresh)?$/.exec(pathname)
    if (library) {
      const id = integer(+library[1])
      const row = libraryRow.get(id)
      check(row && maySee(account, id), 404, 'Library unavailable')
      if (method === 'GET' && !library[2]) return ok(libraryView(row))
      if (method === 'PUT' && library[2]) {
        check(!permissions.demoUser && (permissions.admin || permissions.canManageLibrary), 403)
        return ok(scans.start(id))
      }
    }
    if (route === 'GET /books/page') return ok(page(account, query))
    if (route === 'GET /books/ids') {
      const { table, where, values, ordering } = selection(account, query)
      const ids = db.prepare('SELECT b.id FROM ' + table + ' b' + where + sortOrder(query, ordering) + ' LIMIT 1000001').all(...values)
      check(ids.length <= 1000000, 413, 'Use a narrower filter')
      return ok(ids.map(({ id }) => id))
    }
    if (route === 'GET /books/batch') {
      const ids = (query.get('ids') ?? '').split(',').filter(Boolean).map(value => integer(Number(value)))
      check(ids.length <= 50)
      return ok([...new Set(ids)].map(id => visibleBook.get(id)).filter(row => row && maySee(account, row.library))
        .map(row => view(row, account)))
    }
    if (method === 'GET' && pathname.startsWith('/books/facets/')) return ok(facets(account, query, pathname.slice(14)))
    const collection = /^\/shelves(?:\/(\d+))?$/.exec(pathname)
    if (collection) return manageCollection(account, method, collection[1] ? integer(+collection[1]) : undefined, body)
    if (route === 'POST /books/shelves') {
      const books = body.bookIds.map(id => details(account, id))
      const add = db.prepare('INSERT OR IGNORE INTO local_collection_books(collection,book) VALUES(?,?)')
      const remove = db.prepare('DELETE FROM local_collection_books WHERE collection=? AND book=?')
      transaction(db, () => {
        for (const [ids, mutation] of [[body.shelvesToAssign, add], [body.shelvesToUnassign, remove]]) {
          for (const id of ids) {
            check(collections(account, id)[0]?.userId === account.id, 403)
            for (const book of books) mutation.run(id, book.id)
          }
        }
      })
      return ok(books.map(row => view(row, account)))
    }
    const book = /^\/books\/(\d+)(\/content|\/metadata)?$/.exec(pathname)
    const audio = /^\/audiobooks\/(\d+)\/(info|stream)$/.exec(pathname)
    const epub = /^\/epub\/(\d+)\/(info|file\/(.+))$/.exec(pathname)
    const cover = /^\/media\/book\/(\d+)\/(?:audiobook-)?cover$/.exec(pathname)
    const credits = /^\/books\/(\d+)\/(comic|book)-credits$/.exec(pathname)
    if (method === 'GET' && credits) {
      check(!permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403)
      const row = details(account, credits[1])
      check(credits[2] === 'comic' ? row.type === 'CBX' : ['EPUB', 'AUDIOBOOK'].includes(row.type), 404)
      const verify = () => {
        signal?.throwIfAborted()
        const current = accounts.get(account.id)
        check(current && !current.permissions.demoUser && (current.permissions.admin || current.permissions.canEditMetadata), 403)
        const latest = details(current, row.id)
        check(latest.hash === row.hash, 409)
        return latest
      }
      const info = row.type === 'AUDIOBOOK' ? JSON.parse(row.info) : {}
      const count = info.folderBased ? integer(info.tracks.length, 1, 500) : 1
      const records = []
      let embedded
      for (let index = 0; index < count; index++) {
        verify()
        const source = await deliverySource(row, index, info.folderBased)
        try {
          const file = source.file ?? join(blobs, source.hash)
          if (row.type === 'AUDIOBOOK') records.push(await readAudioCredits(file, signal))
          else if (row.type === 'CBX') embedded = await readComicCredits(file, row.extension, signal)
          else {
            const { metadata } = await inspectEpub(source.file ? descriptorPath(file) : file)
            embedded = contributorCredits(metadata, rolesFor(row.type))
          }
        } finally {
          await source.file?.close()
        }
      }
      return ok({ revision: metadataLocks(verify()).revision, credits: embedded ?? albumCredits(records) })
    }
    const issues = /^\/cbx\/(\d+)\/issues$/.exec(pathname)
    if (method === 'GET' && issues) {
      const row = details(account, issues[1])
      check(row.type === 'CBX', 404)
      return ok(comicIssues(db, row))
    }
    const comic = /^\/media\/book\/(\d+)\/cbx\/pages\/(\d+)$/.exec(pathname)
    if (!book && !audio && !epub && !cover && !comic) return
    const row = details(account, (book ?? audio ?? epub ?? cover ?? comic)[1])
    if (route === 'GET /books/' + row.id) {
      const detail = view(row, account)
      if (query.has('withDescription')) detail.recordMerge = records.detail(row.id)
      if (!permissions.demoUser && (permissions.admin || permissions.canEditMetadata)) {
        if (query.has('withDescription')) detail.metadataLocks = metadataLocks(row)
        if (permissions.admin && !scans.sourceByBook.get(row.id) &&
          (['epub', 'cbz'].includes(row.extension) || (audioTagging && taggable(row))))
          detail.canEmbedMetadata = true
        if (options.encoder) detail.coverArt = artwork.state(row)
      }
      return ok(detail)
    }
    if (book?.[2] === '/metadata' && method === 'PUT') {
      check(!permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403)
      check(body?.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata))
      const metadata = { ...JSON.parse(row.metadata), ...body.metadata }
      for (const [key, clear] of Object.entries(body.clearFlags ?? {})) if (clear) delete metadata[key]
      if (body.locks !== undefined) updateLocks(row, metadata, body.locks)
      metadata.title ||= basename(row.name, extname(row.name))
      db.prepare('UPDATE local_books SET metadata=? WHERE id=?').run(JSON.stringify(metadata), row.id)
      options.changed(row.library)
      return ok()
    }
    if (method !== 'GET') return
    if (comic) {
      check(row.type === 'CBX' && Number(comic[2]) >= 1 && Number(comic[2]) <= JSON.parse(row.info).count, 404)
      return resourceFor(row, Number(comic[2]), signal)
    }
    if (cover) {
      let jpeg = artwork.image(row.id)
      if (!jpeg && row.type === 'PDF' && pdfTools && magazine.get(row.id))
        jpeg = await magazineCover(account, row, signal).catch(() => null)
      if (!jpeg && row.type === 'CBX') {
        const source = await resourceFor(row, JSON.parse(row.info).coverPage, signal)
        if (!options.encoder || (Number(source.headers.get('content-length')) <= maxCoverBytes &&
            source.headers.get('content-type') !== 'image/gif')) return source
        jpeg = await comicJpeg(source, signal)
      }
      if (jpeg) return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(jpeg.length) } })
      if (row.type !== 'EPUB' || !JSON.parse(row.info)?.coverPath) return new Response(null, { status: 404 })
    }
    if (cover || epub) {
      check(row.type === 'EPUB', 404, 'EPUB unavailable')
      if (epub?.[2] === 'info') return ok(JSON.parse(row.info))
      const coverPath = JSON.parse(row.info)?.coverPath
      const resource = cover ? coverPath?.split('/').map(encodeURIComponent).join('/') : epub[3].replace(/%252B/gi, '%2B')
      check(resource, 404, 'No cover is available')
      return resourceFor(row, resource)
    }
    if (audio) {
      check(row.type === 'AUDIOBOOK', 404)
      if (audio[2] === 'info') {
        const original = originalSize.get(row.id)
        const info = JSON.parse(row.info)
        if (original) info.originalSizes = info.folderBased ? originalTracks.all(row.id).map(t => t.bytes) : [original.bytes]
        return ok({ folderBased: false, ...info, bookId: row.id, bookFileId: row.id, totalSizeBytes: row.bytes })
      }
    }
    if (book?.[2] === '/content' || audio?.[2] === 'stream') {
      check(!query.has('bookType') || query.get('bookType') === row.type, 404)
      const multipart = row.type === 'AUDIOBOOK' && JSON.parse(row.info).folderBased
      check(!multipart || (audio && query.has('trackIndex')), 409, 'Select an individual track')
      const index = multipart ? integer(Number(query.get('trackIndex')), 0, 499) : 0
      if (query.has('original')) {
        check(permissions.admin || permissions.canDownload, 403)
        const original = ebookSource.get(row.id)
        check(original, 404)
        const external = await scans.media(row, 0, true)
        return fileResponse({ ...original, extension: original.format }, join(blobs, original.hash), range, signal, external?.file)
      }
      const source = await deliverySource(row, index, multipart)
      return fileResponse(source, join(blobs, source.hash), range, signal, source.file)
    }
  }

  function editableBook(user, id) {
    const account = accounts.get(user)
    const permissions = account?.permissions
    check(permissions && !permissions.demoUser && (permissions.admin || permissions.canEditMetadata), 403, 'Metadata access required')
    return details(account, id)
  }

  return { selection, ingest, handle, importPage, scans, records, editableBook, applyMetadata, sidecarCover, artwork, fetchArtwork,
    manageCover: artwork.manage, searchCover: discovery, series: localSeries(db, selection, options.changed),
    issues: rack }
}
