import { check } from './common.mjs'
import { canImportCovers, coverResponse } from './cover-transfer.mjs'
import { sessionFilter, playlistSelection, playlistDocument, importBatch, selectBatch, maxSourceBooks, checkAudiobookshelfDocument, collectBy, maxBooks, maxCoverBooks, maxMarks, maxSessions, portableAudiobookshelf, applySourceCover, sourceText } from './audiobookshelf-source.mjs'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const maxResponse = 16 * 1024 * 1024
const maxTraffic = 256 * 1024 * 1024
const maxHistoryScan = 50000
const pageSize = 100
const maxPlaylistEntries = 5000
const maxPlaylistOccurrences = 20000

export function configuredApi(value) {
  let url
  try { url = new URL(value) } catch { check(false, 400, 'ENVE_AUDIOBOOKSHELF_URL must be a valid HTTP or HTTPS base URL') }
  check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash && !url.search &&
    /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(url.pathname), 400, 'Invalid ENVE_AUDIOBOOKSHELF_URL')
  return new URL(url.pathname.replace(/\/$/, '') + '/api/', url.origin)
}

export function sourceClient(base, apiKey, request, signal) {
  let totalBytes = 0
  return async (path, body, mode = 'json') => {
    const download = mode === 'download'
    const image = mode === 'image' || mode === 'cover'
    const waiting = download && new AbortController()
    const timer = download && setTimeout(() => waiting.abort(), 60000)
    const deadline = AbortSignal.any([signal, download ? waiting.signal : AbortSignal.timeout(15000)])
    let response
    try {
      response = await request(new URL(path, base), {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: deadline,
        headers: { Accept: download ? '*/*' : image ? 'image/jpeg,image/png,image/webp' : 'application/json', Authorization: 'Bearer ' + apiKey, ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      })
    } catch {
      check(!deadline.aborted, 504, 'Audiobookshelf did not respond in time')
      check(false, 502, 'Could not connect to the configured Audiobookshelf server')
    } finally {
      if (download) clearTimeout(timer)
    }
    if (image) return coverResponse(response, mode === 'cover')
    if (!response.ok) {
      await response.body?.cancel()
      check(![401, 403].includes(response.status), 403, 'Audiobookshelf rejected the key or denied access')
      check(response.status !== 429, 429, 'Audiobookshelf is busy. Try again in a moment')
      check(response.status !== 404, 409, 'The Audiobookshelf source changed or the configured URL is out of date')
      check(false, 502, 'Audiobookshelf could not provide the requested data')
    }
    if (download) {
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        check(false, 502, 'Audiobookshelf did not send a complete file')
      }
      return response
    }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let text = ''
    try {
      for await (const chunk of response.body) {
        bytes += chunk.byteLength
        totalBytes += chunk.byteLength
        check(bytes <= maxResponse && totalBytes <= maxTraffic, 413, 'Choose a smaller Audiobookshelf library')
        text += decoder.decode(chunk, { stream: true })
      }
      const result = JSON.parse(text + decoder.decode())
      check(result && typeof result === 'object' && !Array.isArray(result), 502, 'Audiobookshelf returned an invalid response')
      return result
    } catch (error) {
      if (error.status) throw error
      check(!deadline.aborted, 504, 'Audiobookshelf did not finish sending data')
      check(false, 502, 'Audiobookshelf returned an unreadable response')
    }
  }
}

export async function sourceLibraries(get) {
  const { libraries } = await get('libraries')
  check(Array.isArray(libraries), 502, 'Audiobookshelf library response is invalid')
  return libraries.filter(library => library?.mediaType === 'book' && typeof library.id === 'string' && uuid.test(library.id))
    .map(library => ({ id: library.id, name: sourceText(library.name, 150) || 'Audiobookshelf' }))
}

async function pages(get, path, { limit = pageSize, itemKey = 'results', sizeKey = 'limit', maximum, filter = () => true, project = item => item }) {
  const entries = []
  const seen = new Set()
  let total
  for (let page = 0; total === undefined || page * limit < total; page++) {
    const data = await get(path + (path.includes('?') ? '&' : '?') + new URLSearchParams({ page, [sizeKey]: limit }))
    const batch = data[itemKey]
    check(Number.isSafeInteger(data.total) && data.total >= 0 && Array.isArray(batch), 502, 'Audiobookshelf page is invalid')
    check(data.total <= maximum, 413, 'Choose a smaller Audiobookshelf library or history')
    total ??= data.total
    check(data.total === total && batch.length === Math.min(limit, total - page * limit),
      409, 'The Audiobookshelf source changed while reading. Preview again')
    for (const item of batch) {
      check(typeof item?.id === 'string' && uuid.test(item.id) && !seen.has(item.id),
        409, 'The Audiobookshelf source changed while reading. Preview again')
      seen.add(item.id)
      if (filter(item)) entries.push(project(item))
    }
  }
  return entries
}

async function retrieveBooks(get, libraries, coverQuery, references, active, batch, sessionWindow) {
  const rows = []
  const authors = new Map()
  const series = new Map()
  const origins = new Map()
  const titleMatches = item => sourceText(item.media?.metadata?.title, 400).toLowerCase().includes(coverQuery)
  for (const library of libraries) {
    const ids = await pages(get, 'libraries/' + library.id + '/items?sort=addedAt&minified=1', {
      maximum: active || batch || coverQuery ? maxSourceBooks : maxBooks,
      filter: item => (!active || active(item)) && (!coverQuery || titleMatches(item)),
      project: item => item.id,
    })
    const maximum = batch ? maxSourceBooks : coverQuery !== undefined ? maxCoverBooks : maxBooks
    check(origins.size + ids.length <= maximum, 413, 'Choose up to ' + maximum + ' Audiobookshelf books')
    for (const id of ids) {
      check(!origins.has(id), 409, 'Duplicate Audiobookshelf item. Preview again.')
      origins.set(id, library.id)
    }
  }
  const matches = [...origins.keys()]
  const selection = batch && selectBatch(batch, matches, sessionWindow)
  const chosen = selection?.ids ?? matches
  for (let at = 0; at < chosen.length; at += 25) {
    const ids = chosen.slice(at, at + 25)
    const { libraryItems } = await get('items/batch/get', { libraryItemIds: ids })
    check(Array.isArray(libraryItems) && libraryItems.length === ids.length, 409, 'Audiobookshelf editions changed during preview')
    const details = new Map(libraryItems.map(item => [item?.id, item]))
    for (const id of ids) {
      const item = details.get(id)
      check(item && item.libraryId === origins.get(id) && item.mediaType === 'book' &&
        typeof item.media?.id === 'string' && uuid.test(item.media.id) && item.media.metadata &&
        typeof item.media.metadata.title === 'string', 409, 'Audiobookshelf editions changed during preview')
      check(!active || active(item), 409, 'Audiobookshelf activity no longer matches this edition. Preview again.')
      check(!coverQuery || titleMatches(item), 409, 'The cover selection changed. Preview again.')
      const media = item.media
      const meta = media.metadata
      rows.push({ ...meta, id: item.id, itemId: item.id, libraryId: item.libraryId, mediaId: media.id,
        tags: media.tags, ebookFile: media.ebookFile, audioFiles: media.audioFiles,
        hasCover: Boolean(media.coverPath), mediaCopies: references?.(item) })
      if (Array.isArray(meta.authors)) authors.set(item.id, meta.authors.filter(author => typeof author?.name === 'string'))
      if (Array.isArray(meta.series) && meta.series[0]) series.set(item.id, [meta.series[0]])
    }
  }
  return { rows, authors, series, summary: selection?.summary }
}

function playlistItem(entry) {
  return typeof entry === 'string' ? entry : entry?.episodeId ? undefined : entry?.libraryItemId
}

async function readPlaylist(get, libraries, name, references) {
  let match
  for (const library of libraries) {
    const groups = await pages(get, 'libraries/' + library.id + '/playlists', { limit: 10, maximum: 200 })
    for (const group of groups) {
      if (typeof group.name !== 'string' || group.name.trim() !== name) continue
      check(!match, 409, 'Choose a library or give the playlist a unique name')
      check(Array.isArray(group.items), 502, 'Invalid Audiobookshelf playlist')
      match = { library, total: group.items.length, ids: group.items.map(playlistItem).filter(id => typeof id === 'string' && uuid.test(id)) }
    }
  }
  check(match?.ids.length, 404, 'No matching book playlist')
  const ids = new Set(match.ids)
  const data = await retrieveBooks(get, [match.library], undefined, references, item => ids.has(item.id))
  return playlistDocument(data, match.library.name, name, match.ids, match.total)
}

function sourceMemberships(labels, groups, items, key) {
  let occurrences = 0
  for (const group of groups) {
    const name = sourceText(group.name, 100)
    if (!name || !Array.isArray(group[key])) continue
    const memberId = key === 'items' ? playlistItem : member => typeof member === 'string' ? member : member?.id
    const members = group[key].map(memberId).filter(id => items.has(id))
    if (!members.length) continue
    check(labels.size < 200, 413, 'Select Audiobookshelf libraries with up to 200 collections and playlists')
    const source = key + ':' + group.id
    check(!labels.has(source), 409, 'The Audiobookshelf lists changed during preview')
    const label = { id: labels.size + 1, name, ids: new Set(members) }
    if (key === 'items') {
      check(members.length <= maxPlaylistEntries, 413, 'Choose Audiobookshelf playlists with up to 5,000 books each')
      occurrences += members.length
      label.positions = collectBy(members.map((item, index) => ({ item, position: index + 1 })), 'item')
    }
    labels.set(source, label)
  }
  return occurrences
}

async function bookLists(get, libraries, items, includeReading) {
  const labels = new Map()
  let occurrences = 0
  for (const library of libraries) {
    const path = 'libraries/' + library.id
    const selected = new Set([...items.values()].filter(item => item.libraryId === library.id).map(item => item.itemId))
    if (!selected.size) continue
    const collections = await pages(get, path + '/collections', { limit: 10, maximum: 200 })
    sourceMemberships(labels, collections, selected, 'books')
    if (includeReading) {
      const playlists = await pages(get, path + '/playlists', { limit: 10, maximum: 200 })
      occurrences += sourceMemberships(labels, playlists, selected, 'items')
      check(occurrences <= maxPlaylistOccurrences, 413, 'Choose Audiobookshelf playlists with up to 20,000 books in total')
    }
  }
  const memberships = new Map()
  for (const { id, name, ids, positions } of labels.values()) {
    for (const item of ids) {
      if (!memberships.has(item)) memberships.set(item, [])
      const list = memberships.get(item)
      check(list.length < 100, 413, 'Choose a library with up to 100 lists per book')
      list.push(positions ? { id, name, positions: positions.get(item).map(entry => entry.position) } : { id, name })
    }
  }
  return memberships
}

async function readerHistory(get, sessionWindow, matches) {
  const account = await get('me')
  check(typeof account.id === 'string' && uuid.test(account.id) && typeof account.username === 'string' &&
    Array.isArray(account.mediaProgress) && Array.isArray(account.bookmarks), 502, 'Audiobookshelf account data is unavailable')
  const progress = account.mediaProgress.filter(entry => entry && !entry.episodeId && (!entry.userId || entry.userId === account.id) &&
    (!entry.mediaItemType || entry.mediaItemType === 'book'))
  const listening = sessionWindow === 'none' ? [] : await pages(get, 'me/listening-sessions', {
    limit: 200, itemKey: 'sessions', sizeKey: 'itemsPerPage', maximum: maxHistoryScan,
    filter: entry => !entry.episodeId && (!entry.userId || entry.userId === account.id) &&
      (entry.mediaType === 'book' || entry.mediaItemType === 'book') && (!matches || matches(entry.startedAt ?? entry.createdAt)),
    project: ({ libraryItemId, mediaItemId, bookId, timeListening, startTime, currentTime, duration, startedAt, createdAt, updatedAt }) =>
      ({ libraryItemId, mediaItemId: bookId ?? mediaItemId, timeListening, startTime, currentTime, duration,
        createdAt: startedAt ?? createdAt, updatedAt }),
  })
  const marks = account.bookmarks.filter(mark => mark && !mark.episodeId && (!mark.userId || mark.userId === account.id))
  return { username: account.username, progress, listening, marks }
}

function activeBooks(history) {
  const items = new Set(history.marks.map(mark => mark?.libraryItemId).filter(Boolean))
  const media = new Set()
  function add(entry) {
    if (entry.libraryItemId != null) items.add(entry.libraryItemId)
    else if (entry.mediaItemId) media.add(entry.mediaItemId)
  }
  for (const entry of history.progress) if (entry.isFinished || entry.currentTime > 0 || entry.ebookProgress > 0) add(entry)
  for (const entry of history.listening) if (entry.timeListening > 0) add(entry)
  return item => {
    if (items.has(item.id)) return true
    if (!media.size) return false
    check(typeof item.media?.id === 'string', 502, 'Audiobookshelf did not return the media IDs needed for activity filtering')
    return media.has(item.media.id)
  }
}

function readingData(history, items) {
  const bookIds = new Map()
  for (const row of items.values()) bookIds.set(row.mediaId, bookIds.has(row.mediaId) ? null : row.itemId)
  function itemId(value, mediaId) {
    return value != null ? (items.has(value) ? value : undefined) : bookIds.get(mediaId)
  }

  const progress = history.progress.flatMap(entry => {
    const id = itemId(entry.libraryItemId, entry.mediaItemId)
    return id ? [{ ...entry, id, updatedAt: entry.lastUpdate }] : []
  }).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  const marks = history.marks.filter(mark => items.has(mark?.libraryItemId))
  check(marks.length <= maxMarks, 413, 'Choose an Audiobookshelf library with up to 10,000 bookmarks')

  const listening = history.listening.filter(entry => itemId(entry.libraryItemId, entry.mediaItemId))
  check(listening.length <= maxSessions, 413, 'Choose an Audiobookshelf library with up to 20,000 listening sessions')
  return {
    username: sourceText(history.username, 150) || undefined,
    progress: collectBy(progress, 'id'),
    bookmarks: collectBy(marks, 'libraryItemId'),
    sessions: collectBy(listening.map(entry => ({ ...entry, book: itemId(entry.libraryItemId, entry.mediaItemId) })), 'book'),
  }
}

export function audiobookshelfLive(url, fetchSource = fetch, covers, references) {
  const base = configuredApi(url)
  const working = new Set()

  return async (client, action, body, requestSignal) => {
    const user = await client.get('users/me')
    check(user.id === client.user, 401)
    check(!user.permissions?.demoUser, 403, 'This account cannot import from Audiobookshelf')
    check(body && typeof body === 'object' && !Array.isArray(body))
    const { apiKey, libraryId, includeReading, includeCovers, coverQuery, activityOnly, sessionWindow } = body
    const batch = importBatch(body.batch, includeCovers)
    const playlistName = playlistSelection(body.playlistName, action === 'convert' && includeReading === true,
      batch || activityOnly || includeCovers)
    const matches = sessionFilter(sessionWindow, action === 'convert' && includeReading === true && !includeCovers && !playlistName)
    check(!batch || action === 'convert')
    check(activityOnly === undefined || typeof activityOnly === 'boolean')
    check(!activityOnly || (action === 'convert' && includeReading === true && !includeCovers), 400,
      'Filtering by activity requires a reading import without covers')
    check(includeCovers === undefined || typeof includeCovers === 'boolean')
    if (includeCovers) {
      check(covers && canImportCovers(user), 403, 'Cover import requires metadata editing permission')
      check(coverQuery === undefined || (typeof coverQuery === 'string' && coverQuery.length <= 150))
    }
    check(typeof apiKey === 'string' && /^[A-Za-z0-9_.~+/=-]{8,4096}$/.test(apiKey), 400, 'Enter an Audiobookshelf API key')
    check(action === 'libraries' || (typeof includeReading === 'boolean' &&
      (libraryId == null || (typeof libraryId === 'string' && uuid.test(libraryId)))), 400, 'Choose an Audiobookshelf book library')
    check(!working.has(client.user) && working.size < 2, 429, 'Another Audiobookshelf import is running')
    working.add(client.user)
    const work = new AbortController()
    const deadline = AbortSignal.timeout(120000)
    const signal = AbortSignal.any([work.signal, deadline, ...(requestSignal ? [requestSignal] : [])])
    const get = sourceClient(base, apiKey, fetchSource, signal)
    async function verifyAccess() {
      const latest = await client.get('users/me', signal)
      check(latest.id === client.user && !latest.permissions?.demoUser, 403, 'Enve import access changed')
      check(!includeCovers || canImportCovers(latest), 403, 'Cover editing permission changed')
    }
    try {
      const libraries = await sourceLibraries(get)
      if (action === 'libraries') return { libraries }
      const selected = libraryId ? libraries.filter(library => library.id === libraryId) : libraries
      check(selected.length > 0, 404, 'No accessible Audiobookshelf book libraries')
      if (playlistName) {
        const result = await readPlaylist(get, selected, playlistName, references)
        await verifyAccess()
        return result
      }
      const history = activityOnly ? await readerHistory(get, sessionWindow, matches) : null
      const { rows, authors, series, summary } = await retrieveBooks(get, selected,
        includeCovers ? sourceText(coverQuery, 150).toLowerCase() : undefined, references, history && activeBooks(history), batch, sessionWindow)
      if (activityOnly) check(rows.length, 404, 'No books with activity were found in this selection')
      const items = new Map(rows.map(item => [item.itemId, item]))
      const personal = history ?? (includeReading && readerHistory(get, sessionWindow, matches))
      const [memberships, data] = await Promise.all([
        bookLists(get, selected, items, includeReading),
        personal ? Promise.resolve(personal).then(records => readingData(records, items)) : {},
      ])
      const coverTargets = includeCovers ? new Map() : undefined
      const result = portableAudiobookshelf({ rows, authors, series, memberships, coverTargets, missingSessions: false,
        libraryName: libraryId ? selected[0].name : undefined, ...data })
      if (includeCovers) {
        let count = 0
        for (const [row, targets] of coverTargets) {
          if (!row.hasCover) continue
          const bytes = await get('items/' + row.itemId + '/cover?raw=1', undefined, 'image')
          count += await applySourceCover(result.document.books, targets, bytes, covers, signal)
        }
        checkAudiobookshelfDocument(result.document)
        result.source.coverCount = count
      }
      await verifyAccess()
      if (sessionWindow) result.source.sessionWindow = sessionWindow
      if (summary) result.source.batch = summary
      if (activityOnly) result.source.activityOnly = true
      return result
    } finally {
      work.abort()
      working.delete(client.user)
    }
  }
}
