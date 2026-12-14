import { listeningOffsets } from './activity.mjs'
import { maxPositionFiles } from './position-transfer.mjs'
import { conversion } from './ebook-conversion.mjs'
import { check, digest, integer } from './common.mjs'

export const maxBooks = 5000
export const maxSessions = 20000
export const maxMarks = 10000
export const maxCoverBooks = 50
export const maxSourceBooks = 50000

export function playlistSelection(name, reading, conflicting) {
  if (name === undefined) return
  check(reading && !conflicting && typeof name === 'string' && name.trim().length > 0 &&
    name.trim().length <= 100 && !/[\p{Cc}]/u.test(name), 400, 'Choose a single playlist without batches, activity or covers')
  return name.trim()
}

export function playlistDocument({ rows, authors, series }, libraryName, playlistName, itemIds, total) {
  const available = new Map(rows.map(row => [row.itemId, row.id]))
  const memberships = new Map()
  let playlistEntries = 0
  for (const item of itemIds) {
    if (!available.has(item)) continue
    const book = available.get(item)
    if (!memberships.has(book)) memberships.set(book, [{ id: 1, name: playlistName, positions: [] }])
    memberships.get(book)[0].positions.push(++playlistEntries)
  }
  check(playlistEntries > 0, 404, 'No accessible books in this playlist')
  check(playlistEntries <= maxBooks, 413, 'Choose a playlist with up to 5,000 entries')
  const result = portableAudiobookshelf({ rows, authors, series, memberships, libraryName, playlistName })
  result.source.playlistEntries = playlistEntries
  result.source.skippedPlaylistEntries = total - playlistEntries
  return result
}

export function sessionFilter(window, allowed) {
  if (window === undefined) return
  check(allowed, 400, 'Choose a reading import without a playlist or covers')
  if (window === 'none') return () => false
  check(typeof window === 'string' && /^\d{4}-\d\d-\d\d\/\d{4}-\d\d-\d\d$/.test(window), 400, 'Choose a listening date range')
  const [start, end] = window.split('/').map(day => {
    const time = Date.parse(day)
    check(Number.isFinite(time) && new Date(time).toISOString().startsWith(day), 400, 'Invalid listening date')
    return time
  })
  check(start <= end, 400, 'Choose listening dates in order')
  return value => {
    const time = sourceTime(value)
    return time >= start && time < end + 86400000
  }
}

export function importBatch(value, covers) {
  if (value === undefined) return
  check(value && typeof value === 'object' && !Array.isArray(value), 400, 'Choose a batch size and number')
  const size = integer(value.size, 1, covers ? maxCoverBooks : maxBooks / 2)
  const number = integer(value.number, 1, maxSourceBooks)
  const { revision } = value
  check(revision === undefined || (typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision)))
  return { number, size, revision }
}

export function selectBatch(batch, ids, sessionWindow) {
  const { number, size } = batch
  check(ids.length <= maxSourceBooks, 413, 'Choose up to 50,000 source books for a batch import')
  check(ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 150) && new Set(ids).size === ids.length,
    409, 'The source has missing or duplicate book IDs')
  const sorted = ids.toSorted()
  const revision = digest(JSON.stringify(sessionWindow ? [size, sorted, sessionWindow] : [size, sorted]))
  check(!batch.revision || revision === batch.revision, 409, 'The selection changed. Start a new batch review.')
  const pages = Math.ceil(ids.length / size)
  check(number <= pages, 404, 'No books were found in this batch')
  return {
    ids: sorted.slice((number - 1) * size, number * size),
    summary: { number, size, total: ids.length, pages, revision },
  }
}

const audio = new Set(['m4b', 'm4a', 'mp3', 'ogg', 'opus', 'flac', 'wav', 'aac', 'aax'])
export const sourceText = (value, size = 240) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, size) : ''
const format = value => sourceText(value, 12).toLowerCase().replace(/^\./, '')
const millis = value => typeof value === 'number' ? Math.round(value * 1000) : NaN

function parse(value) {
  if (value && typeof value === 'object') return value
  if (typeof value !== 'string' || value.length > 4 * 1024 * 1024) return null
  try { return JSON.parse(value) } catch { return null }
}

export function sourceList(value) {
  const parsed = parse(value)
  return Array.isArray(parsed) ? parsed : []
}

function names(items) {
  return [...new Set(items.map(item => sourceText(item, 120)).filter(Boolean))].slice(0, 80)
}

function sourceTime(value) {
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return NaN
  // SQLite datetime() returns UTC without a zone suffix.
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)) value = value.replace(' ', 'T') + 'Z'
  return Date.parse(value)
}

function date(value) {
  const parsed = sourceTime(value)
  return Number.isFinite(parsed) && parsed >= 0 && parsed < Date.now() + 300000 ? new Date(parsed).toISOString() : null
}

function trackList(value) {
  return sourceList(value).filter(track => track && !track.exclude && !track.isInvalid)
    .sort((first, second) => first.index - second.index)
    .map(track => ({ index: track.index, format: format(track.metadata?.ext), bytes: track.metadata?.size, durationMs: millis(track.duration) }))
}

export async function applySourceCover(books, targets, bytes, covers, signal) {
  let count = 0
  for (const { index, key } of targets) {
    const jpeg = await covers.normalize(bytes, key, signal)
    if (!jpeg) continue
    books[index].covers = { [key]: jpeg }
    count++
  }
  return count
}

export function checkAudiobookshelfDocument(document) {
  check(Buffer.byteLength(JSON.stringify(document)) <= 16 * 1024 * 1024, 413,
    'Choose a smaller Audiobookshelf library to fit the import limit')
}

export function collectBy(table, key) {
  const grouped = new Map()
  for (const row of table) {
    if (!grouped.has(row[key])) grouped.set(row[key], [])
    grouped.get(row[key]).push(row)
  }
  return grouped
}

function bookRow(row, authors, series) {
  const ident = sourceText(row.isbn, 35).replace(/[^0-9X]/gi, '')
  const volume = series?.sequence == null || series.sequence === '' ? NaN : Number(series.sequence)
  const title = sourceText(row.title, 400)
  const tracks = trackList(row.audioFiles)
  const formats = [...new Set(tracks.map(track => track.format).filter(ext => audio.has(ext)))]
  const audioFormat = formats.length > 0 && tracks.length > 1 ? 'mp3' : formats[0]
  const ebook = parse(row.ebookFile)
  const ext = format(ebook?.metadata?.ext ?? ebook?.ebookFormat)
  const ebookFormats = conversion.formats.includes(ext) ? [ext, 'epub'] :
    ['epub', 'pdf', 'cbz', 'cbr', 'cb7'].includes(ext) ? [ext] : []
  if (!audioFormat) formats.push(...ebookFormats)
  if (audioFormat && !formats.includes(audioFormat)) formats.push(audioFormat)
  return {
    tracks, audioFormat, ebookFormats, ebookBytes: ebook?.metadata?.size, book: {
      title, authors: names(authors.map(author => author.name)), narrators: names(sourceList(row.narrators)),
      subtitle: sourceText(row.subtitle, 300), description: sourceText(sourceText(row.description, 10000).replace(/<[^>]*>/g, ' '), 10000),
      publisher: sourceText(row.publisher), language: sourceText(row.language, 20),
      publishedDate: sourceText(row.publishedDate, 40), publishedYear: Number.parseInt(row.publishedYear, 10) || undefined,
      series: sourceText(series?.name), seriesIndex: Number.isFinite(volume) && volume >= 0 ? volume : undefined,
      isbn10: ident.length === 10 ? ident : undefined, isbn13: ident.length === 13 ? ident : undefined,
      externalIds: { asin: sourceText(row.asin, 100) || undefined },
      genres: names(sourceList(row.genres)), tags: names(sourceList(row.tags)), formats,
    },
  }
}

function portableSession(row) {
  const startedAt = date(row.createdAt)
  const endedAt = date(row.updatedAt)
  const durationSeconds = row.timeListening
  if (!startedAt || !endedAt || !Number.isSafeInteger(durationSeconds) || durationSeconds <= 0 ||
      durationSeconds > (Date.parse(endedAt) - Date.parse(startedAt)) / 1000 + 2) return null
  const progress = value => Number.isFinite(value) && row.duration > 0 ? Math.min(100, Math.max(0, value / row.duration * 100)) : undefined
  const from = progress(row.startTime)
  const endProgress = progress(row.currentTime)
  return {
    startedAt, endedAt, durationSeconds, format: 'audiobook', sessionType: 'listen', source: 'Audiobookshelf',
    ...listeningOffsets(row), endProgress, progressDelta: endProgress !== undefined && from !== undefined ? endProgress - from : undefined,
  }
}

function attachReading(book, tracks, audioFormat, progress, bookmarks = [], sessions = []) {
  const current = millis(progress?.currentTime)
  const capturedAt = date(progress?.updatedAt)
  const finishedAt = date(progress?.finishedAt)
  if (progress?.isFinished || current > 0 || progress?.ebookProgress > 0) {
    book.readStatus = { status: progress.isFinished ? 'read' : 'reading', updatedAt: capturedAt }
    if (progress.isFinished && finishedAt) book.finishedDates = [finishedAt]
  }
  if (audioFormat) {
    book.sessions = sessions.map(portableSession).filter(Boolean)
    book.marks = bookmarks.flatMap(mark => {
      const positionMs = millis(mark.time)
      const title = sourceText(mark.title, 300)
      if (!Number.isSafeInteger(positionMs) || positionMs < 0 || !title) return []
      return [{ kind: 'audio', fileId: 1, format: audioFormat, title, positionMs, createdAt: date(mark.createdAt) }]
    })
    if (capturedAt && Number.isSafeInteger(current) && current > 0) book.audiobookPosition = { capturedAt, globalPositionMs: current }
    if ((book.audiobookPosition || book.marks.length) && tracks.length && tracks.length <= maxPositionFiles &&
        new Set(tracks.map(track => track.index)).size === tracks.length && tracks.every(track =>
          Number.isSafeInteger(track.index) && track.index >= 0 && audio.has(track.format) &&
          Number.isSafeInteger(track.bytes) && track.bytes > 0 && Number.isSafeInteger(track.durationMs) && track.durationMs > 0)) {
      book.positionProof = { audio: { fileId: 1, evidence: 'ordered-track-metadata-v1',
        tracks: tracks.map(({ format, bytes, durationMs }) => ({ format, bytes, durationMs })) } }
    }
  }
}

export function portableAudiobookshelf({ rows, authors, series, memberships, username, libraryName, playlistName, progress, bookmarks, sessions, missingSessions, coverTargets }) {
  check(rows.length > 0, 404, 'No Audiobookshelf books were available in this selection')
  check(rows.length <= maxBooks, 413, 'Choose an Audiobookshelf library with up to 5,000 books')
  let skippedSessions = 0
  const result = []
  for (const row of rows) {
    const { tracks, audioFormat, ebookFormats, ebookBytes, book } = bookRow(row, authors.get(row.id) ?? [], series.get(row.id)?.[0])
    book.collections = memberships.get(row.id) ?? []
    const paired = !playlistName && audioFormat && ebookFormats.length > 0
    const targets = []
    function append(edition, kind) {
      if (paired) edition.editionKind = kind
      const copies = row.mediaCopies?.filter(copy => copy.kind === kind)
      if (copies?.length) edition.mediaCopies = copies
      if (coverTargets) targets.push({ index: result.length, key: kind === 'audio' ? 'audiobookCover' : 'cover' })
      result.push(edition)
    }

    const ebook = paired ? { ...book, formats: ebookFormats, narrators: [], externalIds: {},
      collections: book.collections.filter(list => !list.positions) } : null
    if (username) {
      const listening = sessions.get(row.id) ?? []
      const state = progress.get(row.id)?.[0]
      const textEdition = ebook ?? (!audioFormat ? book : null)
      if (textEdition && ebookFormats.length && Number.isFinite(state?.ebookProgress) &&
          state.ebookProgress > 0 && state.ebookProgress <= 1) {
        const capturedAt = date(state.updatedAt)
        textEdition.ebookPosition = {
          percentage: Number((state.ebookProgress * 100).toFixed(8)), capturedAt,
          format: ebookFormats[0], bytes: ebookBytes,
        }
      }
      let audioState = state
      if (ebook && state?.ebookProgress > 0) {
        // Audiobookshelf shares one finish flag between both formats.
        const audioStarted = state.currentTime > 0
        attachReading(ebook, [], null, { ...state, currentTime: 0, isFinished: !audioStarted && state.isFinished })
        audioState = { ...state, ebookProgress: 0, isFinished: audioStarted && state.isFinished }
      }
      attachReading(book, tracks, audioFormat, audioState, bookmarks.get(row.itemId) ?? [], listening)
      skippedSessions += listening.length - (book.sessions?.length ?? 0)
    }
    append(book, audioFormat ? 'audio' : 'ebook')
    if (ebook) append(ebook, 'ebook')
    coverTargets?.set(row, targets)
    check(result.length <= maxBooks, 413, 'Choose up to 5,000 editions including paired ebooks and audiobooks')
  }
  const sessionCount = result.reduce((count, item) => count + (item.sessions?.length ?? 0), 0)
  check(sessionCount + result.filter(item => item.finishedDates?.length).length <= maxSessions, 413,
    'Choose a source library with up to 20,000 sessions and finish dates')
  const document = { schema: 'enve-catalog-v1', books: result }
  checkAudiobookshelfDocument(document)
  return { document, source: {
    ...(playlistName && { playlistName }),
    ...(libraryName && { libraryName }), ...(username && { username }), books: rows.length,
    ...(result.length !== rows.length && { editions: result.length }), missingSessions, skippedSessions,
    sessions: sessionCount,
    bookmarks: result.reduce((count, item) => count + (item.marks?.length ?? 0), 0),
  } }
}
