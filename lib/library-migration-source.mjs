import { catalogRatings, providerRating } from './provider-ratings.mjs'
import { randomBytes } from 'node:crypto'
import { check } from './common.mjs'
import { grimmoryHistory } from './grimmory-history.mjs'
import { grimmoryLocations } from './grimmory-locations.mjs'
import { grimmorySessions } from './grimmory-sessions.mjs'
import { sourceChapters } from './audio.mjs'
import { formats, grimmoryFormats } from './local-formats.mjs'
import { conversion } from './ebook-conversion.mjs'
import { isbn } from './duplicate-matches.mjs'
import { rolesFor } from './comic-credits.mjs'
import { migrationMetadata } from './migration-metadata.mjs'
import { coverResponse } from './cover-transfer.mjs'
import { fileStem } from './audiobookshelf-media.mjs'

const changed = 'The source edition changed. Preview the library again.'
const expired = 'Source connection expired. Disconnect and sign in again.'
const invalid = 'Unexpected library response. Check the configured server and its version.'
const id = value => Number.isSafeInteger(value) && value > 0
const clean = (value, limit = 400) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, limit).toWellFormed() : ''
const names = values => Array.isArray(values) ? [...new Set(values.slice(0, 80)
  .map(value => clean(value?.name ?? value, 120)).filter(Boolean))] : []

function originFor(url) {
  let base
  try { base = new URL(url) } catch { check(false, 400, 'Invalid migration source URL') }
  check(['http:', 'https:'].includes(base.protocol) && !base.username && !base.password && !base.search && !base.hash &&
    /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(base.pathname), 400, 'Invalid migration source URL')
  return base.href.replace(/\/$/, '')
}

async function request(base, path, signal, access, body, mode = 'json', renewable = false) {
  const download = mode === 'download'
  const catalog = mode === 'catalog'
  const waiting = download && new AbortController()
  const timer = download && setTimeout(() => waiting.abort(), 60000)
  const deadline = AbortSignal.any([signal, download ? waiting.signal : AbortSignal.timeout(catalog || mode === 'verify' ? 125000 : 15000)])
  let response
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : mode === 'head' ? 'HEAD' : 'GET', redirect: 'error', signal: deadline,
      headers: { Accept: mode === 'json' || catalog ? 'application/json' : '*/*', 'Accept-Encoding': 'identity',
        ...(access && { Authorization: 'Bearer ' + access }), ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    })
  } catch {
    check(!deadline.aborted, 504, 'The source did not respond in time.')
    check(false, 502, 'Could not reach the configured source.')
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (response.status === 204 && path === 'auth/logout') return
  if (response.status === 204 && /^pdf-annotations\/book\/[1-9]\d*$/.test(path)) return { data: null }
  if (mode === 'cover' && response.status === 404) return response
  if (response.status !== 200) {
    await response.body?.cancel()
    if (catalog) {
      check(response.status !== 413, 413, 'The source library is too large. Use a filtered catalog export.')
      check(response.status !== 408, 504, 'The source export timed out.')
      check(response.status !== 409, 409, 'The source catalog changed. Sign in and preview again.')
    }
    if (response.status === 401 && access && renewable) return null
    check(![401, 403].includes(response.status), 403, 'The source refused access. Check the sign-in and download permission.')
    check(response.status !== 429, 429, 'The source is busy. Try again later.')
    check(response.status !== 404, 409, changed)
    check(false, 502, invalid)
  }
  if (!catalog && mode !== 'json') return response
  if (catalog && response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    await response.body?.cancel()
    check(false, 502, invalid)
  }
  const parts = []
  let bytes = 0
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length
      check(bytes <= (catalog ? 16 : 8) * 1024 ** 2, 413, 'The source response is too large.')
      parts.push(chunk)
    }
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    check(value && typeof value === 'object', 502, invalid)
    return value
  } catch (error) {
    if (error.status) throw error
    check(!deadline.aborted, 504, 'The source did not respond in time.')
    check(false, 502, invalid)
  }
}

function metadataFor(row, enve) {
  const data = enve ? row : row.metadata ?? {}
  const title = clean(data.title) || clean(row.title) || 'Untitled'
  const authors = names(data.authors)
  const genres = enve ? data.genres : data.categories
  const catalog = migrationMetadata(data, { seriesName: data.seriesName, sequence: enve ? data.seriesIndex : data.seriesNumber,
    genres: typeof genres === 'string' ? [genres] : genres, tags: typeof data.tags === 'string' ? [data.tags] : data.tags })
  const metadata = { title, ...catalog, ...(authors.length && { authors }) }
  const code = isbn(data.isbn13) || isbn(data.isbn10)
  if (code) metadata.isbn13 = code
  for (const field of ['publisher', 'audibleId', 'openlibraryId']) {
    const text = clean(data[field], field === 'language' ? 20 : 240)
    if (text) metadata[field] = text
  }
  if (typeof data.googleId === 'string' && /^[\w-]{1,80}$/.test(data.googleId)) metadata.googleId = data.googleId
  if (typeof data.applebooksId === 'string' && /^[1-9]\d{0,17}$/.test(data.applebooksId)) metadata.applebooksId = data.applebooksId
  const voices = enve ? data.narrators : data.narrator
  const narrator = names(typeof voices === 'string' ? [voices] : voices)
  if (narrator.length) metadata.narrator = narrator
  return metadata
}

function bookFiles(book, enve) {
  const files = enve ? book.files : [book.primaryFile, ...(Array.isArray(book.alternativeFormats) ? book.alternativeFormats : [])].filter(Boolean)
  check(Array.isArray(files) && files.length <= 32 && files.every(f => id(f?.id)) &&
    new Set(files.map(f => f.id)).size === files.length, 502, invalid)
  return files.map(f => ({
    fileId: f.id, type: enve ? f.kind : f.bookType, name: clean(enve ? f.filename : f.fileName),
    ext: clean(enve ? f.format : f.extension, 12).toLowerCase().replace(/^\./, ''),
    version: clean(enve ? f.version : f.addedOn, 100), folder: Boolean(enve ? f.folder : f.folderBased),
  }))
}

async function tracks(get, bookId, file, enve) {
  const prefix = 'audiobooks/' + bookId
  const info = await get(prefix + (enve ? '/manifest' : '/info?bookType=AUDIOBOOK'))
  if (!enve) check(info.bookFileId === file.fileId && info.bookId === bookId, 409, changed)
  const rows = enve ? info.assets : info.folderBased ? info.tracks : [{ fileName: file.name }]
  check(Array.isArray(rows) && rows.length && rows.length <= 500, 422, 'Review missing tracks or split albums over 500 tracks.')
  const ordered = rows.map((row, index) => {
    if (enve) {
      check(row?.fileId === file.fileId && row.sequence === index && typeof row.assetId === 'string' &&
        /^[\w-]{1,128}$/.test(row.assetId), 409, changed)
      return { ext: clean(row.format, 12).toLowerCase(), path: prefix + '/assets/' + row.assetId + '/content' }
    }
    if (info.folderBased) check(Number.isSafeInteger(row?.index) && row.index >= 0 &&
      (!index || row.index > rows[index - 1].index), 409, changed)
    const ext = !info.folderBased && file.ext ? file.ext : clean(row.fileName).split('.').pop().toLowerCase()
    return { ext, path: prefix + '/stream?bookType=AUDIOBOOK' + (info.folderBased ? '&trackIndex=' + row.index : '') }
  })
  check(new Set(ordered.map(track => track.path)).size === ordered.length, 409, changed)
  const chapters = enve && !info.chaptersEdited ? undefined :
    sourceChapters(info.chapters, row => enve ? row.startMs : row.startTimeMs)
  return { parts: ordered, chapters }
}

async function edition(get, book, file, peers, enve) {
  const metadata = metadataFor(book, enve)
  if (enve) {
    for (const key of Object.keys(rolesFor(file.type))) {
      const people = names(book[key])
      if (people.length) metadata[key] = people
    }
  }
  const audio = file.type === 'AUDIOBOOK'
  if (enve) Object.assign(metadata, catalogRatings(book))
  else if (book.metadata) {
    const data = book.metadata
    if (audio) Object.assign(metadata, providerRating('audibleRating', metadata.audibleId, data.audibleRating, data.audibleReviewCount))
    if (metadata.applebooksId) Object.assign(metadata,
      providerRating('applebooksRating', metadata.applebooksId, data.applebooksRating, data.applebooksReviewCount))
  }
  if (peers.some(peer => (peer.type === 'AUDIOBOOK') !== audio)) delete metadata.applebooksId
  if (audio) delete metadata.googleId
  else {
    if (!enve || peers.some(peer => peer.type === 'AUDIOBOOK')) delete metadata.narrator
    delete metadata.audibleId
  }
  const kind = audio ? 'audio' : 'ebook'
  const summary = { itemId: book.id + '.' + file.fileId, kind, title: metadata.title, authors: metadata.authors ?? [],
    format: file.ext.toUpperCase() || 'Unknown', files: 0, bytes: 0 }
  const unsupported = reason => ({ summary, metadata, reason, files: [] })
  if (!file.fileId) return unsupported('No digital edition is available.')
  if (peers.filter(peer => peer.type === file.type).length !== 1)
    return unsupported('The source cannot identify one file for this format. Separate the editions there first.')
  const sourceType = enve ? formats.get(file.ext) : grimmoryFormats[file.ext]
  if (!audio && (!formats.has(file.ext) || !sourceType || sourceType !== file.type))
    return unsupported('This format is unavailable on the destination.')
  try {
    const { parts, chapters } = audio ? await tracks(get, book.id, file, enve) :
      { parts: [{ ext: file.ext, path: enve ? 'books/files/' + file.fileId + '/download' : 'books/' + book.id + '/content?bookType=' + file.type }] }
    if (audio && parts.some(part => formats.get(part.ext) !== 'AUDIOBOOK'))
      return unsupported('One or more tracks use an unsupported audio format.')
    const files = []
    for (const [index, part] of parts.entries()) {
      const response = await get(part.path, undefined, 'head')
      const bytes = Number(response.headers.get('content-length'))
      if (!id(bytes)) return unsupported('The source did not provide an exact file size.')
      const name = fileStem(metadata.title) + (parts.length > 1 ? ' ' + (index + 1) : '') + '.' + part.ext
      files.push({ ...part, name, bytes, version: file.version, etag: response.headers.get('etag'),
        modified: response.headers.get('last-modified') })
      summary.bytes += bytes
      if (summary.bytes > 8 * 1024 ** 3) return unsupported('This edition exceeds 8 GiB.')
      if (!audio && conversion.formats.includes(part.ext) && bytes > conversion.maxBytes)
        return unsupported('Ebook conversion limit is 64 MiB')
    }
    summary.format = [...new Set(files.map(part => part.ext.toUpperCase()))].join(' + ')
    summary.files = files.length
    return { summary, metadata, files, chapters }
  } catch (error) {
    if (![409, 422].includes(error.status)) throw error
    return unsupported(error.message)
  }
}

export function librarySource(source, url, singlePerReader = false) {
  const enve = source === 'enve'
  const origin = originFor(url)
  const base = origin + '/api/v1/'
  const connections = new Map()
  let connecting = 0
  const ttl = 15 * 60000

  function logout(entry) {
    if (enve) return request(base, 'auth/logout', AbortSignal.timeout(5000), null, { refreshToken: entry.refresh }).catch(() => {})
  }

  function discard(token) {
    const entry = connections.get(token)
    if (!entry) return
    clearTimeout(entry.timer)
    connections.delete(token)
    if (entry.busy) entry.release = true
    else return logout(entry)
  }

  function renew(token, entry) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => discard(token), ttl)
    entry.timer.unref()
  }

  function owned(client, entry) {
    return entry && entry.user === client.user && entry.session === client.sessionId
  }

  async function account(get, expected) {
    const user = await get(enve ? 'auth/me' : 'users/me')
    check(id(user.id) && clean(user.username) && (!expected || user.id === expected), 403, 'The source account changed.')
    const rights = user.permissions
    check(enve ? user.canVerifyMedia === true : !rights?.demoUser && (rights?.admin === true || rights?.canDownload === true),
      403, 'The source account needs download permission.')
    const raw = await get('libraries')
    check(Array.isArray(raw) && raw.length <= 1000 && raw.every(row => id(row?.id) && clean(row.name)) &&
      new Set(raw.map(row => row.id)).size === raw.length, 502, invalid)
    return { id: user.id, username: clean(user.username), canCompare: enve ? user.canAdminister === true : rights.admin === true,
      libraries: raw.map(row => ({ id: row.id, name: clean(row.name) })) }
  }

  async function connect(client, body, signal, verify) {
    check(id(client.sessionId), 403, expired)
    check(Object.keys(body).every(key => ['source', 'username', 'password'].includes(key)), 400, 'Choose a configured source.')
    const { username, password } = body
    check(typeof username === 'string' && username.trim() && username.length <= 256 &&
      typeof password === 'string' && password && password.length <= 2048, 400, 'Enter the source username and password.')
    if (singlePerReader) {
      for (const [token, entry] of connections) if (entry.user === client.user) await discard(token)
    }
    check(connections.size + connecting < 32, 429, 'Disconnect an unused source first.')
    connecting++
    let pair
    try {
      pair = await request(base, 'auth/login', signal, null,
        { username, password, ...(enve && { clientKind: 'native' }) })
    } finally {
      connecting--
    }
    check(typeof pair.accessToken === 'string' && pair.accessToken && typeof pair.refreshToken === 'string' && pair.refreshToken, 502, invalid)
    const connection = randomBytes(32).toString('base64url')
    const entry = { user: client.user, session: client.sessionId, access: pair.accessToken, refresh: pair.refreshToken }
    connections.set(connection, entry)
    try {
      const info = await account(path => request(base, path, signal, entry.access))
      verify()
      check(!signal.aborted, 409, expired)
      entry.sourceUser = info.id
      renew(connection, entry)
      return { connection, username: info.username, libraries: info.libraries }
    } catch (error) {
      await discard(connection)
      throw error
    }
  }

  function open(client, { connection, libraryId }, signal, itemIds = []) {
    const entry = connections.get(connection)
    check(owned(client, entry), 403, expired)
    check(!entry.busy, 429, 'Another transfer is running.')
    check(typeof libraryId === 'string' && /^[1-9]\d{0,15}$/.test(libraryId) && id(+libraryId))
    for (const itemId of itemIds) check(typeof itemId === 'string' && /^[1-9]\d{0,15}\.[1-9]\d{0,15}$/.test(itemId) &&
      itemId.split('.').every(value => id(+value)))
    clearTimeout(entry.timer)
    entry.busy = true
    async function refresh() {
      const pair = await request(base, 'auth/refresh', signal, null, { refreshToken: entry.refresh })
      check(typeof pair.accessToken === 'string' && pair.accessToken, 403, expired)
      entry.access = pair.accessToken
      if (typeof pair.refreshToken === 'string' && pair.refreshToken) entry.refresh = pair.refreshToken
    }
    async function get(path, body, mode) {
      const access = entry.access
      const response = await request(base, path, signal, access, body, mode, true)
      if (response) return response
      if (access === entry.access) {
        entry.refreshing ??= refresh().finally(() => { entry.refreshing = null })
        await entry.refreshing
      }
      return request(base, path, signal, entry.access, body, mode)
    }
    const identity = async () => {
      const user = await account(get, entry.sourceUser)
      const library = user.libraries.find(row => row.id === +libraryId)
      check(library, 403, 'The source library is unavailable to this account.')
      return { id: user.id, username: user.username, name: library.name, canCompare: user.canCompare }
    }
    async function inspect(book, selected) {
      check(id(book?.id) && book.libraryId === +libraryId, 409, changed)
      const files = bookFiles(book, enve)
      const chosen = selected ? files.filter(file => file.fileId === selected) : files.length ? files : [{ fileId: 0 }]
      const result = []
      for (const file of chosen) result.push(await edition(get, book, file, files, enve))
      return result
    }
    return {
      identity,
      readers: () => get(enve ? 'enve/admin/accounts' : 'users'),
      async readingDocument({ includeSessions, includeMarks, includePositions }, verify) {
        if (!enve) {
          const read = (path, mode) => {
            verify()
            check(!entry.release && owned(client, connections.get(connection)), 403, expired)
            return get(path, undefined, mode)
          }
          const locations = includeMarks || includePositions
            ? grimmoryLocations(read, entry.sourceUser, signal, { includeMarks, includePositions }) : null
          const document = await grimmoryHistory(read, +libraryId, entry.sourceUser, locations)
          if (includeSessions) await grimmorySessions(read, document, verify)
          return document
        }
        const selection = { source: { kind: 'library', id: +libraryId }, format: 'json',
          includeReading: true, includeMarks: true, includeContext: true, verifyPositions: true,
          columns: ['id', 'title', 'authors', 'narrators', 'formats', 'seriesIndex', 'publishedYear',
            'publisher', 'language', 'isbn10', 'isbn13', 'externalIds', 'libraryId', 'files'] }
        const { rows, revision, bytes } = await get('enve/catalog-export/preview', selection, 'catalog')
        check(Number.isInteger(rows) && rows >= 0 && id(bytes) && typeof revision === 'string' &&
          /^[a-f0-9]{64}$/.test(revision), 502, invalid)
        check(rows, 404, 'This source library is empty.')
        check(rows <= 5000 && bytes <= 16 * 1024 ** 2, 413, 'Use a smaller catalog export.')
        const data = await get('enve/catalog-export/download', { ...selection, revision }, 'catalog')
        check(data.schema === 'enve-catalog-v1' && data.source?.kind === 'library' && data.source.id === +libraryId &&
          Array.isArray(data.books) && data.books.length === rows && data.books.every(book => book?.libraryId === +libraryId &&
            id(book.id)) && new Set(data.books.map(book => book.id)).size === rows, 502, invalid)
        return data
      },
      async page(page, size) {
        const data = enve ? await get('libraries/' + libraryId + '/books', { pagination: { page, size }, groupEditions: false }) :
          await get('books/page?facet=library:' + libraryId + '&sort=addedOn&size=' + size + '&page=' + page)
        const total = enve ? data.total : data.page?.totalElements
        const records = enve ? data.items : data.content
        check((enve ? data.page : data.page?.number) === page && Number.isSafeInteger(total) && total >= 0 && total <= 1000000 &&
          Array.isArray(records) && records.length === Math.min(size, total - page * size) && (!page || records.length) &&
          new Set(records.map(row => row?.id)).size === records.length, 409, changed)
        const rows = []
        for (let offset = 0; offset < records.length; offset += 4) {
          const batch = await Promise.all(records.slice(offset, offset + 4).map(row => inspect(row)))
          rows.push(...batch.flat())
        }
        return { total, rows }
      },
      async current(itemId) {
        const [bookId, fileId] = itemId.split('.').map(Number)
        const book = await get('books/' + bookId)
        check(book.id === bookId, 409, changed)
        return inspect(book, fileId)
      },
      async cover(itemId, kind) {
        const bookId = itemId.split('.')[0]
        const audio = kind === 'audio'
        const path = enve ? 'books/' + bookId + '/cover' + (audio ? '?kind=audio' : '') :
          'media/book/' + bookId + '/' + (audio ? 'audiobook-cover' : 'cover')
        return coverResponse(await get(path, undefined, 'cover'), true)
      },
      async download(file) {
        const response = await get(file.path, undefined, 'download')
        if ((file.etag && response.headers.get('etag') !== file.etag) ||
          (file.modified && response.headers.get('last-modified') !== file.modified)) {
          await response.body?.cancel()
          check(false, 409, changed)
        }
        return response
      },
      release() {
        entry.busy = false
        if (!entry.release) renew(connection, entry)
        else return logout(entry)
      },
    }
  }

  return {
    id: source, name: enve ? 'Enve Library' : 'Grimmory', origin, key: source + ':' + origin,
    connect, open,
    disconnect(client, token) {
      if (owned(client, connections.get(token))) return discard(token)
    },
    endSession(session) {
      for (const [token, entry] of connections) if (entry.session === session) discard(token)
    },
    close: () => Promise.allSettled([...connections.keys()].map(discard)),
  }
}
